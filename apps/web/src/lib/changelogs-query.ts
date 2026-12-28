import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";

const getChangelogs = createServerFn({ method: "GET" }).handler(async () => {
	const { publishedChangelogs } = await import("./changelogs.server");
	return publishedChangelogs();
});
export const changelogsOptions = () =>
	queryOptions({
		queryKey: ["changelogs"],
		queryFn: () => getChangelogs(),
		staleTime: 60_000,
		refetchInterval: 60_000,
	});
