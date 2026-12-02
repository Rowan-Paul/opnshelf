import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { posthog } from "./provider";

/** Tracks client-side route changes; PostHog's automatic page views are disabled. */
export function PostHogPageviewTracker() {
	const { pathname, isPending, isMediaDetail, title } = useRouterState({
		structuralSharing: true,
		select: (state) => {
			const match = state.matches.at(-1);
			const isMediaDetail =
				match?.routeId === "/movies/$movieId/$movieName/" ||
				match?.routeId === "/shows/$showId/$showName/";

			return {
				pathname: state.location.pathname,
				isPending: state.status !== "idle",
				isMediaDetail,
				title:
					isMediaDetail && match.status === "success" && match.loaderData
						? match.meta?.find((entry) => entry?.title)?.title
						: undefined,
			};
		},
	});
	const routeSection = pathname.split("/")[1] || "home";
	const pageKey = isMediaDetail ? pathname : routeSection;
	const previousPageKey = useRef<string | null>(null);
	const previousRouteSection = useRef<string | null>(null);

	useEffect(() => {
		if (isPending || previousPageKey.current === pageKey) return;
		if (isMediaDetail && !title) {
			previousPageKey.current = null;
			return;
		}

		posthog.capture("$pageview", {
			// Do not send query strings or dynamic path segments, which can contain
			// credentials or user-generated identifiers.
			$current_url: window.location.origin,
			$pathname: `/${routeSection}`,
			previous_route_section: previousRouteSection.current,
			...(title ? { resolved_page_title: title } : {}),
		});
		previousPageKey.current = pageKey;
		previousRouteSection.current = routeSection;
	}, [isPending, isMediaDetail, pageKey, routeSection, title]);

	return null;
}
