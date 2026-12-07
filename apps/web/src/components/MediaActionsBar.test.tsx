import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import MediaActionsBar from "./MediaActionsBar";

const mocks = vi.hoisted(() => ({
	rating: 0,
	query: vi.fn(() => ({
		data: {
			items: [
				{
					id: "newest",
					reviewTitle: "Latest",
					markdown: "Latest body",
					spoiler: true,
					mirrorToBlog: false,
				},
				{ id: "older", reviewTitle: "Older", markdown: "Older body" },
			],
		},
		isPending: false,
		isError: false,
	})),
	create: vi.fn(),
	update: vi.fn(),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:example:viewer" } }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("#/lib/hooks", () => ({
	useLibraryForItem: () => ({ data: [] }),
	useListItemStatus: () => ({
		customListsWithStatus: [],
		userLists: [],
		listsForItem: [],
	}),
	useListActions: () => ({ pendingRetry: () => undefined }),
}));
vi.mock("#/lib/hooks/useNotes", () => ({ useNote: () => ({}) }));
vi.mock("#/lib/hooks/useRatings", () => ({
	useRating: () => ({ data: { rating: mocks.rating } }),
	useSetRating: () => ({}),
	useClearRating: () => ({}),
}));
vi.mock("#/lib/hooks/useReviews", () => ({
	useMediaReviews: mocks.query,
	useCreateReview: () => ({ mutate: mocks.create }),
	useUpdateReview: () => ({ mutate: mocks.update }),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({}),
}));
vi.mock("./AddToLibraryDialog", () => ({ default: () => null }));
vi.mock("./NoteDialog", () => ({ NoteDialog: () => null }));
vi.mock("./MarkdownEditor", () => ({
	default: ({ value }: { value: string }) => (
		<textarea aria-label="Review body" defaultValue={value} />
	),
}));
afterEach(cleanup);
it("opens the newest author-filtered review from the header and saves an update", async () => {
	render(
		<MediaActionsBar
			mediaType="show"
			mediaId="123"
			seasonNumber={3}
			episodeNumber={2}
		/>,
	);
	expect(mocks.query).toHaveBeenCalledWith({
		authorDid: "did:example:viewer",
		enabled: true,
		mediaType: "show",
		mediaId: "123",
		seasonNumber: 3,
		episodeNumber: 2,
	});
	fireEvent.click(screen.getAllByRole("button", { name: /Rate.*review/i })[0]);
	await screen.findByLabelText("Review body");
	expect(
		(
			screen.getByPlaceholderText(
				"Give your review a title",
			) as HTMLInputElement
		).value,
	).toBe("Latest");
	fireEvent.click(screen.getByRole("button", { name: "Save" }));
	expect(mocks.update).toHaveBeenCalledWith(
		{
			path: { reviewId: "newest" },
			body: {
				title: "Latest",
				markdown: "Latest body",
				spoiler: true,
				mirrorToBlog: false,
			},
		},
		expect.anything(),
	);
	expect(mocks.create).not.toHaveBeenCalled();
});

it("shows the saved rating without opening the editor and updates when cleared", () => {
	mocks.rating = 8;
	const { rerender } = render(
		<MediaActionsBar mediaType="movie" mediaId="123" />,
	);
	const action = screen.getByRole("button", {
		name: "Your rating: 8 out of 10. Rate and review",
	});
	expect(action.textContent).toBe("8/10");
	expect(screen.queryByLabelText("Review body")).toBeNull();
	mocks.rating = 0;
	rerender(<MediaActionsBar mediaType="movie" mediaId="123" />);
	expect(
		screen.getByRole("button", { name: "Rate and review" }).textContent,
	).toBe("");
});

it("returns focus to More after closing Manage lists", async () => {
	render(<MediaActionsBar mediaType="movie" mediaId="123" />);
	const more = screen.getByRole("button", { name: "More media actions" });
	more.focus();
	fireEvent.keyDown(more, { key: "Enter" });
	fireEvent.click(
		await screen.findByRole("menuitem", { name: "Add to a list" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Manage lists" });
	fireEvent.keyDown(dialog, { key: "Escape" });
	await waitFor(() => {
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(document.activeElement).toBe(more);
	});
});
