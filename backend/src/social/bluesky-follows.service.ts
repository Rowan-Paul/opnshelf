import { Injectable, Logger } from "@nestjs/common";
import { safeFetch } from "../common/safe-fetch";
import { nowMs } from "../common/time";

/** How long a request waits for Bluesky before it answers with what it has. */
export const FOLLOWS_BUDGET_MS = 2_000;
export const FOLLOWS_TTL_MS = 60 * 60 * 1_000;
/** Pause after a failed page, so an outage does not cost every visit the budget. */
export const FOLLOWS_RETRY_AFTER_MS = 30_000;
/** Most follow DIDs kept over all viewers together, roughly 15 MB. */
export const FOLLOWS_MAX_CACHED_DIDS = 200_000;
/** What a walk itself takes, in DIDs, so that empty and failed ones count too. */
export const FOLLOWS_WALK_COST = 10;
/** Follows past the newest 10,000 are left out on purpose. */
export const FOLLOWS_MAX_PAGES = 100;
const PAGE_TIMEOUT_MS = 5_000;

interface FollowsWalk {
	actorDid: string;
	startedAt: number;
	/** Newest follow first, as Bluesky returns them. */
	dids: string[];
	cursor?: string;
	pageCount: number;
	complete: boolean;
	retryAt: number;
	/** A reader ran out of budget; nobody else waits for the rest. */
	inBackground: boolean;
	/** The page being fetched, shared by everyone who waits for this walk. */
	pendingPage?: Promise<boolean>;
}

/**
 * Whom a User follows on Bluesky, read page by page and remembered for an hour.
 *
 * Bluesky only hands out follows 100 at a time, each page behind the cursor of
 * the previous one, so a long list cannot be read faster. A walk therefore
 * outlives the request that started it: later visits continue where it stopped.
 * It lives in process memory, which assumes one backend replica (ADR 0025); a
 * second replica would only repeat the reading.
 */
@Injectable()
export class BlueskyFollowsService {
	private readonly logger = new Logger(BlueskyFollowsService.name);
	/** Oldest walk first. */
	private readonly walks = new Map<string, FollowsWalk>();

	/**
	 * Yields the known follows at once, then each new page. Stop iterating to
	 * stop reading. When the budget runs out the iteration ends and the rest is
	 * read in the background, ready for the next visit. Visits before that is
	 * done get what is known, without waiting again.
	 */
	async *batches(actorDid: string): AsyncGenerator<string[]> {
		const walk = this.openWalk(actorDid);
		let timer: NodeJS.Timeout | undefined;
		const budget = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => resolve("timeout"), FOLLOWS_BUDGET_MS);
		});
		let seen = 0;

		try {
			while (true) {
				if (walk.dids.length > seen) {
					const batch = walk.dids.slice(seen);
					seen = walk.dids.length;
					yield batch;
				}
				if (walk.inBackground) return;
				const more = await Promise.race([this.loadPage(walk), budget]);
				if (more === "timeout") {
					void this.finish(walk);
					return;
				}
				// Another reader may have added pages before this walk ended.
				if (!more && walk.dids.length === seen) return;
			}
		} finally {
			clearTimeout(timer);
		}
	}

	private openWalk(actorDid: string): FollowsWalk {
		const expiredBefore = nowMs() - FOLLOWS_TTL_MS;
		for (const [did, walk] of this.walks) {
			if (walk.startedAt > expiredBefore) break;
			this.walks.delete(did);
		}

		let walk = this.walks.get(actorDid);
		if (!walk) {
			walk = {
				actorDid,
				startedAt: nowMs(),
				dids: [],
				pageCount: 0,
				complete: false,
				retryAt: 0,
				inBackground: false,
			};
			this.walks.set(actorDid, walk);
			this.evictOverflow();
		}
		return walk;
	}

	private async finish(walk: FollowsWalk): Promise<void> {
		walk.inBackground = true;
		while (await this.loadPage(walk));
		walk.inBackground = false;
	}

	/** Resolves to whether a page was added; never rejects. */
	private loadPage(walk: FollowsWalk): Promise<boolean> {
		// A forgotten walk stops: the next visit starts its own.
		const forgotten = this.walks.get(walk.actorDid) !== walk;
		if (forgotten || walk.complete || walk.retryAt > nowMs()) {
			return Promise.resolve(false);
		}
		walk.pendingPage ??= this.fetchPage(walk).finally(() => {
			walk.pendingPage = undefined;
		});
		return walk.pendingPage;
	}

	private async fetchPage(walk: FollowsWalk): Promise<boolean> {
		// Not `AbortSignal.timeout`: that keeps every page in memory until it fires.
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
		try {
			const params = new URLSearchParams({
				actor: walk.actorDid,
				limit: "100",
				...(walk.cursor ? { cursor: walk.cursor } : {}),
			});
			const response = await safeFetch(
				`https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?${params}`,
				{
					headers: { Accept: "application/json" },
					signal: controller.signal,
				},
			);
			if (!response.ok) {
				await response.body?.cancel();
				throw new Error(`HTTP ${response.status}`);
			}
			const data = (await response.json()) as {
				follows?: { did?: string }[];
				cursor?: string;
			};
			for (const { did } of data.follows ?? []) {
				if (typeof did === "string" && did.length > 0) walk.dids.push(did);
			}
			walk.cursor = data.cursor;
			walk.pageCount += 1;
			walk.complete = !data.cursor || walk.pageCount >= FOLLOWS_MAX_PAGES;
			this.evictOverflow();
			return true;
		} catch (error) {
			walk.retryAt = nowMs() + FOLLOWS_RETRY_AFTER_MS;
			this.logger.debug(
				`Reading Bluesky follows stopped after ${walk.pageCount} pages: ${error instanceof Error ? error.message : String(error)}`,
			);
			return false;
		} finally {
			clearTimeout(timer);
		}
	}

	private evictOverflow(): void {
		let total = 0;
		for (const walk of this.walks.values()) total += costOf(walk);
		for (const [did, walk] of this.walks) {
			if (total <= FOLLOWS_MAX_CACHED_DIDS) return;
			this.walks.delete(did);
			total -= costOf(walk);
		}
	}
}

const costOf = (walk: FollowsWalk) => walk.dids.length + FOLLOWS_WALK_COST;
