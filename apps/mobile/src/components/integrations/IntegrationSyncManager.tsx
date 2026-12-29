import {
	authControllerPermissions,
	type IntegrationDefinition,
	integrationActionLabel,
	integrationConnectionCopy,
	integrationConnectionStatus,
	integrationDirections,
	integrationKey,
	integrationRecords,
	integrationStateMessage,
	integrationSyncBusyRetry,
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
	traktSettings,
	withCapabilities,
} from "@opnshelf/api";
import { epochMs, formatInstant } from "@opnshelf/api/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { Link } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import {
	AlertTriangle,
	ArrowLeft,
	ArrowLeftRight,
	ArrowRight,
	X,
} from "lucide-react-native";
import { type ReactNode, useState } from "react";
import {
	Pressable,
	ScrollView,
	Switch,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IntegrationMark } from "@/components/integrations/IntegrationMark";
import { usePermissionRequest } from "@/components/settings/permission-request";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import {
	PageSheetModal,
	usePageSheetInsets,
} from "@/components/ui/page-sheet-modal";
import { useAuth } from "@/lib/auth-context";
import { beginHandoff } from "@/lib/auth-handoff";
import { posthog } from "@/lib/posthog";
import { useThemeColors } from "@/theme/colors";
import { IgnoredSyncItems, IntegrationReview } from "./IntegrationReview";
import { TraktHistoryProgress } from "./TraktHistoryProgress";

function displayValue(value: string) {
	return /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(epochMs(value))
		? formatInstant(value, [], {
				dateStyle: "medium",
				timeStyle: "short",
			})
		: value;
}

const card = "gap-4 rounded-2xl border border-border bg-card p-4";
const copy = "text-sm leading-5 text-muted-foreground";
const statusDot = {
	success: "bg-success",
	warning: "bg-warning",
	muted: "bg-muted-foreground",
};

function Detail({ label, children }: { label: string; children: ReactNode }) {
	return (
		<View className="flex-row gap-3">
			<Text className="w-24 text-muted-foreground text-sm leading-5">
				{label}
			</Text>
			<Text
				selectable
				className="flex-1 font-medium text-foreground text-sm leading-5"
			>
				{children}
			</Text>
		</View>
	);
}

function Action({
	label,
	onPress,
	disabled = false,
	primary = false,
	hint,
}: {
	label: string;
	onPress: () => void;
	disabled?: boolean;
	primary?: boolean;
	hint?: string;
}) {
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityHint={hint}
			accessibilityState={{ disabled }}
			disabled={disabled}
			onPress={onPress}
			className={`min-h-11 justify-center rounded-xl border px-4 py-3 ${primary ? "border-primary bg-primary" : "border-border bg-background-subtle"} ${disabled ? "opacity-50" : ""}`}
		>
			<Text
				className={`text-center font-medium ${primary ? "text-primary-foreground" : "text-foreground"}`}
			>
				{label}
			</Text>
		</Pressable>
	);
}
function Toggle({
	label,
	value,
	onChange,
}: {
	label: string;
	value: boolean;
	onChange: (value: boolean) => void;
}) {
	return (
		<View className="flex-row items-center gap-3">
			<Text className="flex-1 text-foreground text-sm leading-5">{label}</Text>
			<Switch
				accessibilityLabel={label}
				value={value}
				onValueChange={onChange}
			/>
		</View>
	);
}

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
	/** Shows the ignored items; only with `issuesOnly`. */
	showIgnored?: boolean;
}) {
	const { id, name } = definition;
	const rootKey = integrationKey(definition);
	const colors = useThemeColors();
	const insets = useSafeAreaInsets();
	const sheetInsets = usePageSheetInsets();
	const queryClient = useQueryClient();
	const refresh = () => queryClient.invalidateQueries({ queryKey: rootKey });
	const status = useQuery({
		queryKey: [...rootKey, "status"],
		queryFn: ({ signal }) => definition.api.status(signal),
		refetchInterval: 5000,
	});
	// What this Integration supports comes from the server once it has answered.
	const integration = withCapabilities(definition, status.data);
	const connect = useMutation({
		mutationKey: [...rootKey, "connect"],
		mutationFn: integration.api.connect,
		// Connecting again takes the sync lease, like every other control.
		...integrationSyncBusyRetry,
		onSuccess: async (data) => {
			posthog?.capture("integration_connection_requested", {
				provider: id,
				platform: "mobile",
			});
			if (data.url) {
				if (!data.returnUrl)
					throw new Error(
						`${name} did not provide a sign-in return link. Try again.`,
					);
				const result = await WebBrowser.openAuthSessionAsync(
					data.url,
					data.returnUrl,
				);
				if (
					result.type === "success" &&
					new URL(result.url).searchParams.get("connection") === "failed"
				)
					throw new Error(`${name} could not connect. Try connecting again.`);
			}
			await refresh();
		},
	});
	const action = useMutation({
		mutationKey: [...rootKey, "action"],
		mutationFn: (choice: SyncActionDto["action"]) =>
			integration.api.action(choice),
		...integrationSyncBusyRetry,
		onSuccess: (_data, action) => {
			posthog?.capture("integration_action_completed", {
				provider: id,
				platform: "mobile",
				action,
			});
			return refresh();
		},
	});
	const [disconnect, setDisconnect] = useState(false);
	const [editing, setEditing] = useState(false);
	if (!status.data)
		return status.isError ? (
			<View className={embedded ? "gap-4" : card}>
				<Text selectable accessibilityRole="alert" className={copy}>
					{traktError(status.error)}
				</Text>
				<Action label="Retry" onPress={() => void status.refetch()} />
			</View>
		) : (
			<View
				accessibilityLabel={`Loading ${name} Sync`}
				className={`${embedded ? "gap-4" : card} animate-pulse`}
			>
				<View className="h-5 w-36 rounded bg-background-subtle" />
				<View className="h-4 w-24 rounded bg-background-subtle" />
				<View className="h-8 w-64 rounded bg-background-subtle" />
				<View className="h-4 rounded bg-background-subtle" />
				<View className="h-11 rounded bg-background-subtle" />
			</View>
		);
	const data = status.data;
	const words = integrationConnectionCopy(integration, data.username);
	const connected =
		data.status !== "disconnected" && data.status !== "reconnect";
	if (issuesOnly)
		return showIgnored ? (
			<IgnoredSyncItems integration={integration} />
		) : (
			<IntegrationReview integration={integration} status={data} />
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
		<View className="gap-5">
			<View className={embedded ? "gap-4" : card}>
				<View className="flex-row items-center gap-3">
					<IntegrationMark id={id} size={40} />
					<View className="flex-1 gap-1">
						<Text
							selectable
							accessibilityRole="header"
							className="font-semibold text-foreground text-lg"
						>
							{words.heading}
						</Text>
						<View className="flex-row items-center gap-2">
							<View
								className={`size-2 rounded-full ${statusDot[connection.tone]}`}
							/>
							<Text className={`flex-1 ${copy}`}>
								{words.handle ? `${words.handle} · ` : ""}
								{connection.label}
							</Text>
						</View>
					</View>
				</View>
				{(!connected || needsSetup) && integration.summary && (
					<Text className={copy}>{integration.summary}</Text>
				)}
				{connected && integration.writeGrant && data.writeAccess && (
					<WriteAccess
						integration={integration}
						removable={data.direction === "inbound"}
					/>
				)}
				{!data.configured ? (
					<Text className={copy}>
						{name} Sync is not configured on this server yet.
					</Text>
				) : !connected ? (
					<Action
						primary
						label={
							connect.isPending
								? words.starting
								: data.status === "reconnect"
									? `Reconnect ${name}`
									: words.start
						}
						disabled={connect.isPending}
						onPress={() => connect.mutate({ platform: "mobile" })}
					/>
				) : needsSetup && integration.connect === "oauth" ? (
					<Action label={words.stop} onPress={() => setDisconnect(true)} />
				) : null}
				{disconnect && (
					<BottomSheetModal visible onRequestClose={() => setDisconnect(false)}>
						<View className="flex-1 justify-end">
							<Pressable
								accessibilityLabel="Close confirmation"
								className="flex-1"
								onPress={() => setDisconnect(false)}
								disabled={action.isPending}
							/>
							<View
								accessibilityViewIsModal
								className="max-h-[85%] rounded-t-2xl border border-border bg-card"
								style={{ paddingBottom: Math.max(insets.bottom, 16) }}
							>
								<ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
									<Text
										accessibilityRole="header"
										className="font-semibold text-foreground text-xl"
									>
										{words.stopTitle}
									</Text>
									<Text className={copy}>{words.stopBody}</Text>
									<Action label="Cancel" onPress={() => setDisconnect(false)} />
									<Action
										primary
										label={words.stopConfirm}
										disabled={action.isPending}
										onPress={() =>
											action.mutate("disconnect", {
												onSuccess: () => setDisconnect(false),
											})
										}
									/>
								</ScrollView>
							</View>
						</View>
					</BottomSheetModal>
				)}
				{integration.id === "trakt" && (
					<TraktHistoryProgress
						status={data}
						checkedAt={status.dataUpdatedAt}
					/>
				)}
				{stateMessage && !progressCoversState && (
					<Text accessibilityLiveRegion="polite" className={copy}>
						{stateMessage}
					</Text>
				)}
				{((action.isPending && isIntegrationSyncBusy(action.failureReason)) ||
					(connect.isPending &&
						isIntegrationSyncBusy(connect.failureReason))) && (
					<Text accessibilityLiveRegion="polite" className={copy}>
						Waiting for the current sync to finish…
					</Text>
				)}
				{(signInFailed || connect.error || action.error || data.lastError) && (
					<Text
						selectable
						accessibilityRole="alert"
						className="text-destructive text-sm"
					>
						{/* A failed sign-in return is the oldest news on this page. */}
						{connect.error
							? traktError(connect.error)
							: action.error
								? traktError(action.error)
								: signInFailed
									? `${name} could not connect. Try connecting again.`
									: data.lastError}
					</Text>
				)}
			</View>
			{connected && needsSetup && !editing && (
				<SyncSettings
					key={`${data.username}:${data.direction}:${data.watches}:${data.ratings}:${data.lists}:${data.watchlist}:${data.favorites}:${data.notes}:${data.library}:${data.reviews}:${data.contentPublicationConsent}:${data.listPublicationConsent}:${data.historyScope}`}
					integration={integration}
					status={data}
					className={embedded ? "gap-4 border-border border-t pt-4" : card}
					onSaved={() => {
						setEditing(false);
						return refresh();
					}}
					onCancel={editing ? () => setEditing(false) : undefined}
				/>
			)}
			{attention && (
				<View className={card}>
					<View className="flex-row items-center gap-3">
						<AlertTriangle color={colors.warning} size={20} />
						<Text
							accessibilityRole="header"
							className="flex-1 font-semibold text-foreground text-lg"
						>
							Needs attention
						</Text>
					</View>
					<Text className={copy}>
						{`${data.needsAttention.toLocaleString("en")} ${data.needsAttention === 1 ? "item" : "items"} to review${data.ignored > 0 ? ` · ${data.ignored.toLocaleString("en")} ignored` : ""}. Other records keep syncing.`}
					</Text>
					<Link
						href={{
							pathname: "/integrations/[provider]/attention",
							params: { provider: id },
						}}
						asChild
					>
						<Pressable
							accessibilityRole="button"
							className="min-h-11 justify-center rounded-xl border border-primary bg-primary px-4 py-3"
						>
							<Text className="text-center font-medium text-primary-foreground">
								Review items
							</Text>
						</Pressable>
					</Link>
				</View>
			)}
			{data.configured && connected && !needsSetup && (
				<View className={embedded ? "gap-4 border-border border-t pt-4" : card}>
					<Text
						accessibilityRole="header"
						className="font-semibold text-foreground text-lg"
					>
						What syncs
					</Text>
					<View className="gap-3">
						<Detail label="Direction">
							{
								integrationDirections(integration).find(
									(choice) => choice.value === data.direction,
								)?.label
							}
						</Detail>
						<Detail label="Records">
							{integrationRecords(integration)
								.filter(({ value }) => data[value])
								.map(({ label }) => label)
								.join(", ")}
						</Detail>
						<Detail label="Last synced">
							{data.lastSuccessAt
								? displayValue(data.lastSuccessAt)
								: "No successful sync yet"}
						</Detail>
					</View>
					<Text className="text-muted-foreground text-xs leading-4">
						{integration.checkCopy}
					</Text>
					<View className="flex-row flex-wrap gap-2">
						<Action label="Sync settings" onPress={() => setEditing(true)} />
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
								<Action
									key={choice}
									disabled={action.isPending && action.variables === choice}
									label={
										action.isPending && action.variables === choice
											? "Saving…"
											: choice === "sync"
												? integrationActionLabel(data, name)
												: choice === "pause"
													? "Pause"
													: "Resume"
									}
									onPress={() => action.mutate(choice)}
								/>
							))}
					</View>
					<Pressable
						accessibilityRole="button"
						onPress={() => setDisconnect(true)}
						className="min-h-11 justify-center border-border border-t pt-3"
					>
						<Text className="font-medium text-destructive text-sm">
							{words.stop}
						</Text>
					</Pressable>
				</View>
			)}
			{onlyIgnored && (
				<Link
					href={{
						pathname: "/integrations/[provider]/attention",
						params: { provider: id, view: "ignored" },
					}}
					className="px-4 py-3 text-muted-foreground text-sm underline"
				>
					{`View ${data.ignored.toLocaleString("en")} ignored ${data.ignored === 1 ? "item" : "items"}`}
				</Link>
			)}
			{editing && (
				<PageSheetModal
					fitContent
					visible
					onRequestClose={() => setEditing(false)}
				>
					<ScrollView
						contentInsetAdjustmentBehavior="automatic"
						className="bg-background"
						contentContainerClassName="gap-5 px-5"
						contentContainerStyle={{
							paddingTop: sheetInsets.top + 24,
							paddingBottom: sheetInsets.bottom + 32,
						}}
					>
						{editing && (
							<SyncSettings
								integration={integration}
								status={data}
								className="gap-4"
								onSaved={() => {
									setEditing(false);
									return refresh();
								}}
								onCancel={() => setEditing(false)}
							/>
						)}
					</ScrollView>
				</PageSheetModal>
			)}
		</View>
	);
}

export function SyncSettings({
	integration: definition,
	status,
	onSaved,
	className = card,
	showHeading = true,
	onCancel,
}: {
	integration: IntegrationDefinition;
	status: SyncStatusDto;
	onSaved: () => unknown;
	className?: string;
	showHeading?: boolean;
	onCancel?: () => void;
}) {
	const colors = useThemeColors();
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
	const { width, fontScale } = useWindowDimensions();
	const compactDirections = width / fontScale < 480;
	const insets = useSafeAreaInsets();
	const sheetInsets = usePageSheetInsets();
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
			posthog?.capture("integration_settings_saved", {
				provider: integration.id,
				platform: "mobile",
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
	const dismiss = () => {
		if (!save.isPending) setReviewing(false);
	};
	return (
		<View className={className}>
			{showHeading && (
				<Text
					accessibilityRole="header"
					className="font-semibold text-foreground text-lg"
				>
					Sync settings
				</Text>
			)}
			<View className="gap-3">
				<View className="flex-row items-start justify-between gap-4">
					<View className="flex-1 gap-1">
						<Text className="font-medium text-foreground text-sm">Records</Text>
						<Text className={copy}>
							{records
								.filter(({ value }) => settings[value])
								.map(({ label }) => label)
								.join(", ") || "Choose at least one record type"}
						</Text>
					</View>
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: choosingRecords }}
						className="min-h-11 justify-center"
						onPress={() => setChoosingRecords(true)}
					>
						<Text className="font-medium text-accent-text text-sm">
							Choose records
						</Text>
					</Pressable>
				</View>
				{choosingRecords && (
					<PageSheetModal
						fitContent
						visible
						onRequestClose={() => setChoosingRecords(false)}
					>
						<ScrollView
							contentInsetAdjustmentBehavior="automatic"
							className="bg-background"
							contentContainerClassName="gap-4 px-5"
							contentContainerStyle={{
								paddingTop: sheetInsets.top + 24,
								paddingBottom: sheetInsets.bottom + 32,
							}}
						>
							<Text
								accessibilityRole="header"
								className="font-semibold text-foreground text-xl"
							>
								Choose records
							</Text>
							<Text className={copy}>Choose what to sync.</Text>
							{records.map(({ value, label }) => (
								<Toggle
									key={value}
									label={label}
									value={settings[value] ?? false}
									onChange={(selected) =>
										setSettings({ ...settings, [value]: selected })
									}
								/>
							))}
							<Action label="Done" onPress={() => setChoosingRecords(false)} />
						</ScrollView>
					</PageSheetModal>
				)}
			</View>
			<Text className="font-medium text-foreground text-sm">Direction</Text>
			{integration.directionNote && (
				<Text className={copy}>{integration.directionNote}</Text>
			)}
			<View
				accessibilityRole="radiogroup"
				accessibilityLabel="Direction"
				className={
					compactDirections || directions.length === 1
						? "gap-2"
						: "flex-row gap-2"
				}
			>
				{directions.map((choice) => {
					const Arrow =
						choice.value === "inbound"
							? ArrowRight
							: choice.value === "outbound"
								? ArrowLeft
								: ArrowLeftRight;
					return (
						<Pressable
							key={choice.value}
							accessibilityRole="radio"
							accessibilityLabel={choice.label}
							accessibilityState={{
								checked: settings.direction === choice.value,
							}}
							onPress={() =>
								setSettings({ ...settings, direction: choice.value })
							}
							className={`items-center rounded-xl border ${compactDirections ? "min-h-16 flex-row gap-4 p-4" : "flex-1 gap-2 px-2 py-4"} ${settings.direction === choice.value ? "border-primary bg-primary/10" : "border-border"}`}
						>
							<View
								importantForAccessibility="no-hide-descendants"
								className="flex-row items-center gap-2"
							>
								<IntegrationMark id={integration.id} size={20} />
								<Arrow size={16} color={colors.mutedForeground} />
								<Image
									source={require("../../../assets/images/icon.png")}
									style={{ width: 20, height: 20, borderRadius: 5 }}
								/>
							</View>
							<View
								className={
									compactDirections ? "flex-1 gap-1" : "items-center gap-2"
								}
							>
								<Text
									className={`${compactDirections ? "" : "text-center"} font-semibold text-foreground text-sm`}
								>
									{choice.title}
								</Text>
								<Text
									className={`${compactDirections ? "" : "text-center"} text-muted-foreground text-xs leading-4`}
								>
									{choice.description}
								</Text>
							</View>
						</Pressable>
					);
				})}
			</View>
			<Text className="font-medium text-foreground text-sm">History</Text>
			<View
				accessibilityRole="radiogroup"
				accessibilityLabel="History"
				className="gap-2"
			>
				{TRAKT_SYNC_SCOPES.map((choice) => {
					const selected = settings.historyScope === choice.value;
					return (
						<Pressable
							key={choice.value}
							accessibilityRole="radio"
							accessibilityLabel={choice.label}
							accessibilityState={{ checked: selected }}
							onPress={() =>
								setSettings({ ...settings, historyScope: choice.value })
							}
							className={`min-h-11 flex-row items-center gap-3 rounded-xl border px-3 py-3 ${selected ? "border-primary bg-primary/10" : "border-border bg-background-subtle"}`}
						>
							<View
								accessible={false}
								className={`size-5 items-center justify-center rounded-full border-2 ${selected ? "border-primary" : "border-muted-foreground"}`}
							>
								{selected && (
									<View className="size-2.5 rounded-full bg-primary" />
								)}
							</View>
							<Text className="flex-1 text-foreground text-sm">
								{choice.label}
							</Text>
						</Pressable>
					);
				})}
			</View>
			<Text className={copy}>{TRAKT_SCOPE_COPY}</Text>
			{needsGrant && <WriteGrant integration={integration} />}
			<Action
				primary
				label={managed ? "Save changes" : "Enable sync"}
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
				onPress={() => setReviewing(true)}
			/>
			{onCancel && <Action label="Cancel" onPress={onCancel} />}
			{save.isSuccess && (
				<Text accessibilityRole="alert" className={copy}>
					Settings saved
				</Text>
			)}
			<BottomSheetModal visible={reviewing} onRequestClose={dismiss}>
				<View className="flex-1 justify-end">
					<Pressable
						accessibilityLabel="Close confirmation"
						className="flex-1"
						onPress={dismiss}
						disabled={save.isPending}
					/>
					<View
						accessibilityViewIsModal
						className="max-h-[85%] rounded-t-2xl border border-border bg-card"
						style={{ paddingBottom: Math.max(insets.bottom, 16) }}
					>
						<ScrollView
							contentContainerStyle={{ padding: 20, gap: 16 }}
							keyboardShouldPersistTaps="handled"
						>
							<View className="flex-row items-center justify-between gap-3">
								<Text
									accessibilityRole="header"
									className="flex-1 font-display-semibold text-foreground text-xl"
								>
									{managed ? `Update ${name} Sync` : `Enable ${name} Sync`}
								</Text>
								<Pressable
									accessibilityRole="button"
									accessibilityLabel="Close confirmation"
									onPress={dismiss}
									disabled={save.isPending}
									hitSlop={12}
								>
									<X size={22} color={colors.mutedForeground} />
								</Pressable>
							</View>
							<Text className={copy}>
								Confirm what will move between your accounts.
							</Text>
							<View className="gap-3 rounded-xl bg-background-subtle p-4">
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
										directions.find(
											(choice) => choice.value === settings.direction,
										)?.label,
									],
									[
										"History",
										TRAKT_SYNC_SCOPES.find(
											(choice) => choice.value === settings.historyScope,
										)?.label,
									],
								].map(([label, value]) => (
									<View key={label} className="gap-1">
										<Text className="text-muted-foreground text-xs">
											{label}
										</Text>
										<Text
											selectable
											className="font-medium text-foreground text-sm"
										>
											{value}
										</Text>
									</View>
								))}
							</View>
							<Text className={copy}>
								Edits and deletions propagate for linked records. Disabling a
								type preserves records. Conflicts that need your choice appear
								in Settings.
							</Text>
							{requiresConsent &&
								(hadConsent ? (
									<Text className={copy}>{TRAKT_PUBLICATION_COPY}</Text>
								) : (
									<Toggle
										label={TRAKT_PUBLICATION_COPY}
										value={hasConsent}
										onChange={(consent) =>
											setSettings({
												...settings,
												publicationConsent: consent,
												listPublicationConsent: consent,
												contentPublicationConsent: consent,
											})
										}
									/>
								))}

							{save.isPending && isIntegrationSyncBusy(save.failureReason) && (
								<Text
									accessibilityLiveRegion="polite"
									className="text-muted-foreground text-sm"
								>
									Waiting for the current sync to finish…
								</Text>
							)}
							{Boolean(save.error) && (
								<Text
									selectable
									accessibilityRole="alert"
									className="text-destructive text-sm"
								>
									{traktError(save.error)}
								</Text>
							)}
							<Action
								primary
								label={
									save.isPending
										? "Saving…"
										: save.isError
											? "Retry save"
											: managed
												? status.status === "paused"
													? "Save and resume sync"
													: "Confirm changes"
												: "Confirm and enable sync"
								}
								disabled={save.isPending || !canSave}
								onPress={() => save.mutate({ ...settings })}
							/>
							<Action
								label="Back"
								disabled={save.isPending}
								onPress={dismiss}
							/>
						</ScrollView>
					</View>
				</View>
			</BottomSheetModal>
		</View>
	);
}

function useWriteGrant(
	integration: IntegrationDefinition,
	action: "connect" | "disconnect",
) {
	const { runAuthorizationUrl } = useAuth();
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: [...integrationKey(integration), "write-access", action],
		// The status holds writeAccess. Onboarding does not poll it, so without
		// this "Enable sync" stayed disabled after access was granted.
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: integrationKey(integration) }),
		mutationFn: async () => {
			if (!integration.writeGrant) return;
			// Handoff code (ADR 0026): the callback returns a single-use code.
			const codeChallenge = (await beginHandoff()) ?? undefined;
			const result = await authControllerPermissions({
				body: {
					integration: integration.writeGrant,
					action,
					platform: "mobile",
					codeChallenge,
				},
				throwOnError: true,
			});
			await runAuthorizationUrl(result.data.authorizationUrl);
		},
	});
}

/** External Integration Access (ADR 0030), asked for before the first write. */
function WriteGrant({ integration }: { integration: IntegrationDefinition }) {
	const grant = useWriteGrant(integration, "connect");
	const requestPermission = usePermissionRequest();
	const allow = async () => {
		if (!integration.writeGrant) return;
		if (await requestPermission(integration.writeGrant)) grant.mutate();
	};
	return (
		<View className="gap-3 rounded-xl border border-border bg-background-subtle p-4">
			<Text className="text-foreground text-sm leading-5">
				{integrationWriteGrantCopy(integration.name)}
			</Text>
			<Action
				primary
				label={
					grant.isPending
						? "Opening your account…"
						: `Allow ${integration.name} access`
				}
				disabled={grant.isPending}
				onPress={allow}
			/>
			{grant.error && (
				<Text
					selectable
					accessibilityRole="alert"
					className="text-destructive text-sm"
				>
					{traktError(grant.error)}
				</Text>
			)}
		</View>
	);
}

function WriteAccess({
	integration,
	removable,
}: {
	integration: IntegrationDefinition;
	removable: boolean;
}) {
	const remove = useWriteGrant(integration, "disconnect");
	return (
		<View className="gap-3 border-border border-t pt-4">
			<Text className={copy}>
				{removable
					? `Opnshelf may write your ${integration.name} records.`
					: `Opnshelf may write your ${integration.name} records. To remove this, first choose ${integration.name} → Opnshelf in Sync settings.`}
			</Text>
			{removable && (
				<Action
					label="Remove access"
					disabled={remove.isPending}
					onPress={() => remove.mutate()}
				/>
			)}
			{remove.error && (
				<Text
					selectable
					accessibilityRole="alert"
					className="text-destructive text-sm"
				>
					{traktError(remove.error)}
				</Text>
			)}
		</View>
	);
}
