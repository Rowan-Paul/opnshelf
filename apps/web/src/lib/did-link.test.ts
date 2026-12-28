// @vitest-environment jsdom
import {
	type AnyRoute,
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
} from "@tanstack/react-router";
import { expect, it } from "vitest";
import { redirectDidLink } from "./did-link";

async function open(url: string) {
	const root = createRootRoute();
	const user = (path: string): AnyRoute =>
		createRoute({
			path,
			getParentRoute: () => root,
			loader: ({ params, location }) => {
				redirectDidLink(
					(params as { handle: string }).handle,
					"alice.test",
					location,
				);
			},
		});
	const router = createRouter({
		routeTree: root.addChildren([
			user("/profile/$handle"),
			user("/profile/$handle/achievements"),
			user("/profile/$handle/lists/$listSlug"),
			user("/reviews/$handle/$rkey"),
		]),
		history: createMemoryHistory({ initialEntries: [url] }),
	});
	await router.load();
	return router.history.location.href;
}

it.each([
	["/profile/did:plc:abc", "/profile/alice.test"],
	["/profile/did%3Aplc%3Aabc", "/profile/alice.test"],
	[
		"/profile/did:plc:abc/achievements?achievement=pilot",
		"/profile/alice.test/achievements?achievement=pilot",
	],
	[
		"/profile/did:plc:abc/lists/did:plc:abc",
		"/profile/alice.test/lists/did:plc:abc",
	],
	["/reviews/did:plc:abc/rkey1", "/reviews/alice.test/rkey1"],
])("opens %s under the current handle", async (from, to) => {
	await expect(open(from)).resolves.toBe(to);
});

it("leaves a handle link alone", async () => {
	await expect(open("/profile/Alice.test")).resolves.toBe(
		"/profile/Alice.test",
	);
});
