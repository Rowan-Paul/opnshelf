import { expect, it, vi } from "vitest";
import type { BackendEnv } from "../config/env.schema";
import type { ListsService } from "../lists/lists.service";
import type { MoviesService } from "../movies/movies.service";
import * as popfeedRecords from "../popfeed-sync/popfeed-records";
import type { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import type { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import type { PrismaService } from "../prisma/prisma.service";
import type { RatingsService } from "../ratings/ratings.service";
import { LetterboxdTransferService } from "./letterboxd-transfer.service";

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
			findFirst: vi
				.fn()
				.mockResolvedValue({ id: "transfer", userDid, status: "transferring" }),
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
});
