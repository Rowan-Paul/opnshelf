import {
	type AchievementDto,
	type AchievementUnlockDto,
	achievementShelf,
	recentAchievements,
	requestAchievementCheck,
	useAchievementCheck,
} from "@opnshelf/api";
import {
	QueryClient,
	QueryClientProvider,
	useQuery,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const check = vi.hoisted(() => vi.fn());
vi.mock("../../../../packages/api/src/generated/sdk.gen", async (original) => ({
	...(await original<object>()),
	achievementsControllerCheckAchievements: check,
}));

const tier = (key: string, threshold: number, unlocked: boolean) => ({
	key,
	name: key,
	threshold,
	requirement: `Watch ${threshold}`,
	summary: `${threshold} watched`,
	unlocked,
	unlockedAt: null,
});
const track = (value?: number): AchievementDto => ({
	key: "movies",
	name: "Movies",
	description: "",
	public: true,
	...(value !== undefined && { value }),
	tiers: [tier("first", 10, true), tier("second", 1500, false)],
});
const unlock = (
	key: string,
	unlockedAt: string | null = "2026-12-25T12:00:00.000Z",
): AchievementUnlockDto => ({
	...tier(key, 10, true),
	unlockedAt,
	achievement: "movies",
	achievementName: "Movies",
	position: 1,
	public: true,
});

describe("achievement shelf", () => {
	it("shows other people unlocked cases only, and no empty tracks", () => {
		const locked = { ...track(), tiers: [tier("third", 10, false)] };
		const shelf = achievementShelf([track(), locked]);
		expect(shelf.isOwner).toBe(false);
		expect(shelf.tracks).toHaveLength(1);
		expect(shelf.tracks[0].cases.map((item) => item.tier.key)).toEqual([
			"first",
		]);
		expect(shelf.tracks[0].caption).toBe("1 of 2");
	});
});

it("lists the newest unlocks first, then undated ones from the highest tier", () => {
	const dated = (key: string, unlockedAt: string) => ({
		...tier(key, 10, true),
		unlockedAt,
	});
	const recent = recentAchievements([
		{
			...track(),
			tiers: [tier("a", 1, true), tier("b", 2, true), tier("c", 3, false)],
		},
		{
			...track(),
			tiers: [
				tier("d", 1, true),
				dated("e", "2026-12-26T12:00:00.000Z"),
				dated("f", "2026-12-27T12:00:00.000Z"),
			],
		},
	]);
	expect(recent.map((item) => item.tier.key)).toEqual(["f", "e", "b", "a"]);
});

describe("useAchievementCheck", () => {
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={new QueryClient()}>
			{children}
		</QueryClientProvider>
	);
	const settle = () => act(() => vi.advanceTimersByTimeAsync(1000));
	beforeEach(() => {
		vi.useFakeTimers();
		check.mockReset().mockResolvedValue({ data: { unlocks: [] } });
	});
	afterEach(() => vi.useRealTimers());

	it("checks on open and once for a burst of saves", async () => {
		const onUnlock = vi.fn();
		renderHook(() => useAchievementCheck("did:plc:a", onUnlock), { wrapper });
		await settle();
		expect(check).toHaveBeenCalledTimes(1);
		expect(onUnlock).not.toHaveBeenCalled();

		check.mockResolvedValue({ data: { unlocks: [unlock("Pilot")] } });
		for (let i = 0; i < 5; i++) requestAchievementCheck();
		await settle();
		expect(check).toHaveBeenCalledTimes(2);
		expect(onUnlock).toHaveBeenCalledExactlyOnceWith([unlock("Pilot")]);
	});

	it("checks again for a save made while a check was running", async () => {
		let finish = (_: unknown) => {};
		check.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		renderHook(() => useAchievementCheck("did:plc:a", vi.fn()), { wrapper });
		await settle();
		requestAchievementCheck();
		await settle();
		expect(check).toHaveBeenCalledTimes(1);
		finish({ data: { unlocks: [] } });
		await settle();
		expect(check).toHaveBeenCalledTimes(2);
	});

	it("stays quiet after a failure and keeps working", async () => {
		check.mockRejectedValueOnce(new Error("offline"));
		const onUnlock = vi.fn();
		renderHook(() => useAchievementCheck("did:plc:a", onUnlock), { wrapper });
		await settle();
		check.mockResolvedValue({ data: { unlocks: [unlock("Pilot")] } });
		requestAchievementCheck();
		await settle();
		expect(onUnlock).toHaveBeenCalledTimes(1);
	});

	it("reloads a shelf whose first load started before the unlock", async () => {
		const client = new QueryClient();
		let finish = (_: unknown) => {};
		const load = vi
			.fn()
			.mockReturnValueOnce(
				new Promise((resolve) => {
					finish = resolve;
				}),
			)
			.mockResolvedValue("unlocked");
		check.mockResolvedValue({ data: { unlocks: [unlock("Pilot")] } });
		const { result } = renderHook(
			() => {
				useAchievementCheck("did:plc:a", vi.fn());
				return useQuery({
					queryKey: [{ _id: "achievementsControllerGetAchievements" }],
					queryFn: load,
				}).data;
			},
			{
				wrapper: ({ children }) => (
					<QueryClientProvider client={client}>{children}</QueryClientProvider>
				),
			},
		);
		await settle();
		finish("locked");
		await settle();
		expect(result.current).toBe("unlocked");
	});

	it("does nothing while signed out", async () => {
		renderHook(() => useAchievementCheck(undefined, vi.fn()), { wrapper });
		requestAchievementCheck();
		await settle();
		expect(check).not.toHaveBeenCalled();
	});
});
