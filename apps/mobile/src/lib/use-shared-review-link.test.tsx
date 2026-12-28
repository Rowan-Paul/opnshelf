import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseReviewPath, useSharedReviewLink } from "./use-shared-review-link";

const mocks = vi.hoisted(() => ({
	params: {} as { review?: string | string[] },
	router: { push: vi.fn() },
	navigation: { setParams: vi.fn() },
}));
vi.mock("expo-router", () => ({
	useLocalSearchParams: () => mocks.params,
	useNavigation: () => mocks.navigation,
	useRouter: () => mocks.router,
}));

function Screen() {
	useSharedReviewLink();
	return null;
}

const REVIEW = "/reviews/did:plc:alice/abc123";
const REVIEW_ROUTE = {
	pathname: "/reviews/[handle]/[rkey]",
	params: { handle: "did:plc:alice", rkey: "abc123" },
};

beforeEach(() => {
	mocks.params = {};
	mocks.router.push.mockReset();
	mocks.navigation.setParams.mockReset();
});

describe("useSharedReviewLink", () => {
	it("opens the shared Review once per opened link", () => {
		mocks.params = { review: REVIEW };
		let view!: ReturnType<typeof create>;
		act(() => {
			view = create(<Screen />);
		});
		expect(mocks.router.push).toHaveBeenCalledExactlyOnceWith(REVIEW_ROUTE);
		expect(mocks.navigation.setParams).toHaveBeenCalledWith({
			review: undefined,
		});

		mocks.params = {};
		act(() => view.update(<Screen />));
		expect(mocks.router.push).toHaveBeenCalledTimes(1);

		mocks.params = { review: REVIEW };
		act(() => view.update(<Screen />));
		expect(mocks.router.push).toHaveBeenCalledTimes(2);
	});

	it.each([
		undefined,
		"compose",
		"/reviews/did:plc:alice",
	])("stays on the title for %s", (review) => {
		mocks.params = { review };
		act(() => {
			create(<Screen />);
		});
		expect(mocks.router.push).not.toHaveBeenCalled();
	});
});

describe("parseReviewPath", () => {
	it("reads links shared with a handle and full URLs", () => {
		const alice = { handle: "alice.test", rkey: "abc123" };
		expect(parseReviewPath("/reviews/alice.test/abc123")).toEqual(alice);
		expect(
			parseReviewPath("https://opnshelf.xyz/reviews/alice.test/abc123"),
		).toEqual(alice);
	});

	it("takes the first of a repeated parameter", () => {
		expect(parseReviewPath([REVIEW, "/reviews/bob.test/x"])).toEqual(
			REVIEW_ROUTE.params,
		);
	});
});
