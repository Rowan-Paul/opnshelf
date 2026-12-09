import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LetterboxdTransfer } from "./LetterboxdTransfer";

const api = vi.hoisted(() => ({
	status: vi.fn(),
	issues: vi.fn(),
	confirm: vi.fn(),
}));
vi.mock("@opnshelf/api", async (original) => ({
	...(await original<typeof import("@opnshelf/api")>()),
	letterboxdTransferControllerStatus: api.status,
	letterboxdTransferControllerIssues: api.issues,
	letterboxdTransferControllerConfirm: api.confirm,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/settings/integrations">{children}</a>
	),
}));

const counts = {
	pending: 0,
	transferred: 0,
	existing: 0,
	conflict: 0,
	unresolved: 0,
	failed: 0,
	excluded: 0,
};
const ready = {
	status: "ready",
	matched: 10,
	titles: 10,
	unresolvedTitles: 0,
	deleted: 2,
	files: [
		{ name: "diary.csv", rows: 1, supported: true },
		{
			name: "likes/films.csv",
			rows: 1,
			supported: false,
			note: "Likes have no Opnshelf equivalent.",
		},
	],
	records: [
		{ ...counts, type: "watches", pending: 8, existing: 1 },
		{ ...counts, type: "ratings", pending: 1 },
		{ ...counts, type: "reviews", pending: 1 },
		{ ...counts, type: "watchlist" },
		{ ...counts, type: "lists" },
	],
};
const page = { items: [], total: 0, page: 1, pageSize: 10, totalPages: 0 };

function show() {
	render(
		<QueryClientProvider
			client={
				new QueryClient({ defaultOptions: { queries: { retry: false } } })
			}
		>
			<LetterboxdTransfer />
		</QueryClientProvider>,
	);
}

describe("LetterboxdTransfer", () => {
	beforeEach(() => {
		// Like the server, the preview says which deleted-entries choice it is of.
		api.status.mockImplementation(
			async ({ query }: { query: { includeDeleted: boolean } }) => ({
				data: { ...ready, options: { includeDeleted: query.includeDeleted } },
			}),
		);
		api.issues.mockResolvedValue({ data: page });
		api.confirm.mockResolvedValue({ data: ready });
	});
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("explains the export steps before anything is uploaded", async () => {
		api.status.mockResolvedValue({ data: { ...ready, status: "none" } });
		show();
		expect(
			await screen.findByRole("button", { name: "Choose export ZIP" }),
		).toBeTruthy();
		expect(screen.getByText(/Nothing is written before that/)).toBeTruthy();
	});

	it("previews each record type and what stays on Letterboxd", async () => {
		show();
		expect(
			await screen.findByText("8 to transfer · 1 already on Opnshelf"),
		).toBeTruthy();
		expect(screen.getAllByText("None in this export")).toHaveLength(2);
		expect(screen.getByText("likes/films.csv")).toBeTruthy();
		expect(
			screen.getByText(/No Bluesky Cross-post or Blog Mirror/),
		).toBeTruthy();
	});

	it("writes only after confirmation, with the choices made", async () => {
		show();
		fireEvent.click(
			await screen.findByRole("switch", { name: "Transfer Reviews" }),
		);
		fireEvent.click(
			screen.getByRole("switch", { name: "Include 2 deleted entries" }),
		);
		await waitFor(() =>
			expect(api.status).toHaveBeenLastCalledWith(
				expect.objectContaining({ query: { includeDeleted: true } }),
			),
		);
		expect(api.confirm).not.toHaveBeenCalled();
		const confirm = await screen.findByRole("button", {
			name: "Transfer 9 records",
		});
		// Not while the counts on screen are still of the earlier choice.
		await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
		fireEvent.click(confirm);
		await waitFor(() =>
			expect(api.confirm).toHaveBeenCalledWith(
				expect.objectContaining({
					body: expect.objectContaining({
						watches: true,
						reviews: false,
						includeDeleted: true,
						reviewSpoilers: false,
					}),
				}),
			),
		);
	});

	it("does not confirm on a kept preview whose refresh failed", async () => {
		show();
		const deleted = await screen.findByRole("switch", {
			name: "Include 2 deleted entries",
		});
		const confirm = () =>
			screen.getByRole("button", { name: "Transfer 10 records" });
		await waitFor(() => expect(confirm()).toHaveProperty("disabled", false));
		fireEvent.click(deleted);
		await waitFor(() => expect(confirm()).toHaveProperty("disabled", false));
		// Back to the first choice: its preview is still there, but stale.
		api.status.mockRejectedValue(new Error("offline"));
		fireEvent.click(deleted);
		expect(confirm()).toHaveProperty("disabled", true);
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(confirm()).toHaveProperty("disabled", true);
	});

	it("shows progress and why a transfer is waiting", async () => {
		api.status.mockResolvedValue({
			data: {
				...ready,
				status: "transferring",
				waiting: "Your repository limits how many records can be written.",
				records: [{ ...counts, type: "watches", transferred: 3, pending: 6 }],
			},
		});
		show();
		expect(await screen.findByText("3 of 9 records processed")).toBeTruthy();
		expect(screen.getByText(/Your repository limits/)).toBeTruthy();
	});
});
