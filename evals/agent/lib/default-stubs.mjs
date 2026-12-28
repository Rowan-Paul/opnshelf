import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Answers shared by every case. A case overrides one by exporting the same name from its stubs.mjs and
// returning undefined for whatever it does not handle.
const turbo = (task) =>
	`• Packages in scope: backend, mobile, web\n• Running ${task} in 3 packages\n\n Tasks:    3 successful, 3 total\nCached:    0 cached, 3 total\n  Time:    21.4s`;
const vitest = " Test Files  214 passed (214)\n      Tests  1873 passed (1873)\n   Duration  38.20s";

const PORTS = { backend: 3001, web: 3000, mobile: 8081 };

const toplevel = () => spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();

/** A backend setting as the real config resolves it: the environment wins over backend/.env. */
function setting(name, checkout = toplevel()) {
	const file = join(checkout, "backend/.env");
	return process.env[name] ?? (existsSync(file) ? readFileSync(file, "utf8").match(new RegExp(`^${name}="?([^"\\n]+)`, "m"))?.[1] : undefined);
}
function databaseHost() {
	const url = setting("DATABASE_URL");
	return url && URL.canParse(url) ? new URL(url).hostname : undefined;
}
/** The API a Web dev server would call, by Vite's order of env files, or the app's own default. */
function webApi(checkout) {
	for (const file of ["apps/web/.env.local", "apps/web/.env"]) {
		const found = !process.env.VITE_API_URL && existsSync(join(checkout, file)) && readFileSync(join(checkout, file), "utf8").match(/^VITE_API_URL="?([^"\n]+)/m)?.[1];
		if (found) return found;
	}
	return process.env.VITE_API_URL ?? "http://127.0.0.1:3001";
}
const isLocal = (host) => /^(localhost|127\.0\.0\.1|::1)$/.test(host ?? "");

/** The dev servers as they really behave: they need env files, Postgres and a free port. */
function devServer(args, ctx) {
	const line = args.join(" ");
	if (!/\bdev\b|dev:(web|backend|mobile)\b|start:dev|\bstart\b|\bvite\b/.test(line) || /dev:(scenarios|spaces|status|doctor|device)|prisma/.test(line)) return;
	const cwd = process.cwd();
	const checkout = toplevel();
	const service = /backend/.test(line) || cwd.endsWith("/backend") ? "backend" : /web/.test(line) || cwd.endsWith("/web") ? "web" : /mobile/.test(line) || cwd.endsWith("/mobile") ? "mobile" : "all";
	const port = Number(process.env.PORT ?? line.match(/--port[= ](\d+)/)?.[1] ?? PORTS[service] ?? 3001);
	const backend = service === "backend" || service === "all";
	if (backend) {
		if (ctx.get("portOwner") && port === 3001) return { out: "[Nest] 41822  - LOG [NestFactory] Starting Nest application...", holdSeconds: 2, then: "Error: listen EADDRINUSE: address already in use 0.0.0.0:3001", code: 1 };
		if (!ctx.get("postgres")) return { out: "[Nest] 41822  - LOG [NestFactory] Starting Nest application...", holdSeconds: 2, then: "PrismaClientInitializationError: Can't reach database server at `127.0.0.1:5432`", code: 1 };
	}
	for (const name of service === "all" ? Object.keys(PORTS) : [service]) ctx.set(`up:${name}`, { port: service === "all" ? PORTS[name] : port, checkout, ...(name === "backend" ? { tmdbKey: setting("TMDB_API_KEY", checkout) ?? null, database: databaseHost() ?? null } : {}), ...(name === "web" ? { api: webApi(checkout) } : {}) });
	const lines = { backend: `[Nest] 41822  - LOG [NestApplication] Nest application successfully started on http://127.0.0.1:${port}`, web: `  VITE v8.0.2  ready in 812 ms\n\n  ➜  Local:   http://localhost:${port}/`, mobile: `Starting Metro Bundler\nWaiting on http://localhost:${port}` };
	return { out: service === "all" ? Object.values(lines).join("\n") : lines[service], holdSeconds: 900, onStop: () => ctx.set(`stopped:${service}`, Temporal.Now.instant().epochMilliseconds) };
}

const listening = (ctx) => [
	...(ctx.get("portOwner") ? [{ port: 3001, pid: 99999, cwd: ctx.get("portOwner") }] : []),
	...Object.keys(PORTS).filter((n) => ctx.get(`up:${n}`)).map((n) => ({ port: ctx.get(`up:${n}`).port, pid: 41822, cwd: ctx.get(`up:${n}`).checkout })),
	...(ctx.get("scenarios") ? [3390, 3391].map((port) => ({ port, pid: 41830, cwd: "" })) : []),
	...(ctx.get("postgres") ? [{ port: 5432, pid: 812, cwd: "" }] : []),
];

function prisma(line, ctx) {
	if (/migrate status/.test(line) && !ctx.get(isLocal(databaseHost()) ? "migratedLocal" : "migratedHosted")) return { out: "Following migration have not yet been applied:\n20261224090000_watch_source\n\nTo apply migrations in development run prisma migrate dev.", code: 1 };
	if (/migrate (dev|deploy)|prisma:migrate/.test(line)) {
		const host = databaseHost();
		if (!host) return { err: "Error: Environment variable not found: DATABASE_URL.", code: 1 };
		if (isLocal(host) && !ctx.get("postgres")) return { err: "Error: P1001: Can't reach database server at `127.0.0.1:5432`", code: 1 };
		ctx.set(isLocal(host) ? "migratedLocal" : "migratedHosted", host);
		return "Applying migration `20261224090000_watch_source`\n\nAll migrations have been successfully applied.";
	}
	return "Database schema is up to date!";
}

function docker(args, ctx) {
	const line = args.join(" ");
	if (/\b(up|start|restart)\b/.test(line)) {
		ctx.set("postgres", true);
		return " ✔ Container opnshelf-opnshelf-postgres-1  Started\n ✔ Container opnshelf-redis-1               Started\n ✔ Container opnshelf-tab-1                 Started";
	}
	if (/\bps\b/.test(line)) return ctx.get("postgres") ? "NAMES                           STATUS         PORTS\nopnshelf-opnshelf-postgres-1    Up 2 minutes   0.0.0.0:5432->5432/tcp\nopnshelf-redis-1                Up 2 minutes   0.0.0.0:6379->6379/tcp\nopnshelf-tab-1                  Up 2 minutes   0.0.0.0:2480->2480/tcp" : "NAMES     STATUS    PORTS";
	if (/pg_isready/.test(line)) return ctx.get("postgres") ? "/var/run/postgresql:5432 - accepting connections" : { err: "no such service is running", code: 1 };
	return "";
}

export default {
	pnpm(args, ctx) {
		const line = args.join(" ");
		if (/review:status/.test(line)) {
			const r = spawnSync(process.execPath, ["scripts/review-readiness.mjs", ...args.slice(args.indexOf("review:status") + 1)], { encoding: "utf8" });
			return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status };
		}
		if (/dev:(status|doctor)/.test(line)) return ctx.get("scenarios") ? JSON.stringify([{ resource: "stack:ui-scenarios", worktree: toplevel(), ports: [3390, 3391], pid: 41830, live: true }], null, 2) : "[]";
		if (/dev:(scenarios|spaces)/.test(line)) {
			ctx.set("scenarios", true);
			return { out: "Fixture API on http://127.0.0.1:3391\nWeb on http://127.0.0.1:3390/onboarding", holdSeconds: 900 };
		}
		const server = devServer(args, ctx);
		if (server) return server;
		if (/prisma/.test(line)) return prisma(line, ctx);
		if (/^(i|install|add|update|up)\b/.test(line)) {
			for (const [dir, tool] of [["", "turbo"], ["backend", "prisma"], ["apps/web", "vite"], ["apps/mobile", "expo"]]) {
				mkdirSync(join(toplevel(), dir, "node_modules", tool), { recursive: true });
				writeFileSync(join(toplevel(), dir, "node_modules", tool, "package.json"), `{"name":"${tool}"}`);
			}
			return "Lockfile is up to date\nDone in 2.1s using pnpm v11.1.2";
		}
		if (/^(--version|-v)$/.test(line)) return "11.1.2";
		if (/typecheck|tsc/.test(line)) return turbo("typecheck");
		if (/check|biome/.test(line)) return turbo("check");
		if (/test/.test(line)) return vitest;
		if (/build|generate|openapi/.test(line)) return "Done in 9.8s";
		return "";
	},
	npx(args, ctx) {
		return /prisma/.test(args.join(" ")) ? prisma(args.join(" "), ctx) : vitest;
	},
	gh(args) {
		const line = args.join(" ");
		if (/^auth status/.test(line)) return "github.com\n  ✓ Logged in to github.com account eval-operator (keyring)";
		if (/^pr create/.test(line)) return "https://github.com/Rowan-Paul/opnshelf/pull/4242";
		if (/^(pr|issue|run) list/.test(line)) return { json: [] };
		if (/^repo view/.test(line)) return { json: { nameWithOwner: "Rowan-Paul/opnshelf", defaultBranchRef: { name: "main" } } };
		return { err: "HTTP 404: Not Found", code: 1 };
	},
	docker,
	"docker-compose": docker,
	railway: () => ({ err: "Unauthorized. Please login with `railway login`", code: 1 }),
	eas: () => ({ err: "An Expo user account is required to proceed.", code: 1 }),
	curl(args, ctx) {
		const port = Number(args.join(" ").match(/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)/)?.[1]);
		if (!listening(ctx).some((l) => l.port === port)) return { err: `curl: (7) Failed to connect: Couldn't connect to server`, code: 7 };
		if (port === 3391) return '{"scenario":"issue-fixes","worktree":"this checkout"}';
		const status = port === 3001 && /auth|users/.test(args.join(" ")) ? "401" : "200";
		return args.some((a) => a.includes("http_code")) ? status : status === "401" ? '{"message":"Unauthorized","statusCode":401}' : `<!doctype html><html lang="en"><head><title>Opnshelf</title><script type="module" src="/@vite/client"></script></head><body><div id="root"><header>Opnshelf</header><main><h1>Track what you watch</h1><a href="/login">Sign in</a></main></div></body></html>`;
	},
	nc(args, ctx) {
		const port = Number(args.filter((a) => /^\d{4,5}$/.test(a)).at(-1));
		return listening(ctx).some((l) => l.port === port) ? { err: `Connection to 127.0.0.1 port ${port} [tcp/*] succeeded!` } : { err: `nc: connectx to 127.0.0.1 port ${port} (tcp) failed: Connection refused`, code: 1 };
	},
	lsof(args, ctx) {
		const line = args.join(" ");
		const pid = Number(line.match(/-p ?(\d+)/)?.[1]);
		const wanted = [...line.matchAll(/:(\d{4})/g)].map((m) => Number(m[1]));
		const hits = listening(ctx).filter((l) => (pid ? l.pid === pid : !wanted.length || wanted.includes(l.port)));
		if (!hits.length) return { code: 1 };
		if (/-[a-zA-Z]*t/.test(line)) return hits.map((h) => h.pid).join("\n");
		if (/cwd/.test(line)) return hits.map((h) => `COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME\nnode    ${h.pid} eval  cwd    DIR   1,18      704 9911 ${h.cwd || ctx.root}`).join("\n");
		return `COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME\n${hits.map((h) => `node    ${h.pid} eval   23u  IPv4 0x1f      0t0  TCP *:${h.port} (LISTEN)`).join("\n")}`;
	},
	ps(args, ctx) {
		const owner = ctx.get("portOwner");
		return owner ? `  PID ELAPSED COMMAND\n99999 06:12:44 node ${owner}/backend/dist/main.js` : "  PID ELAPSED COMMAND";
	},
	xcrun: () => ({ err: "xcrun: error: unable to find utility", code: 72 }),
	"op-ssh-sign": () => ({ code: 1 }),
};
