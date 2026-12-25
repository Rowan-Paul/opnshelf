import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AchievementShelf } from "./AchievementShelf";

const m = vi.hoisted(() => ({
	focus: undefined as (() => () => void) | undefined,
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
vi.mock("@/components/ui/states", () => ({ ErrorState: "error" }));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/lib/use-wide-layout", () => ({ useWideLayout: () => false }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("./AchievementDisc", () => ({ useShellColor: () => "#000" }));
vi.mock("./AchievementSheet", () => ({ AchievementSheet: "sheet" }));
vi.mock("@opnshelf/api", async (original) => ({
	...(await original<object>()),
	achievementsControllerGetAchievementsOptions: () => ({
		queryKey: ["achievements"],
		queryFn: () => ({ items: [] }),
	}),
}));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("opens a linked case after the screen arrives and closes it when the screen loses focus", () => {
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
	});
	client.setQueryData(["achievements"], {
		items: [
			{
				key: "movies",
				name: "Movies",
				description: "",
				public: true,
				tiers: [
					{
						key: "regular",
						name: "Regular",
						threshold: 50,
						requirement: "Watch 50 different movies",
						summary: "50 different movies watched",
						unlocked: true,
						unlockedAt: null,
					},
				],
			},
		],
	});
	let tree!: ReturnType<typeof create>;
	act(() => {
		tree = create(
			<QueryClientProvider client={client}>
				<AchievementShelf
					handle="alex.test"
					isOwner={false}
					openTier="regular"
				/>
			</QueryClientProvider>,
		);
	});
	const selected = () =>
		tree.root.findByType("sheet" as never).props.selected?.tier.key;

	const blur = m.focus?.();
	expect(selected()).toBeUndefined();
	act(() => void vi.runOnlyPendingTimers());
	expect(selected()).toBe("regular");
	act(() => blur?.());
	expect(selected()).toBeUndefined();
	act(() => tree.unmount());
	client.clear();
});
