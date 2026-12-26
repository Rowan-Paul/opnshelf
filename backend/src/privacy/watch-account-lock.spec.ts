import { Logger } from "@nestjs/common";
import { requestContext } from "../common/request-id";
import { EventEmitter } from "node:events";
import type { Pool } from "pg";
import { WatchAccountBusyError, WatchAccountLock } from "./watch-account-lock";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

beforeEach(() =>
	vi.spyOn(Logger.prototype, "log").mockImplementation(() => {}),
);
afterEach(() => vi.restoreAllMocks());

function fixture() {
	const client = Object.assign(new EventEmitter(), {
		query: vi.fn(),
		release: vi.fn(),
	});
	const pool = {
		waitingCount: 0,
		idleCount: 1,
		totalCount: 1,
		options: { max: 2, query_timeout: 5000, connectionTimeoutMillis: 1000 },
		connect: vi.fn(async () => client),
	};
	return { client, pool, lock: new WatchAccountLock(pool as unknown as Pool) };
}
it("destroys a session when acquisition has an unknown outcome", async () => {
	const f = fixture();
	f.client.query.mockRejectedValue(new Error("query timeout"));
	const operation = vi.fn();
	await expect(f.lock.run("did:plc:owner", operation)).rejects.toThrow(
		"query timeout",
	);
	expect(operation).not.toHaveBeenCalled();
	expect(f.client.release).toHaveBeenCalledWith(true);
});
it("aborts the operation on connection loss and discards the session", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	await expect(
		f.lock.run("did:plc:owner", async (signal) => {
			f.client.emit("error", new Error("connection lost"));
			expect(signal.aborted).toBe(true);
		}),
	).rejects.toThrow("lost its account lock");
	expect(f.client.release).toHaveBeenCalledWith(true);
});
it("destroys the connection if unlocking fails", async () => {
	const f = fixture();
	f.client.query
		.mockResolvedValueOnce({ rows: [{ acquired: true }] })
		.mockRejectedValueOnce(new Error("timeout"));
	await expect(f.lock.run("did:plc:owner", async () => "saved")).resolves.toBe(
		"saved",
	);
	expect(f.client.release).toHaveBeenCalledWith(true);
});

it("admits another account through the bounded pool wait instead of rejecting immediately", async () => {
	const f = fixture();
	f.pool.idleCount = 0;
	f.pool.totalCount = 2;
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	await expect(
		f.lock.run("did:plc:another", async () => "saved"),
	).resolves.toBe("saved");
	expect(f.pool.connect).toHaveBeenCalledOnce();
});
it("keeps a connection available for foreground writes during inbound sync", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	const work = vi.fn(async () => "saved");
	const opts = { background: true, mode: "exclusive" } as const;

	// The inbound transfer uses an exclusive lock, but still shares the
	// same background admission limit as a remote snapshot.
	const transfer = f.lock.run("did:plc:import", work, opts);
	await expect(
		f.lock.run("did:plc:snapshot", work, { mode: "shared" }),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	await expect(
		f.lock.run("did:plc:viewer", work, { wait: true, mode: "write" }),
	).resolves.toBe("saved");
	await expect(transfer).resolves.toBe("saved");
	expect(f.pool.connect).toHaveBeenCalledTimes(2);
	expect(work).toHaveBeenCalledTimes(2);
});

it.each([
	{ mode: "shared" },
	{ mode: "write", scope: "content" },
	{ mode: "exclusive", background: true },
] as const)("does not queue background lock work: %j", async (options) => {
	const f = fixture();
	f.pool.waitingCount = 1;
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	f.pool.totalCount = 2;
	f.pool.idleCount = 0;
	const work = vi.fn(async () => "saved");
	await expect(
		f.lock.run("did:plc:background", work, options),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	expect(f.pool.connect).not.toHaveBeenCalled();
	expect(work).not.toHaveBeenCalled();
});

it("defers background work when all lock connections are already occupied", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	f.pool.totalCount = 2;
	f.pool.idleCount = 0;
	const work = vi.fn(async () => "saved");
	await expect(
		f.lock.run("did:plc:background", work, { mode: "shared" }),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	expect(f.pool.connect).not.toHaveBeenCalled();
});

it("bounds the queue without attempting a connection", async () => {
	const f = fixture();
	f.pool.waitingCount = 16;
	await expect(f.lock.run("did:plc:another", async () => {})).rejects.toThrow(
		"busy",
	);
	expect(f.pool.connect).not.toHaveBeenCalled();
});

it("queues interactive acquisition in PostgreSQL without retrying the operation", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{}] });
	const operation = vi.fn(async () => "saved");
	await expect(
		f.lock.run("did:plc:owner", operation, { wait: true }),
	).resolves.toBe("saved");
	expect(f.client.query.mock.calls[0][0].text).toBe(
		"SELECT pg_advisory_lock(hashtextextended($1, 252))",
	);
	expect(operation).toHaveBeenCalledOnce();
	expect(f.client.release).toHaveBeenCalledWith(false);
});

it("discards timed-out interactive acquisition without running a write", async () => {
	const f = fixture();
	f.client.query.mockRejectedValue(new Error("Query read timeout"));
	const operation = vi.fn();
	await expect(
		f.lock.run("did:plc:owner", operation, { wait: true }),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	expect(operation).not.toHaveBeenCalled();
	expect(f.client.release).toHaveBeenCalledWith(true);
});

it("lets background work yield immediately when the account is busy", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: false }] });
	const operation = vi.fn();
	await expect(f.lock.run("did:plc:owner", operation)).rejects.toBeInstanceOf(
		WatchAccountBusyError,
	);
	expect(operation).not.toHaveBeenCalled();
	expect(f.client.release).toHaveBeenCalledWith(false);
});

it("holds the privacy barrier while releasing the local write mutex before remote work", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	await f.lock.run(
		"did:plc:owner",
		async (_signal, withWrite) => {
			await withWrite(async () => "snapshot");
			expect(f.client.query.mock.calls.map(([query]) => query.text)).toEqual([
				"SELECT pg_try_advisory_lock_shared(hashtextextended($1, 252)) AS acquired",
				"SELECT pg_try_advisory_lock(hashtextextended($1, 253)) AS acquired",
				'UPDATE "User" SET "watchWriteGeneration" = "watchWriteGeneration" + 1 WHERE did = $1',
				"SELECT pg_advisory_unlock(hashtextextended($1, 253))",
			]);
		},
		{ mode: "shared" },
	);
	expect(f.pool.connect).toHaveBeenCalledOnce();
	expect(f.client.query.mock.calls.at(-1)?.[0].text).toBe(
		"SELECT pg_advisory_unlock_shared(hashtextextended($1, 252))",
	);
});

it("releases the shared barrier if another local write owns the mutex", async () => {
	const f = fixture();
	f.client.query
		.mockResolvedValueOnce({ rows: [{ acquired: true }] })
		.mockResolvedValueOnce({ rows: [{ acquired: false }] })
		.mockResolvedValue({ rows: [{}] });
	const operation = vi.fn();
	await expect(
		f.lock.run("did:plc:owner", operation, { mode: "write" }),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	expect(operation).not.toHaveBeenCalled();
	expect(f.client.query.mock.calls.at(-1)?.[0].text).toBe(
		"SELECT pg_advisory_unlock_shared(hashtextextended($1, 252))",
	);
	expect(f.client.release).toHaveBeenCalledWith(false);
});

it("aborts and discards the session if the scoped write mutex cannot be released", async () => {
	const f = fixture();
	f.client.query
		.mockResolvedValueOnce({ rows: [{ acquired: true }] })
		.mockResolvedValueOnce({ rows: [{ acquired: true }] })
		.mockRejectedValueOnce(new Error("unlock timeout"));
	const remote = vi.fn();
	await expect(
		f.lock.run(
			"did:plc:owner",
			async (signal, withWrite) => {
				try {
					await withWrite(async () => "snapshot");
				} catch (error) {
					expect(signal.aborted).toBe(true);
					throw error;
				}
				await remote();
			},
			{ mode: "shared" },
		),
	).rejects.toThrow("unlock timeout");
	expect(remote).not.toHaveBeenCalled();
	expect(f.client.release).toHaveBeenCalledWith(true);
});

it.each(["connect", "work"] as const)(
	"releases remote admission after a %s failure",
	async (failure) => {
		const f = fixture();
		f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
		if (failure === "connect")
			f.pool.connect.mockRejectedValueOnce(new Error("offline"));
		await expect(
			f.lock.run(
				"did:plc:owner",
				async () => {
					throw new Error("failed work");
				},
				{ mode: "shared" },
			),
		).rejects.toThrow();
		await expect(
			f.lock.run("did:plc:owner", async () => "retry", { mode: "shared" }),
		).resolves.toBe("retry");
	},
);

function capturedLogs() {
	const spy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
	return () => spy.mock.calls.map(([message]) => JSON.parse(message as string));
}

it("correlates the holder and a timed-out waiter across lock instances", async () => {
	const logs = capturedLogs();
	const holder = fixture();
	const waiter = fixture();
	holder.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	waiter.client.query.mockRejectedValue(new Error("Query read timeout"));
	await holder.lock.run(
		"did:plc:owner",
		async () => {
			await requestContext.run({ requestId: "request-123" }, async () => {
				await expect(
					waiter.lock.run("did:plc:owner", async () => {}, {
						wait: true,
						mode: "write",
						operationName: "watch.write",
					}),
				).rejects.toBeInstanceOf(WatchAccountBusyError);
			});
			expect(logs()).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						event: "account_lock.acquired",
						operation: "trakt.snapshot",
						namespace: 252,
						shared: false,
					}),
					expect.objectContaining({
						event: "account_lock.acquisition_failed",
						failure: "query_timeout",
						operation: "watch.write",
						requestId: "request-123",
						namespace: 252,
						shared: true,
					}),
				]),
			);
		},
		{ operationName: "trakt.snapshot" },
	);
	const acquired = logs().find(
		(entry) => entry.event === "account_lock.acquired",
	);
	const failed = logs().find(
		(entry) => entry.event === "account_lock.acquisition_failed",
	);
	expect(acquired.accountHash).toBe(failed.accountHash);
	expect(acquired.lockId).not.toBe(failed.lockId);
	expect(
		logs()
			.filter((entry) => entry.lockId === failed.lockId)
			.map((entry) => entry.event),
	).toEqual([
		"account_lock.acquiring",
		"account_lock.acquisition_failed",
		"account_lock.connection_invalidated",
		"account_lock.discarded",
	]);
	expect(
		logs().find((entry) => entry.event === "account_lock.released"),
	).toMatchObject({ lockId: acquired.lockId, namespace: 252 });
	expect(JSON.stringify(logs())).not.toContain("did:plc:owner");
});

it("logs each scoped write release before the shared operation finishes", async () => {
	const logs = capturedLogs();
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	await f.lock.run(
		"did:plc:owner",
		async (_signal, withWrite) => {
			await withWrite(async () => {});
			expect(logs().at(-1)).toMatchObject({
				event: "account_lock.released",
				namespace: 254,
			});
		},
		{ mode: "shared", scope: "content", operationName: "content.sync" },
	);
	expect(
		logs()
			.filter((entry) => entry.event === "account_lock.released")
			.map((entry) => entry.namespace),
	).toEqual([254, 252]);
	expect(new Set(logs().map((entry) => entry.lockId)).size).toBe(1);
});

it("does not report a successful release when unlocking fails", async () => {
	const logs = capturedLogs();
	const f = fixture();
	f.client.query
		.mockResolvedValueOnce({ rows: [{ acquired: true }] })
		.mockRejectedValueOnce(new Error("unlock timeout"));
	await f.lock.run("did:plc:owner", async () => {});
	expect(logs().some((entry) => entry.event === "account_lock.released")).toBe(
		false,
	);
	expect(logs().at(-1)).toMatchObject({ event: "account_lock.discarded" });
});

it("queues an episode-save burst without checking out duplicate account connections", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	const held = deferred<void>();
	const running = deferred<void>();
	const order: number[] = [];
	const owner = "did:plc:owner";
	const save = (number: number) =>
		f.lock.runForegroundWrite(
			owner,
			async () => {
				if (number === 0) {
					running.resolve();
					await held.promise;
				}
				order.push(number);
				return number;
			},
			"ShowsController.markWatched",
		);
	const first = save(0);
	await running.promise;
	const burst = Array.from({ length: 6 }, (_, index) => save(index + 1));
	expect(f.pool.connect).toHaveBeenCalledOnce();
	expect(order).toEqual([]);

	await expect(
		f.lock.runForegroundWrite(
			"did:plc:other",
			async () => "another account saved",
			"ShowsController.markWatched",
		),
	).resolves.toBe("another account saved");
	expect(f.pool.connect).toHaveBeenCalledTimes(2);

	held.resolve();
	await expect(Promise.all([first, ...burst])).resolves.toEqual([
		0, 1, 2, 3, 4, 5, 6,
	]);
	expect(order).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

it("releases the connection between cross-replica lock attempts", async () => {
	const f = fixture();
	f.client.query
		.mockResolvedValueOnce({ rows: [{ acquired: true }] })
		.mockResolvedValueOnce({ rows: [{ acquired: false }] })
		.mockResolvedValue({ rows: [{ acquired: true }] });
	const work = vi.fn(async () => "saved");
	f.pool.connect
		.mockImplementationOnce(async () => f.client)
		.mockImplementationOnce(async () => {
			expect(f.client.release).toHaveBeenCalledExactlyOnceWith(false);
			return f.client;
		});

	await expect(
		f.lock.runForegroundWrite("did:plc:owner", work, "watch.write"),
	).resolves.toBe("saved");
	expect(f.pool.connect).toHaveBeenCalledTimes(2);
	expect(work).toHaveBeenCalledOnce();
});

it("retries known connection-capacity waits before starting a Watch", async () => {
	const f = fixture();
	f.pool.connect.mockRejectedValueOnce(
		new Error("timeout exceeded when trying to connect"),
	);
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	const work = vi.fn(async () => "saved");

	await expect(
		f.lock.runForegroundWrite("did:plc:owner", work, "watch.write"),
	).resolves.toBe("saved");
	expect(f.pool.connect).toHaveBeenCalledTimes(2);
	expect(work).toHaveBeenCalledOnce();
});

it("does not replay a Watch whose callback failed", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	const work = vi.fn(async () => {
		throw new WatchAccountBusyError();
	});

	await expect(
		f.lock.runForegroundWrite("did:plc:owner", work, "watch.write"),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	expect(f.pool.connect).toHaveBeenCalledOnce();
	expect(work).toHaveBeenCalledOnce();
	await expect(
		f.lock.runForegroundWrite(
			"did:plc:owner",
			async () => "recovered",
			"watch.write",
		),
	).resolves.toBe("recovered");
});

it("removes a disconnected waiter without dropping the next save", async () => {
	const f = fixture();
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	const hold = deferred<string>();
	const disconnected = new AbortController();
	const work = vi.fn(async () => "must not run");
	const first = f.lock.runForegroundWrite(
		"did:plc:owner",
		() => hold.promise,
		"watch.write",
	);
	const cancelled = f.lock.runForegroundWrite(
		"did:plc:owner",
		work,
		"watch.write",
		disconnected.signal,
	);
	const last = f.lock.runForegroundWrite(
		"did:plc:owner",
		async () => "saved",
		"watch.write",
	);
	disconnected.abort(new Error("request disconnected"));
	await expect(cancelled).rejects.toThrow("request disconnected");
	expect(f.pool.connect).toHaveBeenCalledOnce();
	hold.resolve("first");
	await expect(Promise.all([first, last])).resolves.toEqual(["first", "saved"]);
	expect(work).not.toHaveBeenCalled();
	expect(f.pool.connect).toHaveBeenCalledTimes(2);
});

it("bounds a hot account's queue and expires waiters before writing", async () => {
	const f = fixture();
	const lock = new WatchAccountLock(f.pool as unknown as Pool, 50);
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	const hold = deferred<void>();
	const work = vi.fn(async () => "must not run");
	const first = lock.runForegroundWrite(
		"did:plc:owner",
		() => hold.promise,
		"watch.write",
	);
	const queued = Array.from({ length: 8 }, () =>
		lock.runForegroundWrite("did:plc:owner", work, "watch.write"),
	);
	const expired = Promise.allSettled(queued);

	await expect(
		lock.runForegroundWrite("did:plc:owner", work, "watch.write"),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	expect(await expired).toEqual(
		Array.from({ length: 8 }, () => ({
			status: "rejected",
			reason: expect.any(WatchAccountBusyError),
		})),
	);
	expect(work).not.toHaveBeenCalled();
	expect(f.pool.connect).toHaveBeenCalledOnce();

	hold.resolve();
	await first;
	await expect(
		lock.runForegroundWrite(
			"did:plc:owner",
			async () => "saved",
			"watch.write",
		),
	).resolves.toBe("saved");
});

describe("content writes", () => {
	const save = (
		lock: WatchAccountLock,
		owner: string,
		work: () => Promise<unknown>,
	) =>
		lock.runForegroundWrite(
			owner,
			work,
			"ListsController.addToList",
			undefined,
			"content",
		);

	it("lets one account hold one connection however many titles it adds at once", async () => {
		const f = fixture();
		f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
		const held = deferred<void>();
		const order: number[] = [];
		const burst = Array.from({ length: 18 }, (_, index) =>
			save(f.lock, "did:plc:owner", async () => {
				if (index === 0) await held.promise;
				order.push(index);
			}),
		);
		await expect(
			save(f.lock, "did:plc:other", async () => "saved"),
		).resolves.toBe("saved");
		expect(f.pool.connect).toHaveBeenCalledTimes(2);
		await expect(
			save(f.lock, "did:plc:owner", async () => {}),
		).rejects.toBeInstanceOf(WatchAccountBusyError);

		held.resolve();
		await Promise.all(burst);
		expect(order).toEqual(Array.from({ length: 18 }, (_, index) => index));
	});

	it("does not hold up a Watch of the same account", async () => {
		const f = fixture();
		f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
		const held = deferred<void>();
		const list = save(f.lock, "did:plc:owner", () => held.promise);
		await expect(
			f.lock.runForegroundWrite(
				"did:plc:owner",
				async () => "watched",
				"watch.write",
			),
		).resolves.toBe("watched");
		held.resolve();
		await list;
	});

	it.each([
		{ scope: "content", mode: "write" },
		{ background: true, mode: "exclusive" },
	] as const)("go before background work: %j", async (options) => {
		const f = fixture();
		f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
		const held = deferred<void>();
		const list = save(f.lock, "did:plc:owner", () => held.promise);
		const background = vi.fn(async () => {});
		await expect(
			f.lock.run("did:plc:owner", background, options),
		).rejects.toBeInstanceOf(WatchAccountBusyError);
		expect(background).not.toHaveBeenCalled();
		held.resolve();
		await list;
	});

	it("wait again when every connection is taken", async () => {
		const f = fixture();
		f.pool.connect.mockRejectedValueOnce(
			new Error("timeout exceeded when trying to connect"),
		);
		f.client.query.mockResolvedValue({ rows: [{}] });
		const work = vi.fn(async () => "saved");
		await expect(save(f.lock, "did:plc:owner", work)).resolves.toBe("saved");
		expect(work).toHaveBeenCalledOnce();
	});

	it("give up after one lock timeout, without writing", async () => {
		const f = fixture();
		f.client.query.mockRejectedValue(
			Object.assign(new Error("canceling statement due to lock timeout"), {
				code: "55P03",
			}),
		);
		const work = vi.fn();
		await expect(save(f.lock, "did:plc:owner", work)).rejects.toBeInstanceOf(
			WatchAccountBusyError,
		);
		expect(work).not.toHaveBeenCalled();
		expect(f.pool.connect).toHaveBeenCalledOnce();
		expect(f.client.release).toHaveBeenCalledWith(true);
	});
});

it("keeps background work at one connection in a larger pool", async () => {
	const f = fixture();
	f.pool.options.max = 5;
	f.client.query.mockResolvedValue({ rows: [{ acquired: true }] });
	const held = deferred<void>();
	const snapshot = f.lock.run("did:plc:first", () => held.promise, {
		mode: "shared",
	});
	await expect(
		f.lock.run("did:plc:second", async () => {}, { mode: "shared" }),
	).rejects.toBeInstanceOf(WatchAccountBusyError);
	expect(f.pool.connect).toHaveBeenCalledOnce();
	held.resolve();
	await snapshot;
});
