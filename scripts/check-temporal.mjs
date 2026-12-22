#!/usr/bin/env node
// Keeps `Date` out of application code (ADR 0058). A `Date` type is fine:
// Prisma rows carry one. Creating one or reading the clock through it is not.
//
//   node scripts/check-temporal.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SOURCES = ["backend/src", "packages/api/src", "apps/web/src", "apps/mobile/src"];

/** The modules that convert to `Date` for a library that needs one. */
const BOUNDARIES = new Set(["backend/src/common/time.ts", "apps/mobile/src/lib/native-date.ts"]);

const IGNORED = /(^|\/)(generated|lexicons|test)\/|\.(test|spec|gen|d)\.tsx?$/;
const GLOBAL = String.raw`(?:(?:globalThis|window|global|self)\s*\.\s*)?`;
const DATE_USE = new RegExp(
	[
		String.raw`\b(?:new|instanceof)\s+${GLOBAL}Date\b`,
		String.raw`\bDate\s*\.\s*(?:now|parse|UTC)\b`,
		String.raw`(?<![\w.$])${GLOBAL}Date\s*\(`,
	].join("|"),
	"g",
);

/** Blank out comments, keeping line numbers. A `//` inside a URL is not one. */
const withoutComments = (text) =>
	text
		.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
		.replace(/(^|\s)\/\/.*$/gm, "$1");

/** Lines where a use starts. Matches the whole text: a use can span lines. */
export function dateUses(text) {
	const code = withoutComments(text);
	const lines = Array.from(code.matchAll(DATE_USE), ({ index }) => code.slice(0, index).split("\n").length);
	return [...new Set(lines)];
}

export function checkRepository(root) {
	return SOURCES.flatMap((source) =>
		readdirSync(path.join(root, source), { recursive: true })
			.map((file) => path.posix.join(source, file.split(path.sep).join("/")))
			.filter((file) => /\.tsx?$/.test(file) && !IGNORED.test(file) && !BOUNDARIES.has(file))
			.flatMap((file) =>
				dateUses(readFileSync(path.join(root, file), "utf8")).map((line) => `${file}:${line}`),
			),
	);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const found = checkRepository(fileURLToPath(new URL("..", import.meta.url)));
	for (const place of found) console.error(`${place} Use Temporal or the shared time module instead of Date.`);
	if (found.length) process.exitCode = 1;
	else console.log("Temporal: no Date use outside its boundaries.");
}
