import { analyticsPage } from "@opnshelf/api";
import { useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import { useEffect, useRef } from "react";
import { noteCurrentPathname, posthog, setAnalyticsPage } from "./posthog";

/** Manual screen tracking for Expo Router + PostHog. */
export function useScreenTracking() {
	const pathname = usePathname();
	const page = analyticsPage(useSegments(), useGlobalSearchParams());
	const screenSection = pathname.split("/")[1] || "home";
	const previous = useRef<{ page: string; section: string } | undefined>(
		undefined,
	);

	useEffect(() => noteCurrentPathname(pathname), [pathname]);

	useEffect(() => {
		if (previous.current?.page === page) return;
		setAnalyticsPage(page);
		posthog?.screen(screenSection, {
			page,
			previous_screen: previous.current?.section ?? null,
		});
		previous.current = { page, section: screenSection };
	}, [page, screenSection]);
}
