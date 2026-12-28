import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFollowingWatchingActivity } from "./WatchingActivity";

const state = vi.hoisted(() => ({
	following: vi.fn(),
	appState: "active",
	listeners: new Set<() => void>(),
}));

// React Native defines window; without it React Query thinks it runs on a
// server and never polls.
vi.hoisted(() => {
	vi.stubGlobal("window", globalThis);
});

vi.mock("react-native", () => ({
	AppState: {
		get currentState() {
			return state.appState;
		},
		addEventListener: (_: string, listener: () => void) => {
			state.listeners.add(listener);
			return { remove: () => state.listeners.delete(listener) };
		},
	},
	View: "view",
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:plc:test" } }),
}));
vi.mock("@/lib/use-watching-check-in", () => ({
	useWatchingCheckIn: () => ({}),
}));
vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	checkInsControllerFollowingOptions: () => ({
		queryKey: ["following"],
		queryFn: state.following,
	}),
}));

let renderer: ReactTestRenderer;

beforeEach(async () => {
	vi.useFakeTimers();
	state.appState = "active";
	state.following.mockReset().mockResolvedValue({ items: [] });
	function Fixture() {
		useFollowingWatchingActivity({});
		return null;
	}
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={new QueryClient()}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
});
afterEach(() => {
	act(() => renderer.unmount());
	expect(state.listeners.size).toBe(0);
	vi.useRealTimers();
});

async function requestsDuring(ms: number) {
	const before = state.following.mock.calls.length;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
	return state.following.mock.calls.length - before;
}

async function appBecomes(next: string) {
	state.appState = next;
	await act(async () => {
		for (const listener of state.listeners) listener();
	});
}

it("polls once a minute", async () => {
	expect(await requestsDuring(300_000)).toBe(5);
});

it("stops in the background and catches up on return", async () => {
	await appBecomes("background");
	expect(await requestsDuring(600_000)).toBe(0);
	const before = state.following.mock.calls.length;
	await appBecomes("active");
	expect(state.following.mock.calls.length - before).toBe(1);
	expect(await requestsDuring(60_000)).toBe(1);
});

it("keeps polling while the app is only inactive", async () => {
	await appBecomes("inactive");
	expect(await requestsDuring(60_000)).toBe(1);
});
