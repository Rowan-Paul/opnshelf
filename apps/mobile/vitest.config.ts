import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
	plugins: [tsconfigPaths({ projects: ["./tsconfig.json"] })],
	test: {
		environment: "node",
		globals: true,
		setupFiles: [
			"../../scripts/vitest-temporal-clock.mjs",
			"./src/test/setup.ts",
		],
	},
});
