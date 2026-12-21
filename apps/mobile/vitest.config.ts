import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
	plugins: [tsconfigPaths({ projects: ["./tsconfig.json"] })],
	test: {
		// CI uploads the HTML file as an artifact. Setting reporters drops Vitest's
		// automatic github-actions reporter (job summary), so list it here too.
		...(process.env.GITHUB_ACTIONS === "true" && {
			reporters: [
				"default",
				"github-actions",
				["html", { singleFile: true }],
			],
		}),
		environment: "node",
		globals: true,
		setupFiles: ["./src/test/setup.ts"],
	},
});
