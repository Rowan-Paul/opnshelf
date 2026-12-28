import { openAccountWriteGate } from "../../test/watch-privacy";
import { Logger } from "@nestjs/common";
import { expect, it, vi } from "vitest";
import { captureProductEvent } from "../analytics/capture";
import { requestContext } from "../common/request-id";
import type { BackendEnv } from "../config/env.schema";
import type { ListsService } from "../lists/lists.service";
import type { MoviesService } from "../movies/movies.service";
import * as popfeedRecords from "../popfeed-sync/popfeed-records";
import type { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import type { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import type { PrismaService } from "../prisma/prisma.service";
import type { RatingsService } from "../ratings/ratings.service";
import { TmdbNotFoundError, TmdbServiceError } from "../tmdb/tmdb-http";
import { LetterboxdTransferService } from "./letterboxd-transfer.service";

vi.mock("../analytics/capture", () => ({ captureProductEvent: vi.fn() }));
const repo = vi.hoisted(() => ({ getRecord: vi.fn(), putRecord: vi.fn() }));
vi.mock("../privacy/watch-operation", async (importOriginal) => ({
	...(await importOriginal<typeof import("../privacy/watch-operation")>()),
	createWatchAgent: () => ({ com: { atproto: { repo } } }),
}));
vi.mock("../integrations/sync-pds", () => ({
	syncPdsSession: vi.fn().mockResolvedValue({}),
}));

it("reports a saved Letterboxd Watch as transferred when the firehose wins the index insert", async () => {
	const userDid = "did:plc:watcher";
	const item = {
		id: "watch-item",
		kind: "watch",
		sourceKey: "https://boxd.it/fixture",
		title: { movieId: "42" },
		data: { watchedDate: "2020-06-15" },
	};
	const findUnique = vi.fn().mockResolvedValue(null);
	const updateItem = vi.fn().mockResolvedValue({ count: 1 });
	const prisma = {
		letterboxdTransfer: {
			findFirst: vi.fn().mockResolvedValue({
				id: "transfer",
				userDid,
				status: "transferring",
				options: { watchesBeforeRun: 4 },
			}),
			updateMany: vi.fn().mockResolvedValue({ count: 1 }),
		},
		letterboxdTransferItem: {
			findFirst: vi
				.fn()
				.mockResolvedValueOnce(item)
				.mockResolvedValueOnce({
					...item,
					id: "existing",
					sourceKey: "https://boxd.it/other",
				})
				.mockResolvedValue(null),
			updateMany: updateItem,
			// 5 transferred Watches in total, then 2 failed rows.
			count: vi.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(2),
		},
		trackedMovie: { findUnique },
		user: { findUniqueOrThrow: vi.fn().mockResolvedValue({ timezone: "UTC" }) },
	};
	repo.getRecord.mockRejectedValue({ code: "RecordNotFound" });
	repo.putRecord.mockResolvedValue({ data: { uri: "at://watch", cid: "cid" } });
	const movies = {
		buildMovieWatchRecord: vi.fn().mockReturnValue({
			collection: "xyz.opnshelf.movie",
			record: { movieId: "42", watchedAt: "2020-06-15T12:00:00.000Z" },
		}),
		indexTrackedMovie: vi.fn(async () => {
			findUnique.mockResolvedValue({ id: "firehose-watch" });
			throw Object.assign(new Error("Watch already indexed"), {
				code: "P2002",
			});
		}),
	};
	const coordinator = {
		write: <T>(
			_: string,
			run: (visibility: "public", signal: AbortSignal) => Promise<T>,
		) => run("public", new AbortController().signal),
	};
	const service = new LetterboxdTransferService(
		prisma as unknown as PrismaService,
		{} as BackendEnv,
		movies as unknown as MoviesService,
		{} as RatingsService,
		{} as ListsService,
		coordinator as unknown as WatchPrivacyCoordinator,
		{} as ContentPrivacyCoordinator,
		{ restore: vi.fn() },
		openAccountWriteGate(),
	);

	const parser = vi.spyOn(popfeedRecords, "createWatchDateParser");
	try {
		await service.tick();
		expect(parser).toHaveBeenCalledExactlyOnceWith("UTC");
	} finally {
		parser.mockRestore();
	}

	expect(repo.putRecord).toHaveBeenCalledOnce();
	expect(updateItem).toHaveBeenCalledTimes(2);
	expect(updateItem).toHaveBeenNthCalledWith(
		2,
		expect.objectContaining({
			data: { outcome: "existing", reason: "Already transferred." },
		}),
	);
	expect(updateItem).toHaveBeenNthCalledWith(1, {
		where: { id: item.id, transfer: { leaseUntil: expect.any(Date) } },
		data: { outcome: "transferred", reason: null },
	});
	expect(movies.indexTrackedMovie).toHaveBeenCalledOnce();
	expect(vi.mocked(captureProductEvent).mock.calls[0].slice(1, 4)).toEqual([
		userDid,
		"letterboxd_transfer_completed",
		{ watches_imported: 1, failed_count: 2 },
	]);
});

it.each([
	{
		reason: "tmdb_not_found",
		error: new TmdbNotFoundError("upstream private", 404),
		upstreamStatus: 404,
		status: 400,
	},
	{
		reason: "tmdb_service_error",
		error: new TmdbServiceError("upstream private", 429),
		upstreamStatus: 429,
		status: 503,
	},
	{
		reason: "tmdb_service_error",
		error: new TmdbServiceError("upstream private"),
		upstreamStatus: undefined,
		status: 503,
	},
	{
		reason: "unexpected_lookup_error",
		error: new Error("upstream private"),
		upstreamStatus: undefined,
		status: 503,
	},
	{
		reason: "missing_movie_id",
		error: undefined,
		upstreamStatus: undefined,
		status: 400,
	},
])(
	"logs safe manual match diagnostics: $reason ($upstreamStatus)",
	async ({ reason, error, upstreamStatus, status }) => {
		const warn = vi
			.spyOn(Logger.prototype, "warn")
			.mockImplementation(() => {});
		const transaction = vi.fn();
		const prisma = {
			letterboxdTransfer: {
				findFirst: vi
					.fn()
					.mockResolvedValue({ id: "transfer", status: "ready" }),
			},
			letterboxdTransferTitle: {
				findFirst: vi
					.fn()
					.mockResolvedValue({ id: "private-title", transferId: "transfer" }),
			},
			$transaction: transaction,
		};
		const lookup = vi.fn();
		if (error) lookup.mockRejectedValue(error);
		else lookup.mockResolvedValue({});
		const service = new LetterboxdTransferService(
			prisma as unknown as PrismaService,
			{} as BackendEnv,
			{
				getMovieByTMDBId: vi.fn().mockResolvedValue(null),
				getMovieDetails: lookup,
			} as unknown as MoviesService,
			{} as RatingsService,
			{} as ListsService,
			{} as WatchPrivacyCoordinator,
			{} as ContentPrivacyCoordinator,
			{ restore: vi.fn() },
			openAccountWriteGate(),
		);
		try {
			const result = requestContext.run({ requestId: "request" }, () =>
				service.resolveTitle("private-user", "private-title", "42"),
			);
			await expect(result).rejects.toMatchObject({
				message:
					status === 400
						? "This title was not found."
						: "This film could not be looked up right now. Try again in a moment.",
				status,
			});
			expect(transaction).not.toHaveBeenCalled();
			expect(warn).toHaveBeenCalledOnce();
			expect(JSON.parse(warn.mock.calls[0][0])).toEqual({
				event: "letterboxd.match_lookup_failed",
				requestId: "request",
				route: "PUT /letterboxd-transfer/titles/:titleId",
				httpStatus: status,
				reason,
				...(upstreamStatus === undefined ? {} : { upstreamStatus }),
			});
		} finally {
			warn.mockRestore();
		}
	},
);

it("matches a movie Opnshelf already has while TMDB is rate limited", async () => {
	const update = vi.fn().mockResolvedValue({});
	const tx = {
		letterboxdTransfer: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
		letterboxdTransferTitle: { update },
	};
	const prisma = {
		letterboxdTransfer: {
			findFirst: vi.fn().mockResolvedValue({ id: "transfer", status: "ready" }),
		},
		letterboxdTransferTitle: {
			findFirst: vi
				.fn()
				.mockResolvedValue({ id: "title", transferId: "transfer" }),
		},
		$transaction: (run: (client: typeof tx) => Promise<void>) => run(tx),
	};
	const lookup = vi.fn().mockRejectedValue(new TmdbServiceError("busy", 429));
	const service = new LetterboxdTransferService(
		prisma as unknown as PrismaService,
		{} as BackendEnv,
		{
			getMovieByTMDBId: vi.fn().mockResolvedValue({ movieId: "42" }),
			getMovieDetails: lookup,
		} as unknown as MoviesService,
		{} as RatingsService,
		{} as ListsService,
		{} as WatchPrivacyCoordinator,
		{} as ContentPrivacyCoordinator,
		{ restore: vi.fn() },
		openAccountWriteGate(),
	);
	vi.spyOn(service, "summary").mockResolvedValue({} as never);

	await service.resolveTitle("user", "title", "42");

	expect(lookup).not.toHaveBeenCalled();
	expect(update).toHaveBeenCalledWith({
		where: { id: "title" },
		data: { status: "matched", movieId: "42" },
	});
});
