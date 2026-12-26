import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import {
	useBlueskyCheckInPrompt,
	useWatchingCheckIn,
} from "./use-watching-check-in";

const state = vi.hoisted(() => ({
	start: vi.fn(),
	post: vi.fn(),
	save: vi.fn(),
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
		data: { items: [] },
	}),
	checkInsControllerStartMutation: () => ({ mutationFn: state.start }),
	checkInsControllerPostToBlueskyMutation: () => ({ mutationFn: state.post }),
	checkInsControllerAnswerBlueskyPromptMutation: () => ({
		mutationFn: state.save,
	}),
}));

function setup() {
	const client = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	return {
		menu: renderHook(() => useWatchingCheckIn(), { wrapper }),
		prompt: renderHook(() => useBlueskyCheckInPrompt(), { wrapper }).result,
	};
}

function startReturns(blueskyPosting: string) {
	state.start.mockResolvedValue({ rkey: "key", mediaId: "42", blueskyPosting });
}

beforeEach(() => {
	vi.resetAllMocks();
	state.save.mockResolvedValue({ saved: true });
	state.post.mockResolvedValue({ status: "posted", url: "https://bsky.app/x" });
});

it.each([
	"never",
	"unavailable",
])("neither posts nor asks when posting is %s", async (posting) => {
	startReturns(posting);
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
	expect(prompt.current.open).toBe(false);
});

it("posts without asking when that is the preference, even after the menu unmounts", async () => {
	startReturns("always");
	const { menu, prompt } = setup();
	const started = menu.result.current.start({ mediaId: "42" });
	menu.unmount();
	await act(() => started);
	expect(prompt.current.open).toBe(false);
	expect(state.post.mock.calls[0][0]).toEqual({ path: { rkey: "key" } });
	expect(state.success).toHaveBeenCalledWith(
		"Posted to Bluesky",
		expect.objectContaining({
			action: expect.objectContaining({ label: "View post" }),
		}),
	);
});

it("asks the first time, then saves a yes before posting that check-in", async () => {
	startReturns("ask");
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.open).toBe(true));
	expect(state.post).not.toHaveBeenCalled();
	await act(() => prompt.current.answer(true));
	expect(state.save.mock.calls[0][0]).toEqual({
		path: { rkey: "key" },
		body: { post: true },
	});
	expect(state.post.mock.calls[0][0]).toEqual({ path: { rkey: "key" } });
	expect(state.save.mock.invocationCallOrder[0]).toBeLessThan(
		state.post.mock.invocationCallOrder[0],
	);
	await waitFor(() => expect(prompt.current.open).toBe(false));
});

it("saves a no without posting", async () => {
	startReturns("ask");
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.open).toBe(true));
	await act(() => prompt.current.answer(false));
	expect(state.save.mock.calls[0][0]).toEqual({
		path: { rkey: "key" },
		body: { post: false },
	});
	expect(state.post).not.toHaveBeenCalled();
});

it("saves and posts nothing when the question is dismissed", async () => {
	startReturns("ask");
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.open).toBe(true));
	act(() => prompt.current.dismiss());
	await waitFor(() => expect(prompt.current.open).toBe(false));
	expect(state.save).not.toHaveBeenCalled();
	expect(state.post).not.toHaveBeenCalled();
});

it("closes a stale question without posting", async () => {
	startReturns("ask");
	state.save.mockResolvedValue({ saved: false });
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.open).toBe(true));
	await act(() => prompt.current.answer(true));
	await waitFor(() => expect(prompt.current.open).toBe(false));
	expect(state.error).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
});

it("does not post when the preference could not be saved", async () => {
	startReturns("ask");
	state.save.mockRejectedValue(new Error("offline"));
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.open).toBe(true));
	await act(() => prompt.current.answer(true));
	expect(state.error).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
	expect(prompt.current.open).toBe(true);
});

it("offers a retry that posts the same check-in without starting it again", async () => {
	startReturns("always");
	state.post.mockRejectedValueOnce(new Error("offline"));
	const { menu } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	const { action } = state.error.mock.calls[0][1];
	expect(action.label).toBe("Retry");
	await act(async () => action.onClick());
	await waitFor(() => expect(state.success).toHaveBeenCalledOnce());
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.post).toHaveBeenCalledTimes(2);
});

it("does not post or ask when the check-in could not start", async () => {
	state.start.mockRejectedValue(new Error("conflict"));
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	expect(state.post).not.toHaveBeenCalled();
	expect(prompt.current.open).toBe(false);
});
