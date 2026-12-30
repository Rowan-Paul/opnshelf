import assert from "node:assert/strict";
import test from "node:test";
import { renderReport } from "./test-report-markdown.mjs";

const passed = { status: "passed", ancestorTitles: [], title: "ok", failureMessages: [] };
const render = (results) =>
	renderReport({
		workspace: "web",
		reportUrl: "https://example.com/report",
		root: "/repo",
		results: {
			success: false,
			numFailedTests: 0,
			numPassedTests: 1,
			numPendingTests: 0,
			numTodoTests: 0,
			testResults: [],
			...results,
		},
	});

test("a passing run shows counts and the report link", () => {
	assert.equal(
		render({ success: true, numPendingTests: 2 }),
		"## ✅ web\n\n1 passed · 2 skipped\n\n[Open the full report](https://example.com/report)\n",
	);
});

test("a failure keeps the error and the frame in our own code", () => {
	const output = render({
		numFailedTests: 1,
		testResults: [
			{
				name: "/repo/src/a.test.ts",
				status: "failed",
				message: "",
				assertionResults: [
					passed,
					{
						status: "failed",
						ancestorTitles: ["group"],
						title: "breaks",
						failureMessages: [
							"\u001b[31mAssertionError: ```no```\u001b[39m\n    at /repo/node_modules/x.js:1:1\n    at /repo/src/a.test.ts:3:6",
						],
					},
				],
			},
		],
	});
	assert.match(output, /1 failed · 1 passed/);
	assert.ok(
		output.includes(
			"````text\nFAIL src/a.test.ts > group > breaks\n\nAssertionError: ```no```\n    at src/a.test.ts:3:6\n````",
		),
		output,
	);
});

test("a file that fails to load is listed", () => {
	const output = render({
		testResults: [
			{
				name: "/repo/src/b.test.ts",
				status: "failed",
				message: "Failed to resolve import",
				assertionResults: [],
			},
		],
	});
	assert.match(output, /❌ web/);
	assert.match(output, /FAIL src\/b\.test\.ts\n\nFailed to resolve import/);
});

test("a long list of failures is capped", () => {
	const output = render({
		testResults: Array.from({ length: 30 }, (_, i) => ({
			name: `/repo/${i}.test.ts`,
			status: "failed",
			message: "broken",
			assertionResults: [],
		})),
	});
	assert.equal(output.match(/^FAIL /gm).length, 25);
	assert.match(output, /5 more failures in the full report/);
});

test("the cap counts failed tests and load errors in report order", () => {
	const output = render({
		testResults: [
			{
				name: "/repo/group.test.ts",
				status: "failed",
				assertionResults: Array.from({ length: 24 }, (_, i) => ({
					...passed,
					status: "failed",
					title: `case ${i}`,
					failureMessages: ["broken"],
				})),
			},
			{
				name: "/repo/load.test.ts",
				status: "failed",
				message: "load error",
				assertionResults: [],
			},
			{
				name: "/repo/overflow.test.ts",
				status: "failed",
				assertionResults: [{ ...passed, status: "failed", title: "hidden" }],
			},
			{
				name: "/repo/hidden.test.ts",
				status: "failed",
				message: "hidden load error",
				assertionResults: [],
			},
		],
	});
	assert.match(output, /FAIL group\.test\.ts > case 23/);
	assert.match(output, /FAIL load\.test\.ts\n\nload error/);
	assert.doesNotMatch(output, /overflow|hidden/);
	assert.match(output, /2 more failures in the full report/);
});

test("many separate backticks in a test name still produce a valid fence", () => {
	const title = "`x".repeat(150_000) + "```";
	const output = render({
		numFailedTests: 1,
		testResults: [{
			name: "/repo/generated.test.ts",
			status: "failed",
			assertionResults: [{ ...passed, status: "failed", title, failureMessages: ["broken"] }],
		}],
	});
	assert.ok(output.includes("````text\nFAIL generated.test.ts > " + title + "\n\nbroken\n````"));
});
