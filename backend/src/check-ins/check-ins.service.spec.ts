import { describe, expect, it, vi } from "vitest";
import type { AuthService } from "../auth/auth.service";
import type { MoviesService } from "../movies/movies.service";
import type { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import type { PrismaService } from "../prisma/prisma.service";
import type { ShowsService } from "../shows/shows.service";
import { captureProductEvent } from "../analytics/capture";
import { mockEnvironment } from "../../test/env";
import { CheckInsService } from "./check-ins.service";

vi.mock("../analytics/capture", () => ({ captureProductEvent: vi.fn() }));
const repo = vi.hoisted(() => ({ getRecord: vi.fn(), putRecord: vi.fn() }));
const bluesky = vi.hoisted(() => ({ putRecord: vi.fn() }));
vi.mock("@atproto/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@atproto/api")>()),
	Agent: class {
		com = { atproto: { repo: bluesky } };
	},
}));
vi.mock("../privacy/watch-operation", async (importOriginal) => ({
	...(await importOriginal<typeof import("../privacy/watch-operation")>()),
	createWatchAgent: () => ({ com: { atproto: { repo } } }),
}));

function fixture() {
	const userDid = "did:plc:watcher";
	const startedAt = new Date("2026-11-23T20:00:00.000Z");
	const row = {
		userDid,
		rkey: "check-in-key",
		mediaId: "42",
		title: "Fixture film",
		seasonNumber: null,
		episodeNumber: null,
		startedAt,
		endsAt: null,
		finishingAt: null,
		retryAfter: null,
		user: { handle: "watcher.test" },
	};
	const table = {
		findUnique: vi.fn().mockResolvedValue(row),
		findFirst: vi.fn().mockResolvedValue(row),
		findMany: vi.fn().mockResolvedValue([row]),
		update: vi.fn().mockResolvedValue(row),
		upsert: vi.fn().mockResolvedValue(row),
		deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
		updateMany: vi.fn().mockResolvedValue({ count: 1 }),
	};
	const movies = {
		getMovieDetails: vi
			.fn()
			.mockResolvedValue({ title: row.title, runtime: 30 }),
		buildMovieWatchRecord: vi
			.fn()
			.mockImplementation((movieId: string, watchedAt: string) => ({
				collection: "xyz.opnshelf.movie",
				record: { movieId, watchedAt },
			})),
		indexTrackedMovie: vi.fn().mockResolvedValue({}),
	};
	const coordinator = {
		write: <T>(
			_: string,
			run: (visibility: "public", signal: AbortSignal) => Promise<T>,
		) => run("public", new AbortController().signal),
	};
	const shows = {
		indexTrackedEpisode: vi.fn().mockResolvedValue({}),
		getShowDetails: vi.fn().mockResolvedValue({ name: "Pokémon" }),
	};
	const users = {
		findFirst: vi.fn().mockResolvedValue(null),
		updateMany: vi.fn().mockResolvedValue({ count: 1 }),
	};
	const service = new CheckInsService(
		{ watchingCheckIn: table, user: users } as unknown as PrismaService,
		movies as unknown as MoviesService,
		shows as unknown as ShowsService,
		{
			restore: vi.fn().mockResolvedValue({ did: userDid }),
		} as unknown as AuthService,
		coordinator as unknown as WatchPrivacyCoordinator,
		mockEnvironment(),
	);
	return { service, table, movies, shows, users, row, userDid };
}

describe("Watching Check-ins", () => {
	it("requires confirmation for the current check-in and replaces it without a Watch write", async () => {
		const { service, table, row, userDid } = fixture();
		repo.putRecord.mockClear();
		await expect(
			service.start(userDid, { mediaId: "1", replaceId: "stale" }),
		).rejects.toThrow("Your check-in has changed");
		expect(table.upsert).not.toHaveBeenCalled();
		await service.start(userDid, { mediaId: "1", replaceId: row.rkey });
		expect(table.upsert).toHaveBeenCalledOnce();
		expect(repo.putRecord).not.toHaveBeenCalled();
		expect(captureProductEvent).toHaveBeenLastCalledWith(
			expect.anything(),
			userDid,
			"check_in_started",
			{ media_type: "movie", replaced: true },
		);
	});

	it("cancels only a still-active check-in and creates no Watch", async () => {
		const { service, table, row, userDid } = fixture();
		repo.putRecord.mockClear();
		await service.cancel(userDid, row.rkey);
		expect(table.deleteMany).toHaveBeenCalledWith({
			where: {
				userDid,
				rkey: row.rkey,
				finishingAt: null,
				OR: [{ endsAt: null }, { endsAt: { gt: expect.any(Date) } }],
			},
		});
		expect(repo.putRecord).not.toHaveBeenCalled();
		expect(captureProductEvent).toHaveBeenLastCalledWith(
			expect.anything(),
			userDid,
			"check_in_cancelled",
		);
	});

	it.each(["movie", "episode"])(
		"uses the manual completion request for a %s finished early",
		async (kind) => {
			vi.useFakeTimers();
			try {
				const finish = new Date("2026-11-23T21:15:00.000Z");
				vi.setSystemTime(finish);
				const { service, table, movies, shows, row, userDid } = fixture();
				const episode = kind === "episode";
				table.findUnique.mockResolvedValue({
					...row,
					endsAt: new Date("2026-11-23T21:30:00.000Z"),
					seasonNumber: episode ? 1 : null,
					episodeNumber: episode ? 2 : null,
				});
				repo.getRecord
					.mockReset()
					.mockRejectedValue({ error: "RecordNotFound" });
				repo.putRecord
					.mockReset()
					.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
				await service.finish(userDid, row.rkey, { did: userDid });
				expect(repo.putRecord).toHaveBeenCalledWith(
					expect.objectContaining({
						rkey: row.rkey,
						record: expect.objectContaining({
							watchedAt: finish.toISOString(),
							createdAt: finish.toISOString(),
						}),
					}),
				);
				const index = episode
					? shows.indexTrackedEpisode
					: movies.indexTrackedMovie;
				expect(index).toHaveBeenCalledExactlyOnceWith(
					"at://watch",
					"cid",
					row.rkey,
					userDid,
					row.mediaId,
					...(episode ? [1, 2] : []),
					finish.toISOString(),
					true,
				);
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it.each(["movie", "episode"])(
		"uses the scheduled end for an overdue %s even when the worker is late",
		async (kind) => {
			vi.useFakeTimers();
			const { service, table, movies, shows, row, userDid } = fixture();
			try {
				const end = new Date("2026-11-23T21:30:00.000Z");
				const late = new Date("2026-11-23T22:00:00.000Z");
				vi.setSystemTime(late);
				const episode = kind === "episode";
				table.findUnique.mockResolvedValue({
					...row,
					endsAt: end,
					seasonNumber: episode ? 1 : null,
					episodeNumber: episode ? 2 : null,
				});
				repo.getRecord
					.mockReset()
					.mockRejectedValue({ error: "RecordNotFound" });
				repo.putRecord
					.mockReset()
					.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
				service.onModuleInit();
				await vi.advanceTimersByTimeAsync(10_000);
				expect(repo.putRecord).toHaveBeenCalledWith(
					expect.objectContaining({
						record: expect.objectContaining({
							watchedAt: end.toISOString(),
							createdAt: new Date(late.getTime() + 10_000).toISOString(),
						}),
					}),
				);
				const index = episode
					? shows.indexTrackedEpisode
					: movies.indexTrackedMovie;
				expect(index).toHaveBeenCalledExactlyOnceWith(
					"at://watch",
					"cid",
					row.rkey,
					userDid,
					row.mediaId,
					...(episode ? [1, 2] : []),
					end.toISOString(),
					true,
				);
			} finally {
				service.onModuleDestroy();
				vi.useRealTimers();
			}
		},
	);

	it("finishes a check-in without a runtime at the first manual request", async () => {
		vi.useFakeTimers();
		try {
			const finish = new Date("2026-11-23T21:15:00.000Z");
			vi.setSystemTime(finish);
			const { service, row, movies, userDid } = fixture();
			repo.getRecord.mockReset().mockRejectedValue({ error: "RecordNotFound" });
			repo.putRecord
				.mockReset()
				.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
			await service.finish(userDid, row.rkey, { did: userDid });
			expect(movies.buildMovieWatchRecord).toHaveBeenCalledWith(
				row.mediaId,
				finish.toISOString(),
				row.rkey,
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("reports the saved Watch once, from the run that removes the check-in", async () => {
		const { service, table, row, userDid } = fixture();
		vi.mocked(captureProductEvent).mockClear();
		repo.getRecord.mockResolvedValue({
			data: { uri: "at://watch", cid: "cid", value: {} },
		});
		await service.finish(userDid, row.rkey, { did: userDid });
		table.deleteMany.mockResolvedValue({ count: 0 });
		await service.finish(userDid, row.rkey, { did: userDid });
		expect(captureProductEvent).toHaveBeenCalledTimes(1);
		expect(vi.mocked(captureProductEvent).mock.calls[0].slice(1, 4)).toEqual([
			userDid,
			"watch_saved",
			{ watch_scope: "movie", via: "check_in" },
		]);
	});

	it("preserves the first manual completion time when a retry crosses the deadline", async () => {
		vi.useFakeTimers();
		try {
			const finish = new Date("2026-11-23T21:15:00.000Z");
			const end = new Date("2026-11-23T21:30:00.000Z");
			vi.setSystemTime(finish);
			const { service, table, movies, row, userDid } = fixture();
			table.findUnique.mockResolvedValue({ ...row, endsAt: end });
			repo.getRecord.mockReset().mockRejectedValue({ error: "RecordNotFound" });
			repo.putRecord
				.mockReset()
				.mockRejectedValueOnce(new Error("PDS unavailable"))
				.mockResolvedValueOnce({ data: { uri: "at://watch", cid: "cid" } });
			await expect(
				service.finish(userDid, row.rkey, { did: userDid }),
			).rejects.toThrow("PDS unavailable");
			expect(table.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({ finishingAt: finish }),
				}),
			);
			table.findUnique.mockResolvedValue({
				...row,
				endsAt: end,
				finishingAt: finish,
			});
			vi.setSystemTime(new Date("2026-11-23T22:00:00.000Z"));
			await service.finish(userDid, row.rkey, { did: userDid });
			expect(movies.buildMovieWatchRecord).toHaveBeenLastCalledWith(
				row.mediaId,
				finish.toISOString(),
				row.rkey,
			);
			expect(repo.putRecord).toHaveBeenLastCalledWith(
				expect.objectContaining({
					record: expect.objectContaining({ watchedAt: finish.toISOString() }),
				}),
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("recovers an accepted PDS write after indexing fails without duplicating or redating it", async () => {
		vi.useFakeTimers();
		try {
			const finish = new Date("2026-11-23T21:15:00.000Z");
			vi.setSystemTime(finish);
			const { service, table, movies, row, userDid } = fixture();
			repo.putRecord
				.mockReset()
				.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
			repo.getRecord
				.mockReset()
				.mockRejectedValueOnce({ error: "RecordNotFound" })
				.mockResolvedValueOnce({
					data: {
						uri: "at://watch",
						cid: "cid",
						value: { watchedAt: finish.toISOString() },
					},
				});
			movies.indexTrackedMovie.mockRejectedValueOnce(
				new Error("Index unavailable"),
			);
			await expect(
				service.finish(userDid, row.rkey, { did: userDid }),
			).rejects.toThrow("Index unavailable");
			expect(table.deleteMany).not.toHaveBeenCalled();
			table.findUnique.mockResolvedValue({ ...row, finishingAt: finish });
			vi.setSystemTime(new Date("2026-11-23T22:00:00.000Z"));
			await expect(
				service.finish(userDid, row.rkey, { did: userDid }),
			).resolves.toMatchObject({ items: expect.any(Array) });
			expect(repo.putRecord).toHaveBeenCalledOnce();
			expect(movies.indexTrackedMovie).toHaveBeenLastCalledWith(
				"at://watch",
				"cid",
				row.rkey,
				userDid,
				row.mediaId,
				finish.toISOString(),
				true,
			);
			expect(table.deleteMany).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});

	it.each(["2026-11-23T20:00:00.000Z", undefined])(
		"indexes an existing Watch's stored timestamp (%s) rather than changing it on recovery",
		async (watchedAt) => {
			const { service, movies, row, userDid } = fixture();
			repo.putRecord.mockReset();
			repo.getRecord.mockReset();
			repo.getRecord.mockResolvedValue({
				data: {
					uri: "at://watch",
					cid: "cid",
					value: watchedAt === undefined ? {} : { watchedAt },
				},
			});
			await service.finish(userDid, row.rkey, { did: userDid });
			expect(repo.putRecord).not.toHaveBeenCalled();
			expect(movies.indexTrackedMovie).toHaveBeenCalledExactlyOnceWith(
				"at://watch",
				"cid",
				row.rkey,
				userDid,
				row.mediaId,
				watchedAt,
				true,
			);
		},
	);

	it("logs a due check-in from the background without a client request", async () => {
		vi.useFakeTimers();
		const { service, table, row, userDid } = fixture();
		const endsAt = new Date(Date.now() + 1_000);
		table.findMany.mockResolvedValue([{ userDid, rkey: row.rkey }]);
		table.findUnique.mockResolvedValue({ ...row, endsAt });
		repo.getRecord.mockReset().mockRejectedValue({ error: "RecordNotFound" });
		repo.putRecord
			.mockReset()
			.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
		service.onModuleInit();
		try {
			await vi.advanceTimersByTimeAsync(10_000);
			expect(table.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: {
						AND: [
							{
								OR: [
									{ endsAt: { lte: expect.any(Date) } },
									{ finishingAt: { not: null } },
								],
							},
							{
								OR: [
									{ retryAfter: null },
									{ retryAfter: { lte: expect.any(Date) } },
								],
							},
						],
					},
				}),
			);
			expect(table.findUnique).toHaveBeenCalledExactlyOnceWith({
				where: { userDid, rkey: row.rkey },
			});
			expect(repo.putRecord).toHaveBeenCalledOnce();
			expect(table.deleteMany).toHaveBeenCalledWith({
				where: { userDid, rkey: row.rkey },
			});
		} finally {
			service.onModuleDestroy();
			vi.useRealTimers();
		}
	});

	it("backs off a check-in that fails before it is claimed and still logs the next one", async () => {
		vi.useFakeTimers();
		const { service, table, row, userDid } = fixture();
		const endsAt = new Date(Date.now() - 1_000);
		table.findMany.mockResolvedValue([
			{ userDid: "did:plc:contended", rkey: "contended-key" },
			{ userDid, rkey: row.rkey },
		]);
		table.findUnique
			.mockRejectedValueOnce(new Error("Lock unavailable"))
			.mockResolvedValue({ ...row, endsAt });
		repo.getRecord.mockReset().mockRejectedValue({ error: "RecordNotFound" });
		repo.putRecord
			.mockReset()
			.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
		service.onModuleInit();
		try {
			const tick = Date.now() + 10_000;
			await vi.advanceTimersByTimeAsync(10_000);
			expect(table.updateMany).toHaveBeenCalledOnce();
			expect(table.updateMany).toHaveBeenCalledWith({
				where: {
					userDid: "did:plc:contended",
					rkey: "contended-key",
					OR: [{ retryAfter: null }, { retryAfter: { lte: new Date(tick) } }],
				},
				data: { retryAfter: new Date(tick + 60_000) },
			});
			expect(repo.putRecord).toHaveBeenCalledOnce();
			expect(table.deleteMany).toHaveBeenCalledWith({
				where: { userDid, rkey: row.rkey },
			});
		} finally {
			service.onModuleDestroy();
			vi.useRealTimers();
		}
	});

	it("leaves a backed-off check-in alone until its retry time", async () => {
		vi.useFakeTimers();
		const { service, table, row, userDid } = fixture();
		const retryAfter = new Date(Date.now() + 60_000);
		table.findMany.mockResolvedValue([{ userDid, rkey: row.rkey }]);
		table.findUnique.mockResolvedValue({
			...row,
			endsAt: new Date(Date.now() - 1_000),
			retryAfter,
		});
		repo.getRecord.mockReset().mockRejectedValue({ error: "RecordNotFound" });
		repo.putRecord
			.mockReset()
			.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
		service.onModuleInit();
		try {
			await vi.advanceTimersByTimeAsync(50_000);
			expect(table.update).not.toHaveBeenCalled();
			expect(repo.putRecord).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(10_000);
			expect(repo.putRecord).toHaveBeenCalledOnce();
			expect(table.deleteMany).toHaveBeenCalledWith({
				where: { userDid, rkey: row.rkey },
			});
		} finally {
			service.onModuleDestroy();
			vi.useRealTimers();
		}
	});

	it("filters public projections by Shelf privacy and expiry at the database boundary", async () => {
		const { service, table, userDid } = fixture();
		await service.visible({ did: userDid });
		expect(table.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					user: {
						did: userDid,
						watchVisibility: "public",
						watchPrivacyMigration: { is: null },
					},
					finishingAt: null,
					OR: [{ endsAt: null }, { endsAt: { gt: expect.any(Date) } }],
				},
			}),
		);
	});

	it("posts an active check-in at its own record key", async () => {
		const { service, table, row, userDid } = fixture();
		const uri = `at://${userDid}/app.bsky.feed.post/${row.rkey}`;
		bluesky.putRecord
			.mockReset()
			.mockResolvedValue({ data: { uri, cid: "cid" } });
		await expect(
			service.postToBluesky(userDid, row.rkey, { did: userDid } as never),
		).resolves.toEqual({
			status: "posted",
			uri,
			url: `https://bsky.app/profile/${userDid}/post/${row.rkey}`,
		});
		expect(table.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					userDid,
					rkey: row.rkey,
					user: {
						blueskyCrossPostEnabled: true,
						blueskyCheckInPosts: true,
						watchVisibility: "public",
						watchPrivacyMigration: { is: null },
					},
					finishingAt: null,
					OR: [{ endsAt: null }, { endsAt: { gt: expect.any(Date) } }],
				},
			}),
		);
		expect(bluesky.putRecord).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				repo: userDid,
				collection: "app.bsky.feed.post",
				rkey: row.rkey,
				record: expect.objectContaining({
					text: "Now watching Fixture film\n\nSee it on Opnshelf",
					createdAt: row.startedAt.toISOString(),
					embed: {
						$type: "app.bsky.embed.external",
						external: {
							uri: "https://opnshelf.xyz/movies/42/fixture-film",
							title: "Fixture film",
							description: "@watcher.test is watching this on Opnshelf.",
						},
					},
				}),
			}),
			{ signal: expect.any(AbortSignal) },
		);
	});

	it("names the show and links the episode when posting an episode", async () => {
		const { service, table, row, userDid } = fixture();
		table.findFirst.mockResolvedValue({
			...row,
			title: "Pilot",
			seasonNumber: 1,
			episodeNumber: 2,
		});
		bluesky.putRecord
			.mockReset()
			.mockResolvedValue({ data: { uri: "at://post", cid: "cid" } });
		await service.postToBluesky(userDid, row.rkey, { did: userDid } as never);
		const { record } = bluesky.putRecord.mock.calls[0][0];
		expect(record.text).toBe(
			"Now watching Pokémon — S1E2: Pilot\n\nSee it on Opnshelf",
		);
		expect(record.embed.external.uri).toBe(
			"https://opnshelf.xyz/shows/42/pokemon/seasons/1/episodes/2",
		);
	});

	it("posts nothing once the check-in ended or posting is not allowed", async () => {
		const { service, table, row, userDid } = fixture();
		table.findFirst.mockResolvedValue(null);
		bluesky.putRecord.mockReset();
		await expect(
			service.postToBluesky(userDid, row.rkey, { did: userDid } as never),
		).resolves.toEqual({ status: "not_requested" });
		expect(bluesky.putRecord).not.toHaveBeenCalled();
	});

	it("posts nothing when the check-in stops being postable during preparation", async () => {
		const { service, table, movies, row, userDid } = fixture();
		bluesky.putRecord.mockReset();
		let resume!: (movie: { title: string }) => void;
		movies.getMovieDetails.mockReturnValue(
			new Promise((resolve) => {
				resume = resolve;
			}),
		);
		const post = service.postToBluesky(userDid, row.rkey, {
			did: userDid,
		} as never);
		await vi.waitFor(() => expect(movies.getMovieDetails).toHaveBeenCalled());
		// Cancelled, replaced or made Private while the media was loading.
		table.findFirst.mockResolvedValue(null);
		resume({ title: row.title });
		await expect(post).resolves.toEqual({ status: "not_requested" });
		expect(bluesky.putRecord).not.toHaveBeenCalled();
	});

	it("reports a failed post without touching the check-in", async () => {
		const { service, table, row, userDid } = fixture();
		bluesky.putRecord.mockReset().mockRejectedValue(new Error("PDS down"));
		await expect(
			service.postToBluesky(userDid, row.rkey, { did: userDid } as never),
		).resolves.toEqual({ status: "failed" });
		expect(table.update).not.toHaveBeenCalled();
		expect(table.deleteMany).not.toHaveBeenCalled();
	});

	it.each([
		["asks a connected User who has not chosen", null, true, true, "ask"],
		["posts for a connected User who chose to", true, true, true, "always"],
		["stays quiet after a no", false, true, true, "never"],
		[
			"stays quiet after a no without a connection",
			false,
			false,
			true,
			"never",
		],
		["offers to connect a Bluesky User", null, false, true, "connect"],
		[
			"asks nothing without a Bluesky profile",
			null,
			false,
			false,
			"unavailable",
		],
		["respects a later disconnect", true, false, true, "unavailable"],
	])(
		"on starting, %s",
		async (_, choice, connected, profile, blueskyPosting) => {
			const { service, users, row, userDid } = fixture();
			users.findFirst.mockResolvedValue({
				blueskyCheckInPosts: choice,
				blueskyCrossPostEnabled: connected,
				blueskyProfileUrl: profile ? "https://bsky.app/profile/a" : null,
			});
			await expect(
				service.start(userDid, { mediaId: "1", replaceId: row.rkey }),
			).resolves.toMatchObject({ rkey: row.rkey, blueskyPosting });
		},
	);

	it("never asks while the Shelf is not Public", async () => {
		const { service, users, row, userDid } = fixture();
		users.findFirst.mockResolvedValue(null);
		await expect(
			service.start(userDid, { mediaId: "1", replaceId: row.rkey }),
		).resolves.toMatchObject({ blueskyPosting: "unavailable" });
		expect(users.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					did: userDid,
					watchVisibility: "public",
					watchPrivacyMigration: { is: null },
				},
			}),
		);
	});

	it("saves the first-time answer only for the check-in that asked", async () => {
		const { service, users, row, userDid } = fixture();
		await expect(
			service.answerBlueskyPrompt(userDid, row.rkey, true),
		).resolves.toEqual({ saved: true });
		// Another account's session or a newer choice matches no row.
		expect(users.updateMany).toHaveBeenCalledWith({
			where: {
				did: userDid,
				watchingCheckIn: { is: { rkey: row.rkey } },
				OR: [{ blueskyCheckInPosts: null }, { blueskyCheckInPosts: true }],
			},
			data: { blueskyCheckInPosts: true },
		});
		users.updateMany.mockResolvedValue({ count: 0 });
		await expect(
			service.answerBlueskyPrompt(userDid, "stale", true),
		).resolves.toEqual({ saved: false });
	});
});
