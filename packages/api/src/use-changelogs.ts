import {
	type UseQueryOptions,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { releaseNotesControllerMarkReadMutation } from "./generated/@tanstack/react-query.gen";
import { releaseNotesControllerGetReadState } from "./generated/sdk.gen";
import type { ReleaseNotesReadStateDto } from "./generated/types.gen";
import type { Changelog } from "./changelogs";

export type ChangelogsOptions = {
	history?: boolean;
	slug?: string;
	enabled?: boolean;
};

export function useChangelogsState(
	userDid: string | undefined,
	feedOptions: UseQueryOptions<Changelog[], Error, Changelog[], string[]>,
	{ history = false, slug, enabled = true }: ChangelogsOptions = {},
) {
	const client = useQueryClient();
	const feed = useQuery({ ...feedOptions, enabled });
	const readKey = ["changelogs-read", userDid];
	const read = useQuery({
		queryFn: async ({ signal }) => {
			const { data } = await releaseNotesControllerGetReadState({
				signal,
				throwOnError: true,
			});
			return data;
		},
		queryKey: readKey,
		enabled: Boolean(userDid),
		staleTime: 0,
		refetchInterval: 60_000,
	});
	const newest = feed.data?.[0]?.publishedAt;
	const showsNewest =
		history || (slug !== undefined && slug === feed.data?.[0]?.slug);
	const unread = Boolean(
		userDid && newest && read.data && newest > read.data.readThrough,
	);
	const mark = useMutation({
		...releaseNotesControllerMarkReadMutation(),
		mutationKey: ["changelogs", "mark-read"],
		onMutate: () => ({ readKey }),
		onSuccess: (data, _variables, context) => {
			client.setQueryData<ReleaseNotesReadStateDto>(context.readKey, (old) =>
				old && old.readThrough > data.readThrough ? old : data,
			);
		},
	});
	const attempted = useRef<string | null>(null);
	const { mutate } = mark;
	useEffect(() => {
		const key = `${userDid}:${newest}`;
		if (
			!showsNewest ||
			!unread ||
			!newest ||
			!feed.isSuccess ||
			attempted.current === key
		)
			return;
		attempted.current = key;
		mutate({ body: { readThrough: newest } });
	}, [showsNewest, unread, newest, feed.isSuccess, userDid, mutate]);
	return {
		...feed,
		unread,
		readPending: Boolean(userDid) && read.isPending,
		markError: mark.isError,
		retryMark: () => {
			if (newest) mutate({ body: { readThrough: newest } });
		},
	};
}

const decided = new Set<string>();

export function useChangelogAnnouncement({
	userDid,
	changelogs,
	tourSeen,
	installedSlug,
	open,
}: {
	userDid: string | undefined;
	changelogs: Pick<
		ReturnType<typeof useChangelogsState>,
		"data" | "unread" | "readPending"
	>;
	tourSeen: boolean | undefined;
	installedSlug?: string;
	open: (slug: string) => void;
}) {
	const { data, unread, readPending } = changelogs;
	useEffect(() => {
		if (!userDid || !data || readPending || tourSeen === undefined) return;
		if (decided.has(userDid)) return;
		decided.add(userDid);
		const newest = data[0];
		if (!newest || !unread || !tourSeen) return;
		if (installedSlug !== undefined && newest.slug !== installedSlug) return;
		open(newest.slug);
	}, [userDid, data, unread, readPending, tourSeen, installedSlug, open]);
}
