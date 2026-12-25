import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import {
	confirmWatchingCheckIn,
	useWatchingCheckIn,
} from "./use-watching-check-in";

const state = vi.hoisted(() => ({
	start: vi.fn(),
	post: vi.fn(),
	error: vi.fn(),
	success: vi.fn(),
	alert: vi.fn(),
}));

vi.mock("react-native", () => ({
	Alert: { alert: state.alert },
	Linking: { openURL: vi.fn() },
}));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({ error: state.error, success: state.success }),
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:plc:test" } }),
}));
vi.mock("@/lib/watch-completion", () => ({
	cachedCompletionProgress: vi.fn(),
	celebrateWatchCompletion: vi.fn(),
}));
vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	checkInsControllerOwn: async () => ({
		data: { items: [], canPostToBluesky: true },
	}),
	checkInsControllerStartMutation: () => ({ mutationFn: state.start }),
	checkInsControllerPostToBlueskyMutation: () => ({ mutationFn: state.post }),
}));

beforeEach(() => {
	vi.resetAllMocks();
	state.start.mockResolvedValue({ rkey: "key", mediaId: "42" });
});

async function setup() {
	let hook!: ReturnType<typeof useWatchingCheckIn>;
	function Fixture() {
		hook = useWatchingCheckIn();
		return null;
	}
	await act(async () => {
		create(
			<QueryClientProvider client={new QueryClient()}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	return () => hook;
}

it("posts to Bluesky only when asked", async () => {
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	expect(state.post).not.toHaveBeenCalled();
	state.post.mockResolvedValue({ status: "posted", url: "https://bsky.app/x" });
	await act(() => hook().start({ mediaId: "42" }, true));
	expect(state.post.mock.calls[0][0]).toEqual({ path: { rkey: "key" } });
	expect(state.success).toHaveBeenCalledOnce();
});

it("offers a retry that posts the same check-in without starting it again", async () => {
	state.post.mockResolvedValue({ status: "failed" });
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }, true));
	await act(async () => state.error.mock.calls[0][1].action.onPress());
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.post).toHaveBeenCalledTimes(2);
});

it("keeps the Bluesky choice through the replace confirmation", () => {
	const start = vi.fn();
	confirmWatchingCheckIn(
		{ mediaId: "42" },
		{ active: { rkey: "old", title: "Dune" }, start } as never,
		true,
	);
	expect(start).not.toHaveBeenCalled();
	state.alert.mock.calls[0][2][1].onPress();
	expect(start).toHaveBeenCalledWith({ mediaId: "42", replaceId: "old" }, true);
});
