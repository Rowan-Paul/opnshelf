import { client, type MediaInListDto } from "@opnshelf/api";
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
import { posthog } from "#/integrations/posthog/provider";
import { step } from "#/test/async-races";
import AddListItemsDialog from "./AddListItemsDialog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));

const config = client.getConfig();
afterEach(() => {
	cleanup();
	client.setConfig(config);
});

it.each([
	["add", "works", 200, "signs out"],
	["add", "fails", 500, "signs out"],
	["remove", "works", 200, "signs out"],
	["remove", "fails", 500, "signs out"],
	["add", "works", 200, "stays"],
	["remove", "fails", 500, "stays"],
])("%s that %s (%i) says something only when the User %s", async (action, _outcome, status, user) => {
	let answer: (() => void) | undefined;
	client.setConfig({
		baseUrl: "https://api.test",
		fetch: async (input) => {
			if ((input as Request).method === "GET")
				return Response.json({
					items: [{ id: 42, media_type: "movie", title: "Heat" }],
				});
			return new Promise((resolve) => {
				answer = () => resolve(Response.json({}, { status }));
			});
		},
	});
	const queryClient = new QueryClient();
	render(
		<QueryClientProvider client={queryClient}>
			<AddListItemsDialog
				open
				onOpenChange={() => {}}
				userDid="did:plc:one"
				slug="heist"
				existingItems={
					action === "remove"
						? [{ mediaType: "movie", mediaId: "42" } as MediaInListDto]
						: []
				}
			/>
		</QueryClientProvider>,
	);
	fireEvent.change(screen.getByPlaceholderText("Search movies and shows..."), {
		target: { value: "heat" },
	});
	const name = action === "add" ? "Add" : "Added";
	const button = await screen.findByRole("button", { name });
	await step(() => fireEvent.click(button));
	await waitFor(() => expect(answer).toBeDefined());
	vi.clearAllMocks();
	if (user === "signs out") queryClient.clear();
	const invalidate = vi.spyOn(queryClient, "invalidateQueries");
	await step(() => answer?.());
	await step(() => new Promise((done) => setTimeout(done, 20)));
	const works = status === 200;
	const stays = user === "stays";
	expect(toast.success).toHaveBeenCalledTimes(stays && works ? 1 : 0);
	expect(toast.error).toHaveBeenCalledTimes(stays && !works ? 1 : 0);
	expect(posthog.capture).toHaveBeenCalledTimes(stays && works ? 1 : 0);
	expect(invalidate).toHaveBeenCalledTimes(stays && works ? 2 : 0);
});
