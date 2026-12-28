import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
	plugins: [tsconfigPaths({ projects: ["./tsconfig.json"] })],
	test: {
		// CI uploads the HTML file and builds the pull request report from the
		// JSON file. Setting reporters drops Vitest's
		// automatic github-actions reporter (job summary), so list it here too.
		...(process.env.GITHUB_ACTIONS === "true" && {
			reporters: [
				"default",
				"github-actions",
				["html", { singleFile: true }],
				"json",
			],
		}),
		environment: "node",
		globals: true,
		// These limits only need to catch a hang. Vitest's five seconds also
		// fails correct tests when several checkouts test at once.
		testTimeout: 60_000,
		hookTimeout: 60_000,
		setupFiles: [
			"../../scripts/vitest-temporal-clock.mjs",
			"./src/test/setup.ts",
		],
	},
});
