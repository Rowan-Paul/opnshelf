import {
	getErrorMessage,
	LETTERBOXD_DEFAULT_OPTIONS,
	LETTERBOXD_EXPORT_STEPS,
	LETTERBOXD_PUBLICATION_COPY,
	LETTERBOXD_RECORDS,
	LETTERBOXD_TRANSFER_KEY,
	type LetterboxdTransferDto,
	type LetterboxdTransferIssueDto,
	type LetterboxdTransferOptionsDto,
	letterboxdCanRetry,
	letterboxdPendingCount,
	letterboxdRecordLine,
	letterboxdRecordTotal,
	letterboxdStars,
	letterboxdTransferControllerChooseRating,
	letterboxdTransferControllerConfirm,
	letterboxdTransferControllerDiscard,
	letterboxdTransferControllerIssues,
	letterboxdTransferControllerMatches,
	letterboxdTransferControllerResolve,
	letterboxdTransferControllerRetry,
	letterboxdTransferControllerStatus,
	letterboxdTransferControllerUpload,
	letterboxdTransferProgress,
	letterboxdWaitingCopy,
} from "@opnshelf/api";
import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Switch } from "#/components/ui/switch";

const card =
	"rounded-2xl border border-(--border) bg-(--background-elevated) p-5 sm:p-7";
const errorCopy = (error: unknown) =>
	getErrorMessage(error, "Could not complete this action. Try again.");

export function LetterboxdTransfer() {
	const queryClient = useQueryClient();
	const [options, setOptions] = useState<LetterboxdTransferOptionsDto>(
		LETTERBOXD_DEFAULT_OPTIONS,
	);
	const status = useQuery({
		queryKey: [...LETTERBOXD_TRANSFER_KEY, "status", options.includeDeleted],
		queryFn: async ({ signal }) =>
			(
				await letterboxdTransferControllerStatus({
					query: { includeDeleted: options.includeDeleted },
					signal,
					throwOnError: true,
				})
			).data,
		placeholderData: keepPreviousData,
		refetchInterval: (query) =>
			query.state.data?.status === "matching" ||
			query.state.data?.status === "transferring"
				? 2000
				: false,
	});
	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: LETTERBOXD_TRANSFER_KEY });
	const transfer = status.data;

	return (
		<div className="mx-auto max-w-3xl space-y-5">
			<Link
				to="/settings/$section"
				params={{ section: "integrations" }}
				className="inline-flex items-center gap-1 text-(--foreground-muted) text-sm hover:text-(--foreground)"
			>
				<ChevronLeft className="size-4" />
				Integrations
			</Link>
			<header>
				<h1 className="font-semibold text-2xl">Letterboxd transfer</h1>
				<p className="mt-1 text-(--foreground-muted)">
					Bring your Letterboxd history to Opnshelf once, from an account
					export. Later changes on Letterboxd are not followed.
				</p>
			</header>
			{status.isPending ? (
				<div
					className={`${card} h-48 animate-pulse bg-(--background-subtle)`}
				/>
			) : status.error && !transfer ? (
				<p role="alert" className={card}>
					{errorCopy(status.error)}
				</p>
			) : !transfer || transfer.status === "none" ? (
				<UploadCard onDone={refresh} />
			) : transfer.status === "matching" ||
				transfer.status === "transferring" ? (
				<ProgressCard transfer={transfer} onDone={refresh} />
			) : transfer.status === "ready" ? (
				<Preview
					transfer={transfer}
					options={options}
					setOptions={setOptions}
					onDone={refresh}
				/>
			) : (
				<Result transfer={transfer} onDone={refresh} />
			)}
		</div>
	);
}

function UploadCard({
	onDone,
	replace = false,
}: {
	onDone: () => unknown;
	replace?: boolean;
}) {
	const input = useRef<HTMLInputElement>(null);
	const upload = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "upload"],
		mutationFn: (file: File) =>
			letterboxdTransferControllerUpload({
				body: { file },
				throwOnError: true,
			}),
		onSuccess: onDone,
	});
	const picker = (
		<>
			<input
				ref={input}
				type="file"
				accept=".zip,application/zip"
				className="sr-only"
				aria-label="Letterboxd export ZIP"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file) upload.mutate(file);
				}}
			/>
			<button
				type="button"
				className={`btn ${replace ? "btn-secondary" : "btn-primary mt-5"}`}
				disabled={upload.isPending}
				aria-busy={upload.isPending}
				onClick={() => input.current?.click()}
			>
				{upload.isPending
					? "Reading your export…"
					: replace
						? "Upload another export"
						: "Choose export ZIP"}
			</button>
			{upload.error && (
				<p role="alert" className="mt-3 text-(--destructive) text-sm">
					{errorCopy(upload.error)}
				</p>
			)}
		</>
	);
	if (replace) return picker;
	return (
		<section className={card}>
			<h2 className="font-semibold text-lg">How it works</h2>
			<ol className="mt-3 list-decimal space-y-2 pl-5 text-(--foreground-muted)">
				{LETTERBOXD_EXPORT_STEPS.map((step) => (
					<li key={step}>{step}</li>
				))}
			</ol>
			{picker}
		</section>
	);
}

function useDiscard(onDone: () => unknown) {
	return useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "discard"],
		mutationFn: () =>
			letterboxdTransferControllerDiscard({ throwOnError: true }),
		onSuccess: onDone,
	});
}

function ProgressCard({
	transfer,
	onDone,
}: {
	transfer: LetterboxdTransferDto;
	onDone: () => unknown;
}) {
	const { done, total } = letterboxdTransferProgress(transfer);
	const matching = transfer.status === "matching";
	const discard = useDiscard(onDone);
	const waiting = letterboxdWaitingCopy(transfer);
	return (
		<section className={card} aria-live="polite">
			<h2 className="font-semibold text-lg">
				{matching ? "Matching your films" : "Transferring your records"}
			</h2>
			<p className="mt-1 text-(--foreground-muted)">
				{done.toLocaleString("en")} of {total.toLocaleString("en")}{" "}
				{matching ? "films looked up" : "records written"}
			</p>
			<progress
				className="mt-4 h-2 w-full overflow-hidden rounded-full accent-(--primary)"
				value={done}
				max={Math.max(total, 1)}
				aria-label={matching ? "Films matched" : "Records transferred"}
			/>
			{waiting && (
				<p className="mt-3 text-(--foreground-muted) text-sm">{waiting}</p>
			)}
			{!matching && (
				<>
					<p className="mt-3 text-(--foreground-muted) text-sm">
						You can leave this page. The transfer continues on its own and its
						result stays here.
					</p>
					<RecordList transfer={transfer} finished />
				</>
			)}
			{matching && (
				<button
					type="button"
					className="btn btn-secondary mt-5"
					disabled={discard.isPending}
					onClick={() => discard.mutate()}
				>
					Cancel
				</button>
			)}
		</section>
	);
}

function RecordList({
	transfer,
	finished,
	options,
	onToggle,
}: {
	transfer: LetterboxdTransferDto;
	finished: boolean;
	options?: LetterboxdTransferOptionsDto;
	onToggle?: (type: LetterboxdTransferOptionsDto, checked: boolean) => void;
}) {
	return (
		<ul className="mt-4 divide-y divide-(--border)">
			{LETTERBOXD_RECORDS.map(({ value, label, detail }) => {
				const records = transfer.records.find((r) => r.type === value);
				const selected = (options ?? transfer.options)?.[value] ?? true;
				if (!records) return null;
				if (finished && (!selected || !letterboxdRecordTotal(records)))
					return null;
				const empty =
					!finished && !letterboxdRecordTotal(records) && !records.excluded;
				return (
					<li key={value} className="flex items-start gap-4 py-3">
						<div className="min-w-0 flex-1">
							<p className="font-medium">{label}</p>
							<p className="text-(--foreground-muted) text-sm">
								{empty
									? "None in this export"
									: selected || finished
										? letterboxdRecordLine(records, finished)
										: "Not transferred"}
							</p>
							{!finished && !empty && (
								<p className="mt-0.5 text-(--foreground-muted) text-sm">
									{detail}
								</p>
							)}
						</div>
						{options && onToggle && !empty && (
							<Switch
								aria-label={`Transfer ${label}`}
								checked={options[value]}
								onCheckedChange={(checked) =>
									onToggle({ ...options, [value]: checked }, checked)
								}
							/>
						)}
					</li>
				);
			})}
		</ul>
	);
}

function Preview({
	transfer,
	options,
	setOptions,
	onDone,
}: {
	transfer: LetterboxdTransferDto;
	options: LetterboxdTransferOptionsDto;
	setOptions: (options: LetterboxdTransferOptionsDto) => void;
	onDone: () => unknown;
}) {
	const pending = letterboxdPendingCount(transfer, options);
	const confirm = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "confirm"],
		mutationFn: () =>
			letterboxdTransferControllerConfirm({
				body: options,
				throwOnError: true,
			}),
		onSuccess: onDone,
	});
	const discard = useDiscard(onDone);
	const reviews = transfer.records.find((r) => r.type === "reviews");
	const unsupported = transfer.files.filter(
		(file) => !file.supported || file.note,
	);
	return (
		<>
			<section className={card}>
				<h2 className="font-semibold text-lg">What will transfer</h2>
				<p className="mt-1 text-(--foreground-muted) text-sm">
					Nothing has been written yet. Existing Opnshelf records are never
					changed or removed, except a Rating you choose to replace below.
				</p>
				<RecordList
					transfer={transfer}
					finished={false}
					options={options}
					onToggle={setOptions}
				/>
				{transfer.deleted > 0 && (
					<Toggle
						label={`Include ${transfer.deleted.toLocaleString("en")} deleted ${transfer.deleted === 1 ? "entry" : "entries"}`}
						detail="Diary entries and Reviews you deleted on Letterboxd are still in the export. They are left out unless you turn this on."
						checked={options.includeDeleted}
						onChange={(includeDeleted) =>
							setOptions({ ...options, includeDeleted })
						}
					/>
				)}
				{options.reviews && (reviews?.pending ?? 0) > 0 && (
					<Toggle
						label="Mark transferred Reviews as containing spoilers"
						detail="The export does not say which Reviews you marked for spoilers on Letterboxd, so this applies to all of them."
						checked={options.reviewSpoilers}
						onChange={(reviewSpoilers) =>
							setOptions({ ...options, reviewSpoilers })
						}
					/>
				)}
			</section>
			{transfer.unresolvedTitles > 0 && (
				<Issues
					view="unresolved"
					title="Films without a match"
					description="The export names films by title and year only. These could not be matched with certainty and are left out until you choose the right film."
					editable
					onDone={onDone}
				/>
			)}
			{options.ratings && (
				<Issues
					view="conflicts"
					title="Ratings that differ"
					description="You rated these on both services. Your Opnshelf Rating is kept unless you choose the Letterboxd one."
					editable
					onDone={onDone}
				/>
			)}
			{unsupported.length > 0 && (
				<details className={card}>
					<summary className="cursor-pointer font-semibold">
						What is not transferred
					</summary>
					<ul className="mt-3 space-y-2 text-sm">
						<li className="text-(--foreground-muted)">
							Tags, the rewatch marker and the Rating on a single diary entry
							have no Opnshelf equivalent. Each film gets your current Rating.
						</li>
						{unsupported.map((file) => (
							<li key={file.name}>
								<span className="font-medium">{file.name}</span>
								<span className="text-(--foreground-muted)">
									{" "}
									· {file.note}
								</span>
							</li>
						))}
					</ul>
				</details>
			)}
			<section className={card}>
				<h2 className="font-semibold text-lg">Confirm</h2>
				<p className="mt-1 text-(--foreground-muted) text-sm">
					{LETTERBOXD_PUBLICATION_COPY}
				</p>
				{confirm.error && (
					<p role="alert" className="mt-3 text-(--destructive) text-sm">
						{errorCopy(confirm.error)}
					</p>
				)}
				<div className="mt-5 flex flex-wrap gap-2">
					<button
						type="button"
						className="btn btn-primary"
						disabled={!pending || confirm.isPending}
						aria-busy={confirm.isPending}
						onClick={() => confirm.mutate()}
					>
						{pending
							? `Transfer ${pending.toLocaleString("en")} ${pending === 1 ? "record" : "records"}`
							: "Nothing to transfer"}
					</button>
					<button
						type="button"
						className="btn btn-secondary"
						disabled={discard.isPending}
						onClick={() => discard.mutate()}
					>
						Discard
					</button>
				</div>
			</section>
		</>
	);
}

function Toggle({
	label,
	detail,
	checked,
	onChange,
}: {
	label: string;
	detail: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
}) {
	return (
		<div className="flex items-start gap-4 border-(--border) border-t py-3">
			<div className="min-w-0 flex-1">
				<p className="font-medium">{label}</p>
				<p className="text-(--foreground-muted) text-sm">{detail}</p>
			</div>
			<Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
		</div>
	);
}

function Result({
	transfer,
	onDone,
}: {
	transfer: LetterboxdTransferDto;
	onDone: () => unknown;
}) {
	const retry = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "retry"],
		mutationFn: () => letterboxdTransferControllerRetry({ throwOnError: true }),
		onSuccess: onDone,
	});
	const discard = useDiscard(onDone);
	const failed = transfer.records.some((records) => records.failed > 0);
	return (
		<>
			<section className={card}>
				<h2 className="font-semibold text-lg">Transfer finished</h2>
				{transfer.completedAt && (
					<p className="mt-1 text-(--foreground-muted) text-sm">
						{new Date(transfer.completedAt).toLocaleString([], {
							dateStyle: "medium",
							timeStyle: "short",
						})}
					</p>
				)}
				<RecordList transfer={transfer} finished />
				{retry.error && (
					<p role="alert" className="mt-3 text-(--destructive) text-sm">
						{errorCopy(retry.error)}
					</p>
				)}
				<div className="mt-5 flex flex-wrap gap-2">
					{letterboxdCanRetry(transfer) && (
						<button
							type="button"
							className="btn btn-primary"
							disabled={retry.isPending}
							aria-busy={retry.isPending}
							onClick={() => retry.mutate()}
						>
							{failed ? "Retry what is left" : "Transfer matched films"}
						</button>
					)}
					<UploadCard onDone={onDone} replace />
					<button
						type="button"
						className="btn btn-secondary"
						disabled={discard.isPending}
						onClick={() => discard.mutate()}
					>
						Clear result
					</button>
				</div>
			</section>
			{failed && (
				<Issues
					view="failed"
					title="Could not be transferred"
					description="Nothing was changed for these. Retry runs them again."
					onDone={onDone}
				/>
			)}
			{transfer.unresolvedTitles > 0 && (
				<Issues
					view="unresolved"
					title="Films without a match"
					description="Choose the right film, then transfer what was left out."
					editable
					onDone={onDone}
				/>
			)}
		</>
	);
}

function Issues({
	view,
	title,
	description,
	editable = false,
	onDone,
}: {
	view: "unresolved" | "conflicts" | "failed";
	title: string;
	description: string;
	editable?: boolean;
	onDone: () => unknown;
}) {
	const [page, setPage] = useState(1);
	const [matching, setMatching] = useState<LetterboxdTransferIssueDto | null>(
		null,
	);
	const issues = useQuery({
		queryKey: [...LETTERBOXD_TRANSFER_KEY, "issues", view, page],
		queryFn: async ({ signal }) =>
			(
				await letterboxdTransferControllerIssues({
					query: { view, page, pageSize: 10 },
					signal,
					throwOnError: true,
				})
			).data,
		placeholderData: keepPreviousData,
	});
	const choose = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "rating"],
		mutationFn: (body: {
			choice: "opnshelf" | "letterboxd";
			itemId?: string;
		}) =>
			letterboxdTransferControllerChooseRating({ body, throwOnError: true }),
		onSuccess: onDone,
	});
	const data = issues.data;
	if (data && !data.total) return null;
	return (
		<section className={card}>
			<h2 className="font-semibold text-lg">
				{title}
				{data ? ` (${data.total.toLocaleString("en")})` : ""}
			</h2>
			<p className="mt-1 text-(--foreground-muted) text-sm">{description}</p>
			{view === "conflicts" && editable && (
				<div className="mt-3 flex flex-wrap gap-2">
					<button
						type="button"
						className="btn btn-secondary"
						disabled={choose.isPending}
						onClick={() => choose.mutate({ choice: "letterboxd" })}
					>
						Use Letterboxd for all
					</button>
					<button
						type="button"
						className="btn btn-secondary"
						disabled={choose.isPending}
						onClick={() => choose.mutate({ choice: "opnshelf" })}
					>
						Keep Opnshelf for all
					</button>
				</div>
			)}
			{issues.error && (
				<p role="alert" className="mt-3 text-sm">
					{errorCopy(issues.error)}
				</p>
			)}
			{!data && issues.isPending && (
				<div className="mt-4 h-14 animate-pulse rounded-xl bg-(--background-subtle)" />
			)}
			<ul
				className={`mt-4 divide-y divide-(--border) ${issues.isPlaceholderData ? "opacity-60" : ""}`}
			>
				{data?.items.map((item) => (
					<li
						key={item.id}
						className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
					>
						<div className="min-w-0 flex-1">
							<p className="font-medium">
								{item.name}
								{item.year ? ` (${item.year})` : ""}
							</p>
							{view === "failed" && (
								<p className="text-(--foreground-muted) text-sm">
									{LETTERBOXD_RECORDS.find((r) => r.value === item.type)?.label}
									{item.reason ? ` · ${item.reason}` : ""}
								</p>
							)}
							{view === "conflicts" && (
								<p className="text-(--foreground-muted) text-sm">
									Opnshelf {letterboxdStars(item.opnshelfRating ?? 0)} ·
									Letterboxd {letterboxdStars(item.letterboxdRating ?? 0)}
								</p>
							)}
						</div>
						{view === "unresolved" && editable && (
							<button
								type="button"
								className="btn btn-secondary"
								onClick={() => setMatching(item)}
							>
								Choose film
							</button>
						)}
						{view === "conflicts" && editable && (
							<fieldset className="flex gap-1" disabled={choose.isPending}>
								<legend className="sr-only">
									Rating to keep for {item.name}
								</legend>
								{(["opnshelf", "letterboxd"] as const).map((choice) => (
									<button
										key={choice}
										type="button"
										aria-pressed={item.choice === choice}
										className={`btn ${item.choice === choice ? "btn-primary" : "btn-secondary"}`}
										onClick={() => choose.mutate({ choice, itemId: item.id })}
									>
										{choice === "opnshelf" ? "Keep Opnshelf" : "Use Letterboxd"}
									</button>
								))}
							</fieldset>
						)}
					</li>
				))}
			</ul>
			{data && data.totalPages > 1 && (
				<Pager page={data.page} pages={data.totalPages} onChange={setPage} />
			)}
			{matching && (
				<MatchDialog
					title={matching}
					onClose={() => setMatching(null)}
					onDone={onDone}
				/>
			)}
		</section>
	);
}

function Pager({
	page,
	pages,
	onChange,
}: {
	page: number;
	pages: number;
	onChange: (page: number) => void;
}): ReactNode {
	return (
		<div className="mt-4 flex items-center gap-3 text-sm">
			<button
				type="button"
				className="btn btn-secondary"
				disabled={page <= 1}
				onClick={() => onChange(page - 1)}
			>
				Previous
			</button>
			<span className="text-(--foreground-muted)">
				Page {page} of {pages}
			</span>
			<button
				type="button"
				className="btn btn-secondary"
				disabled={page >= pages}
				onClick={() => onChange(page + 1)}
			>
				Next
			</button>
		</div>
	);
}

function MatchDialog({
	title,
	onClose,
	onDone,
}: {
	title: LetterboxdTransferIssueDto;
	onClose: () => void;
	onDone: () => unknown;
}) {
	const [search, setSearch] = useState(title.name);
	const [query, setQuery] = useState(title.name);
	const matches = useQuery({
		queryKey: [...LETTERBOXD_TRANSFER_KEY, "matches", title.id, query],
		queryFn: async ({ signal }) =>
			(
				await letterboxdTransferControllerMatches({
					path: { titleId: title.id },
					query: { query },
					signal,
					throwOnError: true,
				})
			).data,
		placeholderData: keepPreviousData,
	});
	const resolve = useMutation({
		mutationKey: [...LETTERBOXD_TRANSFER_KEY, "resolve"],
		mutationFn: (movieId: string) =>
			letterboxdTransferControllerResolve({
				path: { titleId: title.id },
				body: { movieId },
				throwOnError: true,
			}),
		onSuccess: async () => {
			await onDone();
			onClose();
		},
	});
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[85dvh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>
						{title.name}
						{title.year ? ` (${title.year})` : ""}
					</DialogTitle>
					<DialogDescription>
						Choose the film this Letterboxd entry is about.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-wrap gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						setQuery(search.trim() || title.name);
					}}
				>
					<label className="sr-only" htmlFor="letterboxd-match">
						Search films
					</label>
					<input
						id="letterboxd-match"
						className="input min-w-0 flex-1"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
					/>
					<button type="submit" className="btn btn-secondary">
						Search
					</button>
				</form>
				{(matches.error || resolve.error) && (
					<p role="alert" className="text-sm">
						{errorCopy(matches.error ?? resolve.error)}
					</p>
				)}
				{matches.isPending && (
					<div className="h-14 animate-pulse rounded-xl bg-(--background-subtle)" />
				)}
				{matches.data?.length === 0 && (
					<p className="text-(--foreground-muted) text-sm">
						No films found. Try another title.
					</p>
				)}
				<ul
					className={`space-y-2 ${matches.isPlaceholderData ? "opacity-60" : ""}`}
				>
					{matches.data?.map((match) => (
						<li key={match.tmdbId}>
							<button
								type="button"
								className="block w-full rounded-lg border border-(--border) p-3 text-left hover:bg-(--background-subtle)"
								disabled={resolve.isPending}
								onClick={() => resolve.mutate(match.tmdbId)}
							>
								<span className="font-medium">
									{match.title}
									{match.year ? ` (${match.year})` : ""}
								</span>
								{match.overview && (
									<span className="mt-0.5 line-clamp-2 block text-(--foreground-muted) text-sm">
										{match.overview}
									</span>
								)}
							</button>
						</li>
					))}
				</ul>
			</DialogContent>
		</Dialog>
	);
}
