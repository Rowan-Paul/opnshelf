import { useWindowDimensions } from "react-native";
import { backdropUrl } from "@/lib/tmdb";

/**
 * Backdrop URL for a detail hero: w780 on phones, w1280 on tablets. Reads the
 * window's short side, not `useWideLayout`, which larger text turns off and a
 * phone on its side turns on.
 */
export function useDetailBackdrop(
	path: string | null | undefined,
): string | undefined {
	const { width, height } = useWindowDimensions();
	return backdropUrl(path, Math.min(width, height) >= 600 ? "w1280" : "w780");
}
