import { describe, expect, it } from "vitest";
import config from "./app.config";

/**
 * The release workflow uploads the exported Hermes source maps to PostHog with
 * `posthog-cli hermes upload --directory dist`, and that command rejects the
 * whole directory if any map in it is not a Hermes map. An export that includes
 * web emits a plain `.js.map` beside the `.hbc.map` files, which is what turned
 * the v1.4.1 release red. Re-adding web here breaks that upload again.
 */
describe("expo config platforms", () => {

	it("targets only the native clients", () => {
		expect(config.platforms).toEqual(["ios", "android"]);
	});
});
