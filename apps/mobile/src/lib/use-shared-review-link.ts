import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useEffect } from "react";

/** The author and record key in a `/reviews/{author}/{rkey}` path or URL. */
export function parseReviewPath(
	reviewUrl: string | string[] | undefined,
): { handle: string; rkey: string } | null {
	// A parameter that is in the URL twice arrives as an array.
	const url = Array.isArray(reviewUrl) ? reviewUrl[0] : reviewUrl;
	const match = url?.match(/(?:^|\/)reviews\/([^/?#]+)\/([^/?#]+)/);
	return match ? { handle: match[1], rkey: match[2] } : null;
}

/**
 * Shared Review links are the media page plus `?review=/reviews/{did}/{rkey}`
 * (`webReviewUrl`). The Web App opens its reader over the page; here the Review
 * opens on top of it, so Back returns to the title.
 */
export function useSharedReviewLink() {
	const router = useRouter();
	const navigation = useNavigation();
	const { review } = useLocalSearchParams<{ review?: string | string[] }>();

	useEffect(() => {
		const params = parseReviewPath(review);
		if (!params) return;
		// Clear it first, so opening the same link again is a change. Through this
		// screen's own navigation: `router.setParams` targets whichever route is
		// focused, which on a cold start is not yet this one.
		navigation.setParams({ review: undefined } as never);
		router.push({ pathname: "/reviews/[handle]/[rkey]", params });
	}, [review, navigation, router]);
}
