import { parseEnvironment } from "../config/env.schema";
import { Logger } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { ownSessions } from "../../test/own-sessions";
import { privacyPdsFixture } from "../../test/privacy-pds";
import { dbDateFromNow } from "../common/time";
import { PrismaClient } from "../generated/client";
import type { MoviesService } from "../movies/movies.service";
import { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import type { ContentPrivacyProjection } from "../privacy/content-privacy-projection";
import { ContentPrivacyService } from "../privacy/content-privacy.service";
import { privacyRepositoryConfig } from "../privacy/privacy-category";
import type { RetiredSettingsCleanup } from "../privacy/retired-settings-cleanup";
import { WatchAccountLock } from "../privacy/watch-account-lock";
import { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import { WatchPrivacyService } from "../privacy/watch-privacy.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { ShowsService } from "../shows/shows.service";
import { BackgroundJobWorkerService } from "./background-job-worker.service";
import type { UserDeletionService } from "./user-deletion.service";

const url = process.env.WATCH_PRIVACY_TEST_DATABASE_URL;
if (url && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname))
	throw new Error("Use disposable local PostgreSQL");

describe.skipIf(!url)("background worker with a disconnected account", () => {
	let db: PrismaClient;
	let prisma: PrismaService;
	let pool: Pool;
	let locks: WatchAccountLock;
	const dids: string[] = [];
	const sessions = new Map<string, unknown>();
	const restore = vi.fn(async (did: string) => sessions.get(did));
	const settingsTick = vi.fn(async () => {});
	const logged = vi.fn();

	beforeAll(() => {
		db = new PrismaClient({
			adapter: new PrismaPg({ connectionString: url, max: 3 }),
		});
		// The worker takes the oldest due row of any account, and other suites use
		// this database at the same time. Show it only the accounts of this file.
		prisma = db.$extends({
			query: {
				$queryRaw: ({ args, query }) => query(ownSessions(args, dids)),
				watchPrivacyMigration: {
					findFirst: ({ args, query }) =>
						query({
							...args,
							where: { AND: [args.where ?? {}, { userDid: { in: dids } }] },
						}),
				},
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
			max: 2,
			query_timeout: 5000,
			connectionTimeoutMillis: 5000,
		});
		locks = new WatchAccountLock(pool);
	});
	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(Logger.prototype, "error").mockImplementation(logged);
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await db.authSession.deleteMany({ where: { userDid: { in: dids } } });
		await db.watchPrivacyMigration.deleteMany({
			where: { userDid: { in: dids } },
		});
		await db.backgroundJob.deleteMany({ where: { userDid: { in: dids } } });
		await db.user.deleteMany({ where: { did: { in: dids } } });
		dids.length = 0;
		sessions.clear();
	});
	afterAll(async () => {
		await db.$disconnect();
		await pool.end();
	});

	/** Private Watches and Notes, last attempted `minutes` ago. */
	async function account(minutes: number) {
		const did = `did:plc:worker-${crypto.randomUUID()}`;
		const attempted = dbDateFromNow(-minutes * 60_000);
		dids.push(did);
		await db.user.create({
			data: {
				did,
				handle: `${crypto.randomUUID()}.test`,
				watchPrivacyEnabled: true,
				watchPrivacyManaged: true,
				watchVisibility: "private",
				watchSyncAttemptedAt: attempted,
				watchSyncError: "Watch sync paused.",
				privacyScopes: {
					create: {
						key: "notes",
						category: "notes",
						managed: true,
						visibility: "private",
						syncAttemptedAt: attempted,
						error: "Sync paused.",
					},
				},
			},
		});
		const state = async () => {
			const user = await db.user.findUniqueOrThrow({
				where: { did },
				include: { privacyScopes: true },
			});
			return {
				visibility: user.watchVisibility,
				watches: { at: user.watchSyncAttemptedAt, error: user.watchSyncError },
				notes: {
					at: user.privacyScopes[0]?.syncAttemptedAt,
					error: user.privacyScopes[0]?.error,
				},
			};
		};
		return { did, attempted, state };
	}
	async function signIn(did: string, expiresInMs = 60_000) {
		await db.authSession.create({
			data: {
				userDid: did,
				sessionData: "{}",
				deviceId: crypto.randomUUID(),
				expiresAt: dbDateFromNow(expiresInMs),
			},
		});
	}
	async function authorize(did: string) {
		const watches = privacyPdsFixture(did, privacyRepositoryConfig("watches"));
		await watches.session.fetchHandler("/xrpc/com.atproto.space.createSpace", {
			body: "{}",
		});
		const scope = (["watches", "notes"] as const)
			.map((category) => privacyRepositoryConfig(category).scope)
			.join(" ");
		sessions.set(did, {
			...watches.session,
			getTokenInfo: async () => ({ scope }),
		});
	}

	function worker() {
		const auth = { restore } as never;
		const service = new BackgroundJobWorkerService(
			{
				reapStaleRunningJobs: async () => {},
				processNextDeletionJob: async () => {},
			} as unknown as UserDeletionService,
			new WatchPrivacyService(
				prisma,
				new WatchPrivacyCoordinator(prisma, locks),
				auth,
				{} as MoviesService,
				{} as ShowsService,
				parseEnvironment({}),
			),
			new ContentPrivacyService(
				prisma,
				new ContentPrivacyCoordinator(prisma, locks),
				locks,
				{
					index: async () => {},
					reconcile: async () => {},
				} as unknown as ContentPrivacyProjection,
				auth,
				parseEnvironment({}),
			),
			{ tick: settingsTick } as unknown as RetiredSettingsCleanup,
		);
		return () => (service as unknown as { tick(): Promise<void> }).tick();
	}

	it.each(["no session", "an expired session"])(
		"waits for reconnection with %s, while others sync",
		async (kind) => {
			const away = await account(20);
			if (kind === "an expired session") await signIn(away.did, -1000);
			const here = await account(10);
			await signIn(here.did);
			await authorize(here.did);
			const before = await away.state();

			await worker()();

			expect(logged).not.toHaveBeenCalled();
			expect(settingsTick).toHaveBeenCalledTimes(1);
			expect(restore).not.toHaveBeenCalledWith(away.did);
			expect(await away.state()).toEqual(before);
			expect(await here.state()).toMatchObject({
				watches: { error: null },
				notes: { error: null },
			});

			await signIn(away.did);
			await authorize(away.did);
			await worker()();
			expect(await away.state()).toMatchObject({
				visibility: "private",
				watches: { error: null },
				notes: { error: null },
			});
		},
	);

	it("records the failure of a session that cannot be restored and goes on", async () => {
		const refused = await account(20);
		await signIn(refused.did);

		await worker()();

		expect(logged).not.toHaveBeenCalled();
		expect(settingsTick).toHaveBeenCalledTimes(1);
		const { watches, notes } = await refused.state();
		expect(watches.error).toContain("Authorize Private data access");
		expect(notes.error).toContain("Reauthorize Private data access");
		expect(watches.at?.getTime()).toBeGreaterThan(refused.attempted.getTime());
	});

	it("tries a session that the PDS refuses once, then waits for a new one", async () => {
		const refused = await account(20);
		await signIn(refused.did);
		// The OAuth client deletes a refused session from the store.
		restore.mockImplementationOnce(async (did) => {
			await db.authSession.deleteMany({ where: { userDid: did } });
			return undefined;
		});
		const due = { watchSyncAttemptedAt: refused.attempted };

		await worker()();
		await db.user.update({ where: { did: refused.did }, data: due });
		await worker()();
		expect(restore).toHaveBeenCalledTimes(1);

		await signIn(refused.did);
		await authorize(refused.did);
		await worker()();
		expect(await refused.state()).toMatchObject({
			watches: { error: null },
			notes: { error: null },
		});
	});

	it("stops a privacy change without authorization and still syncs another account", async () => {
		const away = await account(20);
		const { id } = await db.backgroundJob.create({
			data: {
				type: "watch_privacy",
				userDid: away.did,
				status: "queued",
				watchPrivacyMigration: {
					create: {
						userDid: away.did,
						sourceVisibility: "private",
						targetVisibility: "public",
					},
				},
			},
		});
		const here = await account(10);
		await signIn(here.did);
		await authorize(here.did);

		await worker()();

		expect(logged).not.toHaveBeenCalled();
		expect(
			await db.backgroundJob.findUniqueOrThrow({ where: { id } }),
		).toMatchObject({
			status: "failed",
			lastError: expect.stringContaining("Reconnect and retry"),
		});
		expect((await away.state()).visibility).toBe("private");
		expect((await here.state()).watches.error).toBeNull();
	});
});
