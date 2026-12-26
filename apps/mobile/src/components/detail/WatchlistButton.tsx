import { Bookmark } from "lucide-react-native";
import { Pressable } from "react-native";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/lib/auth-context";
import { useListMembership } from "@/lib/use-lists";
import { useThemeColors } from "@/theme/colors";

/**
 * Watchlist toggle for media detail screens: a square icon button in the shelf
 * row, filled while the item is on the Watchlist. The Watchlist is the
 * `isDefault` "watchlist" system list, read and written through the same
 * `useListMembership` cache as the list sheet, so both stay in sync. Mirrors
 * the Watchlist button in web's `MediaActionsBar`.
 */
export function WatchlistButton({
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}) {
	const colors = useThemeColors();
	const { isAuthenticated } = useAuth();
	const { memberships, toggle, isPending, isKnown, isLoadError, refetch } =
		useListMembership({
			mediaType,
			mediaId,
			seasonNumber,
			episodeNumber,
		});

	if (!isAuthenticated) return null;

	const isInWatchlist =
		memberships.find((l) => l.listSlug === "watchlist")?.isInList ?? false;

	// Until the read answers, a press could only guess between add and remove.
	const isLoading = !isKnown && !isLoadError;
	const blocked = isPending || isLoading;

	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={
				isLoadError
					? "Couldn’t load your Watchlist. Try again"
					: isLoading
						? "Watchlist, loading"
						: isInWatchlist
							? "Remove from Watchlist"
							: "Add to Watchlist"
			}
			accessibilityState={{
				disabled: blocked,
				selected: isInWatchlist,
				busy: blocked,
			}}
			onPress={isLoadError ? refetch : () => toggle("watchlist", isInWatchlist)}
			disabled={blocked}
			className="size-12 items-center justify-center rounded-lg border border-border"
			style={{ opacity: blocked ? 0.6 : 1 }}
		>
			{isLoadError ? (
				<Text className="font-medium text-foreground text-xs">Retry</Text>
			) : (
				<Bookmark
					color={isInWatchlist ? colors.accent : colors.mutedForeground}
					fill={isInWatchlist ? colors.accent : "transparent"}
					size={20}
				/>
			)}
		</Pressable>
	);
}
