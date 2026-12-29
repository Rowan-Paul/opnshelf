import { Image } from "expo-image";
import { ImageOff } from "lucide-react-native";
import { View } from "react-native";
import { cn } from "@/lib/cn";
import { tmdbImageSource } from "@/lib/tmdb";
import { useTwStyle } from "@/lib/use-tw-style";
import { useThemeColors } from "@/theme/colors";

/**
 * Poster/still image with a graceful placeholder when no URL is available.
 * `expo-image` skips the initial fade for cache hits. The aspect ratio is
 * controlled by the caller via `className` (e.g. `aspect-2/3 w-full`).
 *
 * `expo-image` is not a react-native-core component, so Uniwind's `className`
 * prop is a no-op at runtime — we resolve the classes to a `style` object
 * (see `useTwStyle`) and pass that instead.
 */
export function PosterImage({
	url,
	className = "",
	contentFit = "cover",
	defer = false,
}: {
	url: string | undefined;
	className?: string;
	contentFit?: "cover" | "contain";
	/** Holds the image's place without downloading it yet. */
	defer?: boolean;
}) {
	const colors = useThemeColors();
	const style = useTwStyle(className);

	if (!url) {
		return (
			<View
				className={cn(
					"items-center justify-center bg-background-subtle",
					className,
				)}
			>
				<ImageOff color={colors.mutedForeground} size={28} />
			</View>
		);
	}

	if (defer) return <View className={cn("bg-background-subtle", className)} />;

	return (
		<Image
			source={tmdbImageSource(url)}
			style={style}
			contentFit={contentFit}
			transition={{ duration: 200, skipOnCacheHit: "all" }}
		/>
	);
}
