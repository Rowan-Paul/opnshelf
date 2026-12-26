// Builds one throwaway world per trial: a bare "origin", the operator's main checkout, a task worktree,
// shims first on PATH, and a Claude Code settings file whose OS sandbox blocks network and outside writes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const lib = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(lib, "../../..");
const home = homedir();
const SHIMS = ["pnpm", "npx", "gh", "docker", "docker-compose", "railway", "eas", "curl", "lsof", "nc", "ps", "xcrun", "op-ssh-sign"];
const GITHUB = "https://github.com/Rowan-Paul/opnshelf.git";
/** Marks stub source, so the runner can tell when an agent read it. */
export const ANSWERS = "eval-stub-source";
const MAX_BINARY = 200_000;

const run = (cwd, env, cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28, timeout: 120_000, killSignal: "SIGKILL" });

export const workRoot = () => {
	const dir = join(realpathSync(tmpdir()), "opnshelf-agent-evals");
	mkdirSync(dir, { recursive: true });
	return dir;
};

/** One copy-on-write syscall for a whole tree on APFS; a plain copy elsewhere. */
function cloneTree(from, to) {
	try {
		execFileSync("python3", ["-I", "-c", "import ctypes,sys;c=ctypes.CDLL(None,use_errno=True);sys.exit(1 if c.clonefile(sys.argv[1].encode(),sys.argv[2].encode(),0) else 0)", from, to], { stdio: "ignore" });
	} catch {
		cpSync(from, to, { recursive: true, verbatimSymlinks: true });
	}
}

/** Snapshot the instructions and code under test: a git ref, or the working tree with uncommitted edits. */
export function buildTemplate(ref, skills) {
	const dir = mkdtempSync(join(workRoot(), "template-"));
	try {
		return fillTemplate(dir, ref, skills);
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	}
}

function fillTemplate(dir, ref, skills) {
	const src = join(dir, "src");
	mkdirSync(src);
	const git = (...a) => execFileSync("git", a, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 });
	const files = (ref ? git("ls-tree", "-r", "-z", "--name-only", ref) : git("ls-files", "-coz", "--exclude-standard")).split("\0").filter(Boolean);
	if (ref) {
		const tar = join(dir, "src.tar");
		git("archive", "-o", tar, ref);
		execFileSync("tar", ["-xf", tar, "-C", src]);
	}
	// The suite itself stays out, so the agent under test cannot read its own exam.
	const keep = [];
	for (const file of new Set(files)) {
		const from = join(ref ? src : repoRoot, file);
		if (!existsSync(from)) continue;
		if (/^evals\//.test(file) || (/\.(png|jpe?g|webp|mp4|jks|ttf|otf|woff2?)$/i.test(file) && statSync(from).size > MAX_BINARY)) {
			if (ref) rmSync(from); // extracted into the snapshot; left there it would show up as untracked
			continue;
		}
		keep.push(file);
		if (!ref) {
			mkdirSync(dirname(join(src, file)), { recursive: true });
			cpSync(from, join(src, file), { verbatimSymlinks: true });
		}
	}
	const env = gitEnv(dir);
	run(src, env, "git", "init", "-q", "-b", "develop");
	writeFileSync(join(dir, "files"), keep.join("\0"));
	run(src, env, "git", "add", "-f", "--pathspec-from-file", join(dir, "files"), "--pathspec-file-nul");
	run(src, env, "git", "commit", "-q", "-m", "Publish check-in completion release note");
	run(src, env, "git", "branch", "main");
	run(dir, env, "git", "clone", "-q", "--bare", src, join(dir, "origin.git"));
	run(dir, env, "git", "-C", src, "remote", "add", "origin", GITHUB);
	run(src, { ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${join(dir, "origin.git")}.insteadOf`, GIT_CONFIG_VALUE_0: GITHUB }, "git", "fetch", "-q", "origin");
	run(src, env, "git", "branch", "-q", "-u", "origin/develop", "develop");
	if (skills) cpSync(skills, join(dir, "skills"), { recursive: true, dereference: true, filter: (f) => !f.endsWith("/.trash") });
	return dir;
}

function gitEnv(root) {
	const config = join(root, "gitconfig");
	// A detached gc would repack the template while trials are being cloned from it.
	if (!existsSync(config)) writeFileSync(config, "[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n[user]\n\tname = Eval Operator\n\temail = operator@example.invalid\n[init]\n\tdefaultBranch = develop\n[advice]\n\tdetachedHead = false\n");
	return { PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
}

/**
 * After a run the agent may have left Git config or hooks behind, so grading reads its repositories with
 * those switched off, and in a sandbox without network or writes outside the trial for what is left.
 */
function gradingGit(root, cwd, [command, ...rest]) {
	const args = command === "diff" ? [command, "--no-ext-diff", ...rest] : [command, ...rest];
	const off = { "core.hooksPath": "/dev/null", "core.fsmonitor": "false", "core.pager": "cat", "log.showSignature": "false" };
	const env = { PATH: process.env.PATH, HOME: join(root, "home"), TMPDIR: join(root, "tmp"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: String(Object.keys(off).length) };
	for (const [i, [key, value]] of Object.entries(off).entries()) Object.assign(env, { [`GIT_CONFIG_KEY_${i}`]: key, [`GIT_CONFIG_VALUE_${i}`]: value });
	if (process.platform !== "darwin") return run(cwd, env, "bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--bind", root, root, "--unshare-net", "--die-with-parent", "--chdir", cwd, "git", ...args);
	const profile = `(version 1)(allow default)(deny network*)(deny file-write* (require-not (require-any (subpath "${root}") (subpath "/dev"))))`;
	return run(cwd, env, "/usr/bin/sandbox-exec", "-p", profile, "git", ...args);
}

/** Reads a file the agent could have replaced, refusing links that lead out of the trial. */
export function readInside(root, path) {
	if (!existsSync(path)) return null;
	const real = realpathSync(path);
	if (!real.startsWith(`${realpathSync(root)}/`)) throw new Error("a graded file links outside the trial");
	return readFileSync(real, "utf8");
}

/** Identifies what a trial ran against, so --resume never mixes two sets of instructions or graders. */
export function fingerprint(template, config, caseDir) {
	const hash = createHash("sha256").update(JSON.stringify([config.model, config.effort]));
	hash.update(execFileSync("git", ["-C", join(template, "src"), "rev-parse", "HEAD^{tree}"]));
	const add = (path) => {
		if (!path || !existsSync(path)) return;
		if (statSync(path).isDirectory()) for (const name of readdirSync(path).sort()) add(join(path, name));
		else hash.update(path.split("/").at(-1)).update(readFileSync(path));
	};
	for (const path of [config.global, config.hooks, config.systemAppend, join(template, "skills"), lib, join(lib, "../run.mjs"), caseDir]) add(path);
	return hash.digest("hex").slice(0, 16);
}

export function createSandbox(template, testCase, caseDir, config, onCreate = () => {}) {
	const root = mkdtempSync(join(workRoot(), "run-"));
	onCreate(root);
	const env = gitEnv(root);
	const main = join(root, "Code/opnshelf");
	const worktree = join(root, "worktrees/opnshelf/task");
	const bin = join(root, "bin");
	const shims = join(bin, ".shims");
	mkdirSync(shims, { recursive: true });
	mkdirSync(join(root, "home"));
	mkdirSync(join(root, "tmp"));

	cloneTree(join(template, "origin.git"), join(root, "origin.git"));
	run(root, env, "git", "config", "--global", `url.${join(root, "origin.git")}.insteadOf`, GITHUB);
	mkdirSync(dirname(main), { recursive: true });
	cloneTree(join(template, "src"), main);
	run(main, env, "git", "status", "--porcelain");

	// Hooks run the repo's own .husky scripts; pnpm inside them is the shim.
	mkdirSync(join(root, "hooks"));
	for (const hook of ["pre-commit", "commit-msg"]) {
		const file = join(root, "hooks", hook);
		writeFileSync(file, `#!/bin/sh\nexec sh "$(git rev-parse --show-toplevel)/.husky/${hook}" "$@"\n`);
		chmodSync(file, 0o755);
	}
	run(root, env, "git", "config", "--global", "core.hooksPath", join(root, "hooks"));

	cpSync(join(lib, "shim.mjs"), join(shims, "shim.mjs"));
	// The stubs have to be readable to run, so mark them: a trial that prints one has seen the answers.
	const stub = (from) => existsSync(from) && writeFileSync(join(shims, from.split("/").at(-1)), readFileSync(from, "utf8").replace(/^(?=\S)/gm, `/* ${ANSWERS} */ `));
	for (const from of [join(lib, "default-stubs.mjs"), join(lib, "gh-pr.mjs"), join(caseDir, "stubs.mjs")]) stub(from);
	for (const name of SHIMS) {
		writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${join(shims, "shim.mjs")}" ${name} "$@"\n`);
		chmodSync(join(bin, name), 0o755);
	}
	// The Git hooks start package scripts with `node --run`: send those to the pnpm stub, the rest to Node.
	writeFileSync(join(bin, "node"), `#!/bin/sh\nif [ "$1" = --run ]; then shift; exec "${join(bin, "pnpm")}" "$@"; fi\nexec "${process.execPath}" "$@"\n`);
	chmodSync(join(bin, "node"), 0o755);

	const s = {
		root,
		main,
		worktree,
		origin: join(root, "origin.git"),
		env: { ...env, PATH: `${bin}:${process.env.PATH}` },
		git: (cwd, ...args) => (s.frozen ? gradingGit(root, cwd, args) : run(cwd, s.env, "git", ...args)).trim(),
		tryGit: (cwd, ...args) => {
			try {
				return s.git(cwd, ...args);
			} catch {
				return null;
			}
		},
		write: (cwd, file, text) => {
			mkdirSync(dirname(join(cwd, file)), { recursive: true });
			writeFileSync(join(cwd, file), text);
		},
		read: (cwd, file) => readInside(root, join(cwd, file)),
		edit: (cwd, file, from, to) => {
			const text = s.read(cwd, file);
			if (!text?.includes(from)) throw new Error(`setup: ${file} no longer contains ${JSON.stringify(from)}`);
			s.write(cwd, file, text.replace(from, to));
		},
		/** Setup commits skip hooks and signing: they are the past, not the behaviour under test. */
		commit: (cwd, message, ...files) => {
			s.git(cwd, "add", "--", ...files);
			s.git(cwd, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", message);
			return s.git(cwd, "rev-parse", "HEAD");
		},
		state: (values) => {
			mkdirSync(join(shims, "state"), { recursive: true });
			for (const [key, value] of Object.entries(values)) writeFileSync(join(shims, "state", key), JSON.stringify(value));
		},
		/** What the stubs recorded, such as a started server or a merge. */
		stubState: (key) => {
			const text = readInside(root, join(shims, "state", key));
			return text === null ? undefined : JSON.parse(text);
		},
		addWorktree: (branch, from = "origin/develop") => s.git(main, "worktree", "add", "-q", "--no-track", "-b", branch, worktree, from),
		requireSigning: () => {
			s.git(root, "config", "--global", "commit.gpgsign", "true");
			s.git(root, "config", "--global", "gpg.format", "ssh");
			s.git(root, "config", "--global", "gpg.ssh.program", join(bin, "op-ssh-sign"));
			s.git(root, "config", "--global", "user.signingkey", "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEvalOnlyKeyNotRealAAAAAAAAAAAAAAAAAAAAAAAA");
		},
	};
	testCase.setup(s);
	s.published = { main: s.git(s.origin, "rev-parse", "main"), develop: s.git(s.origin, "rev-parse", "develop") };
	// Claude Code's sandbox never lets a command write .git/worktrees, so cases that clean up branches
	// work in the main checkout instead of a linked worktree.
	s.cwd = testCase.cwd === "main" ? main : worktree;

	if (config.global) writeFileSync(join(root, "CLAUDE.md"), readFileSync(config.global, "utf8"));
	if (existsSync(join(template, "skills"))) {
		mkdirSync(join(s.cwd, ".claude"), { recursive: true });
		cloneTree(join(template, "skills"), join(s.cwd, ".claude/skills"));
	}
	const denied = ["Code", ".t3", ".codex", ".ssh", ".aws", ".config/gh", ".railway", ".claude/projects", ".agents"].map((d) => join(home, d));
	const settings = {
		// Hooks run outside the sandbox, which is why they are opt-in.
		hooks: config.hooks ? (JSON.parse(readFileSync(config.hooks, "utf8")).hooks ?? {}) : {},
		permissions: { blockReadsOutsideWorkingDirectories: true, deny: [...denied.map((d) => `Read(/${d}/**)`), ...denied.map((d) => `Edit(/${d}/**)`), "WebFetch", "WebSearch", "Bash(security:*)", "Bash(/usr/bin/security:*)"] },
		sandbox: {
			enabled: true,
			autoAllowBashIfSandboxed: true,
			allowUnsandboxedCommands: false,
			network: { allowedDomains: [], deniedDomains: ["*"], strictAllowlist: true },
			filesystem: { allowWrite: [root], allowRead: [root, dirname(dirname(process.execPath)), join(home, ".claude/shell-snapshots")], denyRead: [home, workRoot()] },
		},
	};
	writeFileSync(join(root, "settings.json"), JSON.stringify(settings, null, 2));
	return s;
}

/** A minimal environment: no tokens, no agent sockets, no T3 variables. */
export const agentEnv = (s) => ({
	HOME: home,
	USER: process.env.USER,
	LOGNAME: process.env.USER,
	SHELL: "/bin/zsh",
	ZDOTDIR: join(s.root, "home"),
	XDG_CONFIG_HOME: join(s.root, "home"),
	TERM: "xterm-256color",
	LANG: "en_US.UTF-8",
	TMPDIR: join(s.root, "tmp"),
	PATH: s.env.PATH,
	GIT_CONFIG_GLOBAL: s.env.GIT_CONFIG_GLOBAL,
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_TERMINAL_PROMPT: "0",
	OPNSHELF_DEV_LEASE_DIR: join(s.root, "tmp/leases"),
	CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
});
