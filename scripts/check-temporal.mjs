#!/usr/bin/env node
// Keeps `Date` out of application code (ADR 0057). A `Date` type is fine:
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
const DATE_USE = /\bnew\s+Date\b|\bDate\s*\.\s*(?:now|parse|UTC)\b|\binstanceof\s+Date\b|(?<![\w.$])Date\s*\(/;

/** Blank out comments, keeping line numbers. A `//` inside a URL is not one. */
const withoutComments = (text) =>
	text
		.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
		.replace(/(^|\s)\/\/.*$/gm, "$1");

export function dateUses(text) {
	return withoutComments(text)
		.split("\n")
		.flatMap((line, index) => (DATE_USE.test(line) ? [index + 1] : []));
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
