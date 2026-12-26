import { listPath } from "@opnshelf/api";
import { Share2 } from "lucide-react-native";
import { Pressable } from "react-native";
import { shareLink } from "@/lib/share-link";
import { useThemeColors } from "@/theme/colors";

/**
 * Header action that shares a List by its owner's DID (ADR 0067). Leave it out
 * for a Private List, whose link opens nothing for anyone else.
 */
export function ListShareButton({
	ownerDid,
	list,
}: {
	ownerDid: string;
	list: { slug: string; name: string };
}) {
	const themeColors = useThemeColors();
	return (
		<Pressable
			hitSlop={8}
			accessibilityRole="button"
			accessibilityLabel="Share list"
			onPress={() =>
				shareLink({
					path: listPath(ownerDid, list.slug),
					title: list.name,
					surface: "list_detail",
				})
			}
		>
			<Share2 color={themeColors.mutedForeground} size={20} />
		</Pressable>
	);
}
