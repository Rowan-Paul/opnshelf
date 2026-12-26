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
				undefined,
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

	it("keeps Up Next read-only until the PDS has accepted the session", async () => {
		const owner = createMockRequest({
			did: "did:plc:owner",
			session: { did: "did:plc:owner" },
		});
		owner.user.unconfirmed = true;
		await controller.getUserUpNext("did:plc:owner", {}, owner);
		expect(mockShowsService.getUserUpNext.mock.lastCall?.[7]).toBe(true);
	});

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

	it("returns episode watch history to the owner", async () => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};
		const mockHistory = [
			{
				id: "h1",
				rkey: "check-in-key",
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
				rkey: "check-in-key",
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

	it.each([
		["a chosen date", "2024-01-10T08:30:00Z", "2024-01-10T08:30:00Z"],
		["no date given", undefined, "2024-01-15T10:00:00Z"],
		["an explicitly undated Watch", null, undefined],
	])("keeps the Watch date for %s", async (_case, watchedAt, recordedAt) => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};
		mockShowsService.markEpisodeWatched.mockResolvedValue({
			uri: "at://uri",
			cid: "cid",
			rkey: "rkey",
			record: { watchedAt: recordedAt },
		});
		await controller.markWatched(
			{ showId: "123", seasonNumber: 1, episodeNumber: 2, watchedAt },
			createMockRequest(mockUser),
		);
		expect(mockShowsService.markEpisodeWatched).toHaveBeenCalledWith(
			"did:plc:abc123",
			mockUser.session,
			"123",
			1,
			2,
			watchedAt,
		);
		expect(mockShowsService.indexTrackedEpisode).toHaveBeenCalledWith(
			"at://uri",
			"cid",
			"rkey",
			"did:plc:abc123",
			"123",
			1,
			2,
			recordedAt,
		);
	});

	it.each([
		["latest", "latest"],
		["all", "all"],
		[undefined, "latest"],
	] as const)("removes Watches in mode %s as %s", async (mode, expected) => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};

		await controller.unmarkWatched(
			"123",
			mode,
			"1",
			"2",
			createMockRequest(mockUser),
		);
		expect(mockShowsService.unmarkEpisodeWatched).toHaveBeenCalledWith(
			"did:plc:abc123",
			mockUser.session,
			"123",
			expected,
			1,
			2,
		);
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
