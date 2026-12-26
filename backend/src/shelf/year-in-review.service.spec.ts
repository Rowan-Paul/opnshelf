import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import type { PrismaService } from "../prisma/prisma.service";
import { WatchReadGuard } from "../privacy/watch-access";
import { YearInReviewController } from "./year-in-review.controller";
import { YearInReviewService } from "./year-in-review.service";

function setup(timezone = "Pacific/Auckland") {
	const prisma = {
		user: {
			findUnique: vi.fn().mockResolvedValue({ timezone }),
			findFirst: vi.fn().mockResolvedValue(null),
		},
		trackedMovie: {
			findMany: vi.fn().mockResolvedValue([]),
			count: vi.fn().mockResolvedValue(1),
		},
		trackedEpisode: {
			findMany: vi.fn().mockResolvedValue([]),
			count: vi.fn().mockResolvedValue(2),
		},
		rating: { findMany: vi.fn().mockResolvedValue([]) },
		$queryRaw: vi
			.fn()
			.mockResolvedValue([{ year: 9999 }, { year: 2024 }, { year: 1 }]),
	};
	return {
		prisma,
		service: new YearInReviewService(prisma as unknown as PrismaService),
	};
}

describe("YearInReviewService", () => {
	it("reads the year between local midnights and offers only real years", async () => {
		const { prisma, service } = setup();
		const review = await service.getYearInReview("did:plc:a", 2024);
		expect(review.years).toEqual([2024]);
		const { where } = prisma.trackedMovie.findMany.mock.calls[0][0];
		expect(where.watchedDate.gte.toISOString()).toBe(
			"2023-12-31T11:00:00.000Z",
		);
		expect(where.watchedDate.lt.toISOString()).toBe("2024-12-31T11:00:00.000Z");
		expect(prisma.trackedEpisode.findMany.mock.calls[0][0].where).toEqual(
			where,
		);
	});

	it("counts the UTC year apart, for comparing with Year on Opnshelf", async () => {
		const { prisma, service } = setup();
		const review = await service.getYearInReview("did:plc:a", 2024);
		expect(review.utcYearWatches).toBe(3);
		for (const { count } of [prisma.trackedMovie, prisma.trackedEpisode]) {
			const { watchedDate } = count.mock.calls[0][0].where;
			expect(watchedDate.gte.toISOString()).toBe("2024-01-01T00:00:00.000Z");
			expect(watchedDate.lt.toISOString()).toBe("2025-01-01T00:00:00.000Z");
		}
	});

	it.each([-1, 1887, 9998])("has no review for the year %s", async (year) => {
		const { prisma, service } = setup();
		await expect(
			service.getYearInReview("did:plc:a", year),
		).rejects.toBeInstanceOf(NotFoundException);
		expect(prisma.trackedMovie.findMany).not.toHaveBeenCalled();
	});

	it("is behind the same guard as the Shelf", async () => {
		expect(
			Reflect.getMetadata(GUARDS_METADATA, YearInReviewController),
		).toContain(WatchReadGuard);
		const { prisma } = setup();
		const guard = new WatchReadGuard(prisma as unknown as PrismaService);
		const context = {
			switchToHttp: () => ({
				getRequest: () => ({ params: { userDid: "did:plc:a" } }),
			}),
		} as never;
		await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
			ForbiddenException,
		);
	});
});
