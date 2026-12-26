import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	grantBlueskyCheckIn,
	readBlueskyCheckIn,
	rememberBlueskyCheckIn,
} from "./bluesky-connect-return";
import {
	useBlueskyCheckInPrompt,
	useWatchingCheckIn,
} from "./use-watching-check-in";

const state = vi.hoisted(() => ({
	own: vi.fn(),
	start: vi.fn(),
	finish: vi.fn(),
	history: vi.fn(),
	progress: vi.fn(),
	celebrate: vi.fn(),
	post: vi.fn(),
	save: vi.fn(),
	permission: vi.fn(),
	connected: false as boolean | undefined,
	error: vi.fn(),
	success: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { error: state.error, success: state.success },
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({
		user: { did: "did:plc:test" },
		userSettings:
			state.connected === undefined
				? null
				: { blueskyCrossPostEnabled: state.connected },
	}),
}));
vi.mock("#/lib/watch-completion", () => ({
	cachedCompletionProgress: state.progress,
	celebrateWatchCompletion: state.celebrate,
}));
vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	checkInsControllerOwn: state.own,
	checkInsControllerStartMutation: () => ({ mutationFn: state.start }),
	checkInsControllerFinishMutation: () => ({ mutationFn: state.finish }),
	showsControllerGetShowWatchHistory: state.history,
	authControllerPermissionsMutation: () => ({ mutationFn: state.permission }),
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
	state.own.mockResolvedValue({ data: { items: [] } });
	sessionStorage.clear();
	state.connected = false;
	state.save.mockResolvedValue({ saved: true });
	state.post.mockResolvedValue({ status: "posted", url: "https://bsky.app/x" });
});

afterEach(() => {
	vi.useRealTimers();
});

function poll() {
	vi.useFakeTimers();
	const client = new QueryClient();
	return renderHook(() => useWatchingCheckIn(true), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
}

/** Requests for the User's own check-in made while this much time passes. */
async function requestsDuring(ms: number) {
	const before = state.own.mock.calls.length;
	await act(() => vi.advanceTimersByTimeAsync(ms));
	return state.own.mock.calls.length - before;
}

it("polls once a minute without a check-in", async () => {
	poll();
	await requestsDuring(1_000);
	expect(state.own).toHaveBeenCalledOnce();
	expect(await requestsDuring(300_000)).toBe(5);
});

it("polls every 10 seconds from the start of a check-in until it is gone", async () => {
	const item = { rkey: "key", mediaId: "42" };
	const { result } = poll();
	await requestsDuring(1_000);

	startReturns("never");
	state.own.mockResolvedValue({ data: { items: [item] } });
	await act(() => result.current.start({ mediaId: "42" }));
	await requestsDuring(1_000);
	expect(await requestsDuring(60_000)).toBe(6);

	state.own.mockResolvedValue({ data: { items: [] } });
	expect(await requestsDuring(10_000)).toBe(1);
	expect(result.current.active).toBeUndefined();
	expect(await requestsDuring(50_000)).toBe(0);
});

it("shows a check-in from another device at the next poll", async () => {
	const { result } = poll();
	await requestsDuring(1_000);
	state.own.mockResolvedValue({
		data: { items: [{ rkey: "key", mediaId: "42" }] },
	});
	await requestsDuring(60_000);
	expect(result.current.active?.rkey).toBe("key");
	expect(await requestsDuring(30_000)).toBe(3);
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
	expect(prompt.current.step).toBeNull();
});

it("posts without asking when that is the preference, even after the menu unmounts", async () => {
	startReturns("always");
	const { menu, prompt } = setup();
	const started = menu.result.current.start({ mediaId: "42" });
	menu.unmount();
	await act(() => started);
	expect(prompt.current.step).toBeNull();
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
	await waitFor(() => expect(prompt.current.step).toBe("ask"));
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
	await waitFor(() => expect(prompt.current.step).toBeNull());
});

it("saves a no without posting", async () => {
	startReturns("ask");
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.step).toBe("ask"));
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
	await waitFor(() => expect(prompt.current.step).toBe("ask"));
	act(() => prompt.current.dismiss());
	await waitFor(() => expect(prompt.current.step).toBeNull());
	expect(state.save).not.toHaveBeenCalled();
	expect(state.post).not.toHaveBeenCalled();
});

it("closes a stale question without posting", async () => {
	startReturns("ask");
	state.save.mockResolvedValue({ saved: false });
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.step).toBe("ask"));
	await act(() => prompt.current.answer(true));
	await waitFor(() => expect(prompt.current.step).toBeNull());
	expect(state.error).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
});

it("does not post when the preference could not be saved", async () => {
	startReturns("ask");
	state.save.mockRejectedValue(new Error("offline"));
	const { menu, prompt } = setup();
	await act(() => menu.result.current.start({ mediaId: "42" }));
	await waitFor(() => expect(prompt.current.step).toBe("ask"));
	await act(() => prompt.current.answer(true));
	expect(state.error).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
	expect(prompt.current.step).toBe("ask");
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
	expect(prompt.current.step).toBeNull();
});

it("explains the permission after a yes, and saves nothing before leaving", async () => {
	startReturns("connect");
	const assign = vi.fn();
	vi.stubGlobal("location", { pathname: "/movies/42/dune", assign });
	state.permission.mockResolvedValue({ authorizationUrl: "https://host/ok" });
	try {
		const { menu, prompt } = setup();
		await act(() => menu.result.current.start({ mediaId: "42" }));
		await waitFor(() => expect(prompt.current.step).toBe("ask"));
		await act(() => prompt.current.answer(true));
		await waitFor(() => expect(prompt.current.step).toBe("permission"));
		expect(state.permission).not.toHaveBeenCalled();
		await act(() => prompt.current.connect());
		expect(assign).toHaveBeenCalledWith("https://host/ok");
		expect(state.save).not.toHaveBeenCalled();
		expect(readBlueskyCheckIn()).toEqual({
			did: "did:plc:test",
			rkey: "key",
			returnTo: "/movies/42/dune",
		});
	} finally {
		vi.unstubAllGlobals();
	}
});

it("finishes the yes once after coming back connected", async () => {
	rememberBlueskyCheckIn({ did: "did:plc:test", rkey: "key", returnTo: "/" });
	expect(grantBlueskyCheckIn()).toBe("/");
	state.connected = true;
	setup();
	await waitFor(() => expect(state.post).toHaveBeenCalledOnce());
	expect(state.save.mock.calls[0][0]).toEqual({
		path: { rkey: "key" },
		body: { post: true },
	});
	expect(readBlueskyCheckIn()).toBeNull();
});

it.each([
	["the permission was declined", "did:plc:test", false],
	["another account came back", "did:plc:other", true],
])("drops the yes when %s", async (_, did, connected) => {
	rememberBlueskyCheckIn({ did, rkey: "key", returnTo: "/", granted: true });
	state.connected = connected;
	setup();
	await waitFor(() => expect(readBlueskyCheckIn()).toBeNull());
	expect(state.save).not.toHaveBeenCalled();
	expect(state.post).not.toHaveBeenCalled();
});

it("ignores an abandoned authorization after connecting elsewhere", async () => {
	rememberBlueskyCheckIn({ did: "did:plc:test", rkey: "key", returnTo: "/" });
	state.connected = true;
	setup();
	await waitFor(() => expect(readBlueskyCheckIn()).toBeNull());
	expect(state.save).not.toHaveBeenCalled();
	expect(state.post).not.toHaveBeenCalled();
});

it("stays on the page when the permission is dismissed while starting", async () => {
	startReturns("connect");
	const assign = vi.fn();
	vi.stubGlobal("location", { pathname: "/movies/42/dune", assign });
	let resolve!: (value: { authorizationUrl: string }) => void;
	state.permission.mockReturnValue(
		new Promise((done) => {
			resolve = done;
		}),
	);
	try {
		const { menu, prompt } = setup();
		await act(() => menu.result.current.start({ mediaId: "42" }));
		await waitFor(() => expect(prompt.current.step).toBe("ask"));
		await act(() => prompt.current.answer(true));
		await waitFor(() => expect(prompt.current.step).toBe("permission"));
		let connecting!: Promise<void>;
		act(() => {
			connecting = prompt.current.connect();
		});
		act(() => prompt.current.dismiss());
		resolve({ authorizationUrl: "https://host/ok" });
		await act(() => connecting);
		expect(assign).not.toHaveBeenCalled();
		expect(readBlueskyCheckIn()).toBeNull();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("survives a browser that blocks storage", () => {
	vi.stubGlobal("sessionStorage", {
		getItem: () => {
			throw new Error("blocked");
		},
		setItem: () => {
			throw new Error("blocked");
		},
		removeItem: () => {
			throw new Error("blocked");
		},
	});
	try {
		state.connected = true;
		expect(() => setup()).not.toThrow();
		expect(state.save).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

describe("celebrating a completed season or show", () => {
	const checkIn = {
		rkey: "check-in",
		userDid: "did:plc:test",
		mediaId: "1399",
		seasonNumber: 1,
		episodeNumber: 2,
		startedAt: "2026-12-26T20:00:00.000Z",
		endsAt: "2026-12-26T20:30:00.000Z",
	};
	const before = { showId: "1399" };
	/** The backend dates the Watch at completion, never at the start (ADR 0054). */
	const watch = (rkey: string, watchedDate: string) => ({
		id: `watch-${rkey}`,
		rkey,
		watchedDate,
		seasonNumber: 1,
		episodeNumber: 2,
	});

	async function watching() {
		const client = new QueryClient();
		state.progress.mockReturnValue(before);
		state.own.mockResolvedValue({ data: { items: [checkIn] } });
		const { result } = renderHook(() => useWatchingCheckIn(), {
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		});
		const hook = () => result.current;
		await waitFor(() => expect(hook().active).toBeDefined());
		state.own.mockResolvedValue({ data: { items: [] } });
		state.finish.mockResolvedValue({ items: [] });
		return {
			finish: () => act(async () => void hook().finish()),
			poll: () => act(() => client.refetchQueries()),
		};
	}

	it("celebrates after a manual finish", async () => {
		const { finish } = await watching();
		state.history.mockResolvedValue({
			data: [watch("check-in", "2026-12-26T20:12:34.567Z")],
		});
		await finish();
		await vi.waitFor(() =>
			expect(state.celebrate).toHaveBeenCalledWith(before, 1),
		);
	});

	it("celebrates after the scheduled end", async () => {
		const { poll } = await watching();
		state.history.mockResolvedValue({
			data: [watch("check-in", checkIn.endsAt)],
		});
		await poll();
		await vi.waitFor(() =>
			expect(state.celebrate).toHaveBeenCalledWith(before, 1),
		);
	});

	it("does not take a separately logged Watch for a cancelled check-in's", async () => {
		const { poll } = await watching();
		state.history.mockResolvedValue({
			data: [
				watch("separate", checkIn.startedAt),
				watch("other", checkIn.endsAt),
			],
		});
		await poll();
		await vi.waitFor(() => expect(state.history).toHaveBeenCalled());
		await act(async () => {});
		expect(state.celebrate).not.toHaveBeenCalled();
	});
});
