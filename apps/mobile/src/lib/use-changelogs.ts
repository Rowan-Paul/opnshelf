import { fetchChangelogs } from "@opnshelf/api";
import {
	type ChangelogsOptions,
	useChangelogsState,
} from "@opnshelf/api/changelogs-react";
import { useAuth } from "./auth-context";
import { env } from "./env";
import { useForeground } from "./use-foreground";

const changelogsOptions = () => ({
	queryKey: ["changelogs", env.siteUrl],
	queryFn: ({ signal }: { signal: AbortSignal }) =>
		fetchChangelogs(env.siteUrl, signal),
	// The feed holds every Changelog in full and changes about once a release. No
	// timer: launch, a return to the app and opening Changelogs read it, at most
	// hourly.
	staleTime: 60 * 60 * 1000,
});

export function useChangelogs(options: ChangelogsOptions = {}) {
	const { user } = useAuth();
	const foreground = useForeground();
	return useChangelogsState(user?.did, changelogsOptions(), {
		...options,
		enabled: options.enabled !== false && foreground,
	});
}
