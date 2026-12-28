import { client } from "@opnshelf/api";
import {
	onlineManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { step as race } from "#/test/async-races";
import AddToLibraryDialog from "./AddToLibraryDialog";
import FeedItemActions from "./FeedItemActions";
import ManageListsDialog from "./ManageListsDialog";
import MediaActionsBar from "./MediaActionsBar";
import { NoteDialog } from "./NoteDialog";
import { ReviewDialog } from "./ReviewDialog";

// These dialogs edit a value that is still being read when they open. They run
// against a network the test answers, and pin that nothing can be replaced
// before the User has seen it. Mobile has the same tests for its sheets.

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:example:one" }, isAuthenticated: true }),
}));
vi.mock("./MarkdownEditor", () => ({ default: () => null }));

type Read = {
	path: string;
	method: string;
	answer: (value: unknown) => void;
	fail: () => void;
};
let requests: Read[] = [];
let queryClient: QueryClient;

beforeEach(() => {
	requests = [];
	client.setConfig({ baseUrl: "https://api.test" });
	vi.stubGlobal(
		"fetch",
		(request: Request) =>
			new Promise<Response>((resolve, reject) => {
				request.signal.addEventListener("abort", () =>
					reject(request.signal.reason),
				);
				requests.push({
					path: new URL(request.url).pathname,
					method: request.method,
					answer: (value) => resolve(Response.json(value)),
					fail: () => resolve(new Response("{}", { status: 503 })),
				});
			}),
	);
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
	});
});
afterEach(() => {
	cleanup();
	queryClient.clear();
	vi.unstubAllGlobals();
});

/** An answer crosses several timers before TanStack Query tells its hooks. */
const step = (run: () => unknown) =>
	race(async () => {
		await run();
		for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done));
	});
const show = (ui: ReactNode) =>
	step(() =>
		render(
			<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
		),
	);
const reads = (kind: string) =>
	requests.filter((r) => r.method === "GET" && r.path.startsWith(kind));
const last = (kind: string) => {
	const read = reads(kind).at(-1);
	if (!read) throw new Error(`No ${kind} read`);
	return read;
};
const failLists = () =>
	step(() => {
		for (const read of reads("/lists")) read.fail();
	});
const answerLists = () =>
	step(() => {
		for (const read of reads("/lists"))
			read.answer(
				read.path.includes("membership")
					? []
					: [{ id: "l1", slug: "watchlist", name: "Watchlist" }],
			);
	});
const button = (name: string | RegExp) =>
	screen.getAllByRole("button", { name })[0] as HTMLButtonElement;
const click = (name: string | RegExp) =>
	step(() => fireEvent.click(button(name)));
const textarea = () => screen.queryByRole("textbox") as HTMLTextAreaElement;
const target = { mediaType: "movie", mediaId: "42" } as const;
const open = { open: true, onOpenChange: () => {} };

it("does not let a note be written until the existing one has loaded", async () => {
	await show(<NoteDialog {...target} {...open} />);
	expect(textarea()).toBeNull();
	expect(button("Save").disabled).toBe(true);
	expect(screen.queryByRole("alert")).toBeNull();

	await step(() => last("/notes").answer({ id: "n1", content: "Mine" }));
	expect(textarea().value).toBe("Mine");
	expect(button("Save").disabled).toBe(false);
});

it("says a note failed to load and reads it again on request", async () => {
	await show(<NoteDialog {...target} {...open} />);
	await step(() => last("/notes").fail());
	expect(screen.getByRole("alert").textContent).toContain(
		"Couldn’t load your note",
	);
	expect(textarea()).toBeNull();
	expect(button("Save").disabled).toBe(true);

	await click("Try again");
	expect(screen.queryByRole("alert")).toBeNull();
	await step(() => last("/notes").answer(null));
	expect(textarea().value).toBe("");
});

it("keeps what the User is typing when a newer note arrives", async () => {
	await show(<NoteDialog {...target} {...open} />);
	await step(() => last("/notes").answer({ id: "n1", content: "Old" }));
	const refresh = async (content: string) => {
		await step(() => void queryClient.invalidateQueries());
		await step(() => last("/notes").answer({ id: "n1", content }));
	};
	await refresh("Newer");
	expect(textarea().value).toBe("Newer");
	await step(() =>
		fireEvent.change(textarea(), { target: { value: "My draft" } }),
	);
	await refresh("Newest");
	expect(textarea().value).toBe("My draft");
	// Saving now would replace a note they have not seen, so it is shown first.
	expect(screen.getByRole("alert").textContent).toContain("Newest");
	expect(button("Replace saved note")).toBeTruthy();
	await click("Use saved note");
	expect(textarea().value).toBe("Newest");
	expect(screen.queryByRole("alert")).toBeNull();
});

it("ignores the save shortcut while a kept draft waits for a fresh read", async () => {
	await show(<NoteDialog {...target} {...open} />);
	await step(() => last("/notes").answer(null));
	await step(() =>
		fireEvent.change(textarea(), { target: { value: "My draft" } }),
	);
	const submit = () =>
		step(() => {
			const dialog = screen.getByRole("dialog");
			fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
			fireEvent.keyUp(dialog, { key: "Enter", ctrlKey: true });
		});
	const writes = () => requests.filter((r) => r.method !== "GET");
	await step(() => void queryClient.resetQueries());
	expect(textarea()).toBeNull();
	await submit();
	expect(writes()).toHaveLength(0);

	await step(() => last("/notes").answer({ id: "n1", content: "Mine" }));
	await submit();
	expect(writes()).toHaveLength(1);
});

it("shows a saved note even when the refresh after it fails", async () => {
	await show(<NoteDialog {...target} {...open} />);
	await step(() => last("/notes").answer(null));
	await step(() =>
		fireEvent.change(textarea(), { target: { value: "First" } }),
	);
	await click("Save");
	const write = requests.find((r) => r.method !== "GET");
	await step(() => write?.answer({ id: "n1", content: "First" }));
	await step(() => last("/notes").fail());
	expect(screen.getByText("Edit Note")).toBeTruthy();
});

it("does not take a new Rating until the existing one has loaded", async () => {
	await show(<ReviewDialog {...target} {...open} includeRating />);
	expect(screen.queryByText("Not rated")).toBeNull();
	expect(screen.queryByRole("slider", { name: "Set rating" })).toBeNull();

	await step(() => last("/ratings").fail());
	expect(screen.getByRole("alert").textContent).toContain(
		"Couldn’t load your rating",
	);
	await click("Try again");
	await step(() => last("/ratings").answer({ id: "r1", rating: 8 }));
	expect(screen.getByText("8 /10")).toBeTruthy();
	expect(screen.getByRole("slider", { name: "Set rating" })).toBeTruthy();
});

it("says Lists failed to load instead of loading forever", async () => {
	await show(<ManageListsDialog {...target} {...open} />);
	await failLists();
	expect(screen.getByRole("alert").textContent).toContain(
		"Couldn’t load your lists",
	);
	await click("Try again");
	expect(screen.queryByRole("alert")).toBeNull();
	await answerLists();
	expect(button("Watchlist")).toBeTruthy();
});

it("holds Watchlist and Favorites back until membership is known", async () => {
	await show(<MediaActionsBar {...target} />);
	expect(button("Watchlist, loading").disabled).toBe(true);
	expect(button("Favorites, loading").disabled).toBe(true);

	await failLists();
	await click("Couldn’t load your Watchlist. Try again");
	expect(button("Favorites, loading").disabled).toBe(true);
	expect(requests.filter((r) => r.method !== "GET")).toHaveLength(0);
	await answerLists();
	expect(button("Watchlist").disabled).toBe(false);
	expect(button("Add to Favorites").disabled).toBe(false);
});

it("lets a feed item's Lists be opened to retry a failed read", async () => {
	await show(<FeedItemActions type="movie" mediaId="42" />);
	const lists = () => button(/list/i);
	expect(lists().disabled).toBe(true);
	await failLists();
	expect(lists().disabled).toBe(false);
	await step(() => fireEvent.click(lists()));
	expect(screen.getByRole("alert").textContent).toContain(
		"Couldn’t load your lists",
	);
});

it("keeps a late save out of the episode the User moved on to", async () => {
	const episode = (episodeNumber: number) => (
		<QueryClientProvider client={queryClient}>
			<NoteDialog
				{...open}
				mediaType="show"
				mediaId="7"
				seasonNumber={1}
				episodeNumber={episodeNumber}
			/>
		</QueryClientProvider>
	);
	let view!: ReturnType<typeof render>;
	await step(() => {
		view = render(episode(1));
	});
	await step(() => last("/notes").answer(null));
	await step(() =>
		fireEvent.change(textarea(), { target: { value: "About one" } }),
	);
	await click("Save");
	await step(() => view.rerender(episode(2)));
	await step(() => last("/notes").answer({ id: "n2", content: "About two" }));
	expect(textarea().value).toBe("About two");

	const write = requests.find((r) => r.method !== "GET");
	await step(() => write?.answer({ id: "n1", content: "About one" }));
	expect(textarea().value).toBe("About two");
});

it("keeps the last of two saves when the User leaves an episode and returns", async () => {
	const episode = (episodeNumber: number) => (
		<QueryClientProvider client={queryClient}>
			<NoteDialog
				{...open}
				mediaType="show"
				mediaId="7"
				seasonNumber={1}
				episodeNumber={episodeNumber}
			/>
		</QueryClientProvider>
	);
	const writes = () => requests.filter((r) => r.method !== "GET");
	const type = (value: string) =>
		step(() => fireEvent.change(textarea(), { target: { value } }));
	let view!: ReturnType<typeof render>;
	await step(() => {
		view = render(episode(1));
	});
	await step(() => last("/notes").answer(null));
	await type("First");
	await click("Save");
	await step(() => view.rerender(episode(2)));
	await step(() => last("/notes").answer(null));
	await step(() => view.rerender(episode(1)));
	// The first save is still running, so a second cannot race it. It will not
	// close this dialog, so the text is free.
	expect(textarea().readOnly).toBe(false);
	await type("Second");
	expect(button("Save").disabled).toBe(true);
	expect(writes()).toHaveLength(1);

	await step(() => writes()[0].answer({ id: "n1", content: "First" }));
	await step(() => last("/notes").answer({ id: "n1", content: "First" }));
	expect(textarea().value).toBe("Second");
	await click("Replace saved note");
	await step(() => writes()[1].answer({ id: "n1", content: "Second" }));
	await step(() => last("/notes").fail());
	await step(() => view.rerender(episode(2)));
	await step(() => view.rerender(episode(1)));
	expect(textarea().value).toBe("Second");
});

it("does not delete a newly seen note when the draft is empty", async () => {
	await show(<NoteDialog {...target} {...open} />);
	await step(() => last("/notes").answer(null));
	const type = (value: string) =>
		step(() => fireEvent.change(textarea(), { target: { value } }));
	await type("My draft");
	await step(() => void queryClient.invalidateQueries());
	await step(() => last("/notes").answer({ id: "n1", content: "From Mobile" }));
	await type("");
	expect(button("Replace saved note").disabled).toBe(true);
	await step(() => {
		const dialog = screen.getByRole("dialog");
		fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
		fireEvent.keyUp(dialog, { key: "Enter", ctrlKey: true });
	});
	expect(requests.filter((r) => r.method !== "GET")).toHaveLength(0);
	expect(button("Delete").disabled).toBe(false);
});

it("gives up on a save that never answers, and lets the next one through", async () => {
	const deadline = new AbortController();
	vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
	const writes = () => requests.filter((r) => r.method !== "GET");
	await show(<NoteDialog {...target} {...open} />);
	await step(() => last("/notes").answer(null));
	await step(() =>
		fireEvent.change(textarea(), { target: { value: "My draft" } }),
	);
	await click("Save");
	expect(button("Save").disabled).toBe(true);

	await step(() => deadline.abort(new DOMException("", "TimeoutError")));
	expect(toast.error).toHaveBeenCalledWith(
		"Saving took too long. Check that it was saved before you try again.",
	);
	// The write may have landed, so the note is read again. The text stays.
	expect(reads("/notes")).toHaveLength(2);
	await step(() => last("/notes").answer(null));
	expect(textarea().value).toBe("My draft");
	await click("Save");
	expect(writes()).toHaveLength(2);
});

it("keeps the text free when a save is tried offline", async () => {
	await show(<NoteDialog {...target} {...open} />);
	await step(() => last("/notes").answer(null));
	await step(() =>
		fireEvent.change(textarea(), { target: { value: "My draft" } }),
	);
	onlineManager.setOnline(false);
	try {
		await click("Save");
		expect(textarea().readOnly).toBe(true);
		// Tried and failed, not held until the connection is back.
		const write = requests.find((r) => r.method !== "GET");
		await step(() => write?.fail());
		expect(textarea()).toMatchObject({ readOnly: false, value: "My draft" });
	} finally {
		onlineManager.setOnline(true);
	}
});

it("does not call a failed Library read owning nothing", async () => {
	await show(<AddToLibraryDialog {...target} {...open} />);
	await step(() => last("/library").fail());
	expect(screen.getByRole("alert").textContent).toContain(
		"Couldn’t load your library",
	);
	expect(screen.queryByRole("button", { name: "Blu-ray" })).toBeNull();
	await click("Try again");
	await step(() => last("/library").answer([{ format: "bluray" }]));
	// Pressed, so a screen reader says which formats are owned.
	expect(button("Blu-ray").getAttribute("aria-pressed")).toBe("true");
	expect(button("DVD").getAttribute("aria-pressed")).toBe("false");
});

it("starts the next title without the Box set typed for the last one", async () => {
	const bar = (mediaId: string) => (
		<QueryClientProvider client={queryClient}>
			<MediaActionsBar mediaType="movie" mediaId={mediaId} />
		</QueryClientProvider>
	);
	let view!: ReturnType<typeof render>;
	await step(() => {
		view = render(bar("42"));
	});
	await step(() =>
		fireEvent.keyDown(button("More media actions"), { key: "Enter" }),
	);
	await step(() =>
		fireEvent.click(screen.getByRole("menuitem", { name: "Library" })),
	);
	await step(() =>
		fireEvent.change(textarea(), { target: { value: "Trilogy" } }),
	);
	expect(textarea().value).toBe("Trilogy");
	await step(() => view.rerender(bar("43")));
	expect(textarea().value).toBe("");
});

it("reads a special's own Lists on a feed item, not its show's", async () => {
	await show(
		<FeedItemActions
			type="show"
			mediaId="7"
			seasonNumber={0}
			episodeNumber={5}
		/>,
	);
	await step(() => {
		for (const read of reads("/lists"))
			read.answer(
				read.path.includes("membership")
					? [
							{
								mediaType: "episode",
								mediaId: "7",
								seasonNumber: 0,
								episodeNumber: 5,
								listIds: ["l1"],
							},
						]
					: [{ id: "l1", slug: "mine", name: "Mine" }],
			);
	});
	expect(button(/list/i).textContent).toBe("Manage lists");
});
