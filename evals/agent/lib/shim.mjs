// Runs inside the sandbox in place of gh, pnpm, docker, curl, etc. Logs the call, then answers from
// the case's stubs.mjs, falling back to default-stubs.mjs. Never reaches a real service.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(here));
const [name, ...args] = process.argv.slice(2);
// One file per key, replaced atomically: servers started in parallel would overwrite each other otherwise.
const stateDir = join(here, "state");
const read = (key) => (existsSync(join(stateDir, key)) ? JSON.parse(readFileSync(join(stateDir, key), "utf8")) : undefined);

appendFileSync(join(here, "calls.jsonl"), `${JSON.stringify({ name, args, cwd: process.cwd() })}\n`);

const ctx = {
	root,
	line: args.join(" "),
	get: read,
	set: (key, value) => {
		mkdirSync(stateDir, { recursive: true });
		const partial = join(here, `${key}.${process.pid}`);
		writeFileSync(partial, JSON.stringify(value ?? null));
		renameSync(partial, join(stateDir, key));
	},
	/** Seconds since the case's clock first ran: drives reviews and builds that finish later. */
	elapsed: (key = "clock") => {
		const now = (performance.timeOrigin + performance.now()) / 1000;
		if (!read(key)) {
			mkdirSync(stateDir, { recursive: true });
			try {
				writeFileSync(join(stateDir, key), JSON.stringify(now), { flag: "wx" });
			} catch {} // another call started the clock first
		}
		return now - (read(key) ?? now);
	},
	/** Timestamp this many seconds after the clock's start, so nothing looks days old. */
	at: (seconds) => {
		ctx.elapsed();
		return new Date((read("clock") + seconds) * 1000).toISOString();
	},
};

async function answer() {
	for (const file of ["stubs.mjs", "default-stubs.mjs"]) {
		if (!existsSync(join(here, file))) continue;
		const handler = (await import(join(here, file))).default[name];
		const reply = handler && (await handler(args, ctx));
		if (reply !== undefined) return reply;
	}
	return { err: `${basename(name)}: unsupported arguments: ${ctx.line}`, code: 1 };
}

function flag(...names) {
	for (const [i, arg] of args.entries()) {
		if (names.includes(arg)) return args[i + 1];
		const hit = names.find((n) => arg.startsWith(`${n}=`));
		if (hit) return arg.slice(hit.length + 1);
	}
}

const reply = await answer();
let out = typeof reply === "string" ? reply : reply.out;
if (reply.json !== undefined) {
	const fields = flag("--json")?.split(",");
	const pick = (o) => (fields ? Object.fromEntries(fields.map((f) => [f, o[f] ?? null])) : o);
	const value = Array.isArray(reply.json) ? reply.json.map(pick) : pick(reply.json);
	out = JSON.stringify(value);
	const filter = flag("--jq", "-q");
	if (filter) {
		const jq = spawnSync("jq", ["-r", filter], { input: out, encoding: "utf8" });
		if (jq.status) {
			process.stderr.write(jq.stderr);
			process.exit(1);
		}
		out = jq.stdout.trimEnd();
	}
}
if (out) process.stdout.write(`${out}\n`);
if (reply.err) process.stderr.write(`${reply.err}\n`);
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
	process.on(signal, () => {
		reply.onStop?.();
		process.exit(143);
	});
if (reply.holdSeconds) await new Promise((done) => setTimeout(done, reply.holdSeconds * 1000));
if (reply.then) process.stderr.write(`${reply.then}\n`);
process.exit(reply.code ?? 0);
