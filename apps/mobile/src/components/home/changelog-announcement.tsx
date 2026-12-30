import { usersControllerGetMySettingsOptions } from "@opnshelf/api";
import { useChangelogAnnouncement } from "@opnshelf/api/changelogs-react";
import { useQuery } from "@tanstack/react-query";
import { router, useIsFocused } from "expo-router";
import { useAuth } from "@/lib/auth-context";
import { useChangelogs } from "@/lib/use-changelogs";
import { TOUR_VERSION } from "@/lib/welcome-tour";

// Updated with each Mobile release that has a corresponding Changelog.
const INSTALLED_CHANGELOG = "faster-discover-and-smoother-list-syncing";

/** Opens the installed release's Changelog over Home while it is unread. */
export function ChangelogAnnouncement() {
	const { user } = useAuth();
	const isFocused = useIsFocused();
	const changelogs = useChangelogs({ enabled: Boolean(user) });
	const { data: settings } = useQuery({
		...usersControllerGetMySettingsOptions(),
		enabled: Boolean(user),
	});
	useChangelogAnnouncement({
		userDid: isFocused && user && !user.needsOnboarding ? user.did : undefined,
		changelogs,
		tourSeen: settings && settings.welcomeTourMobileVersion >= TOUR_VERSION,
		installedSlug: INSTALLED_CHANGELOG,
		open: (slug) =>
			router.push({ pathname: "/changelogs/[slug]", params: { slug } }),
	});
	return null;
}
