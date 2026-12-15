import { createHash } from "node:crypto";
import {
	REVIEW_MAX,
	type ItemData,
	type TransferKind,
} from "./letterboxd-export";

/** What happens to one export row; `pending` is the only one that writes. */
export type Outcome =
	| "pending"
	| "transferred"
	| "existing"
	| "conflict"
	| "unresolved"
	| "failed"
	| "excluded";

export type TransferOptions = {
	watches: boolean;
	ratings: boolean;
	reviews: boolean;
	watchlist: boolean;
	lists: boolean;
	/** Rows from the export's deleted folder. */
	includeDeleted: boolean;
	/** The export has no spoiler marker, so the User decides for all Reviews. */
	reviewSpoilers: boolean;
};

export const RECORD_TYPES = {
	watch: "watches",
	rating: "ratings",
	review: "reviews",
	watchlist: "watchlist",
	listItem: "lists",
} as const satisfies Record<TransferKind, keyof TransferOptions>;

export type PlanItem = {
	id: string;
	kind: TransferKind;
	rkey: string;
	deleted: boolean;
	titleId: string;
	/** Null until the film has a TMDB match. */
	movieId: string | null;
	data: ItemData;
	choice: string | null;
};

/** The User's Opnshelf records as they are before the transfer writes. */
export type Existing = {
	watches: { rkey: string; movieId: string; date: string | null }[];
	ratings: Map<string, number>;
	reviews: { rkey: string; movieId: string; markdown: string }[];
	watchlist: Set<string>;
	/** Custom Lists by lowercased name. */
	lists: Map<string, Set<string>>;
};

export type Planned = { outcome: Outcome; reason?: string };

/**
 * A record key derived from the Letterboxd row, so the same row can never
 * become two Opnshelf records across retries and repeated uploads.
 */
export function transferRkey(
	userDid: string,
	kind: TransferKind,
	sourceKey: string,
) {
	return createHash("sha256")
		.update(`letterboxd-transfer:${userDid}:${kind}:${sourceKey}`)
		.digest("hex")
		.slice(0, 32);
}

/** Reuse the owner's formatter across dated Watches, leaving undated ones alone. */
export function calendarDateFormatter(timeZone: string) {
	let formatter: Intl.DateTimeFormat | undefined;
	return (instant: Date) => {
		formatter ??= new Intl.DateTimeFormat("en-CA", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		});
		return formatter.format(instant);
	};
}

const normalise = (title: string) =>
	title
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "");

type Candidate = {
	id: number;
	title: string;
	original_title?: string;
	release_date?: string;
};

/**
 * The export names a film by title and year only. A match is accepted when
 * exactly one TMDB movie has that title in that year (or, failing that, a year
 * either side, which covers festival premieres). Anything else is left for the
 * User to resolve.
 */
export function matchTitle(
	results: readonly Candidate[],
	name: string,
	year: number,
	/** How many years either side of `year` still count. */
	tolerance: 0 | 1 = 1,
): string | null {
	const wanted = normalise(name);
	const titled = results.filter(
		(movie) =>
			normalise(movie.title) === wanted ||
			(movie.original_title && normalise(movie.original_title) === wanted),
	);
	const released = (movie: Candidate) =>
		Number.parseInt(movie.release_date?.slice(0, 4) ?? "", 10);
	const within = (distance: number) =>
		titled.filter((movie) => Math.abs(released(movie) - year) <= distance);
	let pick = titled;
	if (year) {
		const exact = within(0);
		pick = exact.length || tolerance === 0 ? exact : within(tolerance);
	}
	return pick.length === 1 ? String(pick[0].id) : null;
}

export function planTransfer(
	items: readonly PlanItem[],
	existing: Existing,
	options: TransferOptions,
): Map<string, Planned> {
	const plan = new Map<string, Planned>();
	const included = (item: PlanItem) =>
		options[RECORD_TYPES[item.kind]] &&
		(!item.deleted || options.includeDeleted);
	// A film with a diary entry gets its Watches from the diary alone.
	const inDiary = new Set(
		items
			.filter(
				(item) =>
					item.kind === "watch" && item.data.watchedDate && included(item),
			)
			.map((item) => item.titleId),
	);
	// Two spellings of one film are two titles; they still are one film.
	const inDiaryMovies = new Set(
		items
			.filter(
				(item) =>
					item.kind === "watch" &&
					item.data.watchedDate &&
					item.movieId &&
					included(item),
			)
			.map((item) => item.movieId),
	);
	const byRkey = new Set(existing.watches.map((watch) => watch.rkey));
	// Watches on a date that no row of this export has claimed yet.
	const unclaimed = new Map<string, number>();
	for (const watch of existing.watches) {
		if (!watch.date) continue;
		const key = `${watch.movieId}:${watch.date}`;
		unclaimed.set(key, (unclaimed.get(key) ?? 0) + 1);
	}
	// A Watch this export wrote earlier is claimed under the date it has now:
	// the User may have corrected it since, and that date must not then absorb
	// a different rewatch.
	const transferred = new Set(
		items.filter((item) => item.kind === "watch").map((item) => item.rkey),
	);
	for (const watch of existing.watches) {
		if (!watch.date || !transferred.has(watch.rkey)) continue;
		const key = `${watch.movieId}:${watch.date}`;
		unclaimed.set(key, (unclaimed.get(key) ?? 1) - 1);
	}
	const watched = new Set(existing.watches.map((watch) => watch.movieId));
	const reviewRkeys = new Set(existing.reviews.map((review) => review.rkey));
	const reviewTexts = new Set(
		existing.reviews.map((review) => `${review.movieId}:${review.markdown}`),
	);
	const members = new Map<string, Set<string>>();
	const membersOf = (list: string, current?: Set<string>) => {
		let set = members.get(list);
		if (!set) {
			set = new Set(current);
			members.set(list, set);
		}
		return set;
	};

	for (const item of items) {
		const decide = (): Planned => {
			if (!options[RECORD_TYPES[item.kind]])
				return { outcome: "excluded", reason: "Not selected." };
			if (item.deleted && !options.includeDeleted)
				return { outcome: "excluded", reason: "Deleted on Letterboxd." };
			if (
				item.kind === "watch" &&
				!item.data.watchedDate &&
				(inDiary.has(item.titleId) || inDiaryMovies.has(item.movieId))
			)
				return { outcome: "excluded", reason: "Covered by a diary entry." };
			if (!item.movieId)
				return { outcome: "unresolved", reason: "No match chosen yet." };
			const movieId = item.movieId;
			switch (item.kind) {
				case "watch": {
					if (byRkey.has(item.rkey))
						return { outcome: "existing", reason: "Already transferred." };
					if (!item.data.watchedDate)
						return watched.has(movieId)
							? { outcome: "existing", reason: "Already on your Shelf." }
							: { outcome: "pending" };
					const key = `${movieId}:${item.data.watchedDate}`;
					const free = unclaimed.get(key) ?? 0;
					if (free <= 0) return { outcome: "pending" };
					unclaimed.set(key, free - 1);
					return {
						outcome: "existing",
						reason: "Your Shelf already has a Watch on this date.",
					};
				}
				case "rating": {
					const current = existing.ratings.get(movieId);
					if (current === undefined) return { outcome: "pending" };
					if (current === item.data.rating)
						return { outcome: "existing", reason: "Same Rating on Opnshelf." };
					return item.choice === "letterboxd"
						? { outcome: "pending" }
						: {
								outcome: "conflict",
								reason: "Opnshelf has a different Rating, which was kept.",
							};
				}
				case "review":
					if ((item.data.review?.length ?? 0) > REVIEW_MAX)
						return {
							outcome: "failed",
							reason: `Longer than Opnshelf's limit of ${REVIEW_MAX.toLocaleString("en")} characters. Nothing was shortened.`,
						};
					if (reviewRkeys.has(item.rkey))
						return { outcome: "existing", reason: "Already transferred." };
					if (reviewTexts.has(`${movieId}:${item.data.review}`))
						return { outcome: "existing", reason: "Already on Opnshelf." };
					return { outcome: "pending" };
				case "watchlist": {
					const list = membersOf("watchlist", existing.watchlist);
					if (list.has(movieId))
						return {
							outcome: "existing",
							reason: "Already on your watchlist.",
						};
					list.add(movieId);
					return { outcome: "pending" };
				}
				case "listItem": {
					const name = (item.data.listName ?? "").toLowerCase();
					const list = membersOf(`list:${name}`, existing.lists.get(name));
					if (list.has(movieId))
						return { outcome: "existing", reason: "Already on this List." };
					list.add(movieId);
					return { outcome: "pending" };
				}
			}
		};
		plan.set(item.id, decide());
	}
	return plan;
}
