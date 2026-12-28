import {
	acceptMissingItemsCopy,
	acceptMissingItemsLabel,
	authControllerPermissions,
	BULK_IGNORE_WARNING,
	BULK_RATING_WARNING,
	BULK_WATCH_DATE_WARNING,
	canApplyWatchDateChoiceToAll,
	type IntegrationChoice,
	type IntegrationDefinition,
	type IntegrationIssueDto,
	type IntegrationMatchCandidateDto,
	type IntegrationResolveDto,
	integrationActionLabel,
	integrationChoiceState,
	integrationConnectionCopy,
	integrationConnectionStatus,
	integrationDirections,
	integrationIssueRecovery,
	integrationKey,
	integrationMissingConfirmation,
	integrationRecords,
	integrationResolutionLabel,
	integrationStateMessage,
	integrationSyncBusyRetry,
	integrationUnconfirmedChoiceCopy,
	integrationWriteGrantCopy,
	isIntegrationSyncBusy,
	type SyncActionDto,
	type SyncSettingsDto,
	type SyncStatusDto,
	TRAKT_PUBLICATION_COPY,
	TRAKT_SCOPE_COPY,
	TRAKT_SYNC_SCOPES,
	traktError,
	traktHistoryProgress,
	traktRecordTitle,
	traktSettings,
	withCapabilities,
} from "@opnshelf/api";
import { epochMs, formatInstant, nowMs } from "@opnshelf/api/time";
import {
	keepPreviousData,
	type MutationState,
	useMutation,
	useMutationState,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	AlertTriangle,
	ArrowLeft,
	ArrowLeftRight,
	ArrowRight,
	Check,
	ChevronLeft,
	Settings2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IntegrationMark } from "#/components/integrations/IntegrationMark";
import { MatchPicker } from "#/components/MatchPicker";
import { PermissionRequestDialog } from "#/components/settings/PermissionRequestDialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "#/components/ui/dialog";
import { posthog } from "#/integrations/posthog/provider";
import { ONBOARDING_INTEGRATION } from "#/lib/onboarding-steps";
import { TraktHistoryProgress } from "./TraktHistoryProgress";

function displayValue(value: string) {
	return /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(epochMs(value))
		? formatInstant(value, [], {
				dateStyle: "medium",
				timeStyle: "short",
			})
		: value;
}

const card =
	"rounded-2xl border border-(--border) bg-(--background-elevated) p-5 sm:p-7";
const statusDot = {
	success: "bg-(--success)",
	warning: "bg-(--warning)",
	muted: "bg-(--foreground-muted)",
};

export function IntegrationSyncManager({
	integration: definition,
	connectionFailed = false,
	embedded = false,
	issuesOnly = false,
	showIgnored = false,
}: {
	integration: IntegrationDefinition;
	connectionFailed?: boolean;
	embedded?: boolean;
	issuesOnly?: boolean;
	/** Opens the ignored items straight away; only with `issuesOnly`. */
	showIgnored?: boolean;
}) {
	const { id, name } = definition;
	const rootKey = integrationKey(definition);
	const queryClient = useQueryClient();
	const refresh = () => queryClient.invalidateQueries({ queryKey: rootKey });
	const status = useQuery({
		queryKey: [...rootKey, "status"],
		queryFn: ({ signal }) => definition.api.status(signal),
		refetchInterval: 5000,
	});
	// What this Integration supports comes from the server once it has answered.
	const integration = withCapabilities(definition, status.data);
	// The mutation settles before the browser leaves for the provider, so the
	// button stays busy until navigation. A back/forward-cache restore resets it.
	const [redirecting, setRedirecting] = useState(false);
	useEffect(() => {
		const reset = (event: PageTransitionEvent) => {
			if (event.persisted) setRedirecting(false);
		};
		window.addEventListener("pageshow", reset);
		return () => window.removeEventListener("pageshow", reset);
	}, []);
	const connect = useMutation({
		mutationKey: [...rootKey, "connect"],
		mutationFn: integration.api.connect,
		// Connecting again takes the sync lease, like every other control.
		...integrationSyncBusyRetry,
		onSuccess: (data) => {
			posthog.capture("integration_connection_requested", {
				provider: id,
				platform: "web",
			});
			if (data.url) {
				setRedirecting(true);
				window.location.assign(data.url);
			} else void refresh();
		},
	});
	const connecting = connect.isPending || redirecting;
	const action = useMutation({
		mutationKey: [...rootKey, "action"],
		mutationFn: (name: SyncActionDto["action"]) => integration.api.action(name),
		...integrationSyncBusyRetry,
		onSuccess: (_data, action) => {
			posthog.capture("integration_action_completed", {
				provider: id,
				platform: "web",
				action,
			});
			return refresh();
		},
	});
	const [disconnect, setDisconnect] = useState(false);
	const [editing, setEditing] = useState(false);
	if (!status.data)
		return status.isError ? (
			<p role="alert">
				{traktError(status.error)}{" "}
				<button
					type="button"
					className="btn btn-secondary max-w-full whitespace-normal"
					onClick={() => status.refetch()}
				>
					Retry
				</button>
			</p>
		) : (
			<output
				aria-label={`Loading ${name} Sync`}
				className={`${embedded ? "" : card} block animate-pulse space-y-4`}
			>
				<span className="block h-5 w-36 rounded bg-(--background-subtle)" />
				<span className="block h-4 w-24 rounded bg-(--background-subtle)" />
				<span className="block h-8 w-64 max-w-full rounded bg-(--background-subtle)" />
				<span className="block h-4 w-full rounded bg-(--background-subtle)" />
				<span className="block h-10 w-80 max-w-full rounded bg-(--background-subtle)" />
			</output>
		);
	const data = status.data;
	const words = integrationConnectionCopy(integration, data.username);
	const connected =
		data.status !== "disconnected" && data.status !== "reconnect";
	if (issuesOnly)
		return (
			<div className="mx-auto max-w-3xl space-y-6">
				<Link
					to="/integrations/$provider"
					params={{ provider: id }}
					className="text-sm underline"
				>
					Back to {name} Sync
				</Link>
				<h1 className="font-display font-semibold text-3xl">
					Review sync items
				</h1>
				<SyncIssues
					integration={integration}
					connected={connected}
					showIgnored={showIgnored}
				/>
			</div>
		);
	// The failed return stays in the URL; anything done here since supersedes it.
	const signInFailed =
		connectionFailed && !connect.isSuccess && !action.isSuccess;
	const needsSetup =
		connected &&
		data.status === "paused" &&
		data.direction !== "outbound" &&
		!data.publicationConsent &&
		!data.listPublicationConsent &&
		!data.contentPublicationConsent &&
		!data.lastSuccessAt;
	const connection = integrationConnectionStatus(integration, data, needsSetup);
	const stateMessage = integrationStateMessage(data, name);
	// The Trakt progress panel already says a running transfer is under way.
	const progressCoversState =
		id === "trakt" &&
		data.syncState === "running" &&
		traktHistoryProgress(data)?.remaining !== undefined;
	const attention = Boolean(data.username) && data.needsAttention > 0;
	const onlyIgnored =
		Boolean(data.username) && !data.needsAttention && data.ignored > 0;
	return (
		<div className={embedded ? "space-y-5" : "mx-auto max-w-3xl space-y-6"}>
			{!embedded && (
				<header className="space-y-3">
					<Link
						to="/settings/$section"
						params={{ section: "integrations" }}
						className="inline-flex items-center gap-1 text-(--foreground-muted) text-sm hover:text-(--foreground)"
					>
						<ChevronLeft className="size-4" />
						Back to Settings
					</Link>
					<h1 className="font-display font-semibold text-3xl sm:text-4xl">
						{name} Sync
					</h1>
					<p className="max-w-xl text-(--foreground-muted)">
						{integration.summary} Sync runs even when the app is closed, and you
						choose what moves.
					</p>
				</header>
			)}
			<section
				className={embedded ? "" : card}
				aria-label={`${name} connection`}
			>
				<div className="flex items-center gap-3">
					<IntegrationMark id={id} className="size-11 shrink-0" />
					<div className="min-w-0">
						<h2 className="break-words font-semibold text-lg">
							{words.heading}
						</h2>
						<p className="mt-0.5 flex items-center gap-2 text-(--foreground-muted) text-sm">
							<span
								aria-hidden
								className={`size-2 shrink-0 rounded-full ${statusDot[connection.tone]}`}
							/>
							<span>
								{words.handle && <span>{words.handle} · </span>}
								{connection.label}
							</span>
						</p>
					</div>
				</div>
				{embedded && (!connected || needsSetup) && (
					<p className="mt-4 text-(--foreground-muted) text-sm">
						{integration.summary}
					</p>
				)}
				{connected && integration.writeGrant && data.writeAccess && (
					<WriteAccess
						integration={integration}
						removable={data.direction === "inbound"}
					/>
				)}
				{!data.configured ? (
					<p className="mt-4 text-(--foreground-muted)">
						{name} Sync is not configured on this server yet.
					</p>
				) : !connected ? (
					<button
						className="btn btn-primary mt-5"
						type="button"
						disabled={connecting}
						aria-busy={connecting}
						onClick={() => connect.mutate({ platform: "web" })}
					>
						{connecting
							? words.starting
							: data.status === "reconnect"
								? `Reconnect ${name}`
								: words.start}
					</button>
				) : needsSetup && integration.connect === "oauth" ? (
					<button
						type="button"
						className="btn btn-secondary mt-4"
						onClick={() => setDisconnect(true)}
					>
						{words.stop}
					</button>
				) : null}
				{disconnect && (
					<Dialog open onOpenChange={setDisconnect}>
						<DialogContent>
							<DialogHeader>
								<DialogTitle>{words.stopTitle}</DialogTitle>
								<DialogDescription>{words.stopBody}</DialogDescription>
							</DialogHeader>
							<div className="flex flex-wrap gap-2">
								<button
									type="button"
									className="btn btn-secondary max-w-full whitespace-normal"
									onClick={() => setDisconnect(false)}
								>
									Cancel
								</button>
								<button
									type="button"
									className="btn btn-primary max-w-full whitespace-normal"
									disabled={action.isPending}
									aria-busy={action.isPending}
									onClick={() =>
										action.mutate("disconnect", {
											onSuccess: () => setDisconnect(false),
										})
									}
								>
									{words.stopConfirm}
								</button>
							</div>
						</DialogContent>
					</Dialog>
				)}
				{integration.id === "trakt" && (
					<TraktHistoryProgress
						status={data}
						checkedAt={status.dataUpdatedAt}
					/>
				)}
				{stateMessage && !progressCoversState && (
					<output
						aria-live="polite"
						className="mt-4 block text-(--foreground-muted) text-sm"
					>
						{stateMessage}
					</output>
				)}
				{((action.isPending && isIntegrationSyncBusy(action.failureReason)) ||
					(connect.isPending &&
						isIntegrationSyncBusy(connect.failureReason))) && (
					<output className="mt-4 block text-(--foreground-muted) text-sm">
						Waiting for the current sync to finish…
					</output>
				)}
				{(signInFailed || connect.error || action.error || data.lastError) && (
					<p role="alert" className="mt-4 text-(--destructive)">
						{/* A failed sign-in return is the oldest news on this page. */}
						{connect.error
							? traktError(connect.error)
							: action.error
								? traktError(action.error)
								: signInFailed
									? `${name} could not connect. Try connecting again.`
									: data.lastError}
					</p>
				)}
			</section>
			{connected && needsSetup && !editing && (
				<SyncSettings
					key={`${data.username}:${data.direction}:${data.watches}:${data.ratings}:${data.lists}:${data.watchlist}:${data.favorites}:${data.notes}:${data.library}:${data.reviews}:${data.contentPublicationConsent}:${data.listPublicationConsent}:${data.historyScope}`}
					integration={integration}
					status={data}
					className={card}
					onSaved={() => {
						setEditing(false);
						return refresh();
					}}
					onCancel={editing ? () => setEditing(false) : undefined}
				/>
			)}
			{attention && (
				<section className={card}>
					<div className="flex flex-wrap items-center justify-between gap-4">
						<div className="min-w-0 flex-1 basis-64">
							<h2 className="flex items-center gap-2 font-semibold text-lg">
								<AlertTriangle
									aria-hidden
									className="size-5 shrink-0 text-(--warning)"
								/>
								Needs attention
							</h2>
							<p className="mt-1 text-(--foreground-muted) text-sm">
								{`${data.needsAttention.toLocaleString("en")} ${data.needsAttention === 1 ? "item" : "items"} to review${data.ignored > 0 ? ` · ${data.ignored.toLocaleString("en")} ignored` : ""}. Other records keep syncing.`}
							</p>
						</div>
						<Link
							to="/integrations/$provider/attention"
							params={{ provider: id }}
							className="btn btn-primary"
						>
							Review items <ArrowRight className="size-4" />
						</Link>
					</div>
				</section>
			)}
			{data.configured && connected && !needsSetup && (
				<section className={embedded ? "" : card}>
					<h2 className="font-semibold text-lg">What syncs</h2>
					<dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-sm">
						<dt className="text-(--foreground-muted)">Direction</dt>
						<dd className="font-medium">
							{
								integrationDirections(integration).find(
									(choice) => choice.value === data.direction,
								)?.label
							}
						</dd>
						<dt className="text-(--foreground-muted)">Records</dt>
						<dd className="font-medium">
							{integrationRecords(integration)
								.filter(({ value }) => data[value])
								.map(({ label }) => label)
								.join(", ")}
						</dd>
						<dt className="text-(--foreground-muted)">Last synced</dt>
						<dd className="font-medium tabular-nums">
							{data.lastSuccessAt
								? displayValue(data.lastSuccessAt)
								: "No successful sync yet"}
						</dd>
					</dl>
					<p className="mt-4 text-(--foreground-muted) text-xs">
						{integration.checkCopy}
					</p>
					<div className="mt-5 flex flex-wrap items-center gap-2">
						<button
							type="button"
							className="btn btn-secondary"
							onClick={() => setEditing(true)}
						>
							<Settings2 className="size-4" />
							Sync settings
						</button>
						{(
							[
								"sync",
								["active", "preparing"].includes(data.status)
									? "pause"
									: "resume",
							] as const
						)
							.filter(
								(choice) =>
									choice !== "sync" ||
									!["running", "queued", "waiting"].includes(
										data.syncState ?? "",
									),
							)
							.map((choice) => (
								<button
									key={choice}
									type="button"
									className="btn btn-secondary max-w-full whitespace-normal"
									disabled={action.isPending && action.variables === choice}
									onClick={() => action.mutate(choice)}
								>
									{action.isPending && action.variables === choice
										? "Saving…"
										: choice === "sync"
											? integrationActionLabel(data, name)
											: choice === "pause"
												? "Pause"
												: "Resume"}
								</button>
							))}
						<button
							type="button"
							className="btn btn-ghost -ml-4 max-w-full basis-full justify-start whitespace-normal text-(--destructive) sm:ml-auto sm:basis-auto"
							onClick={() => setDisconnect(true)}
						>
							{words.stop}
						</button>
					</div>
				</section>
			)}
			{onlyIgnored && (
				<Link
					to="/integrations/$provider/attention"
					params={{ provider: id }}
					search={{ view: "ignored" }}
					className="inline-block text-(--foreground-muted) text-sm underline underline-offset-4 hover:text-(--foreground)"
				>
					{`View ${data.ignored.toLocaleString("en")} ignored ${data.ignored === 1 ? "item" : "items"}`}
				</Link>
			)}
			<Dialog open={editing} onOpenChange={setEditing}>
				<DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>Sync settings</DialogTitle>
						<DialogDescription>
							Choose what moves between {name} and Opnshelf.
						</DialogDescription>
					</DialogHeader>
					{editing && (
						<SyncSettings
							integration={integration}
							status={data}
							className="space-y-5"
							showHeading={false}
							onSaved={() => {
								setEditing(false);
								return refresh();
							}}
							onCancel={() => setEditing(false)}
						/>
					)}
				</DialogContent>
			</Dialog>
		</div>
	);
}

export function SyncSettings({
	integration: definition,
	status,
	onSaved,
	className = card,
	showHeading = true,
	onboarding = false,
	onCancel,
}: {
	integration: IntegrationDefinition;
	status: SyncStatusDto;
	onSaved: () => unknown;
	className?: string;
	showHeading?: boolean;
	onboarding?: boolean;
	onCancel?: () => void;
}) {
	const integration = withCapabilities(definition, status);
	const { name } = integration;
	const records = integrationRecords(integration);
	const directions = integrationDirections(integration);
	const [settings, setSettings] = useState<SyncSettingsDto>(() => {
		const saved = traktSettings(status);
		return integration.directions.includes(saved.direction)
			? saved
			: { ...saved, direction: integration.directions[0] };
	});
	const [reviewing, setReviewing] = useState(false);
	const [choosingRecords, setChoosingRecords] = useState(false);
	const submitButton = useRef<HTMLButtonElement>(null);
	const managed =
		status.status === "active" ||
		status.status === "preparing" ||
		status.direction === "outbound" ||
		Boolean(
			status.lastSuccessAt ||
				status.publicationConsent ||
				status.listPublicationConsent ||
				status.contentPublicationConsent,
		);
	const save = useMutation({
		mutationKey: [...integrationKey(integration), "configure"],
		mutationFn: integration.api.configure,
		...integrationSyncBusyRetry,
		onSuccess: (_data, settings) => {
			posthog.capture("integration_settings_saved", {
				provider: integration.id,
				platform: "web",
				direction: settings.direction,
				history_scope: settings.historyScope,
				record_types: integrationRecords(integration)
					.filter(({ value }) => settings[value])
					.map(({ value }) => value),
			});
			setReviewing(false);
			onSaved();
		},
	});
	const requiresHistoryConsent =
		settings.direction !== "outbound" && (settings.watches || settings.ratings);
	const requiresListConsent = Boolean(
		settings.lists || settings.watchlist || settings.favorites,
	);
	const requiresContentConsent = Boolean(
		settings.notes || settings.library || settings.reviews,
	);
	const requiresConsent =
		requiresHistoryConsent || requiresListConsent || requiresContentConsent;
	const hasConsent = Boolean(
		(!requiresHistoryConsent || settings.publicationConsent) &&
			(!requiresListConsent || settings.listPublicationConsent) &&
			(!requiresContentConsent || settings.contentPublicationConsent),
	);
	const hadConsent = Boolean(
		(!requiresHistoryConsent || status.publicationConsent) &&
			(!requiresListConsent || status.listPublicationConsent) &&
			(!requiresContentConsent || status.contentPublicationConsent),
	);
	const needsGrant = Boolean(
		integration.writeGrant &&
			settings.direction !== "inbound" &&
			!status.writeAccess,
	);
	const canSave = hasConsent && !needsGrant;
	return (
		<section className={className}>
			{showHeading && <h2 className="font-semibold text-lg">Sync settings</h2>}
			<form
				className="mt-4 space-y-5"
				onSubmit={(event) => {
					event.preventDefault();
					setReviewing(true);
				}}
			>
				<div className="space-y-3">
					<div className="flex items-start justify-between gap-4">
						<div className="min-w-0 space-y-1">
							<p className="font-medium text-sm">Records</p>
							<p className="text-(--foreground-muted) text-sm leading-relaxed">
								{records
									.filter(({ value }) => settings[value])
									.map(({ label }) => label)
									.join(", ") || "Choose at least one record type"}
							</p>
						</div>
						<button
							type="button"
							aria-expanded={choosingRecords}
							className="shrink-0 rounded-md py-1 font-medium text-(--accent-text) text-sm underline-offset-4 hover:underline focus-visible:outline-2"
							onClick={() => setChoosingRecords(true)}
						>
							Choose records
						</button>
					</div>
					<Dialog open={choosingRecords} onOpenChange={setChoosingRecords}>
						<DialogContent className="max-h-[85dvh] overflow-y-auto">
							<DialogHeader>
								<DialogTitle>Choose records</DialogTitle>
								<DialogDescription>Choose what to sync.</DialogDescription>
							</DialogHeader>
							<fieldset className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl border border-(--border) p-3">
								<legend className="sr-only">Records</legend>
								{records.map(({ value, label }) => (
									<label
										key={value}
										className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-(--background)"
									>
										<input
											type="checkbox"
											checked={settings[value] ?? false}
											onChange={(event) =>
												setSettings({
													...settings,
													[value]: event.target.checked,
												})
											}
										/>
										{label}
									</label>
								))}
							</fieldset>
							<button
								type="button"
								className="btn btn-secondary"
								onClick={() => setChoosingRecords(false)}
							>
								Done
							</button>
						</DialogContent>
					</Dialog>
				</div>
				<fieldset>
					<legend className="mb-2 font-medium text-sm">Direction</legend>
					{integration.directionNote && (
						<p className="mb-3 text-(--foreground-muted) text-sm">
							{integration.directionNote}
						</p>
					)}
					<div
						className={`grid gap-2 sm:gap-3 ${directions.length > 1 ? "grid-cols-3" : "max-w-56 grid-cols-1"}`}
					>
						{directions.map((choice) => {
							const Arrow =
								choice.value === "inbound"
									? ArrowRight
									: choice.value === "outbound"
										? ArrowLeft
										: ArrowLeftRight;
							return (
								<label key={choice.value} className="relative cursor-pointer">
									<input
										type="radio"
										name="direction"
										aria-label={choice.label}
										className="peer sr-only"
										checked={settings.direction === choice.value}
										onChange={() =>
											setSettings({ ...settings, direction: choice.value })
										}
									/>
									<span className="flex h-full flex-col items-center gap-2 rounded-xl border border-(--border) px-2 py-4 text-center transition-colors peer-checked:border-(--accent) peer-checked:bg-(--accent)/10 peer-focus-visible:ring-(--ring) peer-focus-visible:ring-2">
										<span
											aria-hidden="true"
											className="flex items-center gap-2"
										>
											<IntegrationMark id={integration.id} className="size-5" />
											<Arrow className="size-4 text-(--foreground-muted)" />
											<img
												src="/icon.png"
												alt=""
												className="size-5 rounded-md"
											/>
										</span>
										<span className="font-semibold text-sm">
											{choice.title}
										</span>
										<span className="max-w-32 text-(--foreground-muted) text-xs leading-relaxed">
											{choice.description}
										</span>
									</span>
								</label>
							);
						})}
					</div>
				</fieldset>
				<fieldset className="space-y-2">
					<legend className="mb-2 font-medium text-sm">History</legend>
					{TRAKT_SYNC_SCOPES.map((choice) => (
						<label
							key={choice.value}
							className="flex items-center gap-3 text-sm"
						>
							<input
								type="radio"
								name="scope"
								checked={settings.historyScope === choice.value}
								onChange={() =>
									setSettings({ ...settings, historyScope: choice.value })
								}
							/>
							{choice.label}
						</label>
					))}
					<p className="text-(--foreground-muted) text-xs leading-relaxed">
						{TRAKT_SCOPE_COPY}
					</p>
				</fieldset>
				{needsGrant && (
					<WriteGrant integration={integration} onboarding={onboarding} />
				)}
				<div className="flex flex-wrap gap-2">
					<button
						ref={submitButton}
						type="submit"
						className="btn btn-primary"
						disabled={
							needsGrant ||
							(!settings.watches &&
								!settings.ratings &&
								!settings.lists &&
								!settings.watchlist &&
								!settings.favorites &&
								!settings.notes &&
								!settings.library &&
								!settings.reviews)
						}
					>
						{managed ? "Save changes" : "Enable sync"}
					</button>
					{onCancel && (
						<button
							type="button"
							className="btn btn-secondary"
							onClick={onCancel}
						>
							Cancel
						</button>
					)}
				</div>
				{save.isSuccess && (
					<output className="flex items-center gap-2 text-sm">
						<Check className="size-4" />
						Settings saved
					</output>
				)}
			</form>
			<Dialog
				open={reviewing}
				onOpenChange={(open) => {
					if (!save.isPending) setReviewing(open);
				}}
			>
				<DialogContent
					className="max-h-[85dvh] overflow-y-auto"
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						submitButton.current?.focus();
					}}
				>
					<DialogHeader>
						<DialogTitle>
							{managed ? `Update ${name} Sync` : `Enable ${name} Sync`}
						</DialogTitle>
						<DialogDescription>
							Confirm what will move between your accounts.
						</DialogDescription>
					</DialogHeader>
					<dl className="space-y-3 rounded-xl bg-(--background-subtle) p-4 text-sm">
						{[
							[
								"Records",
								records
									.filter(({ value }) => settings[value])
									.map(({ label }) => label)
									.join(", "),
							],
							[
								"Direction",
								directions.find((choice) => choice.value === settings.direction)
									?.label,
							],
							[
								"History",
								TRAKT_SYNC_SCOPES.find(
									(choice) => choice.value === settings.historyScope,
								)?.label,
							],
						].map(([label, value]) => (
							<div key={label}>
								<dt className="text-(--foreground-muted) text-xs">{label}</dt>
								<dd className="mt-1 font-medium">{value}</dd>
							</div>
						))}
					</dl>
					<p className="text-(--foreground-muted) text-sm">
						Edits and deletions propagate for linked records. Disabling a type
						preserves records. Conflicts that need your choice appear in
						Settings.
					</p>
					{requiresConsent &&
						(hadConsent ? (
							<p className="text-(--foreground-muted) text-sm">
								{TRAKT_PUBLICATION_COPY}
							</p>
						) : (
							<label className="flex items-start gap-3 rounded-xl border border-(--border) p-4 text-sm">
								<input
									className="mt-1"
									type="checkbox"
									checked={hasConsent}
									onChange={(event) =>
										setSettings({
											...settings,
											publicationConsent: event.target.checked,
											listPublicationConsent: event.target.checked,
											contentPublicationConsent: event.target.checked,
										})
									}
								/>
								<span>{TRAKT_PUBLICATION_COPY}</span>
							</label>
						))}

					{save.isPending && isIntegrationSyncBusy(save.failureReason) && (
						<output className="block text-(--foreground-muted) text-sm">
							Waiting for the current sync to finish…
						</output>
					)}
					{Boolean(save.error) && (
						<p role="alert" className="text-(--destructive) text-sm">
							{traktError(save.error)}
						</p>
					)}
					<div className="flex flex-wrap justify-end gap-2">
						<button
							type="button"
							className="btn btn-secondary"
							disabled={save.isPending}
							aria-busy={save.isPending}
							onClick={() => setReviewing(false)}
						>
							Back
						</button>
						<button
							type="button"
							className="btn btn-primary"
							disabled={save.isPending || !canSave}
							aria-busy={save.isPending}
							onClick={() => save.mutate({ ...settings })}
						>
							{save.isPending
								? "Saving…"
								: save.isError
									? "Retry save"
									: managed
										? status.status === "paused"
											? "Save and resume sync"
											: "Confirm changes"
										: "Confirm and enable sync"}
						</button>
					</div>
				</DialogContent>
			</Dialog>
		</section>
	);
}

function SyncIssues({
	integration,
	connected,
	view = "attention",
	showIgnored = false,
}: {
	integration: IntegrationDefinition;
	connected: boolean;
	view?: "attention" | "ignored";
	showIgnored?: boolean;
}) {
	const rootKey = integrationKey(integration);
	const [ignoredOpen, setIgnoredOpen] = useState(showIgnored);
	const [page, setPage] = useState(1);
	const result = useQuery({
		queryKey: [...rootKey, "issues", view, page],
		queryFn: ({ signal }) =>
			integration.api.issues({ view, page, pageSize: 1 }, signal),
		placeholderData: keepPreviousData,
		refetchInterval: 10_000,
		// Choices move the other items up a page, so a page seen before may now
		// hold another item. Always load it again instead of showing the old one.
		gcTime: 0,
	});
	// Keep the last item and the navigation when another item fails to load.
	const [last, setLast] = useState({ data: result.data, readAt: 0 });
	if (
		result.data &&
		!result.isPlaceholderData &&
		result.dataUpdatedAt !== last.readAt
	)
		setLast({ data: result.data, readAt: result.dataUpdatedAt });
	const data = result.data ?? last.data;
	const failed = result.isError && !result.data;
	// The server answers with the last page when the requested one is gone.
	const current = failed ? page : (data?.page ?? page);
	const stale = failed || result.isPlaceholderData;
	const position = !data
		? ""
		: failed
			? `Couldn’t load item ${page}`
			: result.isPlaceholderData
				? `Loading item ${page} of ${data.total}…`
				: `Item ${data.page} of ${data.total}`;
	return (
		<Dialog open={ignoredOpen} onOpenChange={setIgnoredOpen}>
			<section className="space-y-4">
				{view === "attention" && (
					<div className="flex flex-wrap items-center justify-between gap-3">
						<h2 className="font-display font-semibold text-2xl">
							Needs attention
						</h2>
						<DialogTrigger asChild>
							<button
								type="button"
								className="btn btn-secondary max-w-full whitespace-normal"
							>
								View ignored
							</button>
						</DialogTrigger>
					</div>
				)}
				<p className="text-(--foreground-muted) text-sm">
					{view === "ignored"
						? "Ignored items aren’t synced. Restore an item to move it back to Needs attention."
						: "Other records keep syncing while you resolve these items. Ignored items are not counted as synced."}
				</p>
				{!data && result.isPending && (
					<output
						aria-label="Loading sync items"
						className={`${card} block space-y-3 motion-safe:animate-pulse`}
					>
						<div className="h-5 w-40 rounded bg-(--background-subtle)" />
						<div className="h-4 w-3/4 rounded bg-(--background-subtle)" />
						<div className="grid grid-cols-2 gap-3">
							<div className="h-16 rounded-lg bg-(--background-subtle)" />
							<div className="h-16 rounded-lg bg-(--background-subtle)" />
						</div>
						<div className="h-10 rounded-lg bg-(--background-subtle)" />
						<div className="h-10 rounded-lg bg-(--background-subtle)" />
					</output>
				)}
				{result.error && (
					<div className="flex flex-wrap items-center gap-3">
						<p role="alert">{traktError(result.error)}</p>
						<button
							type="button"
							className="btn btn-secondary"
							disabled={result.isFetching}
							onClick={() => void result.refetch()}
						>
							Try again
						</button>
					</div>
				)}
				{data && data.total > 0 && (
					<nav
						aria-label="Sync review items"
						className="flex items-center justify-between gap-3"
					>
						<button
							type="button"
							className="btn btn-secondary"
							disabled={
								result.isPlaceholderData ||
								(failed ? page <= 1 : !data.hasPreviousPage)
							}
							onClick={() => setPage(current - 1)}
						>
							Previous
						</button>
						<p className="text-(--foreground-muted) text-sm" aria-live="polite">
							{position}
						</p>
						<button
							type="button"
							className="btn btn-secondary"
							disabled={
								result.isPlaceholderData ||
								(failed ? page >= data.total : !data.hasNextPage)
							}
							onClick={() => setPage(current + 1)}
						>
							Next
						</button>
					</nav>
				)}
				{data?.items.map((item) => (
					<div
						key={item.id}
						// The previous item stays until the next one arrives. Its actions
						// must not be used by mistake meanwhile.
						inert={stale}
						aria-busy={stale}
						className={`rounded-2xl border border-(--border) bg-(--background-elevated) pt-5 transition-opacity ${stale ? "opacity-40" : ""}`}
					>
						<SyncIssue
							integration={integration}
							item={item}
							connected={connected}
							refreshedAt={last.readAt}
						/>
					</div>
				))}
				{data?.total === 0 && (
					<p className={`${card} text-(--foreground-muted)`}>
						{view === "ignored"
							? "No ignored items."
							: "Nothing needs your attention."}
					</p>
				)}

				{view === "attention" && (
					<DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
						<DialogHeader>
							<DialogTitle>Ignored items</DialogTitle>
							<DialogDescription>
								Items you’ve set aside from {integration.name} Sync.
							</DialogDescription>
						</DialogHeader>
						{ignoredOpen && (
							<SyncIssues
								integration={integration}
								connected={connected}
								view="ignored"
							/>
						)}
					</DialogContent>
				)}
			</section>
		</Dialog>
	);
}

function SyncIssue({
	integration,
	item,
	connected,
	refreshedAt,
}: {
	integration: IntegrationDefinition;
	item: IntegrationIssueDto;
	connected: boolean;
	/** When the shown items were read, in epoch milliseconds. */
	refreshedAt: number;
}) {
	const { name } = integration;
	const rootKey = integrationKey(integration);
	const client = useQueryClient();
	const [choice, setChoice] = useState<IntegrationResolveDto | null>(null);
	const [matching, setMatching] = useState(false);
	const [chosenTitle, setChosenTitle] =
		useState<IntegrationMatchCandidateDto | null>(null);
	const mutation = useMutation({
		mutationKey: [...rootKey, "issues", "resolve"],
		mutationFn: async ({ id, body }: IntegrationChoice) => {
			await integration.api.resolve(id, body);
			return nowMs();
		},
		...integrationSyncBusyRetry,
		onSuccess: async (_savedAt, { body }) => {
			posthog.capture("integration_issue_action_completed", {
				provider: integration.id,
				platform: "web",
				action: body.action,
				record_type: item.kind,
				all_ratings: body.allRatings ?? false,
			});
			setChoice(null);
			// A page requested before the save can still arrive with old items, and
			// invalidating does not replace a first request that is under way.
			await client.cancelQueries({ queryKey: [...rootKey, "issues"] });
			void client.invalidateQueries({ queryKey: rootKey });
		},
	});
	const choices = useMutationState({
		filters: { mutationKey: [...rootKey, "issues", "resolve"] },
		select: ({ state }) =>
			state as MutationState<number, Error, IntegrationChoice>,
	});
	// A saved item stays busy until newer items arrive: until then it looks
	// untouched, and the same choice could be sent again.
	const { progress, error } = integrationChoiceState(
		choices,
		item,
		refreshedAt,
	);
	const busy = progress !== null;
	const resolve = (body: IntegrationResolveDto) =>
		mutation.mutate({ id: item.id, body });
	return (
		<article className="px-5 pb-5" aria-busy={busy}>
			<h3 className="font-semibold text-lg">
				{traktRecordTitle(item.opnshelf) ??
					traktRecordTitle(item.remote) ??
					"Removed record"}
			</h3>
			{progress && (
				<output className="mt-2 block font-medium text-sm">{progress}</output>
			)}
			<p className="mt-2 text-(--foreground-muted) text-sm">
				{integrationIssueRecovery(item) === "verify"
					? `Saved in Opnshelf. We couldn’t confirm whether ${name} received it. Check again, or check your ${name} account before choosing a version.`
					: item.issue}
			</p>
			<dl className="my-4 grid grid-cols-2 gap-3">
				{(["opnshelf", "remote"] as const).map((side) => (
					<div key={side} className="rounded-lg bg-(--background-subtle) p-3">
						<dt className="text-(--foreground-muted) text-xs">
							{side === "remote" ? name : "Opnshelf"}
						</dt>
						<dd className="mt-1 break-words text-sm">
							{(item[side]?.displayValue
								? displayValue(item[side].displayValue)
								: undefined) ??
								(side === "remote" &&
								integrationIssueRecovery(item) === "verify"
									? "Not confirmed yet"
									: "Not present")}
						</dd>
					</div>
				))}
			</dl>
			{item.ignored ? (
				<button
					type="button"
					className="btn btn-secondary max-w-full whitespace-normal"
					disabled={busy}
					onClick={() => resolve({ action: "undo" })}
				>
					Restore item
				</button>
			) : (
				<div className="flex flex-wrap gap-2">
					{connected &&
						integrationIssueRecovery(item) !== "retry" &&
						(["remote", "opnshelf"] as const)
							.filter(
								(action) =>
									action === "remote" ||
									integration.directions.some(
										(direction) => direction !== "inbound",
									),
							)
							.map((action) => (
								<button
									key={action}
									type="button"
									className="btn btn-secondary max-w-full whitespace-normal"
									disabled={busy}
									onClick={() =>
										setChoice({
											action,
											opnshelfVersion: item.opnshelfVersion,
											remoteVersion: item.remoteVersion,
											...(integrationIssueRecovery(item) === "verify"
												? { confirmedRemoteMissing: false }
												: {}),
										})
									}
								>
									{integrationIssueRecovery(item) === "verify"
										? action === "opnshelf"
											? `Send after checking ${name}`
											: "Remove from Opnshelf"
										: integrationResolutionLabel(
												action,
												Boolean(item[action]),
												name,
											)}
								</button>
							))}
					{connected && item.missingItems && (
						<button
							type="button"
							className="btn btn-secondary max-w-full whitespace-normal"
							disabled={busy}
							onClick={() =>
								setChoice({
									action: "acceptMissing",
									listVersion: item.listVersion,
									opnshelfVersion: item.opnshelfVersion,
								})
							}
						>
							{acceptMissingItemsLabel(item.missingItems)}
						</button>
					)}
					{connected && (
						<button
							type="button"
							className="btn btn-secondary max-w-full whitespace-normal"
							disabled={busy}
							onClick={() => resolve({ action: "retry" })}
						>
							{integrationIssueRecovery(item) === "verify"
								? "Check again"
								: "Retry"}
						</button>
					)}
					<button
						type="button"
						className="btn btn-secondary max-w-full whitespace-normal"
						disabled={busy}
						onClick={() => resolve({ action: "ignore" })}
					>
						Ignore this item
					</button>
					<button
						type="button"
						className="btn btn-secondary max-w-full whitespace-normal"
						disabled={busy}
						onClick={() => setChoice({ action: "ignore", applyToAll: true })}
					>
						Ignore all items
					</button>
				</div>
			)}
			{connected &&
				!item.ignored &&
				item.candidates.map((candidate, index) => (
					<div key={candidate.key} className="mt-4 space-y-3">
						<div
							id={`sync-candidate-${item.id}-${index}`}
							className="space-y-1"
						>
							<p className="text-(--foreground-muted) text-xs">
								Existing {item.kind === "watch" ? "Watch" : "record"} in{" "}
								{item.opnshelf ? name : "Opnshelf"}
							</p>
							<p className="font-semibold text-sm">
								{traktRecordTitle(candidate)}
							</p>
							<p className="text-(--foreground-muted) text-sm">
								{displayValue(candidate.displayValue)}
							</p>
						</div>
						<button
							type="button"
							className="btn btn-primary w-full"
							aria-describedby={`sync-candidate-${item.id}-${index}`}
							disabled={busy}
							aria-busy={busy}
							onClick={() =>
								setChoice({
									action: "link",
									candidateKey: candidate.key,
									opnshelfVersion: candidate.version ?? item.opnshelfVersion,
								})
							}
						>
							Link this {item.kind === "watch" ? "Watch" : "record"}
						</button>
					</div>
				))}
			{connected && !item.ignored && item.candidates.length > 0 && (
				<button
					type="button"
					className="btn btn-secondary mt-3"
					disabled={busy}
					onClick={() => resolve({ action: "separate" })}
				>
					{item.kind === "watch"
						? "These are different Watches"
						: "These are separate records"}
				</button>
			)}
			{connected &&
				item.kind !== "list" &&
				item.kind !== "watchlist" &&
				item.kind !== "favorites" &&
				item.remote?.mediaId === null &&
				item.remote?.mediaType !== "list" && (
					<button
						type="button"
						className="btn btn-secondary mt-4"
						disabled={busy}
						onClick={() => setMatching(true)}
					>
						Find the matching title
					</button>
				)}
			{matching && item.remote && (
				<MatchPicker
					title={item.remote.title}
					description={`Choose the title this ${name} item is about.`}
					initialSearch={item.remote.title}
					queryKey={[...rootKey, "issues", item.id, "matches"]}
					search={(query, signal) =>
						integration.api.matches(item.id, query, signal)
					}
					onPick={(match) => {
						setMatching(false);
						setChosenTitle(match);
						setChoice({ action: "match", mediaId: match.tmdbId });
					}}
					onClose={() => setMatching(false)}
					errorCopy={traktError}
				/>
			)}
			{choice && (
				<Dialog
					open
					onOpenChange={(open) => {
						if (!open) setChoice(null);
					}}
				>
					<DialogContent className="max-h-[85dvh] overflow-y-auto">
						<DialogHeader>
							<DialogTitle>
								{choice.action === "ignore"
									? "Ignore all sync items?"
									: "Confirm sync choice"}
							</DialogTitle>
							<DialogDescription>
								{choice.action === "ignore"
									? BULK_IGNORE_WARNING
									: choice.applyToAll || choice.allRatings
										? "This choice applies to every eligible conflict of this type."
										: `This choice applies to ${traktRecordTitle(item.opnshelf) ?? traktRecordTitle(item.remote) ?? "this item"}.`}
							</DialogDescription>
						</DialogHeader>
						{choice.action !== "ignore" && (
							<p>
								{choice.action === "link"
									? item.kind === "watch"
										? `Link the existing Opnshelf and ${name} Watches as one viewing. This step keeps both dates. If they differ, you’ll next choose which watch date to keep. Future changes follow your sync settings.`
										: "Link these records?"
									: choice.action === "match"
										? item.kind === "watch"
											? `Use this title for this ${name} media identity and its Watch dates?`
											: `Use this title for this ${name} item?`
										: choice.action === "acceptMissing" && item.missingItems
											? acceptMissingItemsCopy(item.missingItems, name)
											: integrationResolutionLabel(
													choice.action,
													Boolean(item[choice.action as "remote" | "opnshelf"]),
													name,
												)}
							</p>
						)}
						{choice.action === "acceptMissing" &&
							Boolean(item.removals?.length) && (
								<div>
									<p>This removes from the List in Opnshelf:</p>
									<ul className="mt-2 list-disc pl-5">
										{item.removals?.map((title) => (
											<li key={title}>{title}</li>
										))}
									</ul>
								</div>
							)}
						{choice.action === "match" && chosenTitle && (
							<dl className="grid grid-cols-2 gap-3">
								{[
									[name, traktRecordTitle(item.remote)],
									[
										"Chosen title",
										`${chosenTitle.title}${chosenTitle.year ? ` (${chosenTitle.year})` : ""}`,
									],
								].map(([label, title]) => (
									<div
										key={label}
										className="rounded-lg bg-(--background-subtle) p-3"
									>
										<dt className="text-(--foreground-muted) text-xs">
											{label}
										</dt>
										<dd className="mt-1 break-words text-sm">{title}</dd>
									</div>
								))}
							</dl>
						)}
						{choice.confirmedRemoteMissing !== undefined && (
							<div className="space-y-3">
								<p>{integrationUnconfirmedChoiceCopy(name)}</p>
								<label className="flex gap-2 text-sm">
									<input
										type="checkbox"
										checked={choice.confirmedRemoteMissing}
										onChange={(event) =>
											setChoice({
												...choice,
												confirmedRemoteMissing: event.target.checked,
											})
										}
									/>
									{integrationMissingConfirmation(name)}
								</label>
							</div>
						)}
						{canApplyWatchDateChoiceToAll(item, choice.action) && (
							<label className="flex gap-2 text-sm">
								<input
									type="checkbox"
									checked={choice.applyToAll ?? false}
									onChange={(event) =>
										setChoice({ ...choice, applyToAll: event.target.checked })
									}
								/>
								Apply to all Watch date conflicts
							</label>
						)}
						{choice.applyToAll && choice.action !== "ignore" && (
							<p>{BULK_WATCH_DATE_WARNING}</p>
						)}
						{choice.allRatings && <p>{BULK_RATING_WARNING}</p>}
						{item.kind === "rating" &&
							(choice.action === "remote" || choice.action === "opnshelf") && (
								<label className="flex gap-2 text-sm">
									<input
										type="checkbox"
										checked={choice.allRatings ?? false}
										onChange={(e) =>
											setChoice({ ...choice, allRatings: e.target.checked })
										}
									/>
									Apply to all Rating conflicts
								</label>
							)}
						{progress?.startsWith("Waiting") && (
							<output className="block text-(--foreground-muted) text-sm">
								{progress}
							</output>
						)}
						{Boolean(error) && <p role="alert">{traktError(error)}</p>}
						<div className="flex flex-wrap gap-2">
							<button
								type="button"
								className="btn btn-secondary max-w-full whitespace-normal"
								onClick={() => setChoice(null)}
							>
								{/* Closing does not stop a choice that is being saved. */}
								{busy ? "Close" : "Cancel"}
							</button>
							<button
								type="button"
								className="btn btn-primary max-w-full whitespace-normal"
								disabled={busy || choice.confirmedRemoteMissing === false}
								aria-busy={busy}
								onClick={() => resolve(choice)}
							>
								{busy
									? "Saving…"
									: choice.action === "ignore"
										? "Ignore all items"
										: "Confirm choice"}
							</button>
						</div>
					</DialogContent>
				</Dialog>
			)}
			{Boolean(error) && (
				<p className="mt-3" role="alert">
					{traktError(error)}
				</p>
			)}
		</article>
	);
}

function requestWriteGrant(
	integration: IntegrationDefinition,
	action: "connect" | "disconnect",
	onboarding = false,
) {
	return async () => {
		if (!integration.writeGrant) return;
		const result = await authControllerPermissions({
			body: { integration: integration.writeGrant, action },
			throwOnError: true,
		});
		// The account server returns to /onboarding or this Integration's page;
		// either way onboarding picks up again at this Integration.
		if (onboarding)
			sessionStorage.setItem(ONBOARDING_INTEGRATION, integration.id);
		window.location.assign(result.data.authorizationUrl);
	};
}

/** External Integration Access (ADR 0030), asked for before the first write. */
function WriteGrant({
	integration,
	onboarding,
}: {
	integration: IntegrationDefinition;
	onboarding: boolean;
}) {
	const [explaining, setExplaining] = useState(false);
	const grant = useMutation({
		mutationKey: [...integrationKey(integration), "write-access", "connect"],
		mutationFn: requestWriteGrant(integration, "connect", onboarding),
	});
	return (
		<div className="space-y-3 rounded-xl border border-(--border) bg-(--background-subtle) p-4">
			<p className="text-sm">{integrationWriteGrantCopy(integration.name)}</p>
			<button
				type="button"
				className="btn btn-primary"
				disabled={grant.isPending}
				aria-busy={grant.isPending}
				onClick={() => setExplaining(true)}
			>
				{grant.isPending
					? "Opening your account…"
					: `Allow ${integration.name} access`}
			</button>
			{integration.writeGrant && (
				<PermissionRequestDialog
					integration={integration.writeGrant}
					open={explaining}
					pending={grant.isPending}
					onCancel={() => setExplaining(false)}
					onContinue={() => grant.mutate()}
				/>
			)}
			{grant.error && (
				<p role="alert" className="text-(--destructive) text-sm">
					{traktError(grant.error)}
				</p>
			)}
		</div>
	);
}

function WriteAccess({
	integration,
	removable,
}: {
	integration: IntegrationDefinition;
	removable: boolean;
}) {
	const remove = useMutation({
		mutationKey: [...integrationKey(integration), "write-access", "disconnect"],
		mutationFn: requestWriteGrant(integration, "disconnect"),
	});
	return (
		<div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-(--border) border-t pt-4 text-sm">
			<p className="text-(--foreground-muted)">
				{removable
					? `Opnshelf may write your ${integration.name} records.`
					: `Opnshelf may write your ${integration.name} records. To remove this, first choose ${integration.name} → Opnshelf in Sync settings.`}
			</p>
			{removable && (
				<button
					type="button"
					className="btn btn-secondary"
					disabled={remove.isPending}
					onClick={() => remove.mutate()}
				>
					Remove access
				</button>
			)}
			{remove.error && (
				<p role="alert" className="w-full text-(--destructive)">
					{traktError(remove.error)}
				</p>
			)}
		</div>
	);
}
