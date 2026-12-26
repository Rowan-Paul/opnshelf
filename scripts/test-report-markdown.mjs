// Turns Vitest's JSON output into one workspace's section of the pull request
// test report. GitHub's Artifacts tab does not run the HTML report's scripts.
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { pathToFileURL } from "node:url";

const MAX_FAILURES = 25;
const MAX_MESSAGE_LENGTH = 1500;

// Keeps the error and the first stack frame in our own code.
function shorten(message) {
	const text = stripVTControlCharacters(message);
	const lines = text.split("\n");
	const firstFrame = lines.findIndex((line) => /^\s+at /.test(line));
	if (firstFrame === -1) return text.slice(0, MAX_MESSAGE_LENGTH);
	const error = lines.slice(0, firstFrame).join("\n");
	const ownFrame = lines
		.slice(firstFrame)
		.find((line) => /^\s+at /.test(line) && !line.includes("node_modules"));
	return [error.slice(0, MAX_MESSAGE_LENGTH), ownFrame]
		.filter(Boolean)
		.join("\n");
}

// Test names and errors are arbitrary text, so the fence must outlast any
// backticks inside it.
function codeBlock(text) {
	const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
	const fence = "`".repeat(Math.max(3, longest + 1));
	return `${fence}text\n${text}\n${fence}`;
}

export function renderReport({ results, workspace, reportUrl, root }) {
	const failures = [];
	let omitted = 0;
	for (const file of results.testResults) {
		const tests = file.assertionResults.filter((test) => test.status === "failed");
		// A file that fails to load has a message but no failed tests.
		if (!tests.length && file.status !== "failed") continue;
		const remaining = MAX_FAILURES - failures.length;
		omitted += Math.max(0, (tests.length || 1) - remaining);
		if (!remaining) continue;

		const path = relative(root, file.name);
		if (!tests.length) failures.push({ name: path, message: file.message });
		for (const test of tests.slice(0, remaining)) {
			failures.push({
				name: [path, ...test.ancestorTitles, test.title].join(" > "),
				message: test.failureMessages.join("\n\n"),
			});
		}
	}
	const skipped = results.numPendingTests + results.numTodoTests;
	const counts = [
		results.numFailedTests && `${results.numFailedTests} failed`,
		`${results.numPassedTests} passed`,
		skipped && `${skipped} skipped`,
	].filter(Boolean);

	const parts = [
		`## ${results.success ? "✅" : "❌"} ${workspace}`,
		counts.join(" · "),
		...failures.map(({ name, message }) =>
			codeBlock(`FAIL ${name}\n\n${shorten(message).replaceAll(`${root}/`, "")}`),
		),
	];
	if (omitted) parts.push(`${omitted} more failures in the full report.`);
	if (reportUrl) parts.push(`[Open the full report](${reportUrl})`);
	return `${parts.join("\n\n")}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [workspace, resultsPath, reportUrl] = process.argv.slice(2);
	process.stdout.write(
		renderReport({
			results: JSON.parse(readFileSync(resultsPath, "utf8")),
			workspace,
			reportUrl,
			root: process.cwd(),
		}),
	);
}
