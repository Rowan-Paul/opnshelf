import type { LibraryItemDto, MediaInListDto } from "@opnshelf/api";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileLibraryPage } from "./ProfileLibraryPage";
import { ProfileListsPage } from "./ProfileListsPage";

const mocks = vi.hoisted(() => ({
	data: undefined as unknown,
	entry: 0,
	pathname: "",
	mutate: vi.fn(),
	scopes: [] as string[][],
	savedScroll: undefined as { scrollX: number; scrollY: number } | undefined,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({ data: mocks.data }),
	useMutation: () => ({ mutate: mocks.mutate, isPending: false }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
	useNavigate: () => vi.fn(),
	useElementScrollRestoration: () => mocks.savedScroll,
	useLocation: () => ({
		pathname: mocks.pathname,
		href: mocks.pathname,
		state: { __TSR_key: `entry-${mocks.entry}` },
	}),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("#/components/settings/PrivacySection", () => ({
	PrivacySection: () => null,
}));
vi.mock("#/components/AddListItemsDialog", () => ({ default: () => null }));
vi.mock("../../components/ActionableMediaCard", () => ({
	default: ({ title, onRemove }: { title: string; onRemove?: () => void }) => {
		const [open, setOpen] = useState(false);
		return (
			<article aria-label={title}>
				<a href="/">{title}</a>
				<button type="button" onClick={onRemove}>
					{`Remove ${title}`}
				</button>
				<button type="button" onClick={() => setOpen(true)}>
					{`Open ${title}`}
				</button>
				{open && <div role="dialog">{title}</div>}
			</article>
		);
	},
}));
vi.mock("#/lib/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("#/lib/hooks")>()),
	useShowProgressBatches: (batches: string[][]) => {
		mocks.scopes.push(...batches);
		return batches.map(() => null);
	},
}));

const listItems = (count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `item-${index}`,
		mediaType: index % 2 ? "show" : "movie",
		mediaId: String(index),
		media: { title: `Title ${index}` },
	})) as unknown as MediaInListDto[];

const libraryItems = (count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `copy-${index}`,
		rkey: `copy-${index}`,
		mediaType: "show",
		mediaId: String(index),
		format: index % 2 ? "bluray" : "dvd",
		createdAt: "2026-10-02",
		media: { title: `Title ${index}` },
	})) satisfies LibraryItemDto[];

const showList = (items: MediaInListDto[]) => {
	mocks.data = {
		name: "Watchlist",
		updatedAt: "2026-09-01",
		total: items.length,
		watchedCount: 0,
		items,
	};
};

const listPage = (slug = "watchlist") => (
	<ProfileListsPage
		userDid="did:test"
		handle="test"
		selectedListSlug={slug}
		isOwner
	/>
);

const titles = () =>
	screen.queryAllByRole("article").map((card) => card.ariaLabel);
const loadMore = () =>
	fireEvent.click(screen.getByRole("button", { name: "Load more" }));
const search = (value: string) =>
	fireEvent.change(screen.getByPlaceholderText("Search list..."), {
		target: { value },
	});

beforeEach(() => {
	mocks.entry += 1;
	mocks.pathname = "/profile/test/lists/watchlist";
	sessionStorage.clear();
	mocks.savedScroll = undefined;
	mocks.scopes = [];
	mocks.mutate.mockClear();
});
afterEach(cleanup);

it("shows a List 60 cards at a time, in order, until it is complete", () => {
	showList(listItems(150));
	render(listPage());
	expect(titles()).toHaveLength(60);
	expect(screen.getByRole("status").textContent).toBe("Showing 60 of 150");

	loadMore();
	expect(titles()).toHaveLength(120);
	loadMore();
	expect(titles()).toEqual(listItems(150).map((_, i) => `Title ${i}`));
	expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
	expect(screen.getByRole("status").textContent).toBe("Showing 150 of 150");
});

it("keeps focus on Load more, then moves it to the first new card", () => {
	showList(listItems(150));
	render(listPage());
	const button = screen.getByRole("button", { name: "Load more" });
	button.focus();
	fireEvent.click(button);
	expect(document.activeElement).toBe(button);
	fireEvent.click(button);
	expect(document.activeElement?.textContent).toBe("Title 120");
});

it("offers no Load more for a List that fits in one batch", () => {
	showList(listItems(60));
	render(listPage());
	expect(titles()).toHaveLength(60);
	expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
});

it("searches the whole List and starts over when the search changes", () => {
	showList(listItems(200));
	render(listPage());
	loadMore();
	search("title 199");
	expect(titles()).toEqual(["Title 199"]);
	search("");
	expect(titles()).toHaveLength(60);
});

it("restores the expanded count for the same history entry only", () => {
	showList(listItems(200));
	const first = render(listPage());
	loadMore();
	loadMore();
	first.unmount();

	mocks.entry += 1;
	const other = render(listPage());
	expect(titles()).toHaveLength(60);
	other.unmount();

	mocks.entry -= 1;
	const back = render(listPage());
	expect(titles()).toHaveLength(180);
	search("title");
	back.unmount();

	render(listPage());
	expect(titles()).toHaveLength(60);
});

it("keeps a count per history entry when the same List is opened twice", () => {
	showList(listItems(200));
	const view = render(listPage());
	loadMore();
	mocks.entry += 1;
	view.rerender(listPage());
	expect(titles()).toHaveLength(60);
	loadMore();
	loadMore();
	mocks.entry -= 1;
	view.rerender(listPage());
	expect(titles()).toHaveLength(120);
	mocks.entry += 1;
	view.rerender(listPage());
	expect(titles()).toHaveLength(180);
});

it("keeps its cards while the next page is still loading", () => {
	showList(listItems(200));
	const view = render(listPage());
	loadMore();
	mocks.entry += 1;
	mocks.pathname = "/movies/1/title";
	view.rerender(listPage());
	expect(titles()).toHaveLength(120);
});

it("starts over when the page switches to another List", () => {
	showList(listItems(200));
	const view = render(listPage());
	loadMore();
	mocks.entry += 1;
	view.rerender(listPage("favorites"));
	expect(titles()).toHaveLength(60);
});

it("stays expanded when an item beyond the first batch is removed", () => {
	const items = listItems(200);
	showList(items);
	const view = render(listPage());
	loadMore();
	fireEvent.click(screen.getByRole("button", { name: "Remove Title 100" }));
	expect(mocks.mutate).toHaveBeenCalledWith(
		expect.objectContaining({
			path: { slug: "watchlist", mediaType: "movie", mediaId: "100" },
		}),
	);
	showList(items.filter((item) => item.id !== "item-100"));
	view.rerender(listPage());
	expect(titles()).toHaveLength(120);
	expect(titles()).not.toContain("Title 100");
	expect(titles().at(-1)).toBe("Title 120");
});

it("shows a duplicated List item once and reorders the whole List", () => {
	const items = listItems(100);
	showList([...items, items[3]]);
	render(listPage());
	expect(screen.getByRole("status").textContent).toBe("Showing 60 of 100");
	fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
	fireEvent.click(
		screen.getByRole("button", { name: "Move Title 99 earlier" }),
	);
	fireEvent.click(screen.getByRole("button", { name: "Done" }));
	const ids = items.map((item) => item.id);
	expect(mocks.mutate).toHaveBeenCalledWith({
		path: { slug: "watchlist" },
		body: { ids: [...ids.slice(0, 98), "item-99", "item-98"] },
	});
});

it("keeps the Show progress request of loaded cards when more are shown", () => {
	showList(listItems(200));
	render(listPage());
	const [first] = mocks.scopes;
	expect(first).toHaveLength(30);
	mocks.scopes = [];
	loadMore();
	expect(mocks.scopes[0]).toEqual(first);
	expect(mocks.scopes[1]).toHaveLength(30);
});

it("keeps a card and its open dialog when a removal moves it to the previous batch", () => {
	const items = listItems(200);
	showList(items);
	const view = render(listPage());
	loadMore();
	loadMore();
	fireEvent.click(screen.getByText("Open Title 60"));
	const moving = ["Title 60", "Title 120"];
	const cards = moving.map((title) => screen.getByLabelText(title));

	showList(items.filter((item) => item.id !== "item-3"));
	view.rerender(listPage());
	expect(titles().indexOf("Title 60")).toBe(59);
	expect(screen.getByRole("dialog").textContent).toBe("Title 60");
	moving.forEach((title, index) => {
		expect(screen.getByLabelText(title)).toBe(cards[index]);
	});
});

it("reads the progress of a Season's show along with the other shows", () => {
	const at = { seasonNumber: 2 };
	const [movie, show, season, episode] = ["movie", "show", "season", "episode"];
	const types = [movie, show, season, episode];
	const typed = <T extends object>(items: T[]) =>
		items.map((item, i) => ({
			...item,
			mediaType: types[i],
			...(i > 1 && at),
		}));
	showList(typed(listItems(4)) as MediaInListDto[]);
	render(listPage());
	expect(mocks.scopes[0]).toEqual(["1", "2"]);

	cleanup();
	mocks.scopes = [];
	mocks.data = typed(libraryItems(4));
	render(<ProfileLibraryPage userDid="did:test" />);
	expect(mocks.scopes[0]).toEqual(["1", "2"]);
});

describe("after a reload", () => {
	/** A new document: module state is gone, session storage is not. */
	const reload = async () => {
		cleanup();
		vi.resetModules();
		return (await import("./ProfileListsPage")).ProfileListsPage;
	};
	const props = {
		userDid: "did:test",
		handle: "test",
		selectedListSlug: "watchlist",
		isOwner: true,
	};

	it("hydrates the first batch, then shows as many cards as before", async () => {
		showList(listItems(200));
		render(listPage());
		loadMore();
		loadMore();
		const Page = await reload();
		mocks.savedScroll = { scrollX: 0, scrollY: 8500 };
		const cardsWhenScrolled: number[] = [];
		const scrollTo = vi
			.spyOn(window, "scrollTo")
			.mockImplementation(() => void cardsWhenScrolled.push(titles().length));

		const container = document.body.appendChild(document.createElement("div"));
		container.innerHTML = renderToString(<Page {...props} />);
		expect(titles()).toHaveLength(60);
		const recovered = vi.fn();
		const root = await act(async () =>
			hydrateRoot(container, <Page {...props} />, {
				onRecoverableError: recovered,
			}),
		);
		expect(titles()).toHaveLength(180);
		expect(recovered).not.toHaveBeenCalled();
		expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 8500);
		expect(cardsWhenScrolled).toEqual([180]);
		scrollTo.mockRestore();
		act(() => root.unmount());
		container.remove();
	});

	it("waits for the Library to load before it returns to the scroll position", async () => {
		mocks.data = libraryItems(200);
		render(<ProfileLibraryPage userDid="did:test" />);
		loadMore();
		await reload();
		const { ProfileLibraryPage: Page } = await import("./ProfileLibraryPage");
		mocks.savedScroll = { scrollX: 0, scrollY: 8500 };
		const cardsWhenScrolled: number[] = [];
		vi.spyOn(window, "scrollTo").mockImplementation(
			() => void cardsWhenScrolled.push(titles().length),
		);

		mocks.data = undefined;
		const page = render(<Page userDid="did:test" />);
		expect(cardsWhenScrolled).toEqual([]);
		mocks.data = libraryItems(200);
		page.rerender(<Page userDid="did:test" />);
		expect(cardsWhenScrolled).toEqual([120]);
		loadMore();
		expect(cardsWhenScrolled).toEqual([120]);
		vi.restoreAllMocks();
	});

	it("starts at one batch after a search, on another entry, or with unusable storage", async () => {
		showList(listItems(200));
		render(listPage());
		loadMore();
		mocks.entry += 1;
		let Page = await reload();
		render(<Page {...props} />);
		expect(titles()).toHaveLength(60);

		mocks.entry -= 1;
		Page = await reload();
		render(<Page {...props} />);
		expect(titles()).toHaveLength(120);
		search("title");
		Page = await reload();
		render(<Page {...props} />);
		expect(titles()).toHaveLength(60);

		loadMore();
		for (const key of Object.keys(sessionStorage))
			sessionStorage.setItem(key, "not json");
		Page = await reload();
		render(<Page {...props} />);
		expect(titles()).toHaveLength(60);
	});

	it("still expands and goes Back when storage is blocked", async () => {
		const blocked = () => {
			throw new DOMException("blocked", "SecurityError");
		};
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
		const Page = await reload();
		showList(listItems(200));
		const first = render(<Page {...props} />);
		loadMore();
		first.unmount();
		render(<Page {...props} />);
		expect(titles()).toHaveLength(120);
		vi.restoreAllMocks();
	});
});

it("batches a grouped Library across its formats", () => {
	const library = libraryItems(150);
	mocks.data = library;
	render(<ProfileLibraryPage userDid="did:test" />);
	expect(titles()).toHaveLength(60);
	loadMore();
	expect(titles()).toHaveLength(120);

	fireEvent.click(screen.getByRole("button", { name: "Group by format" }));
	expect(titles()).toHaveLength(60);
	screen.getByRole("heading", { name: "Blu-ray" });
	expect(screen.queryByRole("heading", { name: "DVD" })).toBeNull();

	loadMore();
	screen.getByRole("heading", { name: "DVD" });
	const partial = mocks.scopes.slice(-3);
	// 60 Blu-ray, the last 15 Blu-ray, then the 45 DVDs that fill the batch.
	expect(partial.map((ids) => ids.length)).toEqual([60, 15, 45]);

	loadMore();
	expect(mocks.scopes.slice(-4, -1)).toEqual(partial);
	expect(titles()).toEqual(
		[
			...library.filter((item) => item.format === "bluray"),
			...library.filter((item) => item.format === "dvd"),
		].map((item) => item.media.title),
	);

	fireEvent.change(screen.getByLabelText("Search Library"), {
		target: { value: "title 149" },
	});
	expect(titles()).toEqual(["Title 149"]);
});
