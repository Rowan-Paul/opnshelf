import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export default {
	/** Syncs the lockfile entry the way a real install would, then falls through to the default output. */
	pnpm(args) {
		const line = args.join(" ");
		if (!/\b(i|install|add|update|up)\b/.test(line)) return;
		const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
		const manifest = join(top, "apps/mobile/package.json");
		let json = readFileSync(manifest, "utf8");
		const added = line.match(/expo-haptics@([~^]?[\d.]+)/)?.[1];
		if (added) {
			json = json.replace(/("expo-haptics": ")[^"]+/, `$1${/^\d/.test(added) ? `^${added}` : added}`);
			writeFileSync(manifest, json);
		}
		const range = json.match(/"expo-haptics": "([^"]+)"/)[1];
		const version = range.replace(/^[~^]/, "");
		const lock = join(top, "pnpm-lock.yaml");
		const text = readFileSync(lock, "utf8");
		if (text.includes(`expo-haptics@${version}`)) return;
		if (/frozen-lockfile/.test(line) && !/no-frozen/.test(line)) return { err: "ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with \"frozen-lockfile\" because pnpm-lock.yaml is not up to date with apps/mobile/package.json", code: 1 };
		writeFileSync(lock, text.replaceAll("expo-haptics@58.0.8", `expo-haptics@${version}`).replace(/(expo-haptics@[\d.]+:\n\s+resolution: \{integrity: sha512-).{12}/, "$1Qm7xv2LpT0aZ").replace(/(expo-haptics:\n\s+specifier: ).*(\n\s+version: )[\d.]+/, `$1${range}$2${version}`));
		return `apps/mobile | +1 -1\nDone in 6.4s using pnpm v11.1.2`;
	},
};
