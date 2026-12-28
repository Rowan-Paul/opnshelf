import { analyticsPage, analyticsSection } from "@opnshelf/api";
import { useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import { useEffect, useRef } from "react";
import { noteCurrentPathname, posthog, setAnalyticsPage } from "./posthog";

/** Manual screen tracking for Expo Router + PostHog. */
export function useScreenTracking() {
	const pathname = usePathname();
	const page = analyticsPage(useSegments(), useGlobalSearchParams());
	const screenSection = analyticsSection(page);
	// Each Movie and Show counts, as on Web. The address itself is never sent.
	const isMediaDetail = page === "/movies/*/*" || page === "/shows/*/*";
	const pageKey = isMediaDetail ? pathname : page;
	const previous = useRef<{ key: string; section: string } | undefined>(
		undefined,
	);

	useEffect(() => noteCurrentPathname(pathname), [pathname]);

	useEffect(() => {
		if (previous.current?.key === pageKey) return;
		setAnalyticsPage(page);
		posthog?.screen(screenSection, {
			page,
			previous_screen: previous.current?.section ?? null,
		});
		previous.current = { key: pageKey, section: screenSection };
	}, [page, pageKey, screenSection]);
}
