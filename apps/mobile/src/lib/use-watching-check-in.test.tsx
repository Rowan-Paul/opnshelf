import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	confirmWatchingCheckIn,
	useWatchingCheckIn,
} from "./use-watching-check-in";

const state = vi.hoisted(() => ({
	start: vi.fn(),
	finish: vi.fn(),
	history: vi.fn(),
	progress: vi.fn(),
	celebrate: vi.fn(),
	own: vi.fn(),
	post: vi.fn(),
	save: vi.fn(),
	permission: vi.fn(),
	explain: vi.fn(),
	authorize: vi.fn(),
	error: vi.fn(),
	success: vi.fn(),
	alert: vi.fn(),
	dialog: vi.fn(),
}));

vi.mock("react-native", () => ({
	Alert: { alert: state.alert },
	Linking: { openURL: vi.fn() },
}));
vi.mock("@/components/ui/dialog", () => ({
	useDialog: () => ({ showDialog: state.dialog }),
}));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({ error: state.error, success: state.success }),
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({
		user: { did: "did:plc:test" },
		runAuthorizationUrl: state.authorize,
	}),
}));
vi.mock("@/lib/auth-handoff", () => ({
	beginHandoff: async () => "challenge",
}));
vi.mock("@/components/settings/permission-request", () => ({
	usePermissionRequest: () => state.explain,
}));
vi.mock("@/lib/watch-completion", () => ({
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

beforeEach(() => {
	vi.resetAllMocks();
	state.own.mockResolvedValue({ data: { items: [] } });
	state.save.mockResolvedValue({ saved: true });
	state.explain.mockResolvedValue(true);
	state.permission.mockResolvedValue({ authorizationUrl: "https://host/ok" });
	state.authorize.mockResolvedValue(true);
	state.post.mockResolvedValue({ status: "posted", url: "https://bsky.app/x" });
});

function startReturns(blueskyPosting: string) {
	state.start.mockResolvedValue({ rkey: "key", mediaId: "42", blueskyPosting });
}

/** Press one app dialog action; simulate completed dismissal separately. */
const press = (index: number) =>
	act(async () => {
		const action = state.dialog.mock.calls[0][0].actions[index];
		action.onPress?.();
		action.onDismiss?.();
	});

async function setup(client = new QueryClient()) {
	let hook!: ReturnType<typeof useWatchingCheckIn>;
	function Fixture() {
		hook = useWatchingCheckIn();
		return null;
	}
	await act(async () => {
		create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	return () => hook;
}

it.each([
	"never",
	"unavailable",
])("neither posts nor asks when posting is %s", async (posting) => {
	startReturns(posting);
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
	expect(state.dialog).not.toHaveBeenCalled();
	expect(state.alert).not.toHaveBeenCalled();
});

it("posts without asking when that is the preference", async () => {
	startReturns("always");
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	expect(state.dialog).not.toHaveBeenCalled();
	expect(state.alert).not.toHaveBeenCalled();
	expect(state.post.mock.calls[0][0]).toEqual({ path: { rkey: "key" } });
	expect(state.success).toHaveBeenCalledOnce();
});

it("asks the first time, then saves a yes before posting that check-in", async () => {
	startReturns("ask");
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	expect(state.alert).not.toHaveBeenCalled();
	expect(state.dialog.mock.calls[0][0]).toMatchObject({
		title: "Post check-ins to Bluesky?",
		actions: [
			{ label: "Don’t post", variant: "ghost" },
			{ label: "Always post", variant: "default" },
		],
	});
	expect(state.post).not.toHaveBeenCalled();
	await press(1);
	expect(state.save.mock.calls[0][0]).toEqual({
		path: { rkey: "key" },
		body: { post: true },
	});
	expect(state.post.mock.calls[0][0]).toEqual({ path: { rkey: "key" } });
	expect(state.save.mock.invocationCallOrder[0]).toBeLessThan(
		state.post.mock.invocationCallOrder[0],
	);
});

it.each([
	"ask",
	"connect",
])("closing the %s dialog posts and saves nothing", async (posting) => {
	startReturns(posting);
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	await act(async () => state.dialog.mock.calls[0][0].onCancel?.());
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.save).not.toHaveBeenCalled();
	expect(state.explain).not.toHaveBeenCalled();
	expect(state.post).not.toHaveBeenCalled();
});

it("connects Bluesky after a yes, then saves it and posts", async () => {
	startReturns("connect");
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	const action = state.dialog.mock.calls[0][0].actions[1];
	await act(async () => action.onPress?.());
	expect(state.explain).not.toHaveBeenCalled();
	await act(async () => action.onDismiss());
	expect(state.explain).toHaveBeenCalledWith("bluesky");
	expect(state.permission.mock.calls[0][0]).toEqual({
		body: {
			integration: "bluesky",
			action: "connect",
			platform: "mobile",
			codeChallenge: "challenge",
		},
	});
	expect(state.authorize).toHaveBeenCalledWith("https://host/ok");
	expect(state.save).toHaveBeenCalledOnce();
	expect(state.post).toHaveBeenCalledOnce();
});

it.each([
	["the explanation is closed", () => state.explain.mockResolvedValue(false)],
	["the browser is closed", () => state.authorize.mockResolvedValue(false)],
	[
		"the permission is declined",
		() => state.authorize.mockRejectedValue(new Error("declined")),
	],
])("saves and posts nothing when %s", async (_, stop) => {
	startReturns("connect");
	stop();
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	await press(1);
	expect(state.save).not.toHaveBeenCalled();
	expect(state.post).not.toHaveBeenCalled();
});

it("saves a no without connecting", async () => {
	startReturns("connect");
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	await press(0);
	expect(state.save).toHaveBeenCalledOnce();
	expect(state.explain).not.toHaveBeenCalled();
});

it("saves a no without posting", async () => {
	startReturns("ask");
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	await press(0);
	expect(state.save.mock.calls[0][0]).toEqual({
		path: { rkey: "key" },
		body: { post: false },
	});
	expect(state.post).not.toHaveBeenCalled();
});

it("does not post after answering a stale question", async () => {
	startReturns("ask");
	state.save.mockResolvedValue({ saved: false });
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	await press(1);
	expect(state.error).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
});

it("does not post when the preference could not be saved", async () => {
	startReturns("ask");
	state.save.mockRejectedValue(new Error("offline"));
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	await press(1);
	expect(state.error).toHaveBeenCalledOnce();
	expect(state.post).not.toHaveBeenCalled();
});

it("offers a retry that posts the same check-in without starting it again", async () => {
	startReturns("always");
	state.post.mockResolvedValue({ status: "failed" });
	const hook = await setup();
	await act(() => hook().start({ mediaId: "42" }));
	await act(async () => state.error.mock.calls[0][1].action.onPress());
	expect(state.start).toHaveBeenCalledOnce();
	expect(state.post).toHaveBeenCalledTimes(2);
});

it("starts a replacement only after it is confirmed", () => {
	const start = vi.fn();
	confirmWatchingCheckIn({ mediaId: "42" }, {
		active: { rkey: "old", title: "Dune" },
		start,
	} as never);
	expect(start).not.toHaveBeenCalled();
	state.alert.mock.calls[0][2][1].onPress();
	expect(start).toHaveBeenCalledWith({ mediaId: "42", replaceId: "old" });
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
		const hook = await setup(client);
		await vi.waitFor(() => expect(hook().active).toBeDefined());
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
