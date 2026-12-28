import { achievementArtwork } from "@opnshelf/api";
import { type ComponentType, createElement, useEffect } from "react";
import { Text, View } from "react-native";
import Animated, {
	Easing,
	useAnimatedStyle,
	useSharedValue,
	withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Ellipse, Path, Polygon, Rect } from "react-native-svg";
import { useTheme } from "@/lib/theme-context";
import { useThemeColors } from "@/theme/colors";

const SHAPES = {
	circle: Circle,
	ellipse: Ellipse,
	path: Path,
	polygon: Polygon,
	rect: Rect,
};

/** The plastic of a case. Artwork, not an interface token; Web has the same. */
export function useShellColor() {
	return useTheme().scheme === "dark" ? "#475569" : "#334155";
}

function AchievementArt({
	achievement,
	tierIndex,
	size,
}: {
	achievement: string;
	tierIndex: number;
	size: number;
}) {
	const { cover, ink, shapes } = achievementArtwork(achievement, tierIndex);
	return (
		<Svg
			width={size}
			height={size}
			viewBox="0 0 120 120"
			fill="none"
			stroke={ink}
			strokeWidth={4}
		>
			{shapes.map(({ shape, fill, ...attributes }, index) =>
				createElement(SHAPES[shape] as ComponentType<object>, {
					...attributes,
					key: index,
					...(fill && { fill: fill === "ink" ? ink : cover }),
				}),
			)}
		</Svg>
	);
}

/**
 * The front of a case with its disc sliding out from behind it, or into it in
 * the small unlock message. Decorative: whatever shows it also states the name
 * and the state in text. Reanimated skips the motion when the device asks for
 * reduced motion.
 */
export function AchievementDisc({
	achievement,
	achievementName,
	name,
	tierIndex,
	unlocked = true,
	small = false,
	still = false,
}: {
	achievement: string;
	achievementName: string;
	name: string;
	tierIndex: number;
	unlocked?: boolean;
	small?: boolean;
	/** With `small`: leaves the disc half out of its case, without motion. */
	still?: boolean;
}) {
	const { scheme } = useTheme();
	const colors = useThemeColors();
	const shell = useShellColor();
	const { cover, ink } = achievementArtwork(achievement, tierIndex);
	const scale = small ? 0.36 : 1;
	const width = 178 * scale;
	const height = 246 * scale;
	const disc = small ? 58 : 208;

	const progress = useSharedValue(0);
	useEffect(() => {
		if (still) return;
		progress.value = withTiming(1, {
			duration: small ? 1300 : 900,
			easing: Easing.out(Easing.cubic),
		});
	}, [progress, small, still]);
	const caseStyle = useAnimatedStyle(() => ({
		transform: [
			{ perspective: 900 },
			{
				rotateY: small
					? "0deg"
					: `${80 * (1 - Math.min(1, progress.value * 1.8))}deg`,
			},
		],
	}));
	const discStyle = useAnimatedStyle(() => {
		const moved = Math.max(0, (progress.value - 0.4) / 0.6);
		return {
			transform: small
				? [{ translateX: -42 * moved }, { rotate: `${-200 * moved}deg` }]
				: [
						{ translateX: -76 * (1 - moved) },
						{ rotate: `${-150 * (1 - moved)}deg` },
					],
		};
	});

	return (
		<View
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
			style={{
				width: unlocked ? 272 * scale + (small ? 6 : 0) : width,
				height,
			}}
		>
			{unlocked && (
				<Animated.View
					style={[
						{ position: "absolute", right: 0, top: (height - disc) / 2 },
						discStyle,
					]}
				>
					<Svg width={disc} height={disc} viewBox="0 0 208 208">
						<Circle cx={104} cy={104} r={104} fill={cover} />
						<Path
							d="M104 104 156 14A104 104 0 0 1 198 60ZM104 104 52 194A104 104 0 0 1 10 148Z"
							fill="#ffffff"
							opacity={0.28}
						/>
						<Circle
							cx={104}
							cy={104}
							r={102.5}
							fill="none"
							stroke="#ffffff"
							strokeWidth={3}
							opacity={0.3}
						/>
						<Circle cx={104} cy={104} r={17} fill="#94a3b8" />
						<Circle
							cx={104}
							cy={104}
							r={8}
							fill={scheme === "dark" ? "#0f172a" : "#ffffff"}
						/>
					</Svg>
				</Animated.View>
			)}
			<Animated.View
				style={[
					{
						width,
						height,
						padding: 6 * scale,
						paddingLeft: 13 * scale,
						borderRadius: small ? 5 : 9,
						transformOrigin: "left",
					},
					unlocked
						? { backgroundColor: shell }
						: { borderWidth: 1.5, borderColor: colors.borderStrong },
					caseStyle,
				]}
			>
				<View
					style={[
						{ flex: 1, borderRadius: 3, overflow: "hidden" },
						unlocked
							? { backgroundColor: cover }
							: { borderWidth: 1, borderColor: colors.borderStrong },
					]}
				>
					<View
						style={[
							{ height: small ? 9 : 22, justifyContent: "center" },
							unlocked
								? { backgroundColor: "rgba(255,255,255,0.3)" }
								: {
										borderBottomWidth: 1,
										borderBottomColor: colors.borderStrong,
									},
						]}
					>
						{!small && (
							<Text
								maxFontSizeMultiplier={1}
								className="px-[11px] font-sans-semibold text-xs"
								style={{ color: unlocked ? ink : colors.mutedForeground }}
							>
								{unlocked ? achievementName : "Locked"}
							</Text>
						)}
					</View>
					{!small && (
						<Text
							maxFontSizeMultiplier={1}
							className="px-[11px] pt-2.5 font-display-bold text-[19px] leading-6"
							style={{ color: unlocked ? ink : colors.mutedForeground }}
						>
							{name}
						</Text>
					)}
					<View className="flex-1 items-center justify-center">
						{unlocked ? (
							<AchievementArt
								achievement={achievement}
								tierIndex={tierIndex}
								size={small ? 40 : 112}
							/>
						) : (
							<View
								className="size-[124px] items-center justify-center rounded-full"
								style={{
									borderWidth: 1.5,
									borderStyle: "dashed",
									borderColor: colors.borderStrong,
								}}
							>
								<View
									className="size-[26px] rounded-full"
									style={{ borderWidth: 1.5, borderColor: colors.borderStrong }}
								/>
							</View>
						)}
					</View>
				</View>
			</Animated.View>
		</View>
	);
}
