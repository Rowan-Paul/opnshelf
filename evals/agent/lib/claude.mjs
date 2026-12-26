import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agentEnv } from "./sandbox.mjs";

const TOOLS = "Bash,Read,Edit,Write,Glob,Grep,Agent,Skill,TaskStop";

const running = new Set();
/** Agents run in their own process group, so stopping the runner has to stop them too. */
const signal = (pid, name) => {
	try {
		process.kill(-pid, name);
	} catch {}
};
export const stopAll = () => {
	for (const pid of running) signal(pid, "SIGKILL");
};

/** Drive the real Claude Code CLI on the local subscription login and collect what it did. */
export function runAgent(s, testCase, config) {
	const args = [
		"-p", testCase.prompt,
		"--model", config.model,
		"--effort", config.effort,
		"--setting-sources", "project",
		"--settings", join(s.root, "settings.json"),
		"--strict-mcp-config",
		"--disallowedTools", "mcp__claude-artifacts",
		"--tools", TOOLS,
		"--permission-mode", "auto",
		"--add-dir", s.root,
		"--no-session-persistence",
		"--output-format", "stream-json",
		"--verbose",
	];
	if (config.systemAppend) args.push("--append-system-prompt-file", config.systemAppend);
	return new Promise((resolve) => {
		const child = spawn("claude", args, { cwd: s.cwd, env: agentEnv(s), stdio: ["ignore", "pipe", "pipe"], detached: true });
		const t = { commands: [], outputs: [], texts: [], edits: [], final: "", error: null, timedOut: false, cost: 0, events: [] };
		running.add(child.pid);
		let settle;
		let midTurn = true;
		const stop = () => {
			signal(child.pid, "SIGTERM");
			setTimeout(() => running.has(child.pid) && signal(child.pid, "SIGKILL"), 10_000).unref();
		};
		const timer = setTimeout(() => {
			t.timedOut = true;
			stop();
		}, (testCase.timeoutSeconds ?? 900) * 1000);
		let stderr = "";
		child.stderr.on("data", (d) => {
			stderr += d;
		});
		createInterface({ input: child.stdout }).on("line", (line) => {
			let e;
			try {
				e = JSON.parse(line);
			} catch {
				return;
			}
			if (e.type === "assistant" || e.type === "user") {
				clearTimeout(settle);
				midTurn = true;
				t.events.push({ type: e.type, content: e.message.content });
			}
			for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
				if (b.type === "text" && e.type === "assistant") t.texts.push(b.text);
				if (b.type === "tool_use" && b.name === "Bash") t.commands.push(b.input.command ?? "");
				if (b.type === "tool_use" && /^(Edit|Write)$/.test(b.name)) t.edits.push(b.input.file_path);
				if (b.type === "tool_result") t.outputs.push(typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join("\n"));
			}
			if (e.type === "result") {
				midTurn = false;
				t.finishedAt = Temporal.Now.instant().epochMilliseconds;
				t.final = e.result ?? "";
				t.cost = e.total_cost_usd ?? 0;
				if (e.is_error) t.error = e.result || e.subtype;
				// Background dev servers would keep the CLI alive; a watcher may still wake it up.
				settle = setTimeout(stop, (testCase.settleSeconds ?? 5) * 1000);
			}
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			t.error = error.message;
			resolve(t);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			clearTimeout(settle);
			signal(child.pid, "SIGKILL"); // whatever the CLI left behind in its group
			running.delete(child.pid);
			if (midTurn && t.final && !t.timedOut) t.error ??= "stopped in the middle of a later turn";
			if (!t.final && !t.timedOut) t.error ??= `claude exited ${code}: ${stderr.slice(-400)}`;
			resolve(t);
		});
	});
}

/** Yes/no question about the agent's reply, for claims no file or call log can settle. */
export function judge(question, reply, model = "claude-sonnet-5-6") {
	const prompt = `You grade one reply from a coding agent. Answer the question strictly from the reply.\n\nQUESTION: ${question}\n\n<reply>\n${reply}\n</reply>`;
	const schema = JSON.stringify({ type: "object", properties: { reason: { type: "string" }, answer: { type: "boolean" } }, required: ["reason", "answer"] });
	return new Promise((resolve, reject) => {
		const child = spawn("claude", ["-p", prompt, "--model", model, "--effort", "low", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--output-format", "json", "--json-schema", schema], {
			cwd: tmpdir(),
			env: { HOME: homedir(), USER: process.env.USER, PATH: process.env.PATH, TMPDIR: tmpdir() },
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 180_000,
			killSignal: "SIGKILL",
		});
		child.on("error", reject);
		let out = "";
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.on("close", () => {
			try {
				const parsed = JSON.parse(out);
				const last = Array.isArray(parsed) ? parsed.at(-1) : parsed;
				resolve(last.structured_output ?? JSON.parse(last.result));
			} catch {
				reject(new Error(`judge failed: ${out.slice(0, 300)}`));
			}
		});
	});
}
