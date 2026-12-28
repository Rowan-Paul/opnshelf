import {
	BINGERS_INTEGRATION,
	type IntegrationDefinition,
	type IntegrationIssuesDto,
	POPFEED_INTEGRATION,
	type SyncStatusDto,
	TRAKT_INTEGRATION,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntegrationSyncManager, SyncSettings } from "./IntegrationSyncManager";

vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: (...args: unknown[]) => mocks.capture(...args) },
}));

const mocks = vi.hoisted(() => ({
	capture: vi.fn(),
	configure: vi.fn(async (..._args: unknown[]) => ({}) as SyncStatusDto),
	action: vi.fn(async (..._args: unknown[]) => ({}) as SyncStatusDto),
	resolve: vi.fn(async (..._args: unknown[]) => ({}) as SyncStatusDto),
	issue: false,
	candidate: false,
	unmatched: false,
	issueRead: vi.fn(),
	issuePages: 1,
	nextPage: undefined as Promise<void> | undefined,
	refetch: undefined as Promise<void> | undefined,
	ignored: false,
	uncertain: false,
	status: "paused",
	consent: false,
	syncState: "idle",
	missing: false,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<span>{children}</span>
	),
}));
const status = async () =>
	({
		configured: true,
		status: mocks.status,
		syncState: mocks.syncState,
		username: "fixture",
		direction: "both",
		watches: true,
		ratings: true,
		historyScope: "all",
		publicationConsent: mocks.consent,
		remaining: 0,
		needsAttention: mocks.issue ? 1 : 0,
		ignored: mocks.ignored ? 1 : 0,
	}) as SyncStatusDto;
const issues = async (query: { view?: string; page?: number }) => {
	mocks.issueRead(query);
	const page = query.page ?? 1;
	if (page > 1) await mocks.nextPage;
	await mocks.refetch;
	return {
		items: (query.view === "ignored" ? mocks.ignored : mocks.issue)
			? [
					{
						id: page === 1 ? "one" : "two",
						recovery: mocks.uncertain ? "verify" : "choose",
						kind: "watch",
						ignored: query.view === "ignored",
						issue: mocks.uncertain
							? "The outcome of creating this Trakt Review is unknown. Check Trakt, then choose a version before retrying."
							: "Both services changed this Watch. Choose which version to keep.",
						opnshelf: {
							title: page === 1 ? "Fixture" : "Second fixture",
							mediaType: "episode",
							season: 0,
							episode: 2,
							displayValue: "2020-01-01",
						},
						...(mocks.missing && {
							kind: "list",
							recovery: "retry",
							missingItems: 1,
							listVersion: "reviewed",
							removals: ["Heat"],
						}),
						...(mocks.unmatched && {
							opnshelf: undefined,
							remote: {
								title: "Fixture",
								mediaId: null,
								mediaType: "movie",
								displayValue: "2020-01-01",
							},
						}),
						candidates: mocks.candidate
							? [
									{
										key: "existing",
										mediaType: "episode",
										season: 0,
										episode: 2,
										title: "Fixture",
										displayValue: "2026-10-18T19:53:55.311Z",
									},
								]
							: [],
					},
				]
			: [],
		total: (query.view === "ignored" ? mocks.ignored : mocks.issue)
			? mocks.issuePages
			: 0,
		page,
		totalPages: mocks.issuePages,
		hasPreviousPage: page > 1,
		hasNextPage: page < mocks.issuePages,
	} as IntegrationIssuesDto;
};
// Trakt's definition with its transport replaced; payload shapes match the API calls.
const integration: IntegrationDefinition = {
	...TRAKT_INTEGRATION,
	api: {
		...TRAKT_INTEGRATION.api,
		status,
		issues,
		configure: (body) => mocks.configure({ body }, {}),
		action: (action) => mocks.action({ body: { action } }, {}),
		resolve: (id, body) => mocks.resolve({ path: { id }, body }, {}),
		matches: async () => [
			{
				tmdbId: "121",
				mediaType: "movie",
				title: "Chosen fixture",
				year: 2002,
			},
		],
	},
};
function mount(connectionFailed = false, embedded = false, issuesOnly = false) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<IntegrationSyncManager
				integration={integration}
				connectionFailed={connectionFailed}
				embedded={embedded}
				issuesOnly={issuesOnly}
			/>
		</QueryClientProvider>,
	);
}
afterEach(cleanup);
beforeEach(() => {
	vi.clearAllMocks();
	mocks.issue = false;
	mocks.issuePages = 1;
	mocks.nextPage = undefined;
	mocks.refetch = undefined;
	mocks.candidate = false;
	mocks.unmatched = false;
	mocks.ignored = false;
	mocks.uncertain = false;
	mocks.missing = false;
	mocks.status = "paused";
	mocks.consent = false;
	mocks.syncState = "idle";
});
describe("Trakt Sync setup and conflict choices", () => {
	it("allows disconnecting before setup without enabling sync or consenting", async () => {
		mount(false, true);
		fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
		fireEvent.click(screen.getByRole("button", { name: "Confirm disconnect" }));
		await waitFor(() =>
			expect(mocks.action).toHaveBeenCalledWith(
				{ body: { action: "disconnect" } },
				expect.anything(),
			),
		);
		await waitFor(() =>
			expect(mocks.capture).toHaveBeenCalledWith(
				"integration_action_completed",
				{
					provider: "trakt",
					platform: "web",
					action: "disconnect",
				},
			),
		);
		expect(mocks.configure).not.toHaveBeenCalled();
		expect(screen.queryByLabelText(/I understand that sync/)).toBeNull();
	});

	it("shows an OAuth callback failure after returning to the app", async () => {
		mount(true);
		expect(
			await screen.findByText("Trakt could not connect. Try connecting again."),
		).toBeTruthy();
	});

	it("lets a later error replace the failed sign-in notice", async () => {
		mocks.action.mockRejectedValueOnce(new Error("Fixture failure"));
		mount(true, true);
		await screen.findByText("Trakt could not connect. Try connecting again.");
		fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
		fireEvent.click(screen.getByRole("button", { name: "Confirm disconnect" }));
		expect(await screen.findByText("Fixture failure")).toBeTruthy();
		expect(
			screen.queryByText("Trakt could not connect. Try connecting again."),
		).toBeNull();
	});

	it("requires publication consent and a concrete review before enabling", async () => {
		mount();
		const review = await screen.findByRole("button", { name: "Enable sync" });
		expect(screen.queryByLabelText(/I understand that sync/)).toBeNull();
		fireEvent.click(review);
		const confirm = screen.getByRole("button", {
			name: "Confirm and enable sync",
		}) as HTMLButtonElement;
		expect(screen.getByRole("dialog")).toBeTruthy();
		expect(confirm.disabled).toBe(true);
		expect(mocks.configure).not.toHaveBeenCalled();
		fireEvent.click(screen.getByLabelText(/I understand that sync/));
		expect(confirm.disabled).toBe(false);
		fireEvent.click(confirm);
		await waitFor(() =>
			expect(mocks.configure).toHaveBeenCalledWith(
				expect.objectContaining({
					body: expect.objectContaining({
						publicationConsent: true,
					}),
				}),
				expect.anything(),
			),
		);
		await waitFor(() =>
			expect(mocks.capture).toHaveBeenCalledWith("integration_settings_saved", {
				provider: "trakt",
				platform: "web",
				direction: "both",
				history_scope: "all",
				record_types: ["watches", "ratings"],
			}),
		);
	});
	it("shows an existing connection inline without repeating setup or offering another Import", async () => {
		mocks.status = "active";
		mocks.consent = true;
		mount(false, true);
		expect(await screen.findByText("Sync is on")).toBeTruthy();
		expect(screen.queryByRole("heading", { name: "Trakt Sync" })).toBeNull();
		expect(screen.queryByText(/Import public history/)).toBeNull();
		expect(screen.queryByLabelText(/I understand that sync/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Sync settings" }));
		fireEvent.click(screen.getByRole("radio", { name: "Opnshelf → Trakt" }));
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		expect(screen.getByRole("dialog")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		expect(mocks.configure).not.toHaveBeenCalled();
		expect(screen.getByRole("dialog")).toBeTruthy();
	});

	it("saves onboarding settings only after the modal's consent", async () => {
		const saved = vi.fn();
		const client = new QueryClient({
			defaultOptions: { mutations: { retry: false } },
		});
		render(
			<QueryClientProvider client={client}>
				<SyncSettings
					integration={integration}
					onboarding
					onSaved={saved}
					status={{
						configured: true,
						status: "paused",
						direction: "both",
						watches: true,
						ratings: true,
						historyScope: "all",
						publicationConsent: false,
						remaining: 0,
						needsAttention: 0,
						ignored: 0,
					}}
				/>
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Enable sync" }));
		expect(saved).not.toHaveBeenCalled();
		const confirm = screen.getByRole("button", {
			name: "Confirm and enable sync",
		}) as HTMLButtonElement;
		expect(confirm.disabled).toBe(true);
		fireEvent.click(screen.getByLabelText(/I understand that sync/));
		fireEvent.click(confirm);
		await waitFor(() => expect(saved).toHaveBeenCalledOnce());
	});

	it("states deletion explicitly and requires a second confirmation", async () => {
		mocks.issue = true;
		mount(false, false, true);
		fireEvent.click(
			await screen.findByRole("button", {
				name: "Use Trakt (delete the other version)",
			}),
		);
		expect(mocks.resolve).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Confirm choice" }));
		await waitFor(() =>
			expect(mocks.resolve).toHaveBeenCalledWith(
				{ path: { id: "one" }, body: { action: "remote" } },
				expect.anything(),
			),
		);
	});
});

it.each([
	"lists",
	"favorites",
	"notes",
	"library",
	"reviews",
] as const)("uses one publication checkbox for %s-only sync", async (scope) => {
	mount();
	fireEvent.click(
		await screen.findByRole("button", { name: "Choose records" }),
	);
	fireEvent.click(screen.getByLabelText("Watch history"));
	fireEvent.click(screen.getByLabelText("Ratings"));
	fireEvent.click(
		screen.getByLabelText(
			{
				lists: "Custom Lists",
				favorites: "Favorites",
				notes: "Notes",
				library: "Library",
				reviews: "Reviews",
			}[scope],
		),
	);
	if (scope === "lists") fireEvent.click(screen.getByLabelText("Watchlist"));
	fireEvent.click(screen.getByRole("button", { name: "Done" }));
	fireEvent.click(screen.getByRole("button", { name: "Enable sync" }));
	const confirm = screen.getByRole("button", {
		name: "Confirm and enable sync",
	});
	expect(confirm.hasAttribute("disabled")).toBe(true);
	expect(
		screen.getAllByRole("checkbox", { name: /I understand/ }),
	).toHaveLength(1);
	fireEvent.click(screen.getByLabelText(/I understand that sync/));
	expect(confirm.hasAttribute("disabled")).toBe(false);
	fireEvent.click(confirm);
	await waitFor(() =>
		expect(mocks.configure).toHaveBeenCalledWith(
			expect.objectContaining({
				body: expect.objectContaining({
					watches: false,
					ratings: false,
					lists: scope === "lists",
					watchlist: scope === "lists",
					favorites: scope === "favorites",
					notes: scope === "notes",
					library: scope === "library",
					reviews: scope === "reviews",
					contentPublicationConsent: true,
					publicationConsent: true,
					listPublicationConsent: true,
				}),
			}),
			expect.anything(),
		),
	);
});

it("opens record choices separately and retains changes when closed", async () => {
	mount();
	const choose = await screen.findByRole("button", { name: "Choose records" });
	expect(screen.queryByRole("dialog", { name: "Choose records" })).toBeNull();
	expect(screen.queryByRole("checkbox", { name: "Notes" })).toBeNull();
	fireEvent.click(choose);
	fireEvent.click(screen.getByLabelText("Notes", { exact: true }));
	fireEvent.click(screen.getByRole("button", { name: "Done" }));
	expect(screen.getByText("Watch history, Ratings, Notes")).toBeTruthy();
	expect(screen.queryByRole("checkbox", { name: "Notes" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Choose records" }));
	expect(
		(screen.getByLabelText("Notes", { exact: true }) as HTMLInputElement)
			.checked,
	).toBe(true);
	expect(mocks.configure).not.toHaveBeenCalled();
});

it("does not offer another Sync now request while the worker is running", async () => {
	mocks.status = "active";
	mocks.consent = true;
	mocks.syncState = "running";
	mount();
	expect(
		await screen.findByText("Syncing with Trakt. You can keep using Opnshelf."),
	).toBeTruthy();
	expect(
		screen.queryByRole("button", { name: "Syncing with Trakt…" }),
	).toBeNull();
	expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
});

it("syncs an incomplete List after naming what it removes", async () => {
	mocks.issue = true;
	mocks.missing = true;
	mount(false, false, true);
	fireEvent.click(
		await screen.findByRole("button", {
			name: "Sync without the missing item",
		}),
	);
	const dialog = await screen.findByRole("dialog");
	expect(dialog.textContent).toContain("Trakt counts one more item");
	expect(dialog.textContent).toContain("Heat");
	expect(mocks.resolve).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Confirm choice" }));
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith(
			{
				path: { id: "one" },
				body: { action: "acceptMissing", listVersion: "reviewed" },
			},
			expect.anything(),
		),
	);
});

it("checks an uncertain transfer without offering a deletion choice", async () => {
	mocks.issue = true;
	mocks.uncertain = true;
	mount(false, false, true);
	expect(await screen.findByText("Not confirmed yet")).toBeTruthy();
	expect(
		screen.queryByRole("button", { name: /delete the other version/ }),
	).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Check again" }));
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith(
			{ path: { id: "one" }, body: { action: "retry" } },
			expect.anything(),
		),
	);
	await waitFor(() =>
		expect(mocks.capture).toHaveBeenCalledWith(
			"integration_issue_action_completed",
			{
				provider: "trakt",
				platform: "web",
				action: "retry",
				record_type: "watch",
				all_ratings: false,
			},
		),
	);
});

it("opens ignored items in a dialog, restores an item and keeps attention in place", async () => {
	mocks.ignored = true;
	mocks.resolve.mockImplementationOnce(async () => {
		mocks.ignored = false;
		return {} as SyncStatusDto;
	});
	mount(false, false, true);
	fireEvent.click(await screen.findByRole("button", { name: "View ignored" }));
	const dialog = await screen.findByRole("dialog", { name: "Ignored items" });
	expect(
		screen.getByRole("heading", { name: "Needs attention", hidden: true }),
	).toBeTruthy();
	fireEvent.click(
		await within(dialog).findByRole("button", { name: "Restore item" }),
	);
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith(
			{ path: { id: "one" }, body: { action: "undo" } },
			expect.anything(),
		),
	);
	expect(await within(dialog).findByText("No ignored items.")).toBeTruthy();
	fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
	expect(screen.queryByRole("dialog")).toBeNull();
	await waitFor(() =>
		expect(document.activeElement).toBe(
			screen.getByRole("button", { name: "View ignored" }),
		),
	);
	expect(
		screen.getByRole("heading", { name: "Needs attention", hidden: true }),
	).toBeTruthy();
});

it.each([
	"Send after checking Trakt",
	"Remove from Opnshelf",
])("requires a Trakt check before %s", async (label) => {
	mocks.issue = true;
	mocks.uncertain = true;
	mount(false, false, true);
	fireEvent.click(await screen.findByRole("button", { name: label }));
	const confirm = screen.getByRole("button", { name: "Confirm choice" });
	expect(confirm).toHaveProperty("disabled", true);
	fireEvent.click(confirm);
	expect(mocks.resolve).not.toHaveBeenCalled();
	fireEvent.click(
		screen.getByRole("checkbox", {
			name: "I checked Trakt and confirmed this item is missing.",
		}),
	);
	fireEvent.click(confirm);
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith(
			{
				path: { id: "one" },
				body: {
					action: label.startsWith("Send") ? "opnshelf" : "remote",
					confirmedRemoteMissing: true,
				},
			},
			expect.anything(),
		),
	);
});

it.each([
	false,
	true,
])("hides empty attention when disconnected (embedded: %s)", async (embedded) => {
	mocks.status = "disconnected";
	mount(false, embedded);
	await screen.findByRole("button", { name: "Connect Trakt" });
	expect(screen.queryByRole("heading", { name: "Needs attention" })).toBeNull();
});
it("keeps retained attention visible after disconnecting", async () => {
	mocks.status = "disconnected";
	mocks.issue = true;
	mount(false, false, true);
	expect(
		await screen.findByRole("heading", { name: "Needs attention" }),
	).toBeTruthy();
});

it("opens ignored items straight away when asked to", async () => {
	mocks.ignored = true;
	render(
		<QueryClientProvider client={new QueryClient()}>
			<IntegrationSyncManager
				integration={integration}
				issuesOnly
				showIgnored
			/>
		</QueryClientProvider>,
	);
	expect(
		within(await screen.findByRole("dialog")).getByText(
			/Ignored items aren’t synced/,
		),
	).toBeTruthy();
});
it("keeps the queue off the settings page", async () => {
	mocks.issue = true;
	mount();
	expect(await screen.findByText("Review items")).toBeTruthy();
	expect(screen.queryByText(/Both services changed/)).toBeNull();
});
it("explains linking before resolving a possible duplicate Watch", async () => {
	mocks.issue = true;
	mocks.candidate = true;
	mount(false, false, true);
	const link = await screen.findByRole("button", {
		name: "Link this Watch",
	});
	expect(mocks.issueRead).toHaveBeenCalledWith({
		view: "attention",
		page: 1,
		pageSize: 1,
	});
	expect(screen.queryByText("Review item")).toBeNull();
	expect(await screen.findByText("Item 1 of 1")).toBeTruthy();
	expect(link.textContent).toBe("Link this Watch");
	expect(screen.getByText("Existing Watch in Trakt")).toBeTruthy();
	expect(link.getAttribute("aria-describedby")).toBeTruthy();
	expect(screen.getAllByText("Fixture · S0E2").length).toBeGreaterThan(0);
	expect(link.textContent).not.toContain("2026-10-18T");
	fireEvent.click(link);
	expect(screen.getByText(/This step keeps both dates/)).toBeTruthy();
	expect(mocks.resolve).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Confirm choice" }));
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith(
			{
				path: { id: "one" },
				body: { action: "link", candidateKey: "existing" },
			},
			expect.anything(),
		),
	);
});

it("names the provider's title and the chosen title before confirming a match", async () => {
	mocks.issue = true;
	mocks.unmatched = true;
	mount(false, false, true);
	fireEvent.click(
		await screen.findByRole("button", { name: "Find the matching title" }),
	);
	fireEvent.click(await screen.findByText("Chosen fixture (2002)"));
	const dialog = await screen.findByRole("dialog", {
		name: "Confirm sync choice",
	});
	expect(within(dialog).getByText("Fixture")).toBeTruthy();
	expect(within(dialog).getByText("Chosen fixture (2002)")).toBeTruthy();
	fireEvent.click(
		within(dialog).getByRole("button", { name: "Confirm choice" }),
	);
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith(
			{ path: { id: "one" }, body: { action: "match", mediaId: "121" } },
			expect.anything(),
		),
	);
});

it("says a choice is saved and blocks a second one until items refresh", async () => {
	mocks.issue = true;
	mount(false, false, true);
	const ignore = await screen.findByRole("button", {
		name: "Ignore this item",
	});
	let finishRefetch = () => {};
	mocks.refetch = new Promise<void>((resolve) => {
		finishRefetch = resolve;
	});
	fireEvent.click(ignore);
	await screen.findByText("Saved. Refreshing items…");
	expect(ignore.hasAttribute("disabled")).toBe(true);
	fireEvent.click(ignore);
	expect(mocks.resolve).toHaveBeenCalledTimes(1);
	finishRefetch();
	// The same item can come back, and must be usable again.
	await waitFor(() => expect(ignore.hasAttribute("disabled")).toBe(false));
	expect(screen.queryByText("Saved. Refreshing items…")).toBeNull();
});

it("keeps a saved choice blocked when the refresh fails, until one succeeds", async () => {
	mocks.issue = true;
	mount(false, false, true);
	const ignore = await screen.findByRole("button", {
		name: "Ignore this item",
	});
	mocks.refetch = Promise.reject(new Error("offline"));
	mocks.refetch.catch(() => {});
	fireEvent.click(ignore);
	const again = await screen.findByRole("button", { name: "Try again" });
	expect(screen.getByText("Saved. Refreshing items…")).toBeTruthy();
	expect(ignore.hasAttribute("disabled")).toBe(true);
	mocks.refetch = undefined;
	fireEvent.click(again);
	await waitFor(() => expect(ignore.hasAttribute("disabled")).toBe(false));
	expect(screen.queryByText("Saved. Refreshing items…")).toBeNull();
});

it("keeps an item blocked when the User leaves and returns while it saves", async () => {
	mocks.issue = true;
	mocks.issuePages = 2;
	let finishSave = () => {};
	mocks.resolve.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finishSave = () => resolve({} as SyncStatusDto);
			}),
	);
	mount(false, false, true);
	fireEvent.click(
		await screen.findByRole("button", { name: "Ignore this item" }),
	);
	await screen.findByText("Saving…");
	fireEvent.click(screen.getByRole("button", { name: "Next" }));
	await screen.findByText("Item 2 of 2");
	expect(screen.queryByText("Saving…")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Previous" }));
	// A page seen before may hold another item by now, so it loads again too.
	await screen.findByText("Loading item 1 of 2…");
	await screen.findByText("Item 1 of 2");
	expect(screen.getByText("Saving…")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "Ignore this item" }));
	expect(mocks.resolve).toHaveBeenCalledTimes(1);
	finishSave();
	await waitFor(() => expect(screen.queryByText("Saving…")).toBeNull());
});

it("keeps the item and the navigation when the next one fails to load", async () => {
	mocks.issue = true;
	mocks.issuePages = 2;
	mocks.nextPage = Promise.reject(new Error("offline"));
	mocks.nextPage.catch(() => {});
	mount(false, false, true);
	fireEvent.click(await screen.findByRole("button", { name: "Next" }));
	await screen.findByText("Couldn’t load item 2");
	expect(document.querySelector("[inert]")).not.toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Previous" }));
	await screen.findByText("Item 1 of 2");
	expect(document.querySelector("[inert]")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Next" }));
	await screen.findByText("Couldn’t load item 2");
	mocks.nextPage = undefined;
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await screen.findByText("Item 2 of 2");
});

it("keeps showing progress on the item after its sheet is closed", async () => {
	mocks.issue = true;
	mocks.candidate = true;
	let finishSave = () => {};
	mocks.resolve.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finishSave = () => resolve({} as SyncStatusDto);
			}),
	);
	mount(false, false, true);
	fireEvent.click(
		await screen.findByRole("button", { name: "Link this Watch" }),
	);
	fireEvent.click(screen.getByRole("button", { name: "Confirm choice" }));
	const dialog = screen.getByRole("dialog");
	await waitFor(() => expect(within(dialog).queryByText("Cancel")).toBeNull());
	fireEvent.click(within(dialog).getAllByText("Close")[0]);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.getByText("Saving…")).toBeTruthy();
	finishSave();
	await waitFor(() => expect(screen.queryByText("Saving…")).toBeNull());
});

it("dims and disables the current review item while the next page loads", async () => {
	mocks.issue = true;
	mocks.issuePages = 2;
	let finishPage = () => {};
	mocks.nextPage = new Promise<void>((resolve) => {
		finishPage = resolve;
	});
	mount(false, false, true);
	await screen.findByText("Item 1 of 2");
	const navigation = within(
		screen.getByRole("navigation", { name: "Sync review items" }),
	);
	expect(
		navigation
			.getByRole("button", { name: "Previous" })
			.hasAttribute("disabled"),
	).toBe(true);
	fireEvent.click(navigation.getByRole("button", { name: "Next" }));
	await screen.findByText("Loading item 2 of 2…");
	expect(mocks.issueRead).toHaveBeenCalledWith({
		view: "attention",
		page: 2,
		pageSize: 1,
	});
	expect(screen.queryByText("Item 1 of 2")).toBeNull();
	expect(
		screen
			.getByRole("heading", { name: "Fixture · S0E2", hidden: true })
			.closest("[inert]"),
	).not.toBeNull();
	expect(screen.getAllByText("Fixture · S0E2").length).toBeGreaterThan(0);
	expect(screen.queryByLabelText("Loading sync items")).toBeNull();
	for (const name of ["Previous", "Next"]) {
		expect(
			navigation.getByRole("button", { name }).hasAttribute("disabled"),
		).toBe(true);
	}
	finishPage();
	await screen.findByText("Item 2 of 2");
	expect(screen.getAllByText("Second fixture · S0E2").length).toBeGreaterThan(
		0,
	);
	expect(screen.queryByText("Fixture · S0E2")).toBeNull();
	expect(screen.queryByText("Loading item 2 of 2…")).toBeNull();
	expect(document.querySelector("[inert]")).toBeNull();
	expect(
		navigation
			.getByRole("button", { name: "Previous" })
			.hasAttribute("disabled"),
	).toBe(false);
	expect(
		navigation.getByRole("button", { name: "Next" }).hasAttribute("disabled"),
	).toBe(true);
	fireEvent.click(navigation.getByRole("button", { name: "Previous" }));
	await screen.findByText("Item 1 of 2");
	expect(screen.getAllByText("Fixture · S0E2").length).toBeGreaterThan(0);
});

describe("Popfeed Sync", () => {
	const popfeedStatus = (connected: boolean) =>
		({
			configured: true,
			status: connected ? "paused" : "disconnected",
			syncState: "idle",
			username: connected ? "fixture.test" : undefined,
			direction: "inbound",
			watches: true,
			ratings: true,
			historyScope: "all",
			publicationConsent: false,
			remaining: 0,
			needsAttention: 0,
			ignored: 0,
		}) as SyncStatusDto;
	function mountPopfeed(connected: boolean) {
		let current = connected;
		const connect = vi.fn(async () => {
			current = true;
			return {};
		});
		const popfeed: IntegrationDefinition = {
			...POPFEED_INTEGRATION,
			api: {
				...POPFEED_INTEGRATION.api,
				status: async () => popfeedStatus(current),
				connect,
				configure: (body) => mocks.configure({ body }, {}),
			},
		};
		render(
			<QueryClientProvider
				client={
					new QueryClient({
						defaultOptions: {
							queries: { retry: false },
							mutations: { retry: false },
						},
					})
				}
			>
				<IntegrationSyncManager integration={popfeed} />
			</QueryClientProvider>,
		);
		return connect;
	}
	it("connects in place, without leaving Opnshelf", async () => {
		const connect = mountPopfeed(false);
		fireEvent.click(
			await screen.findByRole("button", { name: "Set up Popfeed Sync" }),
		);
		await waitFor(() =>
			expect(connect).toHaveBeenCalledWith(
				{ platform: "web" },
				expect.anything(),
			),
		);
		expect(mocks.capture).toHaveBeenCalledWith(
			"integration_connection_requested",
			{
				provider: "popfeed",
				platform: "web",
			},
		);
		expect(await screen.findByText("@fixture.test ·")).toBeTruthy();
		expect(
			screen.getByRole("heading", { name: "Your Popfeed records" }),
		).toBeTruthy();
		// Nothing is on before setup, so there is nothing to turn off.
		expect(
			screen.queryByRole("button", { name: "Turn off Popfeed Sync" }),
		).toBeNull();
		expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
	});
	it("asks for write access before sending changes to Popfeed", async () => {
		mountPopfeed(true);
		const radios = await screen.findAllByRole("radio", { name: /→|Both/ });
		expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
			"Popfeed → Opnshelf",
			"Opnshelf → Popfeed",
			"Both directions",
		]);
		expect(
			screen.queryByRole("button", { name: "Allow Popfeed access" }),
		).toBeNull();
		fireEvent.click(screen.getByRole("radio", { name: "Both directions" }));
		expect(
			await screen.findByRole("button", { name: "Allow Popfeed access" }),
		).toBeTruthy();
		expect(
			screen.getByText(/Other devices then need to sign in again/),
		).toBeTruthy();
		expect(
			(screen.getByRole("button", { name: "Enable sync" }) as HTMLButtonElement)
				.disabled,
		).toBe(true);
		// The grant explains what Popfeed access allows before leaving the page.
		fireEvent.click(
			screen.getByRole("button", { name: "Allow Popfeed access" }),
		);
		expect(
			await screen.findByRole("dialog", {
				name: "Let Opnshelf write to Popfeed",
			}),
		).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Not now" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});
	it("offers Popfeed's record types only", async () => {
		mountPopfeed(true);
		fireEvent.click(
			await screen.findByRole("button", { name: "Choose records" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Choose records",
		});
		expect(
			within(dialog)
				.getAllByRole("checkbox")
				.map((box) => box.parentElement?.textContent),
		).toEqual([
			"Watch history",
			"Ratings",
			"Watchlist",
			"Custom Lists",
			"Reviews",
		]);
	});
});

it("offers only incoming Bingers sync and explains subscription and history limits", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const bingers = {
		...BINGERS_INTEGRATION,
		api: { ...BINGERS_INTEGRATION.api, status, issues },
	};
	render(
		<QueryClientProvider client={client}>
			<IntegrationSyncManager integration={bingers} />
		</QueryClientProvider>,
	);
	expect(
		await screen.findByRole("radio", { name: "Bingers → Opnshelf" }),
	).toBeTruthy();
	expect(
		screen.queryByRole("radio", { name: "Opnshelf → Bingers" }),
	).toBeNull();
	expect(screen.queryByRole("radio", { name: "Both directions" })).toBeNull();
	expect(
		screen.getByText(/Bring movie Watches and Ratings from Bingers/)
			.textContent,
	).toContain("Legend or Icon");
});

it("stays in its loading state until the browser leaves for OAuth", async () => {
	const assign = vi.fn();
	vi.stubGlobal("location", { ...window.location, assign });
	try {
		const connect = vi.fn(async () => ({
			url: "https://bingers.example/auth",
		}));
		const bingers: IntegrationDefinition = {
			...BINGERS_INTEGRATION,
			api: {
				...BINGERS_INTEGRATION.api,
				status: async () =>
					({ ...(await status()), status: "disconnected" }) as SyncStatusDto,
				issues,
				connect,
			},
		};
		render(
			<QueryClientProvider
				client={
					new QueryClient({
						defaultOptions: {
							queries: { retry: false },
							mutations: { retry: false },
						},
					})
				}
			>
				<IntegrationSyncManager integration={bingers} />
			</QueryClientProvider>,
		);
		fireEvent.click(
			await screen.findByRole("button", { name: "Connect Bingers" }),
		);
		await waitFor(() =>
			expect(assign).toHaveBeenCalledWith("https://bingers.example/auth"),
		);
		const button = screen.getByRole("button", { name: "Opening Bingers…" });
		expect(button.hasAttribute("disabled")).toBe(true);
		// Returning through the back/forward cache offers the button again.
		window.dispatchEvent(
			new PageTransitionEvent("pageshow", { persisted: true }),
		);
		expect(
			await screen.findByRole("button", { name: "Connect Bingers" }),
		).toBeTruthy();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("does not capture a completed action when the API rejects it", async () => {
	mocks.action.mockRejectedValueOnce(new Error("Fixture failure"));
	mount(false, true);
	fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
	fireEvent.click(screen.getByRole("button", { name: "Confirm disconnect" }));
	await screen.findByText("Fixture failure");
	expect(mocks.capture).not.toHaveBeenCalled();
});
