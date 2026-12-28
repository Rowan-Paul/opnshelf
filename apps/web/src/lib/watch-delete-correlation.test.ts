// @vitest-environment jsdom
import { client, showsControllerUnmarkWatched } from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { createReportingMutationCache } from "./report-mutation-failure";
import { installWatchDeleteCorrelation } from "./watch-delete-correlation";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("#/integrations/posthog/provider", () => ({
	isPostHogEnabled: true,
	posthog: { captureException },
}));

afterEach(() => {
	vi.unstubAllGlobals();
	captureException.mockReset();
});

it("links a failed show deletion without a response to the ID sent to the server", async () => {
	const fetch = vi.fn(async (_request: Request): Promise<Response> => {
		throw new TypeError("Failed to fetch");
	});
	vi.stubGlobal("fetch", fetch);
	const cleanup = installWatchDeleteCorrelation();
	const mutationCache = createReportingMutationCache();
	const queryClient = new QueryClient({ mutationCache });
	try {
		const mutation = mutationCache.build(queryClient, {
			mutationFn: () =>
				showsControllerUnmarkWatched({
					path: { showId: "123" },
					query: { mode: "all" },
					throwOnError: true,
				}),
		});
		await expect(mutation.execute(undefined)).rejects.toThrow(
			"Failed to fetch",
		);
		const id = fetch.mock.calls[0]?.[0].headers.get(
			"x-opnshelf-client-request-id",
		);
		expect(id).toMatch(/^[a-f0-9-]{36}$/);
		expect(captureException.mock.lastCall?.[1]).toMatchObject({
			client_request_id: id,
			request_id: null,
			response_received: false,
		});
		await client.get({ url: "/fixture", throwOnError: false });
		expect(
			fetch.mock.calls[1]?.[0].headers.has("x-opnshelf-client-request-id"),
		).toBe(false);
	} finally {
		cleanup();
	}
});
