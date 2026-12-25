import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { useWatchingCheckIn } from "./use-watching-check-in";

const state = vi.hoisted(() => ({
	start: vi.fn(),
	post: vi.fn(),
	error: vi.fn(),
	success: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { error: state.error, success: state.success },
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:plc:test" } }),
}));
vi.mock("#/lib/watch-completion", () => ({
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

function setup() {
	const client = new QueryClient();
	return renderHook(() => useWatchingCheckIn(), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
}

beforeEach(() => {
	vi.resetAllMocks();
	state.start.mockResolvedValue({ rkey: "key", mediaId: "42" });
});

it("posts to Bluesky only when asked", async () => {
	const { result } = setup();
	await waitFor(() => expect(result.current.canPostToBluesky).toBe(true));
	await act(() => result.current.start({ mediaId: "42" }));
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
});

it("posts even when the menu that started the check-in unmounts", async () => {
	state.post.mockResolvedValue({ status: "posted", url: "https://bsky.app/x" });
	const { result, unmount } = setup();
	const started = result.current.start({ mediaId: "42" }, true);
	unmount();
	await started;
	expect(state.post.mock.calls[0][0]).toEqual({ path: { rkey: "key" } });
	expect(state.success).toHaveBeenCalledWith(
		"Posted to Bluesky",
		expect.objectContaining({
			action: expect.objectContaining({ label: "View post" }),
		}),
	);
});

it("offers a retry that posts the same check-in without starting it again", async () => {
	state.post
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce({ status: "posted", url: "https://bsky.app/x" });
	const { result } = setup();
	await act(() => result.current.start({ mediaId: "42" }, true));
	const { action } = state.error.mock.calls[0][1];
	expect(action.label).toBe("Retry");
	await act(async () => action.onClick());
	await waitFor(() => expect(state.success).toHaveBeenCalledOnce());
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.post).toHaveBeenCalledTimes(2);
});

it("does not post when the check-in could not start", async () => {
	state.start.mockRejectedValue(new Error("conflict"));
	const { result } = setup();
	await act(() => result.current.start({ mediaId: "42" }, true));
	expect(state.post).not.toHaveBeenCalled();
});
