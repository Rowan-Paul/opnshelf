import {
	type NoteResponseDto,
	notesControllerGetNoteQueryKey,
	notesControllerGetUserNotesInfiniteQueryKey,
	notesControllerGetUserNotesQueryKey,
} from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { cacheNote, invalidateUserNotesQueries } from "./use-note";

vi.mock("expo-haptics", () => ({
	ImpactFeedbackStyle: { Light: "light" },
	NotificationFeedbackType: { Success: "success" },
	impactAsync: vi.fn(),
	notificationAsync: vi.fn(),
}));

vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:viewer" } }),
}));

describe("invalidateUserNotesQueries", () => {
	it("invalidates the user's paginated and infinite note collections only", async () => {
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

const path = { userDid: "did:plc:one" };
const noteKey = notesControllerGetNoteQueryKey({
	path,
	query: { mediaType: "movie", mediaId: "42" },
});
const pagesKey = notesControllerGetUserNotesInfiniteQueryKey({
	path,
	query: { pageSize: 20 },
});
const pageKey = notesControllerGetUserNotesQueryKey({
	path,
	query: { page: 1, pageSize: 3 },
});
const contents = (page: { items: { content: string }[] } | undefined) =>
	page?.items.map((item) => item.content);

// The profile editor opens with the text from these pages, so a write has to
// reach them even when the refetch after it fails.
it("puts a saved or deleted note in every loaded profile page", () => {
	const queryClient = new QueryClient();
	const page = {
		items: [
			{ id: "n1", content: "Old" },
			{ id: "n2", content: "Other" },
		],
	};
	queryClient.setQueryData(pagesKey, { pages: [page], pageParams: [1] });
	queryClient.setQueryData<unknown>(pageKey, page);
	const pages = () => [
		contents(
			queryClient.getQueryData<{ pages: (typeof page)[] }>(pagesKey)?.pages[0],
		),
		contents(queryClient.getQueryData<typeof page>(pageKey)),
	];

	const saved = { id: "n1", content: "New" } as NoteResponseDto;
	cacheNote(queryClient, path.userDid, "n1", noteKey, saved);
	expect(pages()).toEqual([
		["New", "Other"],
		["New", "Other"],
	]);
	expect(queryClient.getQueryData(noteKey)).toEqual(saved);

	cacheNote(queryClient, path.userDid, "n1", noteKey, null);
	expect(pages()).toEqual([["Other"], ["Other"]]);
	expect(queryClient.getQueryData(noteKey)).toBeNull();
});
