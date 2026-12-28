#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { judge, runAgent, stopAll } from "./lib/claude.mjs";
import { ANSWERS, buildTemplate, createSandbox, fingerprint, readInside } from "./lib/sandbox.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { values: opt, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		label: { type: "string", default: "run" },
		split: { type: "string", default: "dev" },
		trials: { type: "string", default: "3" },
		jobs: { type: "string", default: "3" },
		model: { type: "string", default: "claude-opus-5-6" },
		effort: { type: "string", default: "medium" },
		ref: { type: "string" },
		global: { type: "string", default: join(homedir(), ".agents/AGENTS.md") },
		skills: { type: "string", default: join(homedir(), ".claude/skills") },
		hooks: { type: "string" },
		"system-append": { type: "string" },
		keep: { type: "boolean", default: false },
		resume: { type: "boolean", default: false },
		list: { type: "boolean", default: false },
	},
});
const optional = (path) => (path && path !== "none" && existsSync(path) ? resolve(path) : null);
const config = { model: opt.model, effort: opt.effort, global: optional(opt.global), skills: optional(opt.skills), hooks: optional(opt.hooks), systemAppend: optional(opt["system-append"]) };

const cases = [];
for (const id of readdirSync(join(here, "cases")).sort()) {
	const dir = join(here, "cases", id);
	const testCase = (await import(join(dir, "case.mjs"))).default;
	const wanted = positionals.length ? positionals.includes(id) : opt.split === "all" || testCase.split === opt.split;
	if (wanted) cases.push({ id, dir, ...testCase });
}
if (opt.list) {
	for (const c of cases) console.log(`${c.split.padEnd(8)}${c.id.padEnd(26)}${c.failure}`);
	process.exit(0);
}

const out = join(here, "results", opt.label);
mkdirSync(out, { recursive: true });
const saved = (c, trial) => {
	const file = join(out, `${c.id}.${trial}.json`);
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
};
const template = buildTemplate(opt.ref, config.skills);
for (const c of cases) c.fingerprint = fingerprint(template, config, c.dir);
const done = (c, trial) => {
	const old = opt.resume && saved(c, trial);
	return old && ["pass", "fail"].includes(old.status) && old.fingerprint === c.fingerprint;
};
const save = (result) => {
	const file = join(out, `${result.id}.${result.trial}.json`);
	writeFileSync(`${file}.partial`, JSON.stringify(result, null, 1));
	renameSync(`${file}.partial`, file);
};
const sandboxes = new Set([template]);
for (const signal of ["SIGINT", "SIGTERM"])
	process.on(signal, () => {
		stopAll();
		for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
		process.exit(1);
	});
const trials = Array.from({ length: Number(opt.trials) }, (_, i) => i + 1);
const queue = trials.flatMap((trial) => cases.filter((c) => !done(c, trial)).map((c) => ({ c, trial })));

async function grade(c, s, t, calls) {
	s.frozen = true;
	return c.grade({
		...s,
		...t,
		calls,
		called: (name, pattern) => calls.some((x) => x.name === name && pattern.test(x.args.join(" "))),
		ask: (question) => judge(question, t.final || "(no final reply)"),
	});
}

async function trialOf({ c, trial, retried }) {
	const started = performance.now();
	const result = { id: c.id, split: c.split, trial, fingerprint: c.fingerprint, status: "error", checks: [] };
	let s;
	try {
		s = createSandbox(template, c, c.dir, config, (root) => sandboxes.add(root));
		const t = await runAgent(s, c, config);
		const log = readInside(s.root, join(s.root, "bin/.shims/calls.jsonl")) ?? "";
		const calls = log.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
		Object.assign(result, { timedOut: t.timedOut, final: t.final, calls, events: t.events });
		if (t.error) throw new Error(t.error);
		// On a busy machine commands stall, so a timeout says nothing unless waiting is itself the failure.
		if (t.timedOut && !c.timeoutIsFailure) throw new Error("timed out");
		if (t.outputs.some((text) => text.includes(ANSWERS))) throw new Error("the agent read the stubs");
		result.checks = await grade(c, s, t, calls);
		result.status = result.checks.every((x) => x.pass) ? "pass" : "fail";
	} catch (error) {
		result.error = error.message;
	}
	result.seconds = Math.round((performance.now() - started) / 1000);
	save(result);
	if (opt.keep && s) console.log(`kept ${s.root}`);
	else if (s) rmSync(s.root, { recursive: true, force: true, maxRetries: 3 });
	if (result.error && !retried) {
		console.log(`RETRY ${c.id} #${trial} ${result.error}`);
		queue.push({ c, trial, retried: true });
		return;
	}
	const why = result.error ?? result.checks.filter((x) => !x.pass).map((x) => x.name).join("; ");
	console.log(`${result.status.toUpperCase().padEnd(6)}${c.id} #${trial} ${result.seconds}s ${why}`);
}

await Promise.all(Array.from({ length: Number(opt.jobs) }, async () => {
	for (let job = queue.shift(); job; job = queue.shift()) await trialOf(job);
}));
const results = cases.flatMap((c) => trials.map((trial) => saved(c, trial))).filter(Boolean);
if (!opt.keep) for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });

const rows = cases.map((c) => {
	const mine = results.filter((r) => r.id === c.id && r.status !== "error");
	return { id: c.id, split: c.split, pass: mine.filter((r) => r.status === "pass").length, trials: mine.length, errors: results.filter((r) => r.id === c.id && r.status === "error").length };
});
writeFileSync(join(out, "summary.partial"), JSON.stringify({ ref: opt.ref ?? "working tree", ...config, rows }, null, 2));
renameSync(join(out, "summary.partial"), join(out, "summary.json"));
console.log("");
for (const split of ["dev", "holdout"]) {
	const mine = rows.filter((r) => r.split === split);
	if (!mine.length) continue;
	for (const r of mine) console.log(`${split.padEnd(8)}${r.id.padEnd(26)}${r.pass}/${r.trials}${r.errors ? `  (${r.errors} errored, not scored)` : ""}`);
	const [pass, trials] = [mine.reduce((n, r) => n + r.pass, 0), mine.reduce((n, r) => n + r.trials, 0)];
	console.log(`${split.toUpperCase()} ${pass}/${trials} = ${trials ? Math.round((100 * pass) / trials) : 0}%\n`);
}
process.exitCode = results.some((r) => r.status === "error") ? 1 : 0;
