import {
	keepPreviousData,
	type MutationState,
	useMutation,
	useMutationState,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { IntegrationIssueDto } from "./generated/types.gen";
import type {
	IntegrationReviewChoice,
	IntegrationReviewGroup,
} from "./integration-review";
import {
	type IntegrationChoice,
	type IntegrationDefinition,
	integrationChoiceState,
	integrationKey,
	integrationSyncBusyRetry,
} from "./integrations";
import { nowMs } from "./time";

type SentChoice = IntegrationChoice & { kind: string; saved: string };
type Visit = {
	number: number;
	page: number;
	group?: IntegrationReviewGroup;
	itemId?: string;
};

function useIntegrationChoices(
	integration: IntegrationDefinition,
	onSaved: (choice: SentChoice) => void,
) {
	const client = useQueryClient();
	const rootKey = integrationKey(integration);
	const mutationKey = [...rootKey, "issues", "resolve"];
	const mutation = useMutation({
		mutationKey,
		mutationFn: async ({ id, body }: SentChoice) => {
			await integration.api.resolve(id, body);
			return nowMs();
		},
		...integrationSyncBusyRetry,
		onSuccess: async (_savedAt, choice) => {
			await client.cancelQueries({ queryKey: [...rootKey, "issues"] });
			onSaved(choice);
			void client.invalidateQueries({ queryKey: rootKey });
		},
		onError: () =>
			void client.invalidateQueries({ queryKey: [...rootKey, "issues"] }),
	});
	const sent = useMutationState({
		filters: { mutationKey },
		select: ({ state }) => state as MutationState<number, Error, SentChoice>,
	});
	return {
		sent,
		send: (
			item: Pick<IntegrationIssueDto, "id" | "kind">,
			choice: Pick<IntegrationReviewChoice, "body" | "saved">,
		) =>
			mutation.mutate({
				id: item.id,
				kind: item.kind,
				body: choice.body,
				saved: choice.saved,
			}),
	};
}

export type IntegrationReviewSaved = Pick<SentChoice, "kind" | "body">;

export function useIntegrationReview(
	integration: IntegrationDefinition,
	{
		onSaved,
		onArrive,
	}: {
		onSaved: (choice: IntegrationReviewSaved) => void;
		onArrive: () => void;
	},
) {
	const rootKey = integrationKey(integration);
	const [visit, setVisit] = useState<Visit>({ number: 0, page: 1 });
	const [done, setDone] = useState(0);
	const [feedback, setFeedback] = useState<{
		text: string;
		undo?: Pick<IntegrationIssueDto, "id" | "kind">;
	} | null>(null);
	const [movedAt, setMovedAt] = useState(0);
	const shown = useRef<{ visit: number; page: number; itemId?: string }>(null);
	const result = useQuery({
		queryKey: [
			...rootKey,
			"issues",
			"attention",
			visit.group ?? "all",
			visit.page,
			visit.number,
		],
		queryFn: async ({ signal }) => {
			const anchor =
				shown.current?.visit === visit.number ? shown.current : visit;
			const page = await integration.api.issues(
				{
					view: "attention",
					page: anchor.page,
					pageSize: 1,
					...(visit.group ? { group: visit.group } : {}),
					...(anchor.itemId ? { itemId: anchor.itemId } : {}),
				},
				signal,
			);
			if (!signal.aborted)
				shown.current = {
					visit: visit.number,
					page: page.page,
					itemId: page.items[0]?.id,
				};
			return page;
		},
		placeholderData: keepPreviousData,
		refetchInterval: 10_000,
		gcTime: 0,
	});
	const [last, setLast] = useState({ data: result.data, readAt: 0 });
	if (
		result.data &&
		!result.isPlaceholderData &&
		result.dataUpdatedAt !== last.readAt
	)
		setLast({ data: result.data, readAt: result.dataUpdatedAt });
	const data = result.data ?? last.data;
	const failed = result.isError && !result.data;
	const stale = failed || result.isPlaceholderData;
	const go = (next: Omit<Visit, "number">, move = true) => {
		setVisit({ ...next, number: visit.number + 1 });
		if (move) setMovedAt(nowMs());
	};
	if (visit.group && data?.total === 0 && !stale)
		go({ page: 1, group: undefined }, false);
	const choices = useIntegrationChoices(integration, (choice) => {
		const { action, applyToAll, expectedCount } = choice.body;
		onSaved({ kind: choice.kind, body: choice.body });
		if (action === "undo") {
			setFeedback(null);
			setVisit((current) => ({
				number: current.number + 1,
				page: 1,
				itemId: choice.id,
			}));
			setMovedAt(nowMs());
			return;
		}
		setFeedback({
			text: choice.saved,
			...(action === "ignore" && !applyToAll
				? { undo: { id: choice.id, kind: choice.kind } }
				: {}),
		});
		if (action !== "ignore" && action !== "retry" && action !== "link")
			setDone((count) => count + (expectedCount ?? 1));
		if (applyToAll || choice.id === shown.current?.itemId) setMovedAt(nowMs());
	});
	const arrive = useEffectEvent(onArrive);
	const arrivedFor = useRef(0);
	useEffect(() => {
		if (stale || movedAt <= arrivedFor.current || last.readAt < movedAt) return;
		arrivedFor.current = movedAt;
		arrive();
	}, [movedAt, last.readAt, stale]);
	const item = data?.items[0];
	const { progress, error } = item
		? integrationChoiceState(choices.sent, item, last.readAt)
		: { progress: null, error: null };
	const current = failed ? visit.page : (data?.page ?? visit.page);
	const total = data?.total ?? 0;
	const everything = data?.groups
		? Object.values(data.groups).reduce((sum, count) => sum + count, 0)
		: total;
	const number = (value: number) => value.toLocaleString("en");
	const move = (page: number) => {
		setFeedback(null);
		go({ page, group: visit.group });
	};
	return {
		item,
		total,
		everything,
		groups: data?.groups,
		group: visit.group,
		done,
		feedback,
		loading: !item && !result.error && (!data || everything > 0),
		stale,
		loadError: result.error,
		retryLoad: () => void result.refetch(),
		refreshing: result.isFetching,
		position: !data
			? ""
			: failed
				? `Couldn’t load item ${number(visit.page)}`
				: result.isPlaceholderData
					? `Loading item ${number(visit.page)}…`
					: `${number(data.page)} of ${number(total)}`,
		progress,
		error,
		choose: (choice: Pick<IntegrationReviewChoice, "body" | "saved">) => {
			if (item) choices.send(item, choice);
		},
		undo: () => {
			if (feedback?.undo)
				choices.send(feedback.undo, { body: { action: "undo" }, saved: "" });
		},
		filter: (group: IntegrationReviewGroup | undefined) => {
			setFeedback(null);
			go({ page: 1, group }, false);
		},
		previous: {
			disabled:
				result.isPlaceholderData ||
				(failed ? visit.page <= 1 : !data?.hasPreviousPage),
			go: () => move(current - 1),
		},
		next: {
			disabled:
				result.isPlaceholderData ||
				(failed ? visit.page >= total : !data?.hasNextPage),
			go: () => move(current + 1),
		},
	};
}

export function useIntegrationGroupItems(
	integration: IntegrationDefinition,
	group: IntegrationReviewGroup | undefined,
	enabled: boolean,
) {
	return useQuery({
		queryKey: [
			...integrationKey(integration),
			"issues",
			"attention",
			"group",
			group,
		],
		queryFn: ({ signal }) =>
			integration.api.issues(
				{ view: "attention", page: 1, pageSize: 50, group },
				signal,
			),
		enabled: enabled && group !== undefined,
		gcTime: 0,
	});
}

const IGNORED_PAGE_SIZE = 50;

export function useIgnoredIntegrationItems(
	integration: IntegrationDefinition,
	onSaved: (choice: IntegrationReviewSaved) => void,
) {
	const rootKey = integrationKey(integration);
	const [page, setPage] = useState(1);
	const [restored, setRestored] = useState<string | null>(null);
	const result = useQuery({
		queryKey: [...rootKey, "issues", "ignored", page],
		queryFn: ({ signal }) =>
			integration.api.issues(
				{ view: "ignored", page, pageSize: IGNORED_PAGE_SIZE },
				signal,
			),
		placeholderData: keepPreviousData,
		gcTime: 0,
	});
	const choices = useIntegrationChoices(integration, (choice) => {
		onSaved({ kind: choice.kind, body: choice.body });
		setRestored(choice.saved);
	});
	const { data } = result;
	const items = data?.items ?? [];
	const states = items.map((item) =>
		integrationChoiceState(choices.sent, item, result.dataUpdatedAt),
	);
	return {
		items: items.map((item, index) => ({
			item,
			busy: states[index].progress !== null,
			error: states[index].error,
			restore: (title: string) =>
				choices.send(item, {
					body: { action: "undo" },
					saved: `${title} is back in Needs attention.`,
				}),
		})),
		total: data?.total ?? 0,
		loading: result.isPending,
		loadError: result.error,
		retryLoad: () => void result.refetch(),
		restored,
		restoreAll: () => {
			if (data && items[0])
				choices.send(items[0], {
					body: { action: "undo", applyToAll: true, expectedCount: data.total },
					saved: `${data.total.toLocaleString("en")} items are back in Needs attention.`,
				});
		},
		pages: data?.totalPages ?? 1,
		page: data?.page ?? page,
		goTo: setPage,
		moving: result.isPlaceholderData,
	};
}
