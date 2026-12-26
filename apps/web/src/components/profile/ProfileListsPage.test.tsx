import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { ProfileListsPage } from "./ProfileListsPage";

vi.mock("#/components/settings/PrivacySection", () => ({
	PrivacySection: () => null,
}));

const mocks = vi.hoisted(() => ({
	mutate: vi.fn(),
	uri: undefined as string | undefined,
	empty: false,
	notePending: false,
	refetch: vi.fn(),
	failReorder: undefined as ((error: unknown) => Promise<void>) | undefined,
}));
const { mutate } = mocks;
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({
		refetch: mocks.refetch,
		data: {
			name: "Test list",
			slug: "renamed",
			orderVersion: "version-1",
			uri: mocks.uri,
			updatedAt: "2026-09-01",
			total: mocks.empty ? 0 : 4,
			items: mocks.empty
				? []
				: [
						...["Alpha", "Beta", "Gamma"].map((title) => ({
							id: title,
							mediaType: "movie",
							media: { title },
							notes: title === "Gamma" ? "Old note" : undefined,
						})),
						{
							id: "Delta",
							mediaType: "episode",
							media: { name: "Stranger Things" },
							seasonNumber: 1,
							episodeNumber: 2,
							episodeName: "Chapter Two",
						},
					],
		},
	}),
	useMutation: ({
		mutationKey,
		onError,
	}: {
		mutationKey?: readonly unknown[];
		onError?: (error: unknown) => Promise<void>;
	}) => {
		if (mutationKey?.[2] === "reorder") mocks.failReorder = onError;
		return {
			mutate,
			isPending: mutationKey?.[1] === "updateItemNote" && mocks.notePending,
		};
	},
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<span>{children}</span>
	),
	useNavigate: () => vi.fn(),
	useElementScrollRestoration: () => undefined,
	useLocation: () => ({ pathname: "/", href: "/", state: {} }),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("#/components/AddListItemsDialog", () => ({ default: () => null }));
vi.mock("../../components/ActionableMediaCard", () => ({
	default: () => null,
}));
vi.mock("#/lib/hooks", () => ({
	ShowProgressProvider: ({ children }: { children: React.ReactNode }) =>
		children,
	useShowProgressBatches: (batches: unknown[]) => batches,
}));
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	mutate.mockClear();
	mocks.uri = undefined;
	mocks.empty = false;
	mocks.notePending = false;
});

it.each([
	"🎬",
	"✈️",
])("accepts 1,000 API-counted characters ending in %s", (lastCharacter) => {
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Add note for Alpha" }));
	const input = screen.getByRole("textbox", { name: "Note" });
	const save = screen.getByRole<HTMLButtonElement>("button", {
		name: "Save note",
	});
	const notes = `${"a".repeat(999)}${lastCharacter}`;
	fireEvent.change(input, { target: { value: `${notes}b` } });
	expect(save.disabled).toBe(true);
	expect(screen.getByText("Use 1,000 characters or fewer.")).toBeTruthy();
	fireEvent.change(input, { target: { value: notes } });
	expect(save.disabled).toBe(false);
	fireEvent.click(save);
	expect(mutate).toHaveBeenCalledWith({
		path: { slug: "test", itemId: "Alpha" },
		body: { notes },
	});
});

it("removes an existing List item note and offers no removal for an empty one", () => {
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Add note for Alpha" }));
	expect(screen.queryByRole("button", { name: "Remove note" })).toBeNull();
	fireEvent.keyDown(document.activeElement ?? document.body, {
		key: "Escape",
	});
	fireEvent.click(screen.getByRole("button", { name: "Edit note for Gamma" }));
	fireEvent.click(screen.getByRole("button", { name: "Remove note" }));
	expect(mutate).toHaveBeenCalledWith({
		path: { slug: "test", itemId: "Gamma" },
		body: { notes: "" },
	});
});

it.each([
	["Save note", "Saving…", "Remove note"],
	["Remove note", "Removing…", "Save note"],
])("shows the action in progress after pressing %s on a cleared note", (action, busyLabel, idleLabel) => {
	const page = () => (
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner
		/>
	);
	const { rerender } = render(page());
	fireEvent.click(screen.getByRole("button", { name: "Edit note for Gamma" }));
	fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
		target: { value: "" },
	});
	fireEvent.click(screen.getByRole("button", { name: action }));
	expect(mutate).toHaveBeenCalledExactlyOnceWith({
		path: { slug: "test", itemId: "Gamma" },
		body: { notes: "" },
	});

	mocks.notePending = true;
	rerender(page());

	const busy = screen.getByRole<HTMLButtonElement>("button", {
		name: busyLabel,
	});
	const idle = screen.getByRole<HTMLButtonElement>("button", {
		name: idleLabel,
	});
	expect(busy.getAttribute("aria-busy")).toBe("true");
	expect(idle.getAttribute("aria-busy")).toBe("false");
	expect(busy.disabled).toBe(true);
	expect(idle.disabled).toBe(true);
});

it.each([
	["pointerup", ["Beta", "Gamma", "Alpha", "Delta"]],
	["pointercancel", ["Alpha", "Beta", "Gamma", "Delta"]],
	["lostpointercapture", ["Alpha", "Beta", "Gamma", "Delta"]],
])("handles touch drag ending with %s", (ending, ids) => {
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
	const source = screen.getByText("Alpha").parentElement;
	const target = screen.getByText("Gamma").parentElement;
	if (!source || !target) throw new Error("Missing reorder cards");
	Object.defineProperty(document, "elementFromPoint", {
		configurable: true,
		value: vi.fn(() => target),
	});
	source.setPointerCapture = vi.fn();
	source.releasePointerCapture = vi.fn();
	// jsdom has no PointerEvent constructor; supply the pointer fields on the event.
	const touch = (type: string) => {
		const event = new MouseEvent(type, {
			bubbles: true,
			clientX: 200,
			clientY: 100,
		});
		Object.defineProperties(event, {
			pointerId: { value: 1 },
			pointerType: { value: "touch" },
			isPrimary: { value: true },
		});
		fireEvent(source, event);
	};
	touch("pointerdown");
	touch("pointermove");
	touch(ending);
	// A release after cancellation must not complete the stale drag.
	if (ending !== "pointerup") touch("pointerup");
	fireEvent.click(screen.getByRole("button", { name: "Done" }));
	expect(mutate).toHaveBeenCalledWith({
		path: { slug: "test" },
		body: { ids, orderVersion: "version-1" },
	});
});

it("goes on from the latest order when the server refuses an outdated one", async () => {
	const error = vi.spyOn(toast, "error").mockReturnValue("");
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
	const fail = (failure: object) =>
		act(async () => mocks.failReorder?.(failure));
	const done = () => {
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		return mutate.mock.lastCall?.[0].body;
	};
	const changed = { statusCode: 409, code: "LIST_ORDER_CHANGED" };

	mocks.refetch.mockResolvedValueOnce({ data: undefined, isError: true });
	await fail(changed);
	expect(error).toHaveBeenLastCalledWith(
		expect.stringContaining("Please try again"),
	);
	expect(done().orderVersion).toBe("version-1");

	mocks.refetch.mockResolvedValueOnce({
		isError: false,
		data: {
			orderVersion: "version-2",
			items: ["Gamma", "Alpha"].map((title) => ({
				id: title,
				mediaType: "movie",
				media: { title },
			})),
		},
	});
	await fail(changed);
	expect(error).toHaveBeenLastCalledWith(
		expect.stringContaining("Here's the latest"),
	);
	expect(done()).toEqual({
		ids: ["Gamma", "Alpha"],
		orderVersion: "version-2",
	});

	mocks.refetch.mockClear();
	await fail({ statusCode: 413 });
	expect(error).toHaveBeenLastCalledWith(
		"This list is too long to save a new order.",
	);
	await fail({ statusCode: 409, code: "PRIVACY_CATEGORY_MIGRATING" });
	expect(error).toHaveBeenLastCalledWith("Failed to save order");
	expect(mocks.refetch).not.toHaveBeenCalled();
	expect(done().ids).toEqual(["Gamma", "Alpha"]);
});

it("keeps the episode scope on reorder cards", () => {
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
	// getBy* throws when it finds nothing, so these are the assertions.
	screen.getByText("S1E2 — Chapter Two");
	screen.getByText("Stranger Things");
	screen.getByRole("button", {
		name: "Move Stranger Things S1E2 — Chapter Two earlier",
	});
});

it.each([
	["at://did:test/xyz.opnshelf.list/favorites", "Public"],
	["at:space/did:test/xyz.opnshelf.lists/favorites", "Private"],
])("shows a visitor the visibility of %s", (uri, visibility) => {
	mocks.uri = uri;
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner={false}
		/>,
	);
	expect(screen.getByText(visibility)).toBeTruthy();
	expect(
		screen.queryByText(visibility === "Public" ? "Private" : "Public"),
	).toBeNull();
});

it.each([
	true,
	false,
])("shares a Public List by DID, owner=%s", async (isOwner) => {
	const writeText = vi.fn(async () => {});
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	render(
		<ProfileListsPage
			userDid="did:plc:alice"
			handle="alice.test"
			selectedListSlug="test"
			isOwner={isOwner}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Share" }));
	await screen.findByRole("button", { name: "Link copied" });
	expect(writeText).toHaveBeenCalledExactlyOnceWith(
		`${window.location.origin}/profile/did:plc:alice/lists/renamed`,
	);
});

it("offers no Share on a Private List or while reordering", () => {
	const page = () => (
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner
		/>
	);
	const { rerender } = render(page());
	fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
	expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
	screen.getByRole("button", { name: "Share" });

	mocks.uri = "at:space/did:test/xyz.opnshelf.lists/favorites";
	rerender(page());
	expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
	screen.getByRole("button", { name: "Add items" });
});

it("gives a visitor search with the shared no-match copy", () => {
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner={false}
		/>,
	);
	fireEvent.change(screen.getByPlaceholderText("Search list..."), {
		target: { value: "zzz" },
	});
	screen.getByText("No matches");
	screen.getByText("Try adjusting your search or filters.");
});

it.each([
	[true, true],
	[false, false],
])("titles an empty list for owner=%s, add hint shown=%s", (isOwner, hint) => {
	mocks.empty = true;
	render(
		<ProfileListsPage
			userDid="did:test"
			handle="test"
			selectedListSlug="test"
			isOwner={isOwner}
		/>,
	);
	screen.getByText("Empty list");
	// The add hint is owner-only: a visitor can't add to someone else's list.
	expect(
		screen.queryByText(
			"Add movies and shows to this list to see them here.",
		) !== null,
	).toBe(hint);
});
