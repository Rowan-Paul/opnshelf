import { parseEnvironment } from "../config/env.schema";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import type { MoviesService } from "../movies/movies.service";
import type { ShowsService } from "../shows/shows.service";
import { LibraryService } from "../library/library.service";
import { NotesService } from "../notes/notes.service";
import { ListsService } from "../lists/lists.service";
import { ownSessions } from "../../test/own-sessions";
import { privacyPdsFixture } from "../../test/privacy-pds";
import { dbDateFromNow } from "../common/time";
import { privacyRepositoryConfig } from "./privacy-category";
import { WatchAccountBusyError, WatchAccountLock } from "./watch-account-lock";
import { ContentPrivacyCoordinator } from "./content-privacy-coordinator";
import { ContentPrivacyProjection } from "./content-privacy-projection";
import { ContentPrivacyService } from "./content-privacy.service";
import { CONTENT_PRIVACY_THROTTLE_JOB } from "./content-privacy-throttle";

const url = process.env.WATCH_PRIVACY_TEST_DATABASE_URL;
if (url && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname))
	throw new Error("Use disposable local PostgreSQL");
const date = "2026-10-07T12:00:00.000Z";
const LIST = "xyz.opnshelf.list";
const ITEM = "xyz.opnshelf.list.item";
type Target = "private" | "public";
type Records = Map<string, { cid: string; value: Record<string, unknown> }>;
type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

function request(path: string, init?: RequestInit) {
	const endpoint = new URL(path, "http://pds.test");
	const params = init?.body
		? JSON.parse(String(init.body))
		: Object.fromEntries(endpoint.searchParams);
	return {
		method: endpoint.pathname.split(".").at(-1) ?? "",
		private: endpoint.pathname.includes(".space."),
		key: params.rkey ? `${params.collection}/${params.rkey}` : undefined,
	};
}
const refusal = (seconds: number) =>
	new Response(JSON.stringify({ error: "RateLimitExceeded" }), {
		status: 429,
		headers: { "retry-after": String(seconds) },
	});

describe.skipIf(!url)("content privacy batches on PostgreSQL", () => {
	let db: PrismaClient;
	let prisma: PrismaService;
	let pool: Pool;
	let locks: WatchAccountLock;
	let coordinator: ContentPrivacyCoordinator;
	const dids: string[] = [];
	const lockClient = `privacy-move-${process.pid}`;

	beforeAll(async () => {
		// The same pool sizes as the application.
		db = new PrismaClient({
			adapter: new PrismaPg({ connectionString: url, max: 3 }),
		});
		// Other suites use this database at the same time, and tick() takes the
		// oldest move of any account. Show it only the accounts of this file.
		prisma = db.$extends({
			query: {
				$queryRaw: ({ args, query }) => query(ownSessions(args, dids)),
				privacyScope: {
					findFirst: ({ args, query }) =>
						query({
							...args,
							where: { AND: [args.where ?? {}, { userDid: { in: dids } }] },
						}),
				},
			},
		}) as unknown as PrismaService;
		pool = new Pool({
			connectionString: url,
			application_name: lockClient,
			max: 2,
			query_timeout: 5000,
			connectionTimeoutMillis: 5000,
		});
		pool.on("error", () => undefined);
		locks = new WatchAccountLock(pool);
		coordinator = new ContentPrivacyCoordinator(prisma, locks);
		await db.movie.createMany({
			data: Array.from({ length: 20 }, (_, i) => ({
				movieId: `move-${i}`,
				title: "Move",
			})),
			skipDuplicates: true,
		});
	});
	afterEach(async () => {
		await db.backgroundJob.deleteMany({ where: { userDid: { in: dids } } });
		await db.user.deleteMany({ where: { did: { in: dids } } });
		dids.length = 0;
	});
	afterAll(async () => {
		await db.$disconnect();
		await pool.end();
	});

	/** One List in the source, known to Opnshelf, with a queued move. */
	async function account(items: number, target: Target = "private") {
		const did = `did:plc:move-${crypto.randomUUID()}`;
		dids.push(did);
		await db.user.create({
			data: {
				did,
				handle: `${crypto.randomUUID()}.test`,
				watchPrivacyEnabled: true,
			},
		});
		const pds = privacyPdsFixture(did, privacyRepositoryConfig("lists", "one"));
		await pds.session.fetchHandler("/xrpc/com.atproto.space.createSpace", {
			body: "{}",
		});
		const list = await db.list.create({
			data: { userDid: did, rkey: "one", uri: "local", name: "1", slug: "one" },
		});
		pds.seed(LIST, "one", {
			$type: LIST,
			name: "One",
			slug: "one",
			isDefault: false,
			createdAt: date,
		});
		const item = (i: number, listRkey = "one") => ({
			$type: ITEM,
			listRkey,
			mediaType: "movie",
			mediaId: `move-${i}`,
			createdAt: date,
			extension: { keep: i },
		});
		const addLocal = (rkey: string, i: number) =>
			db.listItem.create({
				data: {
					userDid: did,
					rkey,
					uri: "local",
					listId: list.id,
					mediaType: "movie",
					mediaId: `move-${i}`,
				},
			});
		for (let i = 0; i < items; i++) {
			pds.seed(ITEM, `item-${i}`, item(i));
			await addLocal(`item-${i}`, i);
		}
		if (target === "public") {
			for (const [key, record] of pds.publicRecords)
				pds.privateRecords.set(key, record);
			pds.publicRecords.clear();
		}
		const scope = await db.privacyScope.create({
			data: {
				userDid: did,
				key: "lists:one",
				category: "lists",
				listRkey: "one",
				managed: true,
				visibility: target === "private" ? "public" : "private",
				targetVisibility: target,
				migrationId: crypto.randomUUID(),
				totalRecords: items + 1,
				status: "queued",
			},
		});
		const [source, destination]: [Records, Records] =
			target === "private"
				? [pds.publicRecords, pds.privateRecords]
				: [pds.privateRecords, pds.publicRecords];
		return {
			did,
			pds,
			scope,
			target,
			source,
			destination,
			original: new Map(source),
			item,
			addLocal,
			state: () =>
				db.privacyScope.findUniqueOrThrow({ where: { id: scope.id } }),
		};
	}
	type Account = Awaited<ReturnType<typeof account>>;

	/** A new instance is what a restarted process has: nothing in memory. */
	function service(handlers: Record<string, Fetch>) {
		const movies = {
			getMovieByTMDBId: async (movieId: string) => ({ movieId }),
		} as unknown as MoviesService;
		const shows = {} as ShowsService;
		return new ContentPrivacyService(
			prisma,
			coordinator,
			locks,
			new ContentPrivacyProjection(
				prisma,
				new LibraryService(prisma, movies, shows),
				new NotesService(prisma),
				new ListsService(prisma, movies, shows, coordinator),
			),
			{
				restore: (async (did: string) => ({
					did,
					getTokenInfo: async () => ({
						scope: [
							privacyRepositoryConfig("lists", "one").scope,
							privacyRepositoryConfig("notes").scope,
						].join(" "),
					}),
					fetchHandler: async (path: string, init?: RequestInit) => {
						init?.signal?.throwIfAborted();
						return handlers[did](path, init);
					},
				})) as never,
			},
			parseEnvironment({}),
		);
	}

	/** Fail on the request that would break a promise, not only at the end. */
	function guarded(account: Account, inner?: Fetch): Fetch {
		return async (path, init) => {
			const { method, key, private: isPrivate } = request(path, init);
			if (
				method === "deleteRecord" &&
				key &&
				isPrivate === (account.target === "public") &&
				account.source.has(key)
			) {
				const [collection, rkey] = key.split("/");
				const receipt = await db.privacyCopy.findUnique({
					where: {
						scopeId_collection_rkey: {
							scopeId: account.scope.id,
							collection,
							rkey,
						},
					},
				});
				expect(receipt?.cid).toBe(account.source.get(key)?.cid);
				expect(account.destination.get(key)?.cid).toBe(receipt?.cid);
			}
			const response = await (inner ?? account.pds.session.fetchHandler)(
				path,
				init,
			);
			for (const [key, record] of account.original)
				expect(account.source.get(key) ?? account.destination.get(key)).toEqual(
					record,
				);
			// A List arrives before any of its items.
			if (account.original.has(`${LIST}/one`))
				if ([...account.destination.keys()].some((k) => k.startsWith(ITEM)))
					expect(account.destination.has(`${LIST}/one`)).toBe(true);
			return response;
		};
	}

	/** Retry like the User would, until the move is done. */
	async function finish(privacy: ContentPrivacyService, account: Account) {
		for (let run = 0; run < 30; run++) {
			const { status, targetVisibility } = await account.state();
			if (!targetVisibility) break;
			if (status === "failed")
				await db.privacyScope.update({
					where: { id: account.scope.id },
					data: { status: "queued", error: null },
				});
			await privacy.runMigration(account.scope.id);
		}
		const state = await account.state();
		expect(state.visibility).toBe(account.target);
		expect(state.targetVisibility).toBeNull();
		expect(account.source.size).toBe(0);
		expect(new Map([...account.destination].sort())).toEqual(
			new Map([...account.original].sort()),
		);
		expect(
			await db.privacyCopy.count({ where: { scopeId: account.scope.id } }),
		).toBe(0);
	}

	it("reads the complete source only for the last records and to prove that it is empty", async () => {
		const one = await account(11);
		const listed: boolean[] = [];
		const privacy = service({
			[one.did]: guarded(one, async (path, init) => {
				const { method, private: isPrivate } = request(path, init);
				if (method === "listRecords" && !isPrivate)
					listed.push(one.source.size > 0);
				return one.pds.session.fetchHandler(path, init);
			}),
		});
		for (const copied of [5, 10, 12]) {
			await privacy.runMigration(one.scope.id);
			expect(one.source.size).toBe(12 - copied);
			expect(
				await db.privacyCopy.count({ where: { scopeId: one.scope.id } }),
			).toBe(copied);
			expect((await one.state()).totalRecords).toBe(12);
		}
		// Two collections, only for the last two records.
		expect(listed).toEqual([true, true]);
		await finish(privacy, one);
		// Two collections, before and after indexing.
		expect(listed.slice(2)).toEqual([false, false, false, false]);
	});

	it("treats local rows as hints: finds unknown records, skips stale rows, and leaves other Lists alone", async () => {
		const one = await account(6);
		// Only on the PDS.
		for (const i of [6, 7]) one.pds.seed(ITEM, `unknown-${i}`, one.item(i));
		for (const key of ["unknown-6", "unknown-7"])
			one.original.set(
				`${ITEM}/${key}`,
				one.source.get(`${ITEM}/${key}`) as never,
			);
		// Only in the database, sorted before every real item.
		for (const i of [8, 9, 10, 11, 12, 13]) await one.addLocal(`a-${i}`, i);
		// Local row says this List, the stored record says another one.
		one.pds.seed(ITEM, "b-moved", one.item(14, "other"));
		await one.addLocal("b-moved", 14);
		const moved = one.source.get(`${ITEM}/b-moved`);

		const privacy = service({
			[one.did]: async (path, init) => {
				const { method, key } = request(path, init);
				if (key === `${ITEM}/b-moved`) expect(method).toBe("getRecord");
				return one.pds.session.fetchHandler(path, init);
			},
		});
		let runs = 0;
		while ((await one.state()).targetVisibility) {
			expect(++runs).toBeLessThan(10);
			await privacy.runMigration(one.scope.id);
		}
		expect([...one.source]).toEqual([[`${ITEM}/b-moved`, moved]]);
		expect(new Map([...one.destination].sort())).toEqual(
			new Map([...one.original].sort()),
		);
	});

	it.each(
		(["private", "public"] as const).flatMap((target) =>
			(["lost", "dropped", "refused", "lock"] as const).map(
				(kind) => [target, kind] as const,
			),
		),
	)(
		"recovers at every request while moving to %s (request %s)",
		async (target, kind) => {
			const probe = await account(3, target);
			let requests = 0;
			const counting = service({
				[probe.did]: async (path, init) => {
					requests++;
					return guarded(probe)(path, init);
				},
			});
			await finish(counting, probe);
			expect(requests).toBeGreaterThan(40);
			for (let at = 1; at <= requests; at++) {
				const one = await account(3, target);
				let seen = 0;
				let failedMethod = "";
				const failing: Fetch = async (path, init) => {
					const current = ++seen;
					if (current !== at) return guarded(one)(path, init);
					failedMethod = request(path, init).method;
					if (kind === "refused") return refusal(1);
					if (kind === "lost") throw new Error("connection lost");
					if (kind === "lock") {
						await db.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${lockClient}`;
						await new Promise<void>((resolve) => {
							if (init?.signal?.aborted) resolve();
							init?.signal?.addEventListener("abort", () => resolve(), {
								once: true,
							});
						});
					}
					// The PDS did the work, but nobody heard about it.
					await guarded(one)(path, { ...init, signal: undefined });
					throw new Error("connection dropped");
				};
				const first = service({ [one.did]: failing });
				let failed = false;
				for (let run = 0; run < 5 && !failed; run++)
					await first.runMigration(one.scope.id).catch(() => {
						failed = true;
					});
				// A create whose answer was lost is checked and accepted at once.
				expect(failed).toBe(
					!(kind === "dropped" && failedMethod === "createRecord"),
				);
				// Nothing keeps running after the failed run released the lock.
				const settled = seen;
				await finish(service({ [one.did]: guarded(one) }), one);
				expect(seen).toBe(settled);
			}
		},
		120_000,
	);

	it.each(["private", "public"] as const)(
		"moves the List first after a crash between the List and its items, to %s",
		async (target) => {
			for (const crash of ["createRecord", "deleteRecord"]) {
				const one = await account(3, target);
				let crashed = false;
				const privacy = service({
					[one.did]: async (path, init) => {
						if (crashed) throw new Error("process is gone");
						const { method, key } = request(path, init);
						expect(key?.startsWith(ITEM) && method !== "getRecord").not.toBe(
							true,
						);
						const response = await guarded(one)(path, init);
						if (method === crash) crashed = true;
						return response;
					},
				});
				await expect(privacy.runMigration(one.scope.id)).rejects.toThrow(
					"process is gone",
				);
				expect([...one.destination.keys()]).toEqual([`${LIST}/one`]);
				// A killed process leaves "running", not "failed".
				await db.privacyScope.update({
					where: { id: one.scope.id },
					data: { status: "running", error: null },
				});
				await finish(service({ [one.did]: guarded(one) }), one);
			}
		},
	);

	it("reads the complete source once for records that only exist on the PDS", async () => {
		const one = await account(18);
		await db.listItem.deleteMany({ where: { userDid: one.did } });
		const listed: number[] = [];
		const privacy = service({
			[one.did]: guarded(one, async (path, init) => {
				const { method, private: isPrivate } = request(path, init);
				if (method === "listRecords" && !isPrivate)
					listed.push(one.source.size);
				return one.pds.session.fetchHandler(path, init);
			}),
		});
		await finish(privacy, one);
		// Two collections each: to find the records, to fill the last batch with
		// the remaining four, and twice to prove that the source is empty.
		expect(listed).toEqual([19, 19, 4, 4, 0, 0, 0, 0]);
	});

	it.each(
		(["private", "public"] as const).flatMap((target) =>
			(["before its deletion", "after a crash"] as const).map(
				(when) => [target, when] as const,
			),
		),
	)(
		"reports an item that changes List while it moves to %s, %s",
		async (target, when) => {
			const one = await account(3, target);
			const key = `${ITEM}/item-1`;
			const changed = { cid: "changed", value: one.item(1, "other") };
			let receipts = 0;
			const handler: Fetch = async (path, init) => {
				const {
					method,
					key: requested,
					private: isPrivate,
				} = request(path, init);
				if (receipts < 0) throw new Error("process is gone");
				const toSource = isPrivate === (target === "public");
				// The last request that can still see the change: the conditional
				// public deletion, or the read before a private one (ADR 0048).
				const last = target === "private" ? "deleteRecord" : "getRecord";
				const copied =
					method === last && requested === key && toSource && !receipts
						? await db.privacyCopy.count({
								where: { scopeId: one.scope.id, rkey: "item-1" },
							})
						: 0;
				if (copied) {
					receipts = copied;
					one.source.set(key, changed);
					if (when === "after a crash") {
						receipts = -1;
						throw new Error("process is gone");
					}
				}
				return one.pds.session.fetchHandler(path, init);
			};
			await expect(
				service({ [one.did]: handler }).runMigration(one.scope.id),
			).rejects.toThrow();
			expect(receipts).not.toBe(0);
			await db.privacyScope.update({
				where: { id: one.scope.id },
				data: { status: "running", error: null },
			});
			const resumed = service({ [one.did]: one.pds.session.fetchHandler });
			await expect(resumed.runMigration(one.scope.id)).rejects.toThrow(
				"Both copies were preserved",
			);
			expect(await one.state()).toMatchObject({
				status: "failed",
				targetVisibility: target,
			});
			expect(one.source.get(key)).toEqual(changed);
			expect(one.destination.get(key)).toEqual(one.original.get(key));
		},
	);

	it("reports a conflict without hiding or stopping the other records", async () => {
		const one = await account(9);
		await service({ [one.did]: guarded(one) }).runMigration(one.scope.id);
		const key = `${ITEM}/item-5`;
		const edited = { cid: "edited", value: one.item(19) };
		one.destination.set(key, edited);
		await expect(
			service({ [one.did]: one.pds.session.fetchHandler }).runMigration(
				one.scope.id,
			),
		).rejects.toThrow("Both copies were preserved");
		const state = await one.state();
		expect(state.status).toBe("failed");
		expect(state.error).toContain("changed in another app");
		expect(state.visibility).toBe("public");
		// item-4 and item-6 to item-8 of the same batch are done.
		expect([...one.source.keys()]).toEqual([key]);
		expect(one.destination.get(key)).toEqual(edited);
		expect(one.source.get(key)).toEqual(one.original.get(key));
	});

	it("keeps the account lock until every started move has settled", async () => {
		const one = await account(9);
		const quiet = service({ [one.did]: guarded(one) });
		await quiet.runMigration(one.scope.id);
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let waiting!: () => void;
		const reached = new Promise<void>((resolve) => {
			waiting = resolve;
		});
		let failed!: () => void;
		const failure = new Promise<void>((resolve) => {
			failed = resolve;
		});
		const run = service({
			[one.did]: async (path, init) => {
				const { method, key } = request(path, init);
				if (method === "createRecord" && key?.endsWith("item-4")) {
					failed();
					throw new Error("connection lost");
				}
				if (method === "createRecord" && key?.endsWith("item-5")) {
					waiting();
					await held;
				}
				return guarded(one)(path, init);
			},
		}).runMigration(one.scope.id);
		const outcome = run.then(
			() => "resolved",
			() => "rejected",
		);
		await Promise.all([reached, failure]);
		expect(
			await Promise.race([
				outcome,
				new Promise((resolve) => setTimeout(() => resolve("open"), 200)),
			]),
		).toBe("open");
		// Without the lock, sync would refuse with another error.
		await expect(quiet.sync(one.scope.id)).rejects.toBeInstanceOf(
			WatchAccountBusyError,
		);
		release();
		expect(await outcome).toBe("rejected");
		expect(one.source.has(`${ITEM}/item-5`)).toBe(false);
		await finish(service({ [one.did]: guarded(one) }), one);
	});

	describe("when the PDS limits requests", () => {
		const job = (did: string) =>
			db.backgroundJob.findFirst({
				where: { userDid: did, type: CONTENT_PRIVACY_THROTTLE_JOB },
			});
		const elapse = (did: string) =>
			db.backgroundJob.updateMany({
				where: { userDid: did, type: CONTENT_PRIVACY_THROTTLE_JOB },
				data: { nextRunAt: dbDateFromNow(-1000) },
			});
		it("waits as asked across a restart, without the lock and without blocking another account", async () => {
			const one = await account(3);
			const two = await account(3);
			const calls: string[] = [];
			let refuse = true;
			const handlers = {
				[one.did]: async (path: string, init?: RequestInit) => {
					calls.push(path);
					return refuse ? refusal(600) : guarded(one)(path, init);
				},
				[two.did]: guarded(two),
			};
			await service(handlers).tick();
			expect(calls).toHaveLength(1);
			expect(await one.state()).toMatchObject({
				status: "queued",
				error: null,
			});
			const deadline = (await job(one.did))?.nextRunAt;
			expect(deadline && deadline > dbDateFromNow(590_000)).toBe(true);
			await expect(
				coordinator.write(one.did, "notes", undefined, async () => "saved"),
			).resolves.toBe("saved");
			for (let tick = 0; tick < 5; tick++) await service(handlers).tick();
			expect((await two.state()).visibility).toBe("private");
			expect(calls).toHaveLength(1);
			refuse = false;
			await elapse(one.did);
			for (let tick = 0; tick < 5; tick++) await service(handlers).tick();
			expect((await one.state()).visibility).toBe("private");
			expect(one.source.size).toBe(0);
			expect(await job(one.did)).toBeNull();
		});

		it("keeps moving when the allowance is smaller than one batch", async () => {
			const one = await account(9);
			let allowance = 0;
			const handler: Fetch = async (path, init) =>
				allowance-- > 0 ? guarded(one)(path, init) : refusal(1);
			let runs = 0;
			while ((await one.state()).targetVisibility) {
				expect(++runs).toBeLessThan(30);
				expect((await one.state()).status).toBe("queued");
				await elapse(one.did);
				allowance = 20;
				await service({ [one.did]: handler }).tick();
			}
			expect(one.source.size).toBe(0);
			expect(one.destination.size).toBe(10);
		});

		it("stops all moves of the account when it is refused every time", async () => {
			const one = await account(3);
			const other = await db.privacyScope.create({
				data: {
					userDid: one.did,
					key: "notes",
					category: "notes",
					targetVisibility: "private",
					migrationId: crypto.randomUUID(),
					totalRecords: 0,
					status: "queued",
				},
			});
			let refused = 0;
			const handlers = {
				[one.did]: async () => {
					refused++;
					return refusal(300);
				},
			};
			for (let tick = 0; tick < 20; tick++) {
				await elapse(one.did);
				await service(handlers).tick();
			}
			expect(refused).toBe(5);
			for (const id of [one.scope.id, other.id])
				expect(
					await db.privacyScope.findUniqueOrThrow({ where: { id } }),
				).toMatchObject({
					status: "failed",
					visibility: "public",
					targetVisibility: "private",
					error: expect.stringContaining("Retry later"),
				});
			expect(await job(one.did)).toBeNull();
			expect(new Map(one.source)).toEqual(one.original);
			await finish(service({ [one.did]: guarded(one) }), one);
		});

		it("does not wait longer than a day", async () => {
			const one = await account(3);
			await service({ [one.did]: async () => refusal(90_000) }).tick();
			expect((await one.state()).status).toBe("failed");
			expect(await job(one.did)).toBeNull();
		});

		it("pauses while the PDS reports that little of the allowance is left", async () => {
			const one = await account(9);
			const handler: Fetch = async (path, init) => {
				const response = await guarded(one)(path, init);
				response.headers.set("ratelimit-limit", "3000");
				response.headers.set("ratelimit-remaining", "599");
				response.headers.set("ratelimit-reset", "120");
				return response;
			};
			await service({ [one.did]: handler }).tick();
			await service({ [one.did]: handler }).tick();
			expect(one.source.size).toBe(5);
			await elapse(one.did);
			await service({ [one.did]: handler }).tick();
			expect(one.source.size).toBe(0);
		});
	});
});
