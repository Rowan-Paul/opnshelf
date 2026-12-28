import type { AchievementUnlockDto } from "@opnshelf/api";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastHostContext } from "@/components/ui/toast-host";
import { AchievementUnlocks } from "./AchievementUnlocks";

const mocks = vi.hoisted(() => ({
	announce: (_: unknown) => {},
	push: vi.fn(),
	share: vi.fn(),
	user: { did: "did:plc:a", handle: "rowan.test", needsOnboarding: false },
	checked: vi.fn(),
}));
vi.mock("@opnshelf/api", async (original) => ({
	...(await original<object>()),
	useAchievementCheck: (did: unknown, onUnlock: (u: unknown) => void) => {
		mocks.checked(did);
		mocks.announce = onUnlock;
	},
}));
vi.mock("react-native", () => ({
	AccessibilityInfo: { announceForAccessibility: vi.fn() },
	AppState: { addEventListener: () => ({ remove: vi.fn() }) },
	Pressable: "pressable",
	View: "view",
}));
vi.mock("expo-router", () => ({ router: { push: mocks.push } }));
vi.mock("lucide-react-native", () => ({ X: "x" }));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: mocks.user }),
}));
vi.mock("@/lib/share-link", () => ({ shareLink: mocks.share }));
vi.mock("./AchievementDisc", () => ({ AchievementDisc: "disc" }));

const unlock = (
	key: string,
	extra: Partial<AchievementUnlockDto> = {},
): AchievementUnlockDto => ({
	key,
	name: key,
	threshold: 10,
	requirement: "",
	summary: "10 watched",
	unlocked: true,
	unlockedAt: "2026-12-25T12:00:00.000Z",
	achievement: "movies",
	achievementName: "Movies",
	position: 1,
	public: true,
	...extra,
});

let view: ReactTestRenderer;
const tree = (topHost: string | null = null) => (
	<ToastHostContext.Provider
		value={{ register: () => () => {}, topHost, stack: null }}
	>
		<AchievementUnlocks />
	</ToastHostContext.Provider>
);
const announce = (...unlocks: AchievementUnlockDto[]) =>
	act(async () => mocks.announce(unlocks));
const advance = (ms: number) =>
	act(async () => {
		vi.advanceTimersByTime(ms);
	});
const message = () =>
	view.root.findAll((node) => String(node.type) === "pressable")[0];
const shareButtons = () =>
	view.root.findAll((node) => String(node.type) === "button");

beforeEach(async () => {
	vi.useFakeTimers();
	mocks.user.needsOnboarding = false;
	await act(async () => {
		view = create(tree());
	});
});
afterEach(async () => {
	await act(async () => view.unmount());
	vi.useRealTimers();
	vi.clearAllMocks();
});

it("opens the unlocked case, and shares its link", async () => {
	await announce(unlock("pilot"));
	shareButtons()[0].props.onPress();
	expect(mocks.share).toHaveBeenCalledWith(
		expect.objectContaining({
			path: "/profile/did:plc:a/achievements?achievement=pilot",
		}),
	);
	await act(async () => message().props.onPress());
	expect(mocks.push).toHaveBeenCalledWith(
		"/profile/rowan.test/achievements?achievement=pilot",
	);
	expect(view.toJSON()).toBeNull();
});

it("shows batches one after another and lets each time out", async () => {
	await announce(unlock("pilot"));
	await announce(unlock("critic"), unlock("byline"));
	expect(message().props.accessibilityLabel).toContain("pilot");
	await advance(10_000);
	expect(message().props.accessibilityLabel).toContain(
		"2 achievements unlocked",
	);
	expect(shareButtons()).toHaveLength(0);
	await advance(10_000);
	expect(view.toJSON()).toBeNull();
});

it("opens all Achievements for several unlocks or earlier history", async () => {
	await announce(unlock("critic"), unlock("byline"));
	await act(async () => message().props.onPress());
	await announce(unlock("pilot", { unlockedAt: null }));
	await act(async () => message().props.onPress());
	expect(mocks.push.mock.calls).toEqual([
		["/profile/rowan.test/achievements"],
		["/profile/rowan.test/achievements"],
	]);
});

it("waits for an open sheet to close and does not share a private unlock", async () => {
	await act(async () => view.update(tree("sheet")));
	await announce(unlock("pilot", { public: false }));
	await advance(20_000);
	expect(view.toJSON()).toBeNull();
	await act(async () => view.update(tree()));
	expect(message().props.accessibilityLabel).toContain("pilot");
	expect(shareButtons()).toHaveLength(0);
});

it("does not check before onboarding is done", async () => {
	mocks.user.needsOnboarding = true;
	await act(async () => view.update(tree("again")));
	expect(mocks.checked).toHaveBeenLastCalledWith(undefined);
});
