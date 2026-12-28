import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

// Dedicated test config. The app's vite.config.ts wires the SSR pipeline
// (tanstack-start + nitro), which under Vitest pulls in a second, CJS copy of
// React and leaves the hook dispatcher null ("Cannot read properties of null
// (reading 'useState')"). Component unit tests only need the React plugin,
// path aliases, and jsdom — so keep them off the SSR build entirely.
export default defineConfig({
	plugins: [tsconfigPaths({ projects: ["./tsconfig.json"] }), viteReact()],
	resolve: {
		dedupe: ["react", "react-dom"],
	},
	test: {
		// Several worktrees often test at once on one machine, and memory runs out
		// before cores do. Vitest's default is every core but one. CI runners have
		// a job to themselves and keep it; pass --maxWorkers to override locally.
		...(!process.env.CI && { maxWorkers: "50%" }),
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
		globals: true,
		// These limits only need to catch a hang. Vitest's five seconds also
		// fails correct tests when several checkouts test at once.
		testTimeout: 60_000,
		hookTimeout: 60_000,
		setupFiles: [
			"../../scripts/vitest-temporal-clock.mjs",
			"./src/test-setup.ts",
		],
		// Node's own localStorage is undefined without a file and hides jsdom's.
		execArgv: ["--no-experimental-webstorage"],
		// Building a jsdom window costs more CPU than running most test files, so
		// only component tests get one by default. A `.test.ts` file that needs a
		// DOM opts in with a `// @vitest-environment jsdom` first line.
		projects: [
			{
				extends: true,
				test: {
					name: "node",
					environment: "node",
					include: ["src/**/*.test.ts"],
				},
			},
			{
				extends: true,
				test: {
					name: "dom",
					environment: "jsdom",
					include: ["src/**/*.test.tsx"],
				},
			},
		],
	},
});
