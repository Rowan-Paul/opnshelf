import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CommunityReviews from "./CommunityReviews";

const mockUseAuth = vi.fn();
const mockUseMediaReviews = vi.fn();
const mockUseToggleReviewLike = vi.fn();

vi.mock("#/lib/auth-context", () => ({
	useAuth: () => mockUseAuth(),
}));

vi.mock("#/lib/hooks/useReviews", () => ({
	useMediaReviews: (opts: unknown) => mockUseMediaReviews(opts),
	useToggleReviewLike: () => mockUseToggleReviewLike(),
	useDeleteReview: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
}));

// The edit dialog (Milkdown + a settings query) is exercised by its own tests;
// stub it here so an own-review card renders without a QueryClient/editor.
vi.mock("./ReviewDialog", () => ({
	ReviewDialog: () => null,
}));

// CommunityReviews uses Link + useLocation from the router. Stub them so the
// component renders without a RouterProvider (otherwise useLocation reads a null
// router context and throws "Cannot read properties of null (reading 'isServer')").
vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, children }: { to?: string; children?: ReactNode }) => (
		<a href={typeof to === "string" ? to : "#"}>{children}</a>
	),
	useLocation: ({
		select,
	}: {
		select?: (loc: { hash: string }) => unknown;
	} = {}) => (select ? select({ hash: "" }) : { hash: "" }),
}));

function review(overrides: Record<string, unknown>) {
	return {
		id: "r1",
		reviewTitle: "A title",
		markdown: "Body text",
		userDid: "did:plc:u1",
		userHandle: "user1",
		userDisplayName: undefined,
		userAvatar: null,
		likeCount: 0,
		hasLiked: false,
		createdAt: new Date().toISOString(),
		...overrides,
	};
}

describe("CommunityReviews", () => {
	afterEach(() => {
		cleanup();
	});

	beforeEach(() => {
		mockUseAuth.mockReturnValue({ user: null });
		mockUseToggleReviewLike.mockReturnValue({
			likeReview: vi.fn(),
			unlikeReview: vi.fn(),
			isLikePending: false,
			isUnlikePending: false,
		});
	});

	it("calls likeReview when like button is clicked", () => {
		mockUseAuth.mockReturnValue({
			user: { did: "did:plc:viewer" },
			isAuthenticated: true,
		});
		const likeReview = vi.fn();
		mockUseToggleReviewLike.mockReturnValue({
			likeReview,
			unlikeReview: vi.fn(),
			isLikePending: false,
			isUnlikePending: false,
		});
		mockUseMediaReviews.mockReturnValue({
			data: { items: [review({})] },
			isLoading: false,
		});

		render(<CommunityReviews mediaType="movie" mediaId="123" />);
		const likeButton = screen.getByLabelText("Like review");
		fireEvent.click(likeButton);
		expect(likeReview).toHaveBeenCalledWith("r1");
	});

	it("shares the current media page with this review open", () => {
		mockUseAuth.mockReturnValue({ user: null });
		mockUseMediaReviews.mockReturnValue({
			data: { items: [review({ reviewUrl: "/reviews/user1/rkey1" })] },
			isLoading: false,
		});
		const share = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "share", {
			configurable: true,
			value: share,
		});

		render(<CommunityReviews mediaType="movie" mediaId="123" />);
		fireEvent.click(screen.getByText("Share"));

		expect(share).toHaveBeenCalledWith(
			expect.objectContaining({
				url: `${window.location.origin}/?review=%2Freviews%2Fuser1%2Frkey1`,
			}),
		);
	});
});
