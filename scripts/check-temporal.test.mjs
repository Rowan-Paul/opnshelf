import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkRepository, dateUses } from "./check-temporal.mjs";

test("finds every way to create or read a Date", () => {
	for (const use of [
		"const a = new Date();",
		"useState(Date.now)",
		"Date.parse(value)",
		"Date.UTC(2026, 0)",
		"value instanceof Date",
		"String(Date())",
		"new globalThis.Date()",
		"window.Date()",
		"Date\n\t.now()",
		"new\n\tDate()",
	])
		assert.deepEqual(dateUses(`\n${use}`), [2], use);
});

test("allows Date as a type, in names and in comments", () => {
	for (const fine of [
		"watchedDate: Date | null",
		"formatReleaseDate(value)",
		"row.Date",
		"/** Like `new Date()`\n * Date.now() */",
		"// new Date() reads this as UTC",
	])
		assert.deepEqual(dateUses(fine), [], fine);
	assert.deepEqual(dateUses('fetch("https://a.example", { now: Date.now() })'), [1]);
});

test("application code has no Date outside its boundaries", () => {
	assert.deepEqual(checkRepository(fileURLToPath(new URL("..", import.meta.url))), []);
});
