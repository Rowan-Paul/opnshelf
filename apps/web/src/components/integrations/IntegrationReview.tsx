import {
	type IntegrationBulkReview,
	type IntegrationDefinition,
	type IntegrationIssueDto,
	type IntegrationReviewCard,
	type IntegrationReviewChoice,
	type IntegrationReviewGroup,
	type IntegrationReviewValue,
	integrationBulkGroup,
	integrationBulkReview,
	integrationCaughtUpCopy,
	integrationIgnoreAll,
	integrationIgnoreOne,
	integrationItemTitle,
	integrationKey,
	integrationKindLabel,
	integrationMatchChoice,
	integrationMatchLabel,
	integrationReviewCard,
	integrationReviewFilters,
	integrationReviewNotice,
	integrationReviewSummary,
	type SyncStatusDto,
	traktError,
} from "@opnshelf/api";
import {
	type IntegrationReviewSaved,
	useIgnoredIntegrationItems,
	useIntegrationGroupItems,
	useIntegrationReview,
} from "@opnshelf/api/integration-review-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Ellipsis } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { IntegrationMark } from "#/components/integrations/IntegrationMark";
import { MatchPicker } from "#/components/MatchPicker";
import StarRating from "#/components/StarRating";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { posthog } from "#/integrations/posthog/provider";

const card =
	"rounded-2xl border border-(--border) bg-(--background-elevated) p-5 sm:p-6";
const muted = "text-(--foreground-muted) text-sm";
const button = "btn min-h-10 max-w-full whitespace-normal";
const heading =
	"rounded font-semibold text-lg outline-offset-4 focus:outline-none focus-visible:outline-2 focus-visible:outline-(--ring)";
const TONES = {
	primary: "btn-primary",
	secondary: "btn-secondary",
	destructive: "btn-secondary text-destructive",
};
const SOLID_DESTRUCTIVE =
	"bg-destructive-solid text-white hover:bg-destructive-solid-hover";

function capture(
	integration: IntegrationDefinition,
	{ kind, body }: IntegrationReviewSaved,
) {
	posthog.capture("integration_issue_action_completed", {
		provider: integration.id,
		platform: "web",
		action: body.action,
		record_type: kind,
		all_ratings: body.allRatings ?? false,
	});
}

export function IntegrationReview({
	integration,
	status,
}: {
	integration: IntegrationDefinition;
	status: SyncStatusDto;
}) {
	const { id, name } = integration;
	const title = useRef<HTMLHeadingElement>(null);
	const [confirming, setConfirming] = useState<{
		id: string;
		choice: IntegrationReviewChoice;
	} | null>(null);
	const [bulkOpen, setBulkOpen] = useState(false);
	const saved = useRef(false);
	// After a save focus goes to the next item, not back to the used button.
	const onCloseAutoFocus = (event: Event) => {
		if (saved.current) event.preventDefault();
		saved.current = false;
	};
	const review = useIntegrationReview(integration, {
		onSaved: (choice) => {
			capture(integration, choice);
			saved.current = true;
			setConfirming(null);
			setBulkOpen(false);
		},
		onArrive: () => title.current?.focus(),
	});
	const { item, everything, progress, error, stale } = review;
	const busy = progress !== null;
	const notice = integrationReviewNotice(status, name);
	const connected = !notice?.reconnect;
	const filters = integrationReviewFilters(review.groups, review.group);
	const bulkGroup = integrationBulkGroup(review.groups, review.group);
	const bulk = connected
		? integrationBulkReview(bulkGroup, review.total, integration)
		: null;
	const choose = (choice: IntegrationReviewChoice) => {
		saved.current = false;
		if (item && choice.confirm) setConfirming({ id: item.id, choice });
		else review.choose(choice);
	};
	const caughtUp = integrationCaughtUpCopy(name);
	return (
		<section className="space-y-4">
			<header>
				<div className="flex items-center justify-between gap-3">
					<h1 className="font-display font-semibold text-2xl sm:text-3xl">
						Needs attention
					</h1>
					<div className="flex shrink-0 items-center gap-1">
						{status.ignored > 0 && (
							<Link
								to="/integrations/$provider/attention"
								params={{ provider: id }}
								search={{ view: "ignored" }}
								className="btn btn-ghost min-h-10"
							>
								Ignored ({status.ignored.toLocaleString("en")})
							</Link>
						)}
						{everything > 1 && item && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<button
										type="button"
										className="btn btn-ghost min-h-10"
										aria-label="More options"
										disabled={busy || stale}
									>
										<Ellipsis aria-hidden className="size-5" />
									</button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem
										onSelect={() => choose(integrationIgnoreAll(everything))}
									>
										{integrationIgnoreAll(everything).label}
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
				</div>
				{everything > 0 && (
					<p className={`mt-1 ${muted}`}>
						{integrationReviewSummary(everything, review.done)}
					</p>
				)}
			</header>
			{notice && everything > 0 && (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-(--background-subtle) px-4 py-3 text-sm">
					<p className="min-w-0 flex-1 basis-60">{notice.text}</p>
					{notice.reconnect && (
						<Link
							to="/integrations/$provider"
							params={{ provider: id }}
							className="btn btn-secondary"
						>
							Reconnect {name}
						</Link>
					)}
				</div>
			)}
			{filters.length > 0 && everything > 0 && (
				<fieldset className="flex flex-wrap gap-2">
					<legend className="sr-only">Filter items</legend>
					{filters.map(({ group, label, count }) => (
						<button
							key={label}
							type="button"
							aria-pressed={review.group === group}
							className="min-h-9 cursor-pointer rounded-full border border-(--border) bg-(--background-elevated) px-3.5 text-sm hover:bg-(--background-subtle) focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:outline-offset-2 aria-pressed:border-(--foreground) aria-pressed:bg-(--foreground) aria-pressed:text-(--background)"
							onClick={() => review.filter(group)}
						>
							{label}{" "}
							<span className="tabular-nums opacity-75">
								{count.toLocaleString("en")}
							</span>
						</button>
					))}
				</fieldset>
			)}
			{bulk && (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-(--background-subtle) px-4 py-3 text-sm">
					<p>{bulk.prompt}</p>
					<button
						type="button"
						className="btn btn-secondary"
						disabled={busy || stale}
						onClick={() => {
							saved.current = false;
							setBulkOpen(true);
						}}
					>
						{bulk.open}
					</button>
				</div>
			)}
			<output className="block">
				{review.feedback && (
					<span className="flex min-h-11 items-center justify-between gap-3 rounded-xl bg-(--success)/12 px-4 py-2 text-sm">
						<span className="min-w-0 break-words">{review.feedback.text}</span>
						{review.feedback.undo && (
							<button
								type="button"
								className="btn btn-ghost underline underline-offset-4"
								onClick={review.undo}
							>
								Undo
							</button>
						)}
					</span>
				)}
			</output>
			{review.loading && <ReviewSkeleton />}
			{review.loadError && (
				<div className="flex flex-wrap items-center gap-3">
					<p role="alert">{traktError(review.loadError)}</p>
					<button
						type="button"
						className="btn btn-secondary"
						disabled={review.refreshing}
						onClick={review.retryLoad}
					>
						Load again
					</button>
				</div>
			)}
			{item && (
				<div
					key={item.id}
					// The previous item stays until the next one arrives. Its actions
					// must not be used by mistake meanwhile.
					inert={stale}
					aria-busy={stale}
					className={`transition-opacity ${stale ? "opacity-40" : ""}`}
				>
					<ReviewCard
						integration={integration}
						item={item}
						connected={connected}
						progress={progress}
						error={confirming || bulkOpen ? null : error}
						titleRef={title}
						onChoose={choose}
					/>
				</div>
			)}
			{item && (review.total > 1 || stale) && (
				<nav
					aria-label="Items that need attention"
					className="flex items-center justify-between gap-3"
				>
					<button
						type="button"
						className="btn btn-ghost min-h-10"
						disabled={review.previous.disabled}
						onClick={review.previous.go}
					>
						Previous
					</button>
					<p className={`${muted} tabular-nums`} aria-live="polite">
						{review.position}
					</p>
					<button
						type="button"
						className="btn btn-ghost min-h-10"
						disabled={review.next.disabled}
						onClick={review.next.go}
					>
						Skip for now
					</button>
				</nav>
			)}
			{!review.loading && !item && !review.loadError && (
				<div className={`${card} py-10 text-center`}>
					<span className="mx-auto mb-3 grid size-11 place-items-center rounded-full bg-(--success)/15 text-(--success)">
						<Check aria-hidden className="size-6" />
					</span>
					<h2 ref={title} tabIndex={-1} className={heading}>
						{caughtUp.title}
					</h2>
					<p className={`mx-auto mt-2 max-w-md ${muted}`}>
						{review.done ? caughtUp.body : "Nothing needs your attention."}
					</p>
					<div className="mt-5 flex flex-wrap justify-center gap-2">
						<Link
							to="/integrations/$provider"
							params={{ provider: id }}
							className="btn btn-primary"
						>
							Back to {name} Sync
						</Link>
						{status.ignored > 0 && (
							<Link
								to="/integrations/$provider/attention"
								params={{ provider: id }}
								search={{ view: "ignored" }}
								className="btn btn-secondary"
							>
								View ignored ({status.ignored.toLocaleString("en")})
							</Link>
						)}
					</div>
				</div>
			)}
			{confirming && confirming.id === item?.id && (
				<ConfirmDialog
					choice={confirming.choice}
					progress={progress}
					error={error}
					onConfirm={() => review.choose(confirming.choice)}
					onClose={() => setConfirming(null)}
					onCloseAutoFocus={onCloseAutoFocus}
				/>
			)}
			{bulk && bulkOpen && (
				<BulkDialog
					integration={integration}
					group={bulkGroup}
					bulk={bulk}
					total={review.total}
					progress={progress}
					error={error}
					onChoose={review.choose}
					onClose={() => setBulkOpen(false)}
					onCloseAutoFocus={onCloseAutoFocus}
				/>
			)}
		</section>
	);
}

function ReviewSkeleton() {
	const block = "rounded-lg bg-(--background-subtle)";
	return (
		<output
			aria-label="Loading sync items"
			className={`${card} block space-y-4 motion-safe:animate-pulse`}
		>
			<span className="flex gap-4">
				<span className={`h-20 w-13 ${block}`} />
				<span className="flex-1 space-y-2">
					<span className={`block h-4 w-16 ${block}`} />
					<span className={`block h-5 w-48 max-w-full ${block}`} />
				</span>
			</span>
			<span className={`block h-5 w-64 max-w-full ${block}`} />
			<span className="grid gap-3 sm:grid-cols-2">
				<span className={`h-32 ${block}`} />
				<span className={`h-32 ${block}`} />
			</span>
		</output>
	);
}

function Poster({ path, small = false }: { path?: string; small?: boolean }) {
	const size = small ? "h-14 w-9" : "h-20 w-13";
	return path ? (
		<img
			src={`https://image.tmdb.org/t/p/w154${path}`}
			alt=""
			loading="lazy"
			className={`${size} shrink-0 rounded-md object-cover`}
		/>
	) : (
		<span
			aria-hidden
			className={`${size} shrink-0 rounded-md bg-(--background-subtle)`}
		/>
	);
}

function ReviewCard({
	integration,
	item,
	connected,
	progress,
	error,
	titleRef,
	onChoose,
}: {
	integration: IntegrationDefinition;
	item: IntegrationIssueDto;
	connected: boolean;
	progress: string | null;
	error: unknown;
	titleRef: React.RefObject<HTMLHeadingElement | null>;
	onChoose: (choice: IntegrationReviewChoice) => void;
}) {
	const { name } = integration;
	const review = integrationReviewCard(item, integration);
	const busy = progress !== null;
	const act = (
		choice: IntegrationReviewChoice,
		className = "",
		service?: string,
	) => (
		<button
			key={choice.label}
			type="button"
			className={`${button} ${TONES[choice.tone]} ${className}`}
			disabled={busy}
			aria-busy={busy}
			aria-label={service ? `${choice.label} from ${service}` : undefined}
			onClick={() => onChoose(choice)}
		>
			{choice.label}
		</button>
	);
	return (
		<article className={card} aria-busy={busy}>
			<div className="flex gap-4">
				{review.showPoster && <Poster path={review.posterPath} />}
				<div className="min-w-0">
					<p className={muted}>{review.kind}</p>
					<h2 ref={titleRef} tabIndex={-1} className={`${heading} break-words`}>
						{review.title}
					</h2>
				</div>
			</div>
			<h3 className="mt-5 font-semibold">{review.question}</h3>
			<p className={`mt-0.5 ${muted}`}>{review.detail}</p>
			{review.sides.length > 0 && (
				<dl className="mt-4 grid gap-3 sm:grid-cols-2">
					{review.sides.map(({ side, service, value, choice }) => (
						<div
							key={side}
							className="flex min-w-0 flex-col gap-2.5 rounded-xl bg-(--background-subtle) p-3.5"
						>
							<dt className="flex items-center gap-2 text-(--foreground-muted) text-sm">
								{side === "remote" ? (
									<IntegrationMark id={integration.id} className="size-4" />
								) : (
									<img src="/logo192.png" alt="" className="size-4 rounded" />
								)}
								{service}
							</dt>
							<dd className="flex min-w-0 flex-1 flex-col gap-3">
								<Value value={value} />
								{connected &&
									choice &&
									act(
										choice,
										"mt-auto w-full",
										item.kind === "watch" ? service : undefined,
									)}
							</dd>
						</div>
					))}
				</dl>
			)}
			{review.shared.length > 0 && (
				<details className="mt-3 text-sm">
					<summary className="cursor-pointer py-1 text-(--foreground-muted)">
						{review.shared.length === 1
							? "1 title is in both"
							: `${review.shared.length.toLocaleString("en")} titles are in both`}
					</summary>
					<ul className="mt-1 max-h-72 space-y-1 overflow-y-auto pl-4 text-(--foreground-muted)">
						{review.shared.map((title, index) => (
							// Two titles can share a name.
							// biome-ignore lint/suspicious/noArrayIndexKey: the list is only read
							<li key={index}>{title}</li>
						))}
					</ul>
				</details>
			)}
			{connected && review.match && (
				<Matches
					integration={integration}
					item={item}
					match={review.match}
					busy={busy}
					onChoose={onChoose}
				/>
			)}
			{connected && review.choices.length > 0 && (
				<div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
					{review.choices.map((choice) => act(choice))}
				</div>
			)}
			{progress && (
				<output className="mt-4 block font-medium text-sm">{progress}</output>
			)}
			{Boolean(error) && (
				<p className="mt-4 text-destructive text-sm" role="alert">
					{traktError(error)}
				</p>
			)}
			<div className="mt-5 flex flex-wrap gap-x-5 gap-y-1 border-(--border) border-t pt-3">
				{[
					...(connected && review.retry ? [review.retry] : []),
					integrationIgnoreOne(review.title),
				].map((choice) => (
					<button
						key={choice.label}
						type="button"
						className={`cursor-pointer rounded py-1 underline underline-offset-4 hover:text-(--foreground) focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-60 ${muted}`}
						title={
							choice.body.action === "retry"
								? `Reads this item from ${name} again on the next sync`
								: undefined
						}
						disabled={busy}
						onClick={() => onChoose(choice)}
					>
						{choice.label}
					</button>
				))}
			</div>
		</article>
	);
}

function Differs({ when, children }: { when: boolean; children: ReactNode }) {
	return when ? (
		<mark className="rounded bg-(--accent-subtle) px-1 text-(--accent-text) ring-(--accent)/45 ring-1 ring-inset">
			{children}
		</mark>
	) : (
		children
	);
}

function Value({ value }: { value: IntegrationReviewValue }) {
	if (value.type === "date")
		return (
			<p className="font-medium text-lg leading-snug">
				<Differs when={value.dateDiffers}>{value.date}</Differs>
				<span className="mt-0.5 block font-normal text-(--foreground-muted) text-sm">
					<Differs when={value.timeDiffers}>{value.time}</Differs>
				</span>
			</p>
		);
	if (value.type === "rating")
		return (
			<div className="space-y-1">
				<div aria-hidden>
					<StarRating value={value.value} readOnly showValue={false} />
				</div>
				<p className={muted}>{value.label}</p>
			</div>
		);
	if (value.type === "titles")
		return (
			<div className="min-w-0 space-y-1.5 text-sm">
				{value.name && (
					<p className="break-words font-medium">
						<Differs when>{value.name}</Differs>
					</p>
				)}
				{value.sections.map(({ heading, titles }, index) => (
					<div key={heading} className={`space-y-1.5 ${index ? "pt-1.5" : ""}`}>
						<p className="text-(--foreground-muted)">{heading}</p>
						<Titles titles={titles} />
					</div>
				))}
			</div>
		);
	return (
		<p
			className={`line-clamp-6 whitespace-pre-line break-words ${value.muted ? "text-(--foreground-muted)" : ""}`}
		>
			{value.text}
		</p>
	);
}

const SHOWN_TITLES = 6;

function Titles({ titles }: { titles: string[] }) {
	const [open, setOpen] = useState(false);
	const shown = open ? titles : titles.slice(0, SHOWN_TITLES);
	return (
		<>
			<ul className="space-y-1">
				{shown.map((title, index) => (
					// Two titles can share a name.
					// biome-ignore lint/suspicious/noArrayIndexKey: the list is only read
					<li key={index} className="break-words">
						{title}
					</li>
				))}
			</ul>
			{titles.length > shown.length && (
				<button
					type="button"
					className="cursor-pointer rounded underline underline-offset-4 focus-visible:outline-(--ring) focus-visible:outline-2"
					onClick={() => setOpen(true)}
				>
					Show all {titles.length.toLocaleString("en")}
				</button>
			)}
		</>
	);
}

function Matches({
	integration,
	item,
	match,
	busy,
	onChoose,
}: {
	integration: IntegrationDefinition;
	item: IntegrationIssueDto;
	match: NonNullable<IntegrationReviewCard["match"]>;
	busy: boolean;
	onChoose: (choice: IntegrationReviewChoice) => void;
}) {
	const { name, api } = integration;
	const [searching, setSearching] = useState(false);
	const queryKey = [
		...integrationKey(integration),
		"issues",
		item.id,
		"matches",
	];
	const search = (query: string, signal: AbortSignal) =>
		api.matches(item.id, query, signal);
	const suggestions = useQuery({
		queryKey: [...queryKey, match.search],
		queryFn: ({ signal }) => search(match.search, signal),
		enabled: match.prominent,
	});
	return (
		<div className="mt-4 space-y-2">
			{match.prominent && suggestions.isPending && (
				<div className="h-18 rounded-xl bg-(--background-subtle) motion-safe:animate-pulse" />
			)}
			{suggestions.data?.slice(0, 3).map((candidate) => (
				<button
					key={`${candidate.mediaType}:${candidate.tmdbId}`}
					type="button"
					className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-(--border) bg-(--background-elevated) p-2.5 text-left hover:bg-(--background-subtle) focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
					disabled={busy}
					onClick={() =>
						onChoose(integrationMatchChoice(candidate, item.kind, name))
					}
				>
					<Poster path={candidate.posterPath ?? undefined} small />
					<span className="min-w-0">
						<span className="block font-medium">
							{integrationMatchLabel(candidate)}
						</span>
						{candidate.overview && (
							<span className={`line-clamp-2 ${muted}`}>
								{candidate.overview}
							</span>
						)}
					</span>
				</button>
			))}
			<button
				type="button"
				className={`${button} btn-secondary`}
				disabled={busy}
				onClick={() => setSearching(true)}
			>
				{suggestions.data?.length
					? "Search for another title"
					: "Find the matching title"}
			</button>
			{searching && (
				<MatchPicker
					title="Which title is this?"
					description={`Choose the title this ${name} item is about.`}
					initialSearch={match.search}
					queryKey={queryKey}
					search={search}
					onPick={(picked) => {
						setSearching(false);
						onChoose(integrationMatchChoice(picked, item.kind, name));
					}}
					onClose={() => setSearching(false)}
					errorCopy={traktError}
				/>
			)}
		</div>
	);
}

function DialogStatus({
	progress,
	error,
}: {
	progress: string | null;
	error: unknown;
}) {
	return (
		<>
			{progress?.startsWith("Waiting") && (
				<output className={`block ${muted}`}>{progress}</output>
			)}
			{Boolean(error) && (
				<p role="alert" className="text-destructive text-sm">
					{traktError(error)}
				</p>
			)}
		</>
	);
}

function ConfirmDialog({
	choice,
	progress,
	error,
	onConfirm,
	onClose,
	onCloseAutoFocus,
}: {
	choice: IntegrationReviewChoice;
	progress: string | null;
	error: unknown;
	onConfirm: () => void;
	onClose: () => void;
	onCloseAutoFocus: (event: Event) => void;
}) {
	const checkId = useId();
	const [checked, setChecked] = useState(false);
	const { confirm } = choice;
	if (!confirm) return null;
	const busy = progress !== null;
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				className="max-h-[85dvh] overflow-y-auto"
				onCloseAutoFocus={onCloseAutoFocus}
			>
				<DialogHeader>
					<DialogTitle className="leading-snug">{confirm.title}</DialogTitle>
					<DialogDescription className={confirm.body ? "" : "sr-only"}>
						{confirm.body || "Check the change before you confirm it."}
					</DialogDescription>
				</DialogHeader>
				{confirm.change && (
					<div className="rounded-xl bg-(--background-subtle) p-3.5 text-sm">
						<p className="text-(--foreground-muted)">{confirm.change.label}</p>
						<p className="mt-1 break-words">
							<span className="sr-only">From </span>
							<s className="text-(--foreground-muted)">{confirm.change.from}</s>
							<span aria-hidden> → </span>
							<span className="sr-only"> to </span>
							<span className="font-semibold">{confirm.change.to}</span>
						</p>
					</div>
				)}
				{confirm.lists.length > 0 && (
					<div className="max-h-72 space-y-3 overflow-y-auto rounded-xl bg-(--background-subtle) p-3.5 text-sm">
						{confirm.lists.map(({ heading, titles }) => (
							<div key={heading}>
								<p className="font-semibold">{heading}</p>
								<ul className="mt-1 list-disc space-y-0.5 pl-5">
									{titles.map((title, index) => (
										// Two titles can share a name.
										// biome-ignore lint/suspicious/noArrayIndexKey: the list is only read
										<li key={index}>{title}</li>
									))}
								</ul>
							</div>
						))}
					</div>
				)}
				{confirm.check && (
					<label htmlFor={checkId} className="flex gap-2.5 text-sm">
						<input
							id={checkId}
							type="checkbox"
							className="mt-0.5 size-4 shrink-0 accent-(--accent)"
							checked={checked}
							onChange={(event) => setChecked(event.target.checked)}
						/>
						{confirm.check}
					</label>
				)}
				<DialogStatus progress={progress} error={error} />
				<div className="flex flex-wrap justify-end gap-2">
					<button
						type="button"
						className={`${button} btn-secondary`}
						onClick={onClose}
					>
						{/* Closing does not stop a choice that is being saved. */}
						{busy ? "Close" : "Cancel"}
					</button>
					<button
						type="button"
						className={`${button} ${confirm.destructive ? SOLID_DESTRUCTIVE : "btn-primary"}`}
						disabled={busy || (Boolean(confirm.check) && !checked)}
						aria-busy={busy}
						onClick={onConfirm}
					>
						{busy ? "Saving…" : confirm.label}
					</button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function BulkDialog({
	integration,
	group,
	bulk,
	total,
	progress,
	error,
	onChoose,
	onClose,
	onCloseAutoFocus,
}: {
	integration: IntegrationDefinition;
	group: IntegrationReviewGroup | undefined;
	bulk: IntegrationBulkReview;
	total: number;
	progress: string | null;
	error: unknown;
	onChoose: (choice: IntegrationReviewChoice) => void;
	onClose: () => void;
	onCloseAutoFocus: (event: Event) => void;
}) {
	const items = useIntegrationGroupItems(integration, group, true);
	const listed = items.data?.items ?? [];
	const busy = progress !== null;
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				className="max-h-[85dvh] overflow-y-auto"
				onCloseAutoFocus={onCloseAutoFocus}
			>
				<DialogHeader>
					<DialogTitle>{bulk.title}</DialogTitle>
					<DialogDescription>{bulk.body}</DialogDescription>
				</DialogHeader>
				<ul
					aria-busy={items.isPending}
					className="max-h-60 min-h-20 space-y-1 overflow-y-auto rounded-xl bg-(--background-subtle) p-3.5 text-sm"
				>
					{listed.map((item) => (
						<li key={item.id} className="break-words">
							{integrationItemTitle(item)}
						</li>
					))}
					{listed.length > 0 && total > listed.length && (
						<li className="text-(--foreground-muted)">
							and {(total - listed.length).toLocaleString("en")} more
						</li>
					)}
				</ul>
				<DialogStatus progress={progress} error={error ?? items.error} />
				<div className="flex flex-col gap-2">
					{bulk.choices.map((choice) => (
						<button
							key={choice.label}
							type="button"
							className={`${button} btn-secondary`}
							disabled={busy || !items.data}
							aria-busy={busy}
							onClick={() =>
								onChoose({
									...choice,
									body: { ...choice.body, selection: items.data?.selection },
								})
							}
						>
							{choice.label}
						</button>
					))}
					<button
						type="button"
						className={`${button} btn-ghost`}
						onClick={onClose}
					>
						{busy ? "Close" : "Cancel"}
					</button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function IgnoredSkeleton() {
	const block = "block rounded-lg bg-(--background-subtle)";
	return (
		<output
			aria-label="Loading ignored items"
			className="block divide-y divide-(--border) rounded-2xl border border-(--border) bg-(--background-elevated) motion-safe:animate-pulse"
		>
			{[0, 1, 2].map((row) => (
				<span key={row} className="flex items-center gap-3 px-4 py-3">
					<span className="flex-1 space-y-2">
						<span className={`h-5 w-48 max-w-full ${block}`} />
						<span className={`h-4 w-16 ${block}`} />
					</span>
					<span className={`h-10 w-20 ${block}`} />
				</span>
			))}
		</output>
	);
}

export function IgnoredSyncItems({
	integration,
}: {
	integration: IntegrationDefinition;
}) {
	const ignored = useIgnoredIntegrationItems(integration, (choice) =>
		capture(integration, choice),
	);
	const busy = ignored.items.some((row) => row.busy);
	return (
		<section className="space-y-4">
			<header>
				<div className="flex items-center justify-between gap-3">
					<h1 className="font-display font-semibold text-2xl sm:text-3xl">
						Ignored items
					</h1>
					{ignored.total > 1 && (
						<button
							type="button"
							className="btn btn-secondary min-h-10 shrink-0"
							disabled={busy || ignored.moving}
							onClick={ignored.restoreAll}
						>
							Restore all {ignored.total.toLocaleString("en")}
						</button>
					)}
				</div>
				<p className={`mt-1 ${muted}`}>
					These don’t sync. Restore an item to decide on it again.
				</p>
			</header>
			<output className="block">
				{ignored.restored && (
					<span className="block rounded-xl bg-(--success)/12 px-4 py-3 text-sm">
						{ignored.restored}
					</span>
				)}
			</output>
			{ignored.loading && <IgnoredSkeleton />}
			{ignored.loadError && (
				<div className="flex flex-wrap items-center gap-3">
					<p role="alert">{traktError(ignored.loadError)}</p>
					<button
						type="button"
						className="btn btn-secondary"
						onClick={ignored.retryLoad}
					>
						Load again
					</button>
				</div>
			)}
			{ignored.items.length > 0 && (
				<ul
					aria-busy={ignored.moving}
					className="divide-y divide-(--border) rounded-2xl border border-(--border) bg-(--background-elevated)"
				>
					{ignored.items.map(({ item, busy, error, restore }) => {
						const title = integrationItemTitle(item);
						return (
							<li key={item.id} className="flex items-center gap-3 px-4 py-3">
								<div className="min-w-0 flex-1">
									<p className="break-words">{title}</p>
									<p className={muted}>{integrationKindLabel(item.kind)}</p>
									{Boolean(error) && (
										<p role="alert" className="text-destructive text-sm">
											{traktError(error)}
										</p>
									)}
								</div>
								<button
									type="button"
									className="btn btn-secondary min-h-10"
									aria-label={`Restore ${title}`}
									disabled={busy || ignored.moving}
									aria-busy={busy}
									onClick={() => restore(title)}
								>
									{busy ? "Restoring…" : "Restore"}
								</button>
							</li>
						);
					})}
				</ul>
			)}
			{!ignored.loading && !ignored.loadError && ignored.total === 0 && (
				<p className={`${card} text-(--foreground-muted)`}>No ignored items.</p>
			)}
			{ignored.pages > 1 && (
				<nav
					aria-label="Ignored items pages"
					className="flex items-center justify-between gap-3"
				>
					<button
						type="button"
						className="btn btn-ghost min-h-10"
						disabled={ignored.moving || ignored.page <= 1}
						onClick={() => ignored.goTo(ignored.page - 1)}
					>
						Previous
					</button>
					<p className={`${muted} tabular-nums`}>
						Page {ignored.page} of {ignored.pages}
					</p>
					<button
						type="button"
						className="btn btn-ghost min-h-10"
						disabled={ignored.moving || ignored.page >= ignored.pages}
						onClick={() => ignored.goTo(ignored.page + 1)}
					>
						Next
					</button>
				</nav>
			)}
		</section>
	);
}
