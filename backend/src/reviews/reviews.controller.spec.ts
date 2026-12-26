import type { Mock } from "vitest";
import { Test, type TestingModule } from "@nestjs/testing";
import { ReviewsController } from "./reviews.controller";
import { ReviewsService } from "./reviews.service";

vi.mock("../auth/auth.guard", () => ({
	AuthGuard: vi.fn().mockImplementation(function () {
		return {
			canActivate: vi.fn(() => true),
		};
	}),
}));

vi.mock("../auth/optional-auth.guard", () => ({
	OptionalAuthGuard: vi.fn().mockImplementation(function () {
		return {
			canActivate: vi.fn(() => true),
		};
	}),
}));

// The like/unlike/getReviewLikes handlers are thin passthroughs (guards are
// stubbed here, so they verify nothing about auth) — their behavior is covered
// in reviews.service.spec. The one piece of real controller logic is the
// canonical reviewUrl assembly in getMediaReviews (#115).
describe("ReviewsController", () => {
	let controller: ReviewsController;
	let mockReviewsService: {
		getUserReviews: Mock;
		getMediaReviews: Mock;
		retryBlueskyCrossPost: Mock;
	};

	beforeEach(async () => {
		mockReviewsService = {
			getUserReviews: vi.fn(),
			getMediaReviews: vi.fn(),
			retryBlueskyCrossPost: vi.fn(),
		};

		const module: TestingModule = await Test.createTestingModule({
			controllers: [ReviewsController],
			providers: [{ provide: ReviewsService, useValue: mockReviewsService }],
		}).compile();

		controller = module.get<ReviewsController>(ReviewsController);
	});

	it("builds the canonical reviewUrl as /reviews/{handle}/{rkey}", async () => {
		const base = {
			title: "t",
			markdown: "m",
			description: null,
			posterPath: null,
			likeCount: 0,
			hasLiked: false,
			authorRating: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		};
		mockReviewsService.getMediaReviews.mockResolvedValue({
			items: [
				{
					...base,
					id: "r1",
					rkey: "rkey1",
					path: "my-great-film",
					user: { did: "did:1", handle: "alice.opnshelf.social" },
				},
				{
					...base,
					id: "r2",
					rkey: "rkey2",
					path: null,
					user: { did: "did:2", handle: "bob.opnshelf.social" },
				},
			],
			pagination: {
				total: 2,
				page: 1,
				pageSize: 20,
				totalPages: 1,
				hasNextPage: false,
				hasPreviousPage: false,
			},
		});

		const result = await controller.getMediaReviews(
			{ mediaType: "movie", mediaId: "123" } as never,
			{ user: { did: "did:viewer" } } as never,
		);

		expect(result.items[0].reviewUrl).toBe(
			"/reviews/alice.opnshelf.social/rkey1",
		);
		expect(result.items[1].reviewUrl).toBe(
			"/reviews/bob.opnshelf.social/rkey2",
		);
	});
});
