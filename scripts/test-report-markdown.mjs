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
	let longest = 0;
	for (const [run] of text.matchAll(/`+/g)) {
		longest = Math.max(longest, run.length);
	}
	const fence = "`".repeat(Math.max(3, longest + 1));
	return `${fence}text\n${text}\n${fence}`;
}

export function renderReport({ results, workspace, reportUrl, root }) {
	const failures = [];
	let totalFailures = 0;
	for (const file of results.testResults) {
		let hasFailedTest = false;
		for (const test of file.assertionResults) {
			if (test.status !== "failed") continue;
			hasFailedTest = true;
			totalFailures++;
			if (failures.length >= MAX_FAILURES) continue;
			failures.push({
				name: [relative(root, file.name), ...test.ancestorTitles, test.title].join(" > "),
				message: test.failureMessages.join("\n\n"),
			});
		}
		// A file that fails to load has a message but no failed tests.
		if (file.status === "failed" && !hasFailedTest) {
			totalFailures++;
			if (failures.length < MAX_FAILURES)
				failures.push({ name: relative(root, file.name), message: file.message });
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
	if (totalFailures > MAX_FAILURES)
		parts.push(`${totalFailures - MAX_FAILURES} more failures in the full report.`);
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
