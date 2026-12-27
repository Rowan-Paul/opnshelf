import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";

/** The author and record key in a `/reviews/{author}/{rkey}` path or URL. */
export function parseReviewPath(
	reviewUrl: string | undefined,
): { handle: string; rkey: string } | null {
	const match = reviewUrl?.match(/(?:^|\/)reviews\/([^/?#]+)\/([^/?#]+)/);
	return match ? { handle: match[1], rkey: match[2] } : null;
}

/**
 * Shared Review links are the media page plus `?review=/reviews/{did}/{rkey}`
 * (`webReviewUrl`). The Web App opens its reader over the page; here the Review
 * opens on top of it, so Back returns to the title.
 */
export function useSharedReviewLink() {
	const router = useRouter();
	const { review } = useLocalSearchParams<{ review?: string }>();

	useEffect(() => {
		const params = parseReviewPath(review);
		if (!params) return;
		// Clear it first, so opening the same link again is a change.
		router.setParams({ review: undefined });
		router.push({ pathname: "/reviews/[handle]/[rkey]", params });
	}, [review, router]);
}
