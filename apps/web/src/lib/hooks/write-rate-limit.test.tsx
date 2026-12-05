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

const mocks = vi.hoisted(() => ({ add: vi.fn(), watch: vi.fn() }));
vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	listsControllerAddItemToListMutation: () => ({ mutationFn: mocks.add }),
	moviesControllerMarkWatchedMutation: () => ({ mutationFn: mocks.watch }),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:test" } }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
