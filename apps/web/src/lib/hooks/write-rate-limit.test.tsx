import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { useListActions } from "./useListActions";
import { useWatchActions } from "./useWatchActions";

const mocks = vi.hoisted(() => ({
	add: vi.fn(),
	watch: vi.fn(),
	accept: vi.fn(),
	cancel: vi.fn(),
}));
vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	listsControllerAddItemToListMutation: () => ({ mutationFn: mocks.add }),
	moviesControllerMarkWatchedMutation: () => ({ mutationFn: mocks.watch }),
	useListAddRetry: () => ({
		rows: [],
		accept: mocks.accept,
		cancel: mocks.cancel,
	}),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:test" } }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

function Actions() {
	const lists = useListActions({ mediaType: "movie", mediaId: "42" });
	const watches = useWatchActions({ mediaType: "movie", movieId: "42" });
	return (
		<>
			<button type="button" onClick={() => lists.addToList("watchlist")}>
				Add to List
			</button>
			<button type="button" onClick={() => watches.markMovieWatched()}>
				Mark watched
			</button>
		</>
	);
}

it.each([
	["Add to List", mocks.add, "Failed to add to list"],
	["Mark watched", mocks.watch, "Failed to add to shelf"],
] as const)("shows rate-limit copy for %s but does not expose a generic server message", async (label, mutate, fallback) => {
	const message = "Too many writes to your repository. Try again later.";
	mutate.mockRejectedValueOnce({ statusCode: 429, message });
	mutate.mockRejectedValueOnce({
		statusCode: 500,
		message: "Internal server error",
	});
	const client = new QueryClient();
	render(
		<QueryClientProvider client={client}>
			<Actions />
		</QueryClientProvider>,
	);
	const button = screen.getByRole("button", { name: label });
	fireEvent.click(button);
	await waitFor(() => expect(toast.error).toHaveBeenNthCalledWith(1, message));
	fireEvent.click(button);
	await waitFor(() => expect(toast.error).toHaveBeenNthCalledWith(2, fallback));
	expect(mutate).toHaveBeenCalledTimes(2);
});

it("queues a rejected List add only after Try later and offers cancellation", async () => {
	const token = "b9c5406e-a96e-4074-bf05-c07d7cafbd82";
	mocks.add.mockRejectedValueOnce({
		statusCode: 429,
		code: "PDS_WRITE_RATE_LIMITED",
		retryOffer: { token, notBefore: "2026-12-06T20:30:00.000Z" },
	});
	mocks.accept.mockResolvedValueOnce({ notBefore: "2026-12-06T20:30:00.000Z" });
	mocks.cancel.mockResolvedValueOnce(undefined);
	render(
		<QueryClientProvider client={new QueryClient()}>
			<Actions />
		</QueryClientProvider>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Add to List" }));
	await waitFor(() =>
		expect(toast.error).toHaveBeenCalledWith(
			"Repository write limit reached",
			expect.objectContaining({
				action: expect.objectContaining({ label: "Try later" }),
			}),
		),
	);
	expect(mocks.accept).not.toHaveBeenCalled();
	const offer = vi.mocked(toast.error).mock.calls[0]?.[1]?.action;
	if (!offer || typeof offer !== "object" || !("onClick" in offer))
		throw new Error("Missing retry action");
	offer.onClick({} as Parameters<typeof offer.onClick>[0]);
	await waitFor(() =>
		expect(mocks.accept).toHaveBeenCalledWith({
			path: { slug: "watchlist" },
			body: { mediaType: "movie", mediaId: "42", token },
		}),
	);
	await waitFor(() =>
		expect(toast).toHaveBeenCalledWith(
			"Add queued. It is not saved yet.",
			expect.objectContaining({
				action: expect.objectContaining({ label: "Cancel" }),
			}),
		),
	);
	expect(toast.success).not.toHaveBeenCalledWith("Added to list");
	const cancel = vi.mocked(toast).mock.calls[0]?.[1]?.action;
	if (!cancel || typeof cancel !== "object" || !("onClick" in cancel))
		throw new Error("Missing cancel action");
	cancel.onClick({} as Parameters<typeof cancel.onClick>[0]);
	await waitFor(() =>
		expect(mocks.cancel).toHaveBeenCalledWith({
			path: { slug: "watchlist" },
			body: { mediaType: "movie", mediaId: "42", token },
		}),
	);
	expect(mocks.add).toHaveBeenCalledTimes(1);
});
