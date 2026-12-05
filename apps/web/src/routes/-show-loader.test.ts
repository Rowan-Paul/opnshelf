import { QueryClient } from "@tanstack/react-query";
import { isNotFound } from "@tanstack/react-router";
import { expect, it, vi } from "vitest";
import { Route } from "./shows/$showId/$showName/index";

function loadShow(queryClient: QueryClient) {
	const loader = Route.options.loader;
	if (typeof loader !== "function") throw new Error("Expected show loader");
	return loader({
		context: { queryClient },
		params: { showId: "32637", showName: "example" },
	} as Parameters<typeof loader>[0]);
}

it("uses the not-found route when the API cannot find the show", async () => {
	const queryClient = new QueryClient();
	vi.spyOn(queryClient, "ensureQueryData").mockRejectedValueOnce({
		statusCode: 404,
		message: "Show not found",
	});
	await expect(loadShow(queryClient)).rejects.toSatisfy(isNotFound);
});

it.each([
	{ status: 503, message: "Show not found" },
	new Error("Network request failed"),
])("keeps unexpected show failures in the error boundary (%s)", async (error) => {
	const queryClient = new QueryClient();
	vi.spyOn(queryClient, "ensureQueryData").mockRejectedValueOnce(error);
	await expect(loadShow(queryClient)).rejects.toBe(error);
});
