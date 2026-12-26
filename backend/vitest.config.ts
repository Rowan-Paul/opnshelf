import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		// NestJS DI reads constructor param types from emitted decorator
		// metadata. esbuild (Vitest's default) can't emit it; swc can.
		swc.vite({
			jsc: {
				target: "es2022",
				keepClassNames: true,
				transform: { legacyDecorator: true, decoratorMetadata: true },
			},
		}),
		// ponytail: ports ts-jest's moduleNameMapper "^(.*)\.js$" -> "$1".
		// Generated lexicon/prisma code uses explicit .js specifiers that Vite
		// won't otherwise resolve to their .ts sources.
		{
			name: "resolve-ts-js-ext",
			enforce: "pre",
			async resolveId(source, importer) {
				if (
					importer &&
					source.endsWith(".js") &&
					(source.startsWith("./") || source.startsWith("../"))
				) {
					const r = await this.resolve(source.slice(0, -3), importer, {
						skipSelf: true,
					});
					if (r) return r;
				}
				return null;
			},
		},
	],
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
		environment: "node",
		include: ["src/**/*.spec.ts"],
		// Seeds foreign rows when a *_TEST_DATABASE_URL is set; a no-op otherwise.
		globalSetup: ["test/db-isolation.setup.ts"],
	},
});
