// @vitest-environment jsdom
import {
	client as apiClient,
	notesControllerGetUserNotesInfiniteQueryKey,
	notesControllerGetUserNotesQueryKey,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	invalidateUserNotesQueries,
	useDeleteNote,
	useUpsertNote,
} from "./useNotes";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const config = apiClient.getConfig();
afterEach(() => {
	cleanup();
	apiClient.setConfig(config);
});

describe("invalidateUserNotesQueries", () => {
	it("invalidates the affected user's paginated and infinite note collections", async () => {
		const client = new QueryClient();
		const pageKey = notesControllerGetUserNotesQueryKey({
			path: { userDid: "did:plc:viewer" },
			query: { page: 2, pageSize: 10 },
		});
		const infiniteKey = notesControllerGetUserNotesInfiniteQueryKey({
			path: { userDid: "did:plc:viewer" },
			query: { pageSize: 20 },
		});
		const otherUserKey = notesControllerGetUserNotesQueryKey({
			path: { userDid: "did:plc:other" },
		});
		client.setQueryData(pageKey, { items: [] });
		client.setQueryData(infiniteKey, { pages: [], pageParams: [] });
		client.setQueryData(otherUserKey, { items: [] });

		await invalidateUserNotesQueries(client, "did:plc:viewer");

		expect(client.getQueryState(pageKey)?.isInvalidated).toBe(true);
		expect(client.getQueryState(infiniteKey)?.isInvalidated).toBe(true);
		expect(client.getQueryState(otherUserKey)?.isInvalidated).toBe(false);
	});
});

// A write that failed or timed out may still have landed.
it("reads the notes list again after a failed save or delete", async () => {
	apiClient.setConfig({
		baseUrl: "https://api.test",
		fetch: async () => new Response("{}", { status: 500 }),
	});
	const note = {
		userDid: "did:plc:viewer",
		mediaType: "movie",
		mediaId: "42",
	} as const;
	const client = new QueryClient();
	const listKey = notesControllerGetUserNotesQueryKey({
		path: { userDid: note.userDid },
	});
	const { result } = renderHook(
		() => ({ save: useUpsertNote(note), remove: useDeleteNote(note) }),
		{
			wrapper: ({ children }: { children: ReactNode }) =>
				createElement(QueryClientProvider, { client }, children),
		},
	);
	const { save, remove } = result.current;
	for (const write of [
		() =>
			save.mutateAsync({
				body: { mediaType: "movie", mediaId: "42", content: "Mine" },
			}),
		() => remove.mutateAsync({ path: { noteId: "n1" } }),
	]) {
		client.setQueryData<unknown>(listKey, { items: [] });
		await act(() => expect(write()).rejects.toBeDefined());
		expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
	}
});
