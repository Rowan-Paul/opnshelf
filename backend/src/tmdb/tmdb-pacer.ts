import { AsyncLocalStorage } from "node:async_hooks";
import { nowMs } from "../common/time";

/**
 * TMDB allows "somewhere in the 40 requests per second range". The steady rate
 * plus the burst stays at 40 in any one second.
 */
export const TMDB_REQUESTS_PER_SECOND = 30;
export const TMDB_REQUEST_BURST = 10;
/** A request that would queue longer than this fails as rate limited instead. */
export const TMDB_MAX_QUEUE_MS = 5_000;
/** Background requests that may wait at once: five seconds at the full rate. */
export const TMDB_BACKGROUND_QUEUE_SIZE =
	(TMDB_MAX_QUEUE_MS / 1000) * TMDB_REQUESTS_PER_SECOND;
/** A background request that waited this long fails as rate limited. */
export const TMDB_BACKGROUND_MAX_QUEUE_MS = 10_000;
/** However busy visitors are, one background request goes out this often. */
export const TMDB_BACKGROUND_MIN_INTERVAL_MS = 1_000;

const INTERVAL_MS = 1000 / TMDB_REQUESTS_PER_SECOND;
const BURST_MS = (TMDB_REQUEST_BURST - 1) * INTERVAL_MS;
/** What the guaranteed background requests add to the longest visitors' queue. */
const GUARANTEED_BACKGROUND_MS =
	(TMDB_MAX_QUEUE_MS / TMDB_BACKGROUND_MIN_INTERVAL_MS) * INTERVAL_MS;

const backgroundScope = new AsyncLocalStorage<true>();

/**
 * Runs work nobody is waiting for: its TMDB requests, however deep, let
 * visitors' requests go first (ADR 0057). Anything not wrapped counts as a
 * visitor's, so forgetting this costs priority and never a page.
 */
export function runInBackground<T>(work: () => T): T {
	return backgroundScope.run(true, work);
}

export function isBackground(): boolean {
	return backgroundScope.getStore() === true;
}

/** Who one TMDB read is for. Shared by its retries and by everyone joining it. */
export class TmdbReadPriority {
	background = isBackground();
	/** The background lane turned it away, which says nothing about a visitor. */
	refusedInBackground = false;
}

interface Waiter {
	priority: TmdbReadPriority;
	joinedAt: number;
	settle: (sent: boolean) => void;
}

/** Spaces requests to TMDB: a short burst, then a steady rate, visitors first. */
export class RequestPacer {
	/** When the next request is due at the steady rate, ignoring the burst. */
	private nextDueAt = 0;
	private visitors: Waiter[] = [];
	private background: Waiter[] = [];
	/** When background work gets a slot even if visitors are waiting. */
	private backgroundDueAt = 0;
	private timer?: NodeJS.Timeout;

	/** Waits for a slot. False when the queue is too long to join or to stay in. */
	acquire(priority: TmdbReadPriority): Promise<boolean> {
		const now = nowMs();
		if (priority.background) {
			if (this.background.length >= TMDB_BACKGROUND_QUEUE_SIZE) {
				priority.refusedInBackground = true;
				return Promise.resolve(false);
			}
			if (this.background.length === 0)
				this.backgroundDueAt = now + TMDB_BACKGROUND_MIN_INTERVAL_MS;
		} else if (this.visitorsFull(now)) return Promise.resolve(false);
		return new Promise((settle) => {
			const lane = priority.background ? this.background : this.visitors;
			lane.push({ priority, joinedAt: now, settle });
			this.drain();
		});
	}

	/**
	 * Only visitors ahead count. The guaranteed background slots sent meanwhile
	 * are allowed on top, so they do not turn a visitor away either.
	 */
	private visitorsFull(now: number): boolean {
		const waitMs =
			this.nextDueAt + this.visitors.length * INTERVAL_MS - BURST_MS - now;
		return waitMs > TMDB_MAX_QUEUE_MS + GUARANTEED_BACKGROUND_MS;
	}

	/**
	 * A visitor now needs this read too: it moves to the visitors' queue, and
	 * fails as rate limited where a new visitor's request would.
	 */
	promote(priority: TmdbReadPriority): void {
		if (!priority.background) return;
		priority.background = false;
		const promoted = this.background.filter((w) => w.priority === priority);
		if (promoted.length === 0) return;
		this.background = this.background.filter((w) => w.priority !== priority);
		const now = nowMs();
		for (const waiter of promoted) {
			if (this.visitorsFull(now)) waiter.settle(false);
			else this.visitors.push(waiter);
		}
		this.drain();
	}

	/** Holds back every request that has no slot yet, after TMDB answers 429. */
	pause(ms: number): void {
		this.nextDueAt = Math.max(this.nextDueAt, nowMs() + ms + BURST_MS);
		if (ms > TMDB_MAX_QUEUE_MS)
			for (const waiter of this.visitors.splice(0)) waiter.settle(false);
		this.drain();
	}

	private drain(): void {
		const now = nowMs();
		while (
			this.background.length > 0 &&
			now - this.background[0].joinedAt >= TMDB_BACKGROUND_MAX_QUEUE_MS
		) {
			const expired = this.background.shift();
			if (!expired) break;
			expired.priority.refusedInBackground = true;
			expired.settle(false);
		}
		for (let next = this.next(now); next; next = this.next(now)) {
			this.nextDueAt = Math.max(this.nextDueAt, now) + INTERVAL_MS;
			next.settle(true);
		}
		this.schedule(now);
	}

	private next(now: number): Waiter | undefined {
		if (now < this.nextDueAt - BURST_MS) return undefined;
		if (
			this.background.length > 0 &&
			(now >= this.backgroundDueAt ||
				(this.visitors.length === 0 && now >= this.backgroundReadyAt()))
		) {
			this.backgroundDueAt = now + TMDB_BACKGROUND_MIN_INTERVAL_MS;
			return this.background.shift();
		}
		return this.visitors.shift();
	}

	/**
	 * Background work runs at the steady rate and leaves the burst to the next
	 * visitor. One interval early, so a late timer does not lower the rate.
	 */
	private backgroundReadyAt(): number {
		return this.nextDueAt - INTERVAL_MS;
	}

	private schedule(now: number): void {
		clearTimeout(this.timer);
		const slotAt = this.nextDueAt - BURST_MS;
		const wakeAt = Math.min(
			this.visitors.length > 0 ? slotAt : Infinity,
			this.background.length > 0
				? Math.min(
						Math.max(
							slotAt,
							Math.min(this.backgroundDueAt, this.backgroundReadyAt()),
						),
						this.background[0].joinedAt + TMDB_BACKGROUND_MAX_QUEUE_MS,
					)
				: Infinity,
		);
		if (wakeAt === Infinity) return;
		this.timer = setTimeout(
			() => this.drain(),
			Math.max(1, Math.ceil(wakeAt - now)),
		);
	}
}
