import { usersControllerGetMySettingsOptions } from "@opnshelf/api";
import { useChangelogAnnouncement } from "@opnshelf/api/changelogs-react";
import { useQuery } from "@tanstack/react-query";
import { useChangelogsDialog } from "#/components/changelogs/ChangelogsDialog";
import { TOUR_VERSION } from "#/components/tour/WelcomeTour";
import { useAuth } from "#/lib/auth-context";
import { useChangelogs } from "#/lib/use-changelogs";

/** Opens the newest unread Changelog over Home after a release. */
export function ChangelogAnnouncement() {
	const { user } = useAuth();
	const dialog = useChangelogsDialog();
	const changelogs = useChangelogs({ enabled: Boolean(user) });
	const { data: settings } = useQuery({
		...usersControllerGetMySettingsOptions(),
		enabled: Boolean(user),
	});
	useChangelogAnnouncement({
		userDid: user && !user.needsOnboarding ? user.did : undefined,
		changelogs,
		tourSeen: settings && settings.welcomeTourWebVersion >= TOUR_VERSION,
		// A shared link may already have opened the Changelog it points at.
		open: (slug) => {
			if (!dialog?.isOpen) dialog?.open(slug);
		},
	});
	return null;
}
