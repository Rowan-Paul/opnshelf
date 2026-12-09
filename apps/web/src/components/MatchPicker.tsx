import type { IntegrationMatchCandidateDto } from "@opnshelf/api";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";

/**
 * Lets the User pick the TMDB title a record from another service is about.
 * It searches on the record's own title straight away, and shows posters
 * because several titles often share one name and year.
 */
export function MatchPicker({
	title,
	description,
	initialSearch,
	queryKey,
	search: fetchMatches,
	onPick,
	onClose,
	pending = false,
	pickError,
	errorCopy,
}: {
	title: string;
	description: string;
	initialSearch: string;
	queryKey: readonly unknown[];
	search: (
		query: string,
		signal: AbortSignal,
	) => Promise<IntegrationMatchCandidateDto[]>;
	onPick: (match: IntegrationMatchCandidateDto) => void;
	onClose: () => void;
	pending?: boolean;
	pickError?: unknown;
	errorCopy: (error: unknown) => string;
}) {
	const [search, setSearch] = useState(initialSearch);
	const [query, setQuery] = useState(initialSearch);
	// The picker is opened by state, not by a trigger the Dialog knows, so it
	// hands focus back itself: to the opener on cancel, nowhere after a pick,
	// when the caller moves on to its own next step.
	const [opener] = useState(() =>
		typeof document === "undefined" ? null : document.activeElement,
	);
	const picked = useRef(false);
	const matches = useQuery({
		queryKey: [...queryKey, query],
		queryFn: ({ signal }) => fetchMatches(query, signal),
		placeholderData: keepPreviousData,
	});
	const failure = matches.error ?? pickError;
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				className="max-h-[85dvh] overflow-y-auto"
				onCloseAutoFocus={(event) => {
					// A pick that failed leaves the picker open; closing it then is a cancel.
					if (picked.current && !pickError) return;
					if (!(opener instanceof HTMLElement)) return;
					if (!opener.isConnected) return;
					event.preventDefault();
					opener.focus();
				}}
			>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-wrap gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						setQuery(search.trim() || initialSearch);
					}}
				>
					<label className="sr-only" htmlFor="match-picker-search">
						Search titles
					</label>
					<input
						id="match-picker-search"
						className="input min-w-0 flex-1"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
					/>
					<button type="submit" className="btn btn-secondary">
						Search
					</button>
				</form>
				{failure ? (
					<p role="alert" className="text-sm">
						{errorCopy(failure)}
					</p>
				) : null}
				{matches.isPending && (
					<div className="h-14 animate-pulse rounded-xl bg-(--background-subtle)" />
				)}
				{matches.data?.length === 0 && (
					<p className="text-(--foreground-muted) text-sm">
						Nothing found. Try another title.
					</p>
				)}
				<ul
					className={`space-y-2 ${matches.isPlaceholderData ? "opacity-60" : ""}`}
				>
					{matches.data?.map((match) => (
						<li key={`${match.mediaType}:${match.tmdbId}`}>
							<button
								type="button"
								className="flex w-full items-start gap-3 rounded-lg border border-(--border) p-3 text-left hover:bg-(--background-subtle)"
								disabled={pending}
								onClick={() => {
									picked.current = true;
									onPick(match);
								}}
							>
								{match.posterPath ? (
									<img
										src={`https://image.tmdb.org/t/p/w154${match.posterPath}`}
										alt=""
										loading="lazy"
										className="h-24 w-16 shrink-0 rounded object-cover"
									/>
								) : (
									<span className="h-24 w-16 shrink-0 rounded bg-(--background-subtle)" />
								)}
								<span className="min-w-0 flex-1">
									<span className="block font-medium">
										{match.title}
										{match.year ? ` (${match.year})` : ""}
									</span>
									{match.overview && (
										<span className="mt-0.5 line-clamp-3 text-(--foreground-muted) text-sm">
											{match.overview}
										</span>
									)}
								</span>
							</button>
						</li>
					))}
				</ul>
			</DialogContent>
		</Dialog>
	);
}
