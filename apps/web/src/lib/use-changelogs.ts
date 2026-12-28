import {
	type ChangelogsOptions,
	useChangelogsState,
} from "@opnshelf/api/changelogs-react";
import { useAuth } from "./auth-context";
import { changelogsOptions } from "./changelogs-query";

export function useChangelogs(options: ChangelogsOptions = {}) {
	const { user } = useAuth();
	return useChangelogsState(user?.did, changelogsOptions(), options);
}
