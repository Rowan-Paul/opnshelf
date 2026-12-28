import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AchievementShelf } from "./AchievementShelf";

const m = vi.hoisted(() => ({
	focus: undefined as (() => () => void) | undefined,
	load: async (): Promise<unknown> => ({ items: [] }),
}));
vi.mock("react-native", () => ({
	Pressable: "pressable",
	Text: "rn-text",
	View: "view",
}));
vi.mock("expo-router", () => ({
	useFocusEffect: (effect: () => () => void) => {
		m.focus = effect;
	},
}));
vi.mock("lucide-react-native", () => ({ Disc: "disc" }));
vi.mock("@/components/ui/states", () => ({
	EmptyState: "empty",
	ErrorState: "error",
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/lib/use-wide-layout", () => ({ useWideLayout: () => false }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("./AchievementDisc", () => ({ useShellColor: () => "#000" }));
vi.mock("./AchievementSheet", () => ({ AchievementSheet: "sheet" }));
vi.mock("@opnshelf/api", async (original) => ({
	...(await original<object>()),
	achievementsControllerGetAchievementsOptions: () => ({
		queryKey: ["achievements"],
		queryFn: () => m.load(),
	}),
}));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const tier = (key: string) => ({
	key,
	name: key,
	threshold: 50,
	requirement: "",
	summary: "",
	unlocked: true,
	unlockedAt: null,
});
const cached = {
	items: [
		{
			key: "movies",
			name: "Movies",
			description: "",
			public: true,
			tiers: [tier("opening-night"), tier("regular")],
		},
	],
};

/** Shows the shelf of a link, with the previous visit still in the cache. */
function openLink() {
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
	});
	client.setQueryData(["achievements"], cached);
	let tree!: ReturnType<typeof create>;
	act(() => {
		tree = create(
			<QueryClientProvider client={client}>
				<AchievementShelf
					handle="alex.test"
					did="did:plc:alex"
					openTier="regular"
				/>
			</QueryClientProvider>,
		);
	});
	return {
		tree,
		selected: () =>
			tree.root.findAllByType("sheet" as never)[0]?.props.selected?.tier.key,
		wait: (ms: number) =>
			act(async () => {
				await vi.advanceTimersByTimeAsync(ms);
			}),
	};
}

it("opens a linked case after the screen arrives and closes it when the screen loses focus", async () => {
	m.load = async () => cached;
	const { tree, selected, wait } = openLink();
	const blur = m.focus?.();
	await wait(100);
	expect(selected()).toBeUndefined();
	await wait(1000);
	expect(selected()).toBe("regular");
	act(() => blur?.());
	expect(selected()).toBeUndefined();
	act(() => tree.unmount());
});

it("keeps a cached link closed until its visibility is known again", async () => {
	let finish = (_: unknown) => {};
	m.load = () =>
		new Promise((resolve) => {
			finish = resolve;
		});
	const { tree, selected, wait } = openLink();
	m.focus?.();
	await wait(2000);
	expect(selected()).toBeUndefined();
	finish({ items: [] });
	await wait(100);
	expect(tree.root.findAllByType("sheet" as never)).toHaveLength(0);
	act(() => tree.unmount());
});

it("drops a cached link when its visibility cannot be checked", async () => {
	m.load = async () => {
		throw new Error("down");
	};
	const { tree, selected, wait } = openLink();
	m.focus?.();
	await wait(20_000);
	expect(selected()).toBeUndefined();
	expect(tree.root.findAllByType("error" as never)).toHaveLength(1);
	act(() => tree.unmount());
});

it("does not replace a case the User picked before the linked one opened", async () => {
	m.load = async () => cached;
	const { tree, selected, wait } = openLink();
	m.focus?.();
	await wait(100);
	act(() =>
		tree.root
			.findByProps({ accessibilityLabel: "opening-night, unlocked" })
			.props.onPress(),
	);
	await wait(2000);
	expect(selected()).toBe("opening-night");
	act(() => tree.unmount());
});
