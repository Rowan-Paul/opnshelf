import { EventEmitter } from "node:events";
import type { ExecutionContext } from "@nestjs/common";
import type { Pool } from "pg";
import request from "supertest";
import { WatchAccountLock } from "../privacy/watch-account-lock";
import { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import type { PrismaService } from "../prisma/prisma.service";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { WatchWriteInterceptor } from "../privacy/watch-operation";
import { WatchReadGuard } from "../privacy/watch-access";
import { Test, type TestingModule } from "@nestjs/testing";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import type { AuthenticatedRequest } from "../auth/types";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));
vi.mock("@atproto/oauth-client-node", () => ({}));
vi.mock("@atproto/api", () => ({}));

import { ShowsController } from "./shows.controller";
import { ShowsService } from "./shows.service";

describe("ShowsController", () => {
	let controller: ShowsController;

	const mockShowsService = {
		searchShows: vi.fn(),
		discoverShows: vi.fn(),
		getShowDetails: vi.fn(),
		upsertShow: vi.fn(),
		getShowCredits: vi.fn(),
		getSeasonDetails: vi.fn(),
		getEpisodeDetails: vi.fn(),
		getUserShows: vi.fn(),
		getUserUpNext: vi.fn(),
		getUserReleaseCalendar: vi.fn(),
		ensureShowHasColors: vi.fn(),
		markEpisodeWatched: vi.fn(),
		indexTrackedEpisode: vi.fn(),
		unmarkEpisodeWatched: vi.fn(),
		getShowByTMDBId: vi.fn(),
		getEpisodeWatchHistory: vi.fn(),
		getShowProgress: vi.fn(),
		removeTrackedEpisodeById: vi.fn(),
		syncShowMetadata: vi.fn().mockResolvedValue(undefined),
		getLocalSeasons: vi.fn().mockResolvedValue([]),
		getLocalEpisodes: vi.fn().mockResolvedValue([]),
		getEpisodeContext: vi.fn(),
	};

	const mockAuthService = {
		getUser: vi.fn(),
		revokeBySessionId: vi.fn(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		mockShowsService.syncShowMetadata.mockResolvedValue(undefined);

		const module: TestingModule = await Test.createTestingModule({
			controllers: [ShowsController],
			providers: [
				{ provide: ShowsService, useValue: mockShowsService },
				{ provide: AuthService, useValue: mockAuthService },
				AuthGuard,
			],
		})
			.overrideGuard(WatchReadGuard)
			.useValue({ canActivate: () => true })
			.overrideGuard(OptionalAuthGuard)
			.useValue({ canActivate: () => true })
			.overrideInterceptor(WatchWriteInterceptor)
			.useValue({
				intercept: (_context: unknown, next: { handle: () => unknown }) =>
					next.handle(),
			})
			.compile();

		controller = module.get<ShowsController>(ShowsController);
	});

	it.each(["mine", "8,350"])(
		"restricts the %s filter to the owner while keeping unfiltered Up Next public",
		async (services) => {
			const owner = createMockRequest({
				did: "did:plc:owner",
				session: { did: "did:plc:owner" },
			});
			await controller.getUserUpNext("did:plc:owner", { services }, owner);
			expect(mockShowsService.getUserUpNext).toHaveBeenCalledWith(
				"did:plc:owner",
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				services,
			);
			mockShowsService.getUserUpNext.mockClear();
			await expect(
				controller.getUserUpNext("did:plc:other", { services }, owner),
			).rejects.toThrow("Streaming service filtering is only available");
			expect(mockShowsService.getUserUpNext).not.toHaveBeenCalled();
			await controller.getUserUpNext("did:plc:other", {}, owner);
			expect(mockShowsService.getUserUpNext).toHaveBeenCalled();
		},
	);

	const createMockRequest = (user: {
		did: string;
		session: { did: string };
	}): AuthenticatedRequest => {
		return { user } as unknown as AuthenticatedRequest;
	};

	it("returns TMDB details without reading or writing the catalogue", async () => {
		const mockShow = {
			id: 123,
			name: "Test Show",
			trailer: {
				id: "trailer-1",
				key: "show-key",
				name: "Main Trailer",
				site: "YouTube",
				type: "Trailer",
				sourceMediaType: "show",
			},
		};
		mockShowsService.getShowDetails.mockResolvedValue(mockShow);
		mockShowsService.getShowCredits.mockResolvedValue({
			cast: [],
			crew: [],
		});

		const result = await controller.getShowDetails("123");

		expect(result).toEqual({
			...mockShow,
			credits: {
				cast: [],
				crew: [],
			},
		});
		expect(mockShowsService.getShowByTMDBId).not.toHaveBeenCalled();
		expect(mockShowsService.upsertShow).not.toHaveBeenCalled();
		expect(mockShowsService.syncShowMetadata).not.toHaveBeenCalled();
	});

	it("returns a detail response without synchronizing season metadata", async () => {
		mockShowsService.getShowDetails.mockResolvedValue({
			id: 123,
			name: "Test Show",
		});
		mockShowsService.syncShowMetadata.mockRejectedValue(
			new Error("Could not synchronize seasons 2"),
		);
		mockShowsService.getShowCredits.mockResolvedValue(null);

		await expect(controller.getShowDetails("123")).resolves.toEqual({
			id: 123,
			name: "Test Show",
			credits: null,
		});
		expect(mockShowsService.syncShowMetadata).not.toHaveBeenCalled();
	});

	it("returns progress for the authenticated viewer's requested shows", async () => {
		const items = [
			{
				showId: "123",
				episodesWatched: 2,
				episodesTotal: 10,
				seasons: [],
			},
		];
		mockShowsService.getShowProgress.mockResolvedValue(items);

		await expect(
			controller.getShowProgress(
				{ showIds: ["123"] },
				createMockRequest({
					did: "did:plc:viewer",
					session: { did: "did:plc:viewer" },
				}),
			),
		).resolves.toEqual({ items });
		expect(mockShowsService.getShowProgress).toHaveBeenCalledWith(
			"did:plc:viewer",
			["123"],
		);
	});

	describe("getUserShows", () => {
		it("returns tracked show summaries with persisted colors without enrichment", async () => {
			const colors = { primary: "#111111", secondary: "#222222" };
			mockShowsService.getUserShows.mockResolvedValue([
				{
					showId: "123",
					episodeWatchCount: 2,
					watchedDate: new Date("2024-01-15T12:00:00.000Z"),
					show: { showId: "123", title: "Test Show", colors },
				},
			]);

			const result = await controller.getUserShows("did:plc:abc123");

			expect(result).toEqual([
				{
					showId: "123",
					episodeWatchCount: 2,
					latestWatchedDate: "2024-01-15T12:00:00.000Z",
					show: { showId: "123", title: "Test Show", colors },
				},
			]);
			expect(mockShowsService.getUserShows).toHaveBeenCalledWith(
				"did:plc:abc123",
			);
			expect(mockShowsService.ensureShowHasColors).not.toHaveBeenCalled();
		});

		it("returns an empty array when the user has no tracked shows", async () => {
			mockShowsService.getUserShows.mockResolvedValue([]);

			await expect(controller.getUserShows("did:plc:unknown")).resolves.toEqual(
				[],
			);
			expect(mockShowsService.ensureShowHasColors).not.toHaveBeenCalled();
		});
	});

	it("should mark an episode as watched", async () => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};
		const mockMarkResult = {
			uri: "at://did:plc:abc123/xyz.opnshelf.episode/abc",
			cid: "cid1",
			rkey: "rk1",
			record: { watchedAt: "2024-01-01T00:00:00Z" },
		};
		const mockTracked = {
			id: "1",
			showId: "123",
			seasonNumber: 1,
			episodeNumber: 2,
		};
		mockShowsService.markEpisodeWatched.mockResolvedValue(mockMarkResult);
		mockShowsService.indexTrackedEpisode.mockResolvedValue(mockTracked);

		const result = await controller.markWatched(
			{ showId: "123", seasonNumber: 1, episodeNumber: 2 },
			createMockRequest(mockUser),
		);

		expect(mockShowsService.markEpisodeWatched).toHaveBeenCalledWith(
			"did:plc:abc123",
			mockUser.session,
			"123",
			1,
			2,
			undefined,
		);
		expect(result).toEqual(mockTracked);
	});

	it("should unmark episodes in all mode", async () => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};
		mockShowsService.unmarkEpisodeWatched.mockResolvedValue({});

		await controller.unmarkWatched(
			"123",
			"all",
			"1",
			"2",
			createMockRequest(mockUser),
		);

		expect(mockShowsService.unmarkEpisodeWatched).toHaveBeenCalledWith(
			"did:plc:abc123",
			mockUser.session,
			"123",
			"all",
			1,
			2,
		);
	});

	it("returns episode watch history to the owner", async () => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};
		const mockHistory = [
			{
				id: "h1",
				watchedDate: null,
				seasonNumber: 1,
				episodeNumber: 2,
			},
		];
		mockShowsService.getEpisodeWatchHistory.mockResolvedValue(mockHistory);

		const result = await controller.getShowWatchHistory(
			"did:plc:abc123",
			"123",
			createMockRequest(mockUser),
		);

		expect(result).toEqual([
			{
				id: "h1",
				watchedDate: undefined,
				seasonNumber: 1,
				episodeNumber: 2,
			},
		]);
	});

	it("rejects episode watch history requests for another user", async () => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};

		await expect(
			controller.getShowWatchHistory(
				"did:plc:someone-else",
				"123",
				createMockRequest(mockUser),
			),
		).rejects.toThrow("Watch history is only available to its owner");
		expect(mockShowsService.getEpisodeWatchHistory).not.toHaveBeenCalled();
	});
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

it("saves every episode in a burst through the Watch interceptor", async () => {
	const account = { did: "did:plc:owner", session: { did: "did:plc:owner" } };
	const firstWrite = deferred<void>();
	const release = deferred<void>();
	const arrived = deferred<void>();
	const client = Object.assign(new EventEmitter(), {
		query: vi.fn().mockResolvedValue({ rows: [{ acquired: true }] }),
		release: vi.fn(),
	});
	const pool = {
		options: { max: 2, query_timeout: 5000, connectionTimeoutMillis: 1000 },
		connect: vi.fn(async () => client),
	};
	const locks = new WatchAccountLock(pool as unknown as Pool);
	const prisma = {
		backgroundJob: { findFirst: vi.fn().mockResolvedValue(null) },
		user: {
			findUnique: vi.fn().mockResolvedValue({ watchVisibility: "public" }),
		},
	};
	const order: number[] = [];
	const service = {
		markEpisodeWatched: vi.fn(
			async (_did, _session, _show, _season, number: number) => {
				if (number === 1) {
					firstWrite.resolve();
					await release.promise;
				}
				order.push(number);
				return {
					uri: "at://fixture/collection/record",
					cid: "cid",
					rkey: "record",
					record: {},
				};
			},
		),
		indexTrackedEpisode: vi.fn().mockResolvedValue({ showId: "30957" }),
	};
	let requests = 0;
	const module = await Test.createTestingModule({
		controllers: [ShowsController],
		providers: [
			{ provide: ShowsService, useValue: service },
			{
				provide: WatchPrivacyCoordinator,
				useValue: new WatchPrivacyCoordinator(
					prisma as unknown as PrismaService,
					locks,
				),
			},
		],
	})
		.overrideGuard(AuthGuard)
		.useValue({
			canActivate: (context: ExecutionContext) => {
				context.switchToHttp().getRequest<AuthenticatedRequest>().user =
					account;
				if (++requests === 7) arrived.resolve();
				return true;
			},
		})
		.overrideGuard(WatchReadGuard)
		.useValue({ canActivate: () => true })
		.overrideGuard(OptionalAuthGuard)
		.useValue({ canActivate: () => true })
		.compile();
	const app = module.createNestApplication({ logger: false });
	await app.init();
	try {
		const save = (number: number) =>
			request(app.getHttpServer())
				.post("/shows/watched")
				.send({ showId: "30957", seasonNumber: 1, episodeNumber: number })
				.then((response) => response.status);
		const first = save(1);
		await firstWrite.promise;
		const burst = Array.from({ length: 6 }, (_, index) => save(index + 2));
		await arrived.promise;
		expect(pool.connect).toHaveBeenCalledOnce();
		release.resolve();
		await expect(Promise.all([first, ...burst])).resolves.toEqual(
			Array(7).fill(201),
		);
		expect(order[0]).toBe(1);
		expect(new Set(order)).toEqual(new Set([1, 2, 3, 4, 5, 6, 7]));
		expect(service.indexTrackedEpisode).toHaveBeenCalledTimes(7);
	} finally {
		release.resolve();
		await app.close();
	}
});
