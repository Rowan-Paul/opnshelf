import {
	type AchievementUnlockDto,
	achievementNews,
	achievementPath,
	achievementsPath,
	requestAchievementCheck,
	useAchievementCheck,
} from "@opnshelf/api";
import { nowMs } from "@opnshelf/api/time";
import { type Href, router } from "expo-router";
import { X } from "lucide-react-native";
import { useContext, useEffect, useState } from "react";
import { AccessibilityInfo, AppState, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { ToastHostContext } from "@/components/ui/toast-host";
import { useAuth } from "@/lib/auth-context";
import { shareLink } from "@/lib/share-link";
import { useThemeColors } from "@/theme/colors";
import { AchievementDisc } from "./AchievementDisc";

const MESSAGE_MS = 10_000;
const MIN_AWAY_MS = 5 * 60 * 1000;
/** Clears the native tab bar, which this overlay cannot measure. */
const TAB_BAR = 64;

/** Checks for new unlocks after the User logs something and announces them. */
export function AchievementUnlocks() {
	const { user } = useAuth();
	const [queue, setQueue] = useState<AchievementUnlockDto[][]>([]);
	// A sheet covers this overlay, so hold the message until it closes.
	const covered = !!useContext(ToastHostContext)?.topHost;
	const userDid = user && !user.needsOnboarding ? user.did : undefined;

	useAchievementCheck(userDid, (unlocks) =>
		setQueue((current) => [...current, unlocks]),
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: another account never sees this one's messages
	useEffect(() => setQueue([]), [userDid]);

	// Check again when the app comes back after a while, for synced Watches.
	useEffect(() => {
		let leftAt: number | undefined;
		const subscription = AppState.addEventListener("change", (state) => {
			if (state === "background") leftAt = nowMs();
			else if (state === "active" && leftAt !== undefined) {
				if (nowMs() - leftAt >= MIN_AWAY_MS) requestAchievementCheck();
				leftAt = undefined;
			}
		});
		return () => subscription.remove();
	}, []);

	const [unlocks] = queue;
	if (!unlocks || !user || covered) return null;
	return (
		<UnlockMessage
			key={unlocks[0].key}
			unlocks={unlocks}
			handle={user.handle}
			did={user.did}
			onDismiss={() =>
				setQueue((current) => current.filter((item) => item !== unlocks))
			}
		/>
	);
}

function UnlockMessage({
	unlocks,
	handle,
	did,
	onDismiss,
}: {
	unlocks: AchievementUnlockDto[];
	handle: string;
	/** Shared links name the User by DID (ADR 0067). */
	did: string;
	onDismiss: () => void;
}) {
	const colors = useThemeColors();
	const insets = useSafeAreaInsets();
	const { title, detail } = achievementNews(unlocks);
	const [first] = unlocks;
	const single =
		unlocks.length === 1 && first.unlockedAt !== null ? first : undefined;
	const spoken = `${single ? "Achievement unlocked. " : ""}${title}. ${detail}`;

	useEffect(() => AccessibilityInfo.announceForAccessibility(spoken), [spoken]);
	// The parent passes a new callback per render; the timer runs once.
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	useEffect(() => {
		const timer = setTimeout(onDismiss, MESSAGE_MS);
		return () => clearTimeout(timer);
	}, []);

	return (
		<View
			pointerEvents="box-none"
			className="absolute right-3 left-3 items-center"
			style={{ bottom: insets.bottom + TAB_BAR }}
		>
			<View className="w-full max-w-[440px] gap-2 rounded-2xl border border-border-strong bg-card p-3 shadow-lg">
				<View className="flex-row items-start">
					<Pressable
						accessibilityRole="button"
						accessibilityLabel={spoken}
						accessibilityHint="Opens it on your profile"
						className="min-w-0 flex-1 flex-row items-center gap-3"
						onPress={() => {
							onDismiss();
							router.push(
								(single
									? achievementPath(handle, single.key)
									: achievementsPath(handle)) as Href,
							);
						}}
					>
						<AchievementDisc
							small
							achievement={first.achievement}
							achievementName={first.achievementName}
							name={first.name}
							tierIndex={first.position - 1}
						/>
						<View className="min-w-0 flex-1">
							{single && (
								<Text className="text-muted-foreground text-sm">
									Achievement unlocked
								</Text>
							)}
							<Text className="font-display-bold text-foreground text-lg">
								{title}
							</Text>
							<Text className="text-muted-foreground text-sm">{detail}</Text>
						</View>
					</Pressable>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel="Dismiss"
						hitSlop={8}
						className="size-9 items-center justify-center"
						onPress={onDismiss}
					>
						<X color={colors.mutedForeground} size={20} />
					</Pressable>
				</View>
				{single?.public && (
					<Button
						label="Share"
						size="sm"
						variant="secondary"
						onPress={() =>
							shareLink({
								path: achievementPath(did, single.key),
								title: single.name,
								surface: "achievement_unlock",
							})
						}
					/>
				)}
			</View>
		</View>
	);
}
