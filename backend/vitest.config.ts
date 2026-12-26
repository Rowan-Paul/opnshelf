import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import swc from "unplugin-swc";
import { configDefaults, defineConfig } from "vitest/config";

// Re-importing Nest, Prisma and the lexicons for every spec file costs far more
// CPU than running the tests. In a one-shot `vitest run`, specs that touch
// nothing global share one module graph per worker instead. A spec keeps its own
// when its source mentions something that outlives the file: module mocks,
// stubs, fake timers, spies, environment variables, prototypes, globals, a test
// database, or a Nest testing module, which replaces the static logger.
const NEEDS_ISOLATION =
	/\bvi\.(?!fn\b|mocked\b|clearAllMocks\b)\w+|process\.env|\.prototype\b|\bglobal(This)?\b|_TEST_DATABASE_URL|createTestingModule/;
// Watch mode isolates everything: this list is not recomputed when a spec changes.
const oneShot = process.argv.includes("run");
const sharedSpecs = oneShot
	? globSync("src/**/*.spec.ts", { cwd: __dirname }).filter(
			(file) =>
				!NEEDS_ISOLATION.test(readFileSync(join(__dirname, file), "utf8")),
		)
	: [];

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
		// These limits only need to catch a hang. Vitest's five seconds also
		// fails correct tests when several checkouts test at once.
		testTimeout: 60_000,
		hookTimeout: 60_000,
		projects: [
			{
				extends: true,
				test: { name: "shared", include: sharedSpecs, isolate: false },
			},
			{
				extends: true,
				test: {
					name: "isolated",
					include: ["src/**/*.spec.ts"],
					exclude: [...configDefaults.exclude, ...sharedSpecs],
					// Seeds foreign rows when a *_TEST_DATABASE_URL is set; a no-op
					// otherwise. Only here: no shared spec uses a database.
					globalSetup: ["test/db-isolation.setup.ts"],
				},
			},
		],
	},
});
