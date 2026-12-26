import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoteEditorSheet } from "@/components/detail/NoteEditorSheet";
import { deferredCalls, keyboard, step } from "@/test/async-races";
import { NotesTab } from "./NotesTab";

// The real editor sheet in its NoteCard: the sheet closes itself when a save
// succeeds. These pin what a late save may and may not do.

const mocks = vi.hoisted(() => ({
	upsert: undefined as unknown as ReturnType<typeof deferredCalls>,
	toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@opnshelf/api", async (importOriginal) => ({
	useNoteDraft: (await importOriginal<typeof import("@opnshelf/api")>())
		.useNoteDraft,
	getErrorMessage: (_error: unknown, fallback: string) => fallback,
	withWriteDeadline: (options: unknown) => options,
	notesControllerDeleteNoteMutation: () => ({ mutationFn: vi.fn() }),
	notesControllerGetNoteQueryKey: () => ["notes", "item"],
	notesControllerUpsertNoteMutation: () => ({ mutationFn: mocks.upsert.fn }),
}));
vi.mock("react-native-keyboard-controller", async () =>
	(await import("@/test/async-races")).keyboardControllerMock(),
);
vi.mock("@/components/ui/bottom-sheet-modal", () => ({
	BottomSheetModal: "modal",
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("@/components/ui/text-field", () => ({ TextField: "input" }));
vi.mock("@/lib/detail-layout-lock", () => ({ useDetailLayoutLock: () => {} }));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("@/lib/use-note", () => ({
	cacheNote: vi.fn(),
	invalidateUserNotesQueries: vi.fn(),
}));
vi.mock("@/components/ui/dialog", () => ({
	useDialog: () => ({ showDialog: vi.fn() }),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/lib/use-public-profile", () => ({
	useInfiniteProfileNotes: () => ({
		data: {
			pages: [
				{
					items: [
						{
							id: "1",
							mediaType: "movie",
							mediaId: "m1",
							mediaLabel: "First",
							content: "First content",
							updatedAt: "2026-07-20T00:00:00.000Z",
							posterPath: null,
						},
					],
				},
			],
		},
		isLoading: false,
		isError: false,
		fetchNextPage: vi.fn(),
		hasNextPage: false,
		isFetchingNextPage: false,
	}),
}));
vi.mock("@/lib/use-end-reached", () => ({ useEndReached: () => {} }));
vi.mock("react-native", () => ({
	ActivityIndicator: "activity-indicator",
	Pressable: "pressable",
	ScrollView: "view",
	View: "view",
}));
vi.mock("lucide-react-native", () => ({
	Pencil: "icon",
	StickyNote: "icon",
	Trash2: "icon",
	X: "icon",
}));
vi.mock("@/components/profile/ProfileContentCard", () => ({
	ProfileContentCard: ({ headerRight }: { headerRight: never }) => headerRight,
}));
vi.mock("@/components/ui/load-more", () => ({
	canLoadMore: () => false,
	LoadMoreFooter: () => null,
}));
vi.mock("@/components/ui/skeletons", () => ({ ReviewsSkeleton: () => null }));
vi.mock("@/components/ui/states", () => ({
	EmptyState: () => null,
	ErrorState: () => null,
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/lib/media-href", () => ({ mediaHref: () => "/media" }));

let view: ReactTestRenderer;
beforeEach(async () => {
	vi.clearAllMocks();
	mocks.upsert = deferredCalls();
	const client = new QueryClient();
	await step(() => {
		view = create(
			<QueryClientProvider client={client}>
				<NotesTab userDid="did:one" isOwner />
			</QueryClientProvider>,
		);
	});
});
afterEach(() => act(() => view.unmount()));

const shown = () => view.root.findByType("modal" as never).props.visible;
const editor = () => view.root.findByType(NoteEditorSheet).props;
const input = () => view.root.findByType("input" as never).props;
const press = () =>
	view.root
		.findAllByType("button" as never)
		.at(-1)
		?.props.onPress();
const openEditor = () =>
	step(() =>
		view.root
			.findAllByType("pressable" as never)
			.find((node) => node.props.accessibilityLabel === "Edit note")
			?.props.onPress(),
	);
const save = async (content: string) => {
	await step(() => input().onChangeText(content));
	await step(() => press());
};
const close = () => step(() => editor().onDismiss());

it("does nothing to the keyboard when a save finishes after closing", async () => {
	await openEditor();
	await save("Edited");
	await close();
	expect(keyboard.dismiss).toHaveBeenCalledOnce();
	await step(() => mocks.upsert.calls[0].resolve({}));
	expect(shown()).toBe(false);
	expect(keyboard.dismiss).toHaveBeenCalledOnce();
});

it("keeps a reopened editor open when the earlier save finishes", async () => {
	await openEditor();
	await save("Edited");
	await close();
	await openEditor();
	await step(() => mocks.upsert.calls[0].resolve({}));
	expect(editor().visible).toBe(true);
	expect(shown()).toBe(true);
	expect(keyboard.dismiss).toHaveBeenCalledOnce();
});

it("shows no error when an earlier save fails before a newer one succeeds", async () => {
	await openEditor();
	await save("Older");
	await close();
	await openEditor();
	// The Save button is disabled while the earlier save is in flight…
	expect(editor().isSaving).toBe(true);
	// …and even a newer save that gets through waits its turn and supersedes it.
	await save("Newer");
	expect(mocks.upsert.calls).toHaveLength(1);
	await step(() => mocks.upsert.calls[0].reject(new Error("Network")));
	await step(() => mocks.upsert.calls[1].resolve({}));
	expect(mocks.toast.error).not.toHaveBeenCalled();
	expect(shown()).toBe(false);
});

it("locks the text from the press until the save fails", async () => {
	await openEditor();
	await step(() => input().onChangeText("Edited"));
	act(() => press());
	expect(input().editable).toBe(false);
	await step(() => {});
	await step(() => mocks.upsert.calls[0].reject(new Error("Network")));
	expect(shown()).toBe(true);
	expect(input()).toMatchObject({ editable: true, value: "Edited" });
});
