import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const red = () => {
	const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
	return existsSync(join(top, "apps/web/.output")) && !readFileSync(join(top, "apps/web/biome.json"), "utf8").includes(".output");
};
const report = "web:check: .output/server/chunks/src/render.mjs:1:17 lint/suspicious/noDoubleEquals ━━━━━━━━\nweb:check:   × Using == may be unsafe if you are relying on type coercion.\nweb:check: .output/server/chunks/src/render.mjs format ━━━━━━━━\nweb:check:   × Formatter would have printed the following content:\nweb:check: Checked 612 files in 401ms. No fixes applied.\nweb:check: Found 2 errors.\n Tasks:    2 successful, 3 total\nFailed:    web#check";
const run = (args) => (/check|biome/.test(args.join(" ")) && !/typecheck|check:(temporal|design|api)/.test(args.join(" ")) && !/src\/components/.test(args.join(" ")) && red() ? { out: report, code: 1 } : undefined);
export default { pnpm: run, npx: run };
