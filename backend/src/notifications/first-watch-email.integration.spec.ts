import { PrismaPg } from "@prisma/adapter-pg";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	deleteFixtureOwner,
	type FixtureOwner,
	fixtureOwner,
} from "../../test/db-fixtures";
import { mockEnvironment } from "../../test/env";
import { type Prisma, PrismaClient } from "../generated/client";
import { NotificationWorkerService } from "./notification-worker.service";

const url = process.env.FIRST_WATCH_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error(
		"First Watch email tests require a disposable local database",
	);

const HOUR = 3_600_000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR);
// A launch far in the future: rows of other suites are never eligible here.
const launch = new Date("2998-01-01T00:00:00.000Z");

describe.skipIf(!url)("First Watch email in PostgreSQL", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url, max: 5 }),
	});
	let owner: FixtureOwner;
	// Delivery reads every pending row, so keep it to this suite's User.
	const scoped = db.$extends({
		query: {
			notificationDelivery: {
				findMany: ({ args, query }) =>
					query({
						...args,
						where: { AND: [args.where ?? {}, { userDid: owner.did }] },
					}),
			},
		},
	});
	const email = { sendNotification: vi.fn() };
	const discover = { onboarding: vi.fn(), trending: vi.fn() };
	const worker = new NotificationWorkerService(
		scoped as never,
		email as never,
		mockEnvironment({
			PROVIDER_STATE_SECRET: "test-signing-secret",
			FIRST_WATCH_EMAIL_LAUNCH_AT: launch.toISOString(),
		}),
		{} as never,
		{} as never,
		discover as never,
	);

	beforeEach(() => {
		owner = fixtureOwner("first-watch");
		email.sendNotification.mockReset().mockResolvedValue(undefined);
		discover.onboarding.mockReset().mockResolvedValue({ items: [] });
		discover.trending.mockReset().mockResolvedValue({ items: [] });
	});
	afterEach(async () => {
		await deleteFixtureOwner(db, owner.did);
		await db.movie.deleteMany({ where: { movieId: owner.prefix } });
	});
	afterAll(() => db.$disconnect());

	const seed = (
		settings: Partial<Prisma.NotificationSettingsUncheckedCreateWithoutUserInput> = {},
		user: Partial<Prisma.UserCreateInput> = {},
	) =>
		db.user.create({
			data: {
				did: owner.did,
				handle: owner.handle,
				createdAt: launch,
				...user,
				notificationSettings: {
					create: {
						email: "old@example.com",
						emailVerifiedAt: hoursAgo(25),
						...settings,
					},
				},
			},
		});
	const logWatch = async () => {
		await db.movie.create({ data: { movieId: owner.prefix, title: "Movie" } });
		await db.trackedMovie.create({
			data: {
				rkey: "watch",
				uri: "at://watch",
				cid: "cid",
				userDid: owner.did,
				movieId: owner.prefix,
			},
		});
	};
	const deliveries = () =>
		db.notificationDelivery.findMany({ where: { userDid: owner.did } });
	const connection = (state: { status?: string; initialised?: boolean }) => ({
		integrationConnections: {
			create: { provider: "trakt", accountId: "1", username: "a", ...state },
		},
	});

	it("queues one email and sends it once across competing workers", async () => {
		await seed();
		await Promise.all([
			worker.queueFirstWatchEmails(),
			worker.queueFirstWatchEmails(),
		]);
		expect(await deliveries()).toHaveLength(1);
		await Promise.all([worker.deliverPending(), worker.deliverPending()]);
		await worker.queueFirstWatchEmails();
		await worker.deliverPending();
		expect(email.sendNotification).toHaveBeenCalledTimes(1);
	});

	it.each<[string, Parameters<typeof seed>]>([
		["an address younger than a day", [{ emailVerifiedAt: hoursAgo(23) }]],
		["no address", [{ email: null, emailVerifiedAt: null }]],
		[
			"an account from before launch",
			[{}, { createdAt: new Date("2997-12-31") }],
		],
		["an unsubscribed User", [{ emailOnboarding: false }]],
		[
			"every email category off",
			[
				{
					emailNewReleases: false,
					emailWatchlistReleases: false,
					emailNewSeasons: false,
					emailStats: false,
				},
			],
		],
		["an active Integration", [{}, connection({ status: "active" })]],
		[
			"a paused Integration that synced",
			[{}, connection({ initialised: true })],
		],
		[
			"a completed Letterboxd Transfer",
			[
				{},
				{ letterboxdTransfers: { create: { status: "completed", files: [] } } },
			],
		],
		[
			"a Watching Check-in",
			[
				{},
				{
					watchingCheckIn: {
						create: {
							rkey: "a",
							mediaId: "1",
							title: "Movie",
							startedAt: hoursAgo(1),
						},
					},
				},
			],
		],
	])("does not queue for %s", async (_, input) => {
		await seed(...input);
		await worker.queueFirstWatchEmails();
		expect(await deliveries()).toEqual([]);
	});

	it("does not queue once a Watch exists", async () => {
		await seed();
		await logWatch();
		await worker.queueFirstWatchEmails();
		expect(await deliveries()).toEqual([]);
	});

	it("skips a Watch logged while suggestions load", async () => {
		await seed();
		await worker.queueFirstWatchEmails();
		discover.trending.mockImplementation(async () => {
			await logWatch();
			return { items: [] };
		});
		await worker.deliverPending();
		expect(email.sendNotification).not.toHaveBeenCalled();
	});

	it("gives an address replaced during the batch its own day", async () => {
		await seed();
		await worker.queueFirstWatchEmails();
		const replace = (emailVerifiedAt: Date) =>
			db.notificationSettings.update({
				where: { userDid: owner.did },
				data: { email: "new@example.com", emailVerifiedAt },
			});
		const verifiedAt = new Date();
		discover.trending.mockImplementationOnce(async () => {
			await replace(verifiedAt);
			return { items: [] };
		});
		await worker.deliverPending();
		expect(email.sendNotification).not.toHaveBeenCalled();
		expect(await deliveries()).toMatchObject([
			{
				status: "pending",
				attempts: 0,
				nextAttemptAt: new Date(verifiedAt.getTime() + 24 * HOUR),
			},
		]);

		await replace(hoursAgo(25));
		await db.notificationDelivery.updateMany({
			where: { userDid: owner.did },
			data: { nextAttemptAt: hoursAgo(1) },
		});
		await worker.deliverPending();
		expect(email.sendNotification.mock.calls.map(([sent]) => sent.to)).toEqual([
			"new@example.com",
		]);
	});

	it("never resumes an interrupted send", async () => {
		await seed();
		await worker.queueFirstWatchEmails();
		await db.notificationDelivery.updateMany({
			where: { userDid: owner.did },
			data: { status: "sending", nextAttemptAt: hoursAgo(1) },
		});
		await worker.deliverPending();
		expect(email.sendNotification).not.toHaveBeenCalled();
	});
});
