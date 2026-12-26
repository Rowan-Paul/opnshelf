import { z } from "zod";
import { epochMs, nowIso, nowMs } from "../common/time";

/** Read the whole Trakt history again at least this often, whatever Trakt reports. */
export const FULL_HISTORY_READ_MS = 23 * 60 * 60_000;
/** Trakt pages can lag its activity dates, so a just-changed history is never reused. */
const SETTLED_MS = 10 * 60_000;
/** How old a history read may be before it can delete or overwrite a Watch. */
export const FRESH_HISTORY_MS = 15 * 60_000;

/** Refreshes in which a reused history is compared page by page: about six hours. */
export const HISTORY_CHECK_RUNS = 20;

/** When the saved Trakt Watches were last read in full; kept in `remoteFeed`. */
const savedHistorySchema = z.object({
	activity: z.string().min(1),
	readAt: z.string().datetime(),
	/**
	 * Whether a later run may keep these Watches. False when Trakt's history changed
	 * shortly before the read, and after any run that did not finish.
	 */
	settled: z.boolean(),
	/** The history page after the ones compared last; absent before the first. */
	nextPage: z.number().int().min(2).optional(),
});
export type SavedHistory = z.infer<typeof savedHistorySchema>;

export function savedHistory(value: unknown): SavedHistory | null {
	const parsed = savedHistorySchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

const activitySchema = z.object({
	movies: z.object({ watched_at: z.string().datetime() }),
	episodes: z.object({ watched_at: z.string().datetime() }),
});
/**
 * The activity dates that cover Watches, or null when Trakt did not send them.
 * No other date is used: Trakt does not document whether removals and edits of
 * Ratings, Lists, Notes, Library Items or Reviews move theirs.
 */
export function historyActivity(lastActivities: unknown): string | null {
	const parsed = activitySchema.safeParse(lastActivities);
	return parsed.success
		? JSON.stringify([
				parsed.data.movies.watched_at,
				parsed.data.episodes.watched_at,
			])
		: null;
}

/** Describe the complete history read that started at `startedAt` and ends now. */
export function completedHistory(
	activity: string,
	startedAt: number,
): SavedHistory {
	const changedAt = Math.max(
		...z.array(z.string()).parse(JSON.parse(activity)).map(epochMs),
	);
	return {
		activity,
		readAt: nowIso(),
		settled: changedAt <= startedAt - SETTLED_MS,
	};
}
/** The same read, which must be repeated before it can be reused. */
export const unsettled = (history: SavedHistory | null) =>
	history && { ...history, settled: false };
export const historyAge = (history: SavedHistory) =>
	nowMs() - epochMs(history.readAt);
