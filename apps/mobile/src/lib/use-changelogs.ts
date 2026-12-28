import { fetchChangelogs } from "@opnshelf/api";
import {
	type ChangelogsOptions,
	useChangelogsState,
} from "@opnshelf/api/changelogs-react";
import { useAuth } from "./auth-context";
import { env } from "./env";

const changelogsOptions = () => ({
	queryKey: ["changelogs", env.siteUrl],
	queryFn: ({ signal }: { signal: AbortSignal }) =>
		fetchChangelogs(env.siteUrl, signal),
	staleTime: 60_000,
	refetchInterval: 60_000,
});

export function useChangelogs(options: ChangelogsOptions = {}) {
	const { user } = useAuth();
	return useChangelogsState(user?.did, changelogsOptions(), options);
}
