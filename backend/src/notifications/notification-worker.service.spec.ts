import assert from "node:assert/strict";
import { mockEnvironment } from "../../test/env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailNotSentError } from "../email/email.service";
import { NotificationWorkerService } from "./notification-worker.service";
import {
	cancelSyncRateLimitWarnings,
	RATE_LIMIT_PENDING,
	RATE_LIMIT_SENDING,
	syncErrorNotification,
} from "./sync-error-notification";

describe("NotificationWorkerService", () => {
	const user = {
		timezone: "Europe/Amsterdam",
		watchCountry: "NL",
		handle: "alice.test",
	};
	const settings = {
		userDid: "did:plc:alice",
		nextQueueAt: new Date("2026-09-28T07:00:00.000Z"),
		user,
		email: "alice@example.com",
		emailVerifiedAt: new Date(),
		emailNewReleases: true,
		emailWatchlistReleases: false,
		emailNewSeasons: false,
		emailStats: false,
		pushNewReleases: false,
		pushWatchlistReleases: false,
		pushNewSeasons: false,
		pushStats: false,
		pushSyncErrors: true,
	};
	const prisma = {
		$transaction: vi.fn(
			async (run: (tx: unknown) => unknown): Promise<unknown> => run(prisma),
		),
		integrationConnection: {
			findMany: vi.fn(),
			findFirst: vi.fn(),
			updateMany: vi.fn(),
		},
		notificationCollection: { upsert: vi.fn() },
		notificationSettings: {
			findMany: vi.fn(),
			findFirst: vi.fn(),
			updateMany: vi.fn(),
		},
		pushDevice: { findMany: vi.fn(), findUnique: vi.fn() },
		notificationDelivery: {
			findFirst: vi.fn(),
			upsert: vi.fn(),
			createMany: vi.fn(),
			findMany: vi.fn(),
			updateMany: vi.fn(),
			update: vi.fn(),
		},
		listItem: { findMany: vi.fn() },
		season: { findMany: vi.fn() },
		trackedMovie: { findMany: vi.fn() },
		trackedEpisode: { findMany: vi.fn(), count: vi.fn().mockResolvedValue(3) },
	};
	const email = { sendNotification: vi.fn() };
	const config = mockEnvironment({
		PROVIDER_STATE_SECRET: "test-signing-secret",
		BACKEND_PUBLIC_URL: "https://api.example.com",
		FRONTEND_URL: "https://staging.opnshelf.xyz",
	});
	const movies = { discoverReleasesBetween: vi.fn() };
	const shows = { discoverPremieresBetween: vi.fn() };
	const discover = { onboarding: vi.fn(), trending: vi.fn() };
	const worker = new NotificationWorkerService(
		prisma as never,
		email as never,
		config as never,
		movies as never,
		shows as never,
		discover as never,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		prisma.integrationConnection.findMany.mockResolvedValue([]);
		prisma.integrationConnection.updateMany.mockResolvedValue({ count: 1 });
		prisma.notificationCollection.upsert.mockImplementation(({ create }) =>
			Promise.resolve({ id: "collection-1", ...create }),
		);
		prisma.trackedMovie.findMany.mockResolvedValue([
			{
				watchedDate: new Date("2026-09-22T12:00:00Z"),
				movie: { movieId: "42", title: "A Movie", posterPath: null },
			},
		]);
		prisma.trackedEpisode.findMany.mockResolvedValue([
			{
				watchedDate: new Date("2026-09-23T12:00:00Z"),
				show: { showId: "24", title: "A Show", posterPath: null },
				seasonNumber: 1,
				episodeNumber: 2,
			},
		]);
		prisma.trackedEpisode.count.mockResolvedValue(3);
		prisma.notificationSettings.findMany.mockResolvedValue([settings]);
		prisma.notificationSettings.updateMany.mockResolvedValue({ count: 1 });
		prisma.pushDevice.findMany.mockResolvedValue([]);
		prisma.notificationDelivery.upsert.mockResolvedValue({});
		prisma.notificationDelivery.findMany.mockResolvedValue([]);
		prisma.notificationDelivery.findFirst.mockResolvedValue({ id: "delivery" });
		prisma.notificationDelivery.updateMany.mockResolvedValue({ count: 1 });
		prisma.notificationDelivery.update.mockResolvedValue({});
		email.sendNotification.mockResolvedValue(undefined);

		prisma.listItem.findMany.mockResolvedValue([]);
		movies.discoverReleasesBetween.mockResolvedValue([
			{ id: 42, title: "A Movie" },
		]);
		shows.discoverPremieresBetween.mockResolvedValue([
			{ id: 24, name: "A Show" },
		]);
	});

	describe("sync health push notifications", () => {
		const connection = {
			id: "connection-1",
			userDid: settings.userDid,
			provider: "trakt",
			status: "active",
			lastError: "Provider unavailable",
			failingSince: new Date(Date.now() - 20 * 60_000),
		};

		it("loads devices once per page and keeps each warning with its owner", async () => {
			prisma.integrationConnection.findMany.mockResolvedValue([
				connection,
				{ ...connection, id: "second", userDid: "other", provider: "popfeed" },
			]);
			prisma.pushDevice.findMany.mockResolvedValue([
				{ userDid: "other", token: "second-device" },
				{ userDid: connection.userDid, token: "first-device" },
			]);
			await worker.queueSyncErrors();
			expect(prisma.pushDevice.findMany).toHaveBeenCalledTimes(1);
			expect(
				prisma.notificationDelivery.upsert.mock.calls.map(([args]) => [
					args.create.userDid,
					args.create.channel,
					args.create.url,
				]),
			).toEqual([
				[connection.userDid, "push:first-device", "/integrations/trakt"],
				["other", "push:second-device", "/integrations/popfeed"],
			]);
		});

		it("waits out the retry window for errors but not for reconnection", async () => {
			prisma.pushDevice.findMany.mockResolvedValue([
				{ userDid: connection.userDid, token: "device" },
			]);
			const recent = { ...connection, failingSince: new Date() };
			prisma.integrationConnection.findMany.mockResolvedValue([recent]);
			await worker.queueSyncErrors();
			expect(prisma.notificationDelivery.upsert).not.toHaveBeenCalled();
			prisma.integrationConnection.findMany.mockResolvedValue([
				{ ...recent, status: "reconnect" },
			]);
			await worker.queueSyncErrors();
			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledOnce();
		});

		it("deduplicates retries, distinguishes reconnection, and resets per failure episode", async () => {
			const queued = new Map<string, unknown>();
			prisma.notificationDelivery.upsert.mockImplementation(
				({ where, create }) => {
					const key = JSON.stringify(where);
					if (!queued.has(key)) queued.set(key, create);
					return Promise.resolve({});
				},
			);
			prisma.pushDevice.findMany.mockResolvedValue([
				{ userDid: connection.userDid, token: "device" },
			]);
			prisma.integrationConnection.findMany.mockResolvedValue([connection]);
			await worker.queueSyncErrors();
			await worker.queueSyncErrors();
			expect(prisma.pushDevice.findMany).toHaveBeenCalledWith({
				select: { userDid: true, token: true },
				where: {
					userDid: { in: [connection.userDid] },
					user: { notificationSettings: { is: { pushSyncErrors: true } } },
				},
			});
			expect(queued.size).toBe(1);
			expect([...queued.values()][0]).toMatchObject({
				channel: "push:device",
				category: "SyncErrors",
				url: "/integrations/trakt",
				title: "Trakt Sync could not finish",
			});
			prisma.integrationConnection.findMany.mockResolvedValue([
				{ ...connection, status: "reconnect" },
			]);
			await worker.queueSyncErrors();
			expect(queued.size).toBe(2);
			// A reconnect or successful run clears the error; the next failure
			// is a new episode even if no run succeeded in between.
			prisma.integrationConnection.findMany.mockResolvedValue([
				{ ...connection, failingSince: new Date(Date.now() - 16 * 60_000) },
			]);
			await worker.queueSyncErrors();
			expect(queued.size).toBe(3);
			expect(email.sendNotification).not.toHaveBeenCalled();
		});

		it.each(["paused", "disconnected", "active"])(
			"ignores a %s connection without an error",
			async (status) => {
				prisma.integrationConnection.findMany.mockResolvedValue([
					{ ...connection, status, lastError: null },
				]);
				await worker.queueSyncErrors();
				expect(prisma.notificationDelivery.upsert).not.toHaveBeenCalled();
			},
		);

		it("warns about a Bingers connection that needs reconnecting", async () => {
			prisma.pushDevice.findMany.mockResolvedValue([
				{ userDid: connection.userDid, token: "device" },
			]);
			prisma.integrationConnection.findMany.mockResolvedValue([
				{
					...connection,
					provider: "bingers",
					status: "reconnect",
					lastError: null,
				},
			]);
			await worker.queueSyncErrors();
			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({
						title: "Bingers Sync needs reconnecting",
						url: "/integrations/bingers",
					}),
				}),
			);
		});

		it("links Popfeed reconnection to Popfeed and requires a registered device", async () => {
			prisma.integrationConnection.findMany.mockResolvedValue([
				{
					...connection,
					provider: "popfeed",
					status: "reconnect",
					lastError: null,
				},
			]);
			await worker.queueSyncErrors();
			expect(prisma.notificationDelivery.upsert).not.toHaveBeenCalled();
			prisma.pushDevice.findMany.mockResolvedValue([
				{ userDid: connection.userDid, token: "device" },
			]);
			await worker.queueSyncErrors();
			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({
						title: "Popfeed Sync needs reconnecting",
						url: "/integrations/popfeed",
					}),
				}),
			);
		});

		it.each([
			"active",
			"paused",
			"disconnected",
			"deleted",
			"recovered",
			"other-user",
			"disabled",
		])(
			"suppresses queued delivery when the connection is %s",
			async (state) => {
				const event = syncErrorNotification(connection);
				assert(event);
				prisma.notificationDelivery.findMany.mockResolvedValue([
					{
						id: "delivery",
						userDid: connection.userDid,
						channel: "push:device",
						category: "SyncErrors",
						eventKey: event.key,
						status: "pending",
						attempts: 0,
						nextAttemptAt: new Date(),
						user: {
							notificationSettings: {
								...settings,
								pushSyncErrors: state !== "disabled",
							},
						},
					},
				]);
				prisma.pushDevice.findUnique.mockResolvedValue({
					userDid: state === "other-user" ? "someone-else" : connection.userDid,
				});
				prisma.integrationConnection.findFirst.mockResolvedValue(
					state === "deleted"
						? null
						: {
								...connection,
								status: ["paused", "disconnected"].includes(state)
									? state
									: "active",
								lastError: state === "active" ? null : connection.lastError,
								failingSince:
									state === "recovered"
										? new Date(Date.now() - 16 * 60_000)
										: connection.failingSince,
							},
				);
				const fetch = vi
					.spyOn(globalThis, "fetch")
					.mockResolvedValue(
						new Response(JSON.stringify({ data: { status: "ok" } })),
					);
				await worker.deliverPending();
				expect(fetch).not.toHaveBeenCalled();
				fetch.mockRestore();
			},
		);

		it.each(["ordinary", "recovered", "reconnected after disconnect"])(
			"delivers operational push without media categories (rate limit: %s)",
			async (scenario) => {
				const rateLimited = scenario !== "ordinary";
				if (scenario === "reconnected after disconnect")
					prisma.notificationDelivery.findFirst.mockResolvedValueOnce(null);
				const event = syncErrorNotification(
					rateLimited
						? {
								...connection,
								failingSince: new Date(),
								lastError: "Rate limit reached. Sync will retry.",
							}
						: connection,
				);
				assert(event);
				prisma.notificationDelivery.findMany.mockResolvedValue([
					{
						id: "delivery",
						userDid: connection.userDid,
						channel: "push:device",
						category: "SyncErrors",
						eventKey: event.key,
						status: rateLimited ? RATE_LIMIT_PENDING : "pending",
						attempts: 0,
						title: event.title,
						body: event.body,
						url: event.path,
						nextAttemptAt: new Date(),
						user: { notificationSettings: settings },
					},
				]);
				prisma.pushDevice.findUnique.mockResolvedValue({
					userDid: connection.userDid,
				});
				prisma.integrationConnection.findFirst.mockResolvedValue(
					rateLimited ? { ...connection, lastError: null } : connection,
				);
				const fetch = vi
					.spyOn(globalThis, "fetch")
					.mockResolvedValue(
						new Response(JSON.stringify({ data: { status: "ok" } })),
					);
				await worker.deliverPending();
				if (scenario === "reconnected after disconnect")
					expect(fetch).not.toHaveBeenCalled();
				else
					expect(fetch).toHaveBeenCalledWith(
						"https://exp.host/--/api/v2/push/send",
						expect.objectContaining({
							body: expect.stringContaining('"path":"/integrations/trakt"'),
						}),
					);
				expect(email.sendNotification).not.toHaveBeenCalled();
				fetch.mockRestore();
			},
		);

		it("queues the persisted 429 after recovery and retries if device enqueue fails", async () => {
			const failingSince = new Date();
			prisma.integrationConnection.findMany.mockResolvedValue([
				{
					...connection,
					lastError: null,
					failingSince: null,
					pendingRateLimitWarnings: [failingSince],
				},
			]);
			prisma.pushDevice.findMany.mockResolvedValue([{ token: "device" }]);
			prisma.notificationDelivery.upsert.mockRejectedValueOnce(
				new Error("fan-out failed"),
			);
			await worker.queueRateLimitWarnings();
			expect(prisma.$transaction).toHaveBeenCalledOnce();
			expect(prisma.integrationConnection.updateMany).toHaveBeenLastCalledWith({
				where: {
					id: connection.id,
					status: "active",
					pendingRateLimitWarnings: { equals: [failingSince] },
				},
				data: { pendingRateLimitWarnings: [] },
			});
			await worker.queueRateLimitWarnings();
			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledTimes(2);
			expect(prisma.notificationDelivery.upsert).toHaveBeenLastCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({
						status: RATE_LIMIT_PENDING,
						channel: "push:device",
						eventKey: `sync:${connection.id}:${failingSince.toISOString()}:rate-limit`,
					}),
				}),
			);
		});

		it("does not fan out a warning if a disconnect invalidates its claim", async () => {
			prisma.integrationConnection.findMany.mockResolvedValue([
				{
					...connection,
					pendingRateLimitWarnings: [new Date()],
				},
			]);
			prisma.integrationConnection.updateMany.mockResolvedValue({ count: 0 });
			await worker.queueRateLimitWarnings();
			expect(prisma.pushDevice.findMany).not.toHaveBeenCalled();
			expect(prisma.notificationDelivery.upsert).not.toHaveBeenCalled();
		});

		it("cancels rate-limit device jobs when disconnecting", async () => {
			await cancelSyncRateLimitWarnings(prisma as never, connection);
			expect(prisma.notificationDelivery.updateMany).toHaveBeenCalledWith({
				where: {
					userDid: connection.userDid,
					category: "SyncErrors",
					eventKey: {
						startsWith: `sync:${connection.id}:`,
						endsWith: ":rate-limit",
					},
					status: { in: [RATE_LIMIT_PENDING, RATE_LIMIT_SENDING] },
				},
				data: { status: "cancelled" },
			});
		});
	});

	describe("startup with a schedule saved by an older deployment", () => {
		let nextQueueAt: Date;
		const queuedEvents = new Set<string>();
		const startedWorkers: NotificationWorkerService[] = [];

		beforeEach(() => {
			vi.useFakeTimers();
			nextQueueAt = new Date("2026-09-26T07:00:00.000Z");
			queuedEvents.clear();
			// Unlike the normal fixtures, honor the persisted due-time filter.
			prisma.notificationSettings.findMany.mockImplementation(({ where }) =>
				Promise.resolve(
					nextQueueAt <= where.nextQueueAt.lte
						? [{ ...settings, nextQueueAt }]
						: [],
				),
			);
			prisma.notificationSettings.updateMany.mockImplementation(
				({ where, data }) => {
					const matches =
						where.nextQueueAt instanceof Date
							? nextQueueAt.getTime() === where.nextQueueAt.getTime()
							: nextQueueAt > where.nextQueueAt.gt;
					if (matches) nextQueueAt = data.nextQueueAt;
					return Promise.resolve({ count: Number(matches) });
				},
			);
			prisma.notificationDelivery.upsert.mockImplementation(
				({ create, update }) => {
					// A repeated event must preserve the existing delivery.
					expect(update).toEqual({});
					queuedEvents.add(create.eventKey);
					return Promise.resolve({});
				},
			);
		});

		afterEach(() => {
			for (const instance of startedWorkers) instance.onModuleDestroy();
			startedWorkers.length = 0;
			vi.useRealTimers();
			vi.resetAllMocks();
		});

		async function startWorker(now: string) {
			vi.setSystemTime(new Date(now));
			const instance = new NotificationWorkerService(
				{
					...prisma,
					movie: { findMany: vi.fn().mockResolvedValue([]) },
					show: { findMany: vi.fn().mockResolvedValue([]) },
				} as never,
				email as never,
				config as never,
				movies as never,
				shows as never,
				discover as never,
			);
			startedWorkers.push(instance);
			instance.onModuleInit();
			await vi.advanceTimersByTimeAsync(0);
			return instance;
		}

		it("replaces Saturday's cached check and queues Friday's digest at 18:00", async () => {
			await startWorker("2026-09-25T13:57:00.000Z");
			expect(queuedEvents.size).toBe(0);
			expect(nextQueueAt).toEqual(new Date("2026-09-25T16:00:00.000Z"));
			await vi.advanceTimersByTimeAsync(125 * 60_000);
			expect([...queuedEvents]).toEqual(["new-releases:2026-09-21:NL"]);
			expect(nextQueueAt).toEqual(new Date("2026-09-26T07:00:00.000Z"));
		});

		it("recovers on a Friday evening restart without replacing an existing event", async () => {
			const first = await startWorker("2026-09-25T18:00:00.000Z");
			expect([...queuedEvents]).toEqual(["new-releases:2026-09-21:NL"]);
			first.onModuleDestroy();
			await startWorker("2026-09-25T18:01:00.000Z");
			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledTimes(2);
			expect(queuedEvents.size).toBe(1);
			await vi.advanceTimersByTimeAsync(5 * 60_000);
			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledTimes(2);
		});

		it("retries startup reconciliation after a transient database failure", async () => {
			prisma.notificationSettings.updateMany.mockRejectedValueOnce(
				new Error("database unavailable"),
			);
			await startWorker("2026-09-25T18:00:00.000Z");
			expect(queuedEvents.size).toBe(0);
			await vi.advanceTimersByTimeAsync(5 * 60_000);
			expect([...queuedEvents]).toEqual(["new-releases:2026-09-21:NL"]);
		});
	});

	it("queues the Monday–Sunday release digest on Friday at 18:00 local time", async () => {
		await worker.queueDueEvents(new Date("2026-10-02T16:00:00.000Z"));
		expect(movies.discoverReleasesBetween).toHaveBeenCalledWith(
			"2026-09-28",
			"2026-10-04",
			"NL",
		);
		expect(prisma.notificationDelivery.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				create: expect.objectContaining({
					channel: "email",
					eventKey: "new-releases:2026-09-28:NL",
					body: "A Movie and A Show. Take a look.",
					url: "/discover/collections/collection-1",
				}),
			}),
		);
		expect(prisma.notificationSettings.updateMany).toHaveBeenCalledWith({
			where: { userDid: settings.userDid, nextQueueAt: settings.nextQueueAt },
			data: { nextQueueAt: new Date("2026-10-03T07:00:00.000Z") },
		});
	});

	it.each([
		["2026-10-02T06:00:00.000Z", "2026-10-02T07:00:00.000Z"],
		["2026-10-02T07:00:00.000Z", "2026-10-02T16:00:00.000Z"],
		["2026-10-02T15:59:00.000Z", "2026-10-02T16:00:00.000Z"],
		["2026-10-30T08:00:00.000Z", "2026-10-30T17:00:00.000Z"],
	])(
		"waits for Friday evening while preserving the morning run at %s",
		async (now, next) => {
			await worker.queueDueEvents(new Date(now));
			expect(movies.discoverReleasesBetween).not.toHaveBeenCalled();
			expect(prisma.notificationSettings.updateMany).toHaveBeenCalledWith(
				expect.objectContaining({ data: { nextQueueAt: new Date(next) } }),
			);
		},
	);

	it("keeps weekly stats on Monday morning without a release digest", async () => {
		prisma.notificationSettings.findMany.mockResolvedValue([
			{ ...settings, emailStats: true },
		]);
		await worker.queueDueEvents(new Date("2026-09-28T07:00:00.000Z"));
		expect(movies.discoverReleasesBetween).not.toHaveBeenCalled();
		expect(prisma.notificationDelivery.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				create: expect.objectContaining({
					category: "Stats",
					eventKey: "stats:weekly:2026-09-28",
					url: "/discover/collections/collection-1",
				}),
			}),
		);
		expect(prisma.trackedMovie.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					watchedDate: {
						gte: new Date("2026-09-20T22:00:00.000Z"),
						lt: new Date("2026-09-27T22:00:00.000Z"),
					},
				}),
			}),
		);
	});

	it("uses the user's Friday even when UTC is already Saturday", async () => {
		prisma.notificationSettings.findMany.mockResolvedValue([
			{ ...settings, user: { ...user, timezone: "America/Los_Angeles" } },
		]);
		await worker.queueDueEvents(new Date("2026-10-03T01:00:00.000Z"));
		expect(movies.discoverReleasesBetween).toHaveBeenCalledWith(
			"2026-09-28",
			"2026-10-04",
			"NL",
		);
		expect(prisma.notificationSettings.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: { nextQueueAt: new Date("2026-10-03T16:00:00.000Z") },
			}),
		);
	});

	it("keeps monthly and yearly stats on January 1 at 09:00, even on Friday", async () => {
		prisma.notificationSettings.findMany.mockResolvedValue([
			{ ...settings, emailStats: true },
		]);
		await worker.queueDueEvents(new Date("2027-01-01T08:00:00.000Z"));
		expect(movies.discoverReleasesBetween).not.toHaveBeenCalled();
		for (const period of ["monthly", "yearly"]) {
			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({
						eventKey: `stats:${period}:2027-01-01`,
					}),
				}),
			);
		}
	});

	it("queries only accounts due at this tick", async () => {
		prisma.notificationSettings.findMany.mockResolvedValue([]);
		const now = new Date("2026-09-28T08:00:00.000Z");
		await worker.queueDueEvents(now);
		expect(prisma.notificationSettings.findMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: { nextQueueAt: { lte: now } } }),
		);
		expect(prisma.pushDevice.findMany).not.toHaveBeenCalled();
	});

	it("retries an account when event queuing fails", async () => {
		prisma.pushDevice.findMany.mockRejectedValue(
			new Error("database unavailable"),
		);
		await worker.queueDueEvents(new Date("2026-09-28T08:00:00.000Z"));
		expect(prisma.notificationSettings.updateMany).not.toHaveBeenCalled();
	});

	it("does not send the general digest on Tuesday", async () => {
		await worker.queueDueEvents(new Date("2026-09-29T08:00:00.000Z"));
		expect(movies.discoverReleasesBetween).not.toHaveBeenCalled();
		expect(prisma.notificationDelivery.upsert).not.toHaveBeenCalled();
	});

	it.each(["movie", "show"] as const)(
		"names a single Watchlist %s release in email and push titles",
		async (mediaType) => {
			prisma.notificationSettings.findMany.mockResolvedValue([
				{
					...settings,
					emailNewReleases: false,
					emailWatchlistReleases: true,
					pushWatchlistReleases: true,
				},
			]);
			prisma.pushDevice.findMany.mockResolvedValue([{ token: "device" }]);
			const isMovie = mediaType === "movie";
			const title = isMovie ? "A Movie" : "A Show";
			prisma.listItem.findMany.mockResolvedValue([
				{
					movie: isMovie ? { movieId: "42", title, posterPath: null } : null,
					show: isMovie ? null : { showId: "42", title, posterPath: null },
				},
			]);

			await worker.queueDueEvents(new Date("2026-09-29T08:00:00.000Z"));

			expect(prisma.notificationDelivery.upsert).toHaveBeenCalledTimes(2);
			for (const channel of ["email", "push:device"]) {
				expect(prisma.notificationDelivery.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						create: expect.objectContaining({
							channel,
							category: "WatchlistReleases",
							eventKey: "watchlist:2026-09-29",
							title: `${title} releases today`,
							body: "From your Watchlist. Take a look.",
							url: isMovie ? "/movies/42/a-movie" : "/shows/42/a-show",
						}),
					}),
				);
			}
		},
	);

	it("keeps the first Watchlist release for each path in selection order", async () => {
		prisma.notificationSettings.findMany.mockResolvedValue([
			{ ...settings, emailNewReleases: false, emailWatchlistReleases: true },
		]);
		const show = { showId: "42", title: "A Show", posterPath: null };
		prisma.listItem.findMany.mockResolvedValue([
			{ movie: null, show: { ...show, overview: "First season" } },
			{
				movie: { movieId: "42", title: "A Movie", posterPath: null },
				show: null,
			},
			{ movie: null, show: { ...show, overview: "Later episode" } },
		]);
		await worker.queueDueEvents(new Date("2026-09-29T08:00:00Z"));
		const saved = prisma.notificationCollection.upsert.mock.calls[0][0].create;
		expect(saved.items).toEqual([
			expect.objectContaining({
				path: "/shows/42/a-show",
				overview: "First season",
			}),
			expect.objectContaining({ path: "/movies/42/a-movie", overview: "" }),
		]);
		expect(
			prisma.notificationDelivery.upsert.mock.calls[0][0].create,
		).toMatchObject({
			title: "2 from your Watchlist release today",
			body: "A Show and A Movie. Take a look.",
			url: "/discover/collections/collection-1",
		});
	});

	describe("first Watch email", () => {
		const enabledWorker = new NotificationWorkerService(
			prisma as never,
			email as never,
			{
				...config,
				FIRST_WATCH_EMAIL_LAUNCH_AT: "2026-12-01T00:00:00Z",
			} as never,
			movies as never,
			shows as never,
			discover as never,
		);
		beforeEach(() => {
			prisma.notificationDelivery.findMany.mockResolvedValue([
				{
					id: "delivery-1",
					userDid: settings.userDid,
					channel: "email",
					category: "Onboarding",
					status: "pending",
					attempts: 0,
					nextAttemptAt: new Date("2026-12-28T08:00:00.000Z"),
					title: "Log your first movie on Opnshelf",
					body: "Body",
					url: null,
					user: { notificationSettings: settings },
				},
			]);
			prisma.notificationDelivery.updateMany.mockResolvedValue({ count: 1 });
			prisma.notificationSettings.findFirst.mockResolvedValue({
				email: settings.email,
				emailVerifiedAt: new Date("2020-01-01T00:00:00.000Z"),
			});
			email.sendNotification.mockResolvedValue(undefined);
			const title = (
				id: number,
				media_type: string,
				name: string,
				release_date = "2020-01-01",
			) => ({
				release_date,
				id,
				media_type,
				title: name,
				poster_path: `/${id}.jpg`,
			});
			discover.onboarding.mockResolvedValue({
				items: [
					title(1, "tv", "A Show"),
					title(3, "movie", "New Movie"),
					title(2, "movie", "Tom & Jerry"),
				],
			});
			discover.trending.mockResolvedValue({
				items: [
					title(4, "movie", "Unreleased", "9999-01-01"),
					title(3, "movie", "New Movie"),
				],
			});
		});
		const lastStatus = () =>
			prisma.notificationDelivery.updateMany.mock.lastCall?.[0].data.status;

		it("queues and sends nothing while switched off", async () => {
			await worker.queueFirstWatchEmails();
			await worker.deliverPending();
			expect(prisma.notificationSettings.findMany).not.toHaveBeenCalled();
			expect(email.sendNotification).not.toHaveBeenCalled();
		});

		it("suggests known movies, then released trending titles, without repeats", async () => {
			await enabledWorker.deliverPending();
			const { html, text } = email.sendNotification.mock.calls[0][0];
			expect(html).toContain("Tom &amp; Jerry");
			expect(html.match(/image\.tmdb\.org/g)).toHaveLength(2);
			expect(text).toContain("/movies/2/tom-and-jerry");
			expect(text.indexOf("/movies/2/")).toBeLessThan(
				text.indexOf("Trending this week"),
			);
			expect(text.indexOf("/movies/3/")).toBeGreaterThan(
				text.indexOf("Trending this week"),
			);
		});

		it("still sends without suggestions when TMDB is down", async () => {
			discover.onboarding.mockRejectedValue(new Error("down"));
			discover.trending.mockRejectedValue(new Error("down"));
			await enabledWorker.deliverPending();
			const { html } = email.sendNotification.mock.calls[0][0];
			expect(html).not.toContain("Trending this week");
			expect(html).toContain("/search?type=movies");
			expect(lastStatus()).toBe("sent");
		});

		it("links to movie search, every import source and its own unsubscribe page", async () => {
			await enabledWorker.deliverPending();
			const sent = email.sendNotification.mock.calls[0][0];
			for (const body of [sent.text, sent.html]) {
				expect(body).toContain("/search?type=movies");
				expect(body).toContain("/letterboxd-transfer");
				for (const id of ["trakt", "popfeed", "bingers"])
					expect(body).toContain(`/integrations/${id}`);
				expect(body).toContain("/notifications/unsubscribe?token=");
			}
			expect(lastStatus()).toBe("sent");
		});

		it("skips someone who is no longer eligible at send time", async () => {
			prisma.notificationSettings.findFirst.mockResolvedValue(null);
			await enabledWorker.deliverPending();
			expect(email.sendNotification).not.toHaveBeenCalled();
			expect(lastStatus()).toBe("sent");
		});

		it("retries a refused send but never an unclear one", async () => {
			email.sendNotification.mockRejectedValueOnce(
				new EmailNotSentError("HTTP 429"),
			);
			await enabledWorker.deliverPending();
			expect(lastStatus()).toBe("pending");

			email.sendNotification.mockRejectedValueOnce(new Error("timeout"));
			await enabledWorker.deliverPending();
			expect(lastStatus()).toBe("failed");
		});
	});

	it("links notification emails to a sign-in-free unsubscribe page", async () => {
		prisma.notificationDelivery.findMany.mockResolvedValue([
			{
				id: "delivery-1",
				userDid: settings.userDid,
				channel: "email",
				category: "NewReleases",
				status: "pending",
				attempts: 0,
				nextAttemptAt: new Date("2026-09-28T08:00:00.000Z"),
				title: "New releases",
				body: "A Movie and A Show. Take a look.",
				url: null,
				user: { notificationSettings: settings },
			},
		]);

		await worker.deliverPending();

		expect(email.sendNotification).toHaveBeenCalledWith(
			expect.objectContaining({
				text: expect.stringContaining(
					"Unsubscribe: https://api.example.com/notifications/unsubscribe?token=",
				),
			}),
		);
	});
	it("keeps the saved selection and copy when catalog ordering changes on a retry", async () => {
		let saved: unknown;
		prisma.notificationCollection.upsert.mockImplementation(
			({ create, update }) => {
				expect(update).toEqual({});
				saved ??= { id: "saved", ...create };
				return Promise.resolve(saved);
			},
		);
		await worker.queueDueEvents(new Date("2026-10-02T16:00:00Z"));
		movies.discoverReleasesBetween.mockResolvedValue([
			{ id: 99, title: "Changed catalog" },
		]);
		await worker.queueDueEvents(new Date("2026-10-02T16:05:00Z"));
		expect(
			prisma.notificationDelivery.upsert.mock.calls.at(-1)?.[0].create,
		).toMatchObject({
			body: "A Movie and A Show. Take a look.",
			url: "/discover/collections/saved",
			collectionId: "saved",
		});
	});

	it.each([1, 2])(
		"routes %i Watchlist releases to the matching destination",
		async (count) => {
			prisma.notificationSettings.findMany.mockResolvedValue([
				{ ...settings, emailNewReleases: false, emailWatchlistReleases: true },
			]);
			prisma.listItem.findMany.mockResolvedValue(
				Array.from({ length: count }, (_, i) => ({
					movie: {
						movieId: String(i + 1),
						title: `Movie ${i + 1}`,
						posterPath: null,
						overview: "Story",
					},
					show: null,
				})),
			);
			await worker.queueDueEvents(new Date("2026-09-29T07:00:00Z"));
			expect(
				prisma.notificationDelivery.upsert.mock.calls[0][0].create.url,
			).toBe(
				count === 1
					? "/movies/1/movie-1"
					: "/discover/collections/collection-1",
			);
		},
	);
	it("shares one collection across email and every push device", async () => {
		prisma.notificationSettings.findMany.mockResolvedValue([
			{ ...settings, pushNewReleases: true },
		]);
		prisma.pushDevice.findMany.mockResolvedValue([
			{ token: "first" },
			{ token: "second" },
		]);
		await worker.queueDueEvents(new Date("2026-10-02T16:00:00Z"));
		expect(prisma.notificationCollection.upsert).toHaveBeenCalledTimes(1);
		expect(
			prisma.notificationDelivery.upsert.mock.calls.map(([args]) => ({
				channel: args.create.channel,
				url: args.create.url,
			})),
		).toEqual([
			{ channel: "email", url: "/discover/collections/collection-1" },
			{ channel: "push:first", url: "/discover/collections/collection-1" },
			{ channel: "push:second", url: "/discover/collections/collection-1" },
		]);
	});
	it.each([1, 2])(
		"keeps season detail links for %i returning shows",
		async (count) => {
			prisma.notificationSettings.findMany.mockResolvedValue([
				{ ...settings, emailNewReleases: false, emailNewSeasons: true },
			]);
			prisma.trackedEpisode.findMany.mockResolvedValue([{ showId: "24" }]);
			prisma.season.findMany.mockResolvedValue(
				Array.from({ length: count }, (_, i) => ({
					showId: String(24 + i),
					seasonNumber: 2,
					posterPath: null,
					show: { title: `Show ${i + 1}`, posterPath: null, overview: "Story" },
				})),
			);
			await worker.queueDueEvents(new Date("2026-09-29T07:00:00Z"));
			const saved =
				prisma.notificationCollection.upsert.mock.calls[0][0].create;
			expect(saved.items[0].path).toBe("/shows/24/show-1/seasons/2");
			expect(
				prisma.notificationDelivery.upsert.mock.calls[0][0].create.url,
			).toBe(
				count === 1
					? "/shows/24/show-1/seasons/2"
					: "/discover/collections/collection-1",
			);
		},
	);
	it("shares an immutable recap between email and push, including an empty period", async () => {
		prisma.notificationSettings.findMany.mockResolvedValue([
			{ ...settings, emailStats: true, pushStats: true },
		]);
		prisma.pushDevice.findMany.mockResolvedValue([{ token: "device" }]);
		prisma.trackedMovie.findMany.mockResolvedValue([]);
		prisma.trackedEpisode.findMany.mockResolvedValue([]);
		let saved: unknown;
		prisma.notificationCollection.upsert.mockImplementation(
			({ create, update }) => {
				expect(update).toEqual({});
				saved ??= { id: "recap", ...create };
				return Promise.resolve(saved);
			},
		);
		await worker.queueDueEvents(new Date("2026-10-01T07:00:00Z"));
		expect(saved).toMatchObject({
			heading: "Your September 2026 in review",
			periodStart: "2026-09-01",
			periodEnd: "2026-09-30",
			recap: {
				movieWatches: 0,
				episodeWatches: 0,
				firstWatch: null,
				lastWatch: null,
			},
			items: [],
		});
		expect(prisma.trackedMovie.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					userDid: settings.userDid,
					status: "watched",
					watchedDate: {
						gte: new Date("2026-08-31T22:00:00Z"),
						lt: new Date("2026-09-30T22:00:00Z"),
					},
				},
			}),
		);
		prisma.trackedMovie.findMany.mockResolvedValue([
			{
				watchedDate: new Date("2026-09-15T12:00:00Z"),
				movie: { movieId: "42", title: "Added later", posterPath: null },
			},
		]);
		await worker.queueDueEvents(new Date("2026-10-01T07:05:00Z"));
		for (const [args] of prisma.notificationDelivery.upsert.mock.calls) {
			expect(args.create).toMatchObject({
				collectionId: "recap",
				url: "/discover/collections/recap",
				body: expect.stringContaining("No dated Watches"),
			});
		}
		expect(
			prisma.notificationDelivery.upsert.mock.calls.map(
				([args]) => args.create.channel,
			),
		).toEqual(["email", "push:device", "email", "push:device"]);
	});
});
