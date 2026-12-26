import { setTimeout as sleep } from "node:timers/promises";
import {
	ConflictException,
	Logger,
	ServiceUnavailableException,
} from "@nestjs/common";
import type { Pool } from "pg";
import { createAccountLockLog } from "./account-lock-log";
import { ForegroundWatchQueue } from "./foreground-watch-queue";

export type WithAccountWrite = <T>(operation: () => Promise<T>) => Promise<T>;
export type AccountLockMode = "exclusive" | "write" | "shared";
export type AccountLockScope = "watches" | "content";

/** Background work may hold this many lock connections, whatever the pool size. */
const MAX_BACKGROUND_OPERATIONS = 1;
/** PostgreSQL's error code when lock_timeout ends a wait. */
const LOCK_NOT_AVAILABLE = "55P03";

export class WatchAccountBusyError extends ConflictException {
	constructor() {
		super("Another Watch operation is in progress. Try again.");
	}
}

class WatchPoolBusyError extends ServiceUnavailableException {
	constructor() {
		super("Watch operations are busy. Try again shortly.");
	}
}

/** A checked-out connection owns the session lock until the callback settles.
 * Unlike a transaction advisory lock, a Prisma transaction timeout cannot release
 * it while a PDS request is still running. The application owns this small pool's
 * lifecycle; do not share it with Prisma's query pool. */
export class WatchAccountLock {
	private readonly logger = new Logger(WatchAccountLock.name);
	private remoteOperations = 0;
	/** Watches and content have separate mutexes, so each has its own queue: a
	 * slow List write must not hold up the same account's Watch. */
	private readonly foreground: Record<AccountLockScope, ForegroundWatchQueue>;
	constructor(
		private readonly pool: Pool,
		foregroundWaitMs = 30_000,
	) {
		const busy = () => new WatchAccountBusyError();
		this.foreground = {
			watches: new ForegroundWatchQueue(busy, foregroundWaitMs),
			// Adding many titles at once sends one request per title.
			content: new ForegroundWatchQueue(busy, foregroundWaitMs, 17),
		};
		if (
			!pool.options.query_timeout ||
			pool.options.query_timeout > 5000 ||
			pool.options.query_timeout < 0 ||
			!pool.options.connectionTimeoutMillis ||
			pool.options.connectionTimeoutMillis > 5000 ||
			pool.options.connectionTimeoutMillis < 0
		) {
			throw new Error(
				"Watch lock pool requires connection and query timeouts between 1 and 5000ms",
			);
		}
	}

	/**
	 * Serialize callers within this process. Across replicas, try the same
	 * PostgreSQL locks, but release the session between busy attempts so a
	 * waiter cannot consume the connection another account needs.
	 *
	 * Content writes wait inside PostgreSQL instead, for at most the lock timeout:
	 * only background work or another replica can hold the lock by then, and
	 * polling could keep losing to a privacy move that runs batch after batch.
	 */
	async runForegroundWrite<T>(
		ownerDid: string,
		operation: (signal: AbortSignal, withWrite: WithAccountWrite) => Promise<T>,
		operationName: string,
		admissionSignal?: AbortSignal,
		scope: AccountLockScope = "watches",
	): Promise<T> {
		const wait = scope === "content";
		return this.foreground[scope].run(
			ownerDid,
			async (deadline) => {
				let started = false;
				let lastBusy: Error = new WatchAccountBusyError();
				let backoffMs = 100;
				for (;;) {
					admissionSignal?.throwIfAborted();
					try {
						return await this.run(
							ownerDid,
							(signal, withWrite) => {
								admissionSignal?.throwIfAborted();
								if (performance.now() >= deadline) throw lastBusy;
								started = true;
								return operation(signal, withWrite);
							},
							{
								mode: "write",
								scope,
								wait,
								operationName,
								admissionSignal,
							},
						);
					} catch (error) {
						const remaining = deadline - performance.now();
						// Only retry before the callback and only for known contention.
						if (
							started ||
							!(
								error instanceof WatchPoolBusyError ||
								(!wait && error instanceof WatchAccountBusyError)
							) ||
							remaining <= 0
						)
							throw error;
						lastBusy = error;
						await sleep(
							Math.min(remaining, backoffMs + Math.random() * 50),
							undefined,
							{
								signal: admissionSignal,
							},
						);
						if (performance.now() >= deadline) throw lastBusy;
						backoffMs = Math.min(backoffMs * 2, 500);
					}
				}
			},
			admissionSignal,
		);
	}

	async run<T>(
		ownerDid: string,
		operation: (signal: AbortSignal, withWrite: WithAccountWrite) => Promise<T>,
		{
			wait = false,
			mode = "exclusive",
			scope = "watches",
			background = false,
			admissionSignal,
			operationName = "unspecified",
		}: {
			wait?: boolean;
			mode?: AccountLockMode;
			scope?: AccountLockScope;
			background?: boolean;
			admissionSignal?: AbortSignal;
			operationName?: string;
		} = {},
	): Promise<T> {
		const log = createAccountLockLog(this.logger, {
			ownerDid,
			operation: operationName,
			mode,
			scope,
		});
		// Inbound sync still needs an exclusive account lock, but has the same
		// lower pool priority as a snapshot. Leave the other connections to
		// foreground work and never add background work to a contended queue.
		// Queued foreground writes are invisible to PostgreSQL, so yield to them here.
		const remote =
			!wait && (background || mode === "shared" || scope === "content");
		const max = this.pool.options.max ?? 10;
		if (
			remote &&
			(this.foreground[scope].has(ownerDid) ||
				// The exclusive barrier would hold up both kinds of writes.
				(mode === "exclusive" && this.foreground.content.has(ownerDid)) ||
				this.remoteOperations >= Math.min(MAX_BACKGROUND_OPERATIONS, max - 1) ||
				this.pool.waitingCount > 0 ||
				(this.pool.totalCount >= max && this.pool.idleCount === 0))
		) {
			log("admission_busy");
			throw new WatchAccountBusyError();
		}
		// Give other accounts a bounded chance to use a released connection.
		// Pool connectionTimeoutMillis caps the wait; cap queue length as well.
		if (this.pool.waitingCount >= 16) {
			log("queue_full");
			throw new WatchPoolBusyError();
		}
		if (remote) this.remoteOperations++;
		const client = await this.pool.connect().catch((error: unknown) => {
			log("connection_failed");
			if (remote) this.remoteOperations--;
			if (
				error instanceof Error &&
				error.message === "timeout exceeded when trying to connect"
			)
				throw new WatchPoolBusyError();
			throw new ServiceUnavailableException(
				"Watch operations are busy. Try again shortly.",
			);
		});
		let acquired = false;
		let writeAcquired = false;
		let active = true;
		let broken = false;
		const controller = new AbortController();
		const onError = () => {
			log("connection_invalidated");
			broken = true;
			controller.abort(new Error("Watch operation lost its account lock"));
		};
		client.on("error", onError);
		// 252 excludes privacy changes/deletion. Content background work uses
		// a separate mutex so it cannot hold up interactive Watch writes.
		const writeNamespace = scope === "content" ? 254 : 253;
		// Always acquire in that order, on this same checked-out session.
		const shared = mode !== "exclusive";
		const acquire = async (namespace: number, sharedLock = false) => {
			log("acquiring", namespace, sharedLock);
			const suffix = sharedLock ? "_shared" : "";
			const { rows } = await client
				.query<{ acquired: boolean }>({
					text: wait
						? `SELECT pg_advisory_lock${suffix}(hashtextextended($1, ${namespace}))`
						: `SELECT pg_try_advisory_lock${suffix}(hashtextextended($1, ${namespace})) AS acquired`,
					values: [ownerDid],
				})
				.catch((error) => {
					// Acquisition timeouts have an unknown outcome: abort and discard the session.
					const timedOut =
						error instanceof Error &&
						(error.message === "Query read timeout" ||
							("code" in error && error.code === LOCK_NOT_AVAILABLE));
					log(
						"acquisition_failed",
						namespace,
						sharedLock,
						timedOut ? "query_timeout" : "db_error",
					);
					onError();
					if (wait && timedOut) throw new WatchAccountBusyError();
					throw error;
				});
			if (!wait && rows[0]?.acquired !== true) {
				log("busy", namespace, sharedLock);
				throw new WatchAccountBusyError();
			}
			log("acquired", namespace, sharedLock);
		};
		const advanceWriteGeneration = async () => {
			if (scope !== "watches") return;
			try {
				await client.query({
					text: 'UPDATE "User" SET "watchWriteGeneration" = "watchWriteGeneration" + 1 WHERE did = $1',
					values: [ownerDid],
				});
			} catch (error) {
				onError();
				throw error;
			}
		};
		const unlockWrite = async () => {
			if (!writeAcquired || broken) return;
			try {
				await client.query({
					text: `SELECT pg_advisory_unlock(hashtextextended($1, ${writeNamespace}))`,
					values: [ownerDid],
				});
				log("released", writeNamespace, false);
				writeAcquired = false;
			} catch (error) {
				onError();
				throw error;
			}
		};
		const withWrite: WithAccountWrite = async (work) => {
			if (!active) throw new Error("Account lock operation has ended");
			controller.signal.throwIfAborted();
			if (mode !== "shared") return work();
			await acquire(writeNamespace);
			writeAcquired = true;
			try {
				await advanceWriteGeneration();
				controller.signal.throwIfAborted();
				return await work();
			} finally {
				await unlockWrite();
			}
		};
		try {
			admissionSignal?.throwIfAborted();
			await acquire(252, shared);
			acquired = true;
			if (mode === "write") {
				await acquire(writeNamespace);
				writeAcquired = true;
				admissionSignal?.throwIfAborted();
				await advanceWriteGeneration();
			}
			controller.signal.throwIfAborted();
			const result = await operation(controller.signal, withWrite);
			if (broken) throw new Error("Watch operation lost its account lock");
			return result;
		} finally {
			active = false;
			try {
				await unlockWrite();
				if (acquired && !broken) {
					await client.query({
						text: `SELECT pg_advisory_unlock${shared ? "_shared" : ""}(hashtextextended($1, 252))`,
						values: [ownerDid],
					});
					log("released", 252, shared);
				}
			} catch {
				broken = true;
			}
			client.removeListener("error", onError);
			client.release(broken);
			log(broken ? "discarded" : "finished");
			if (remote) this.remoteOperations--;
		}
	}
}
