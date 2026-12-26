// The record checks of privacy-reference.mjs against the published Tranquil PDS
// image, which production runs. Disposable containers and synthetic accounts only.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	createHash,
	generateKeyPairSync,
	randomBytes,
	randomUUID,
	sign,
} from "node:crypto";
import { join } from "node:path";
import { root } from "./dev-session.mjs";

// Pass another image to check it before production switches to it.
const image =
	process.argv[2] ??
	"rowanpaul/tranquil-pds@sha256:0a9466b7f5cf69c02f9369874700df6b6d0633fe4e2b99e74045562fc5ee6dc8";
const base = "http://127.0.0.1:3223";
// The PDS only accepts proofs for its public HTTPS name, which nothing resolves.
const origin = "https://pds.test";
const id = `opnshelf-tranquil-${randomUUID()}`;
const [plc, database, pds] = ["plc", "db", "pds"].map((n) => `${id}-${n}`);
const docker = (...args) =>
	execFileSync("docker", args, {
		stdio: ["ignore", "ignore", "inherit"],
		timeout: 300_000,
	});
const cleanup = () => {
	for (const args of [
		["rm", "-f", "-v", pds, database, plc],
		["network", "rm", id],
	])
		spawnSync("docker", args, { stdio: "ignore", timeout: 30_000 });
};
for (const [signal, code] of [
	["SIGINT", 130],
	["SIGTERM", 143],
])
	process.on(signal, () => {
		cleanup();
		process.exit(code);
	});

const { privateKey, publicKey } = generateKeyPairSync("ec", {
	namedCurve: "prime256v1",
});
const jwk = publicKey.export({ format: "jwk" });
let nonce;
function proof(path) {
	const encode = (value) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	const input = `${encode({ typ: "dpop+jwt", alg: "ES256", jwk })}.${encode({
		jti: randomUUID(),
		htm: "POST",
		htu: origin + path,
		iat: Math.floor(Date.now() / 1000),
		...(nonce ? { nonce } : {}),
	})}`;
	return `${input}.${sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
async function post(path, body) {
	const form = body instanceof URLSearchParams;
	for (let attempt = 0; ; attempt++) {
		const response = await fetch(base + path, {
			method: "POST",
			headers: {
				accept: "application/json",
				...(form
					? { DPoP: proof(path) }
					: { "content-type": "application/json" }),
			},
			body: form ? body : JSON.stringify(body),
			signal: AbortSignal.timeout(30_000),
		});
		nonce = response.headers.get("dpop-nonce") ?? nonce;
		const value = await response.json();
		if (value.error === "use_dpop_nonce" && attempt < 2) continue;
		assert(
			response.ok,
			`${path}: HTTP ${response.status} ${value.error ?? ""} ${value.error_description ?? value.message ?? ""}`,
		);
		return value;
	}
}
const smoke = (args, options) =>
	execFileSync(
		"pnpm",
		[
			"--filter",
			"backend",
			"exec",
			"ts-node",
			"--transpile-only",
			"scripts/privacy-reference-smoke.ts",
			...args,
		],
		{
			cwd: root,
			...options,
			env: {
				...process.env,
				NODE_ENV: "test",
				DATABASE_URL: "postgresql://localhost:5432/opnshelf_codegen",
				...options.env,
			},
		},
	);

async function authorize(scope) {
	const password = `${randomBytes(18).toString("base64url")}aA1`;
	const account = await post("/xrpc/com.atproto.server.createAccount", {
		handle: `p${randomBytes(5).toString("hex")}.pds.test`,
		email: `${randomUUID()}@example.com`,
		password,
	});
	const redirect_uri = "http://127.0.0.1:3215/callback";
	const client_id = `http://localhost?${new URLSearchParams({ redirect_uri, scope })}`;
	const verifier = randomBytes(32).toString("base64url");
	const { request_uri } = await post(
		"/oauth/par",
		new URLSearchParams({
			client_id,
			redirect_uri,
			scope,
			response_type: "code",
			state: randomUUID(),
			code_challenge_method: "S256",
			code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		}),
	);
	let next = await post("/oauth/authorize", {
		request_uri,
		username: account.handle,
		password,
		remember_device: false,
	});
	if (next.redirect_uri.includes("/oauth/consent"))
		next = await post("/oauth/authorize/consent", {
			request_uri,
			approved_scopes: scope.split(" "),
		});
	const code = new URL(next.redirect_uri, base).searchParams.get("code");
	assert(code, "Tranquil must return an authorization code");
	const token = await post(
		"/oauth/token",
		new URLSearchParams({
			client_id,
			redirect_uri,
			code,
			code_verifier: verifier,
			grant_type: "authorization_code",
		}),
	);
	assert.equal(token.sub, account.did);
	return token;
}

try {
	docker("network", "create", id);
	docker(
		...["run", "-d", "--name", database, "--network", id],
		...["-e", "POSTGRES_USER=tranquil", "-e", "POSTGRES_DB=tranquil"],
		...["-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:18-alpine"],
	);
	// The PDS shares this namespace, so it finds the synthetic PLC on localhost.
	docker(
		...["run", "-d", "--name", plc, "--network", id],
		...["-p", "127.0.0.1:3223:3000", "--mount"],
		`type=bind,src=${join(root, "scripts/reference-plc.mjs")},dst=/plc.mjs,readonly`,
		...["node:26-alpine", "node", "/plc.mjs"],
	);
	let ready = false;
	for (let i = 0; i < 60 && !ready; i++) {
		// -h: the image first runs a temporary server that only has a socket.
		ready =
			spawnSync(
				"docker",
				[
					...["exec", database, "pg_isready", "-h", "127.0.0.1"],
					...["-U", "tranquil"],
				],
				{ timeout: 5_000 },
			).status === 0;
		if (!ready) await new Promise((resolve) => setTimeout(resolve, 500));
	}
	assert(ready, "Disposable PostgreSQL did not become ready");
	const settings = {
		DATABASE_URL: `postgres://tranquil@${database}:5432/tranquil`,
		PDS_HOSTNAME: new URL(origin).host,
		MASTER_KEY: randomBytes(24).toString("hex"),
		JWT_SECRET: randomBytes(24).toString("hex"),
		DPOP_SECRET: randomBytes(24).toString("hex"),
		REPO_BACKEND: "postgres",
		BLOB_STORAGE_BACKEND: "filesystem",
		BLOB_STORAGE_PATH: "/tmp/blobs",
		PLC_DIRECTORY_URL: "http://localhost:3214",
		// Lets the PDS reach the synthetic PLC on a loopback address.
		ALLOW_PRIVATE_FETCH: "true",
		INVITE_CODE_REQUIRED: "false",
		DISABLE_ACCOUNT_VERIFICATION_GATE: "true",
		CRAWLERS: "",
	};
	docker(
		...["run", "-d", "--platform", "linux/amd64", "--name", pds],
		...["--network", `container:${plc}`],
		...Object.entries(settings).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
		image,
	);
	ready = false;
	for (let i = 0; i < 90 && !ready; i++) {
		ready = await fetch(`${base}/xrpc/_health`, {
			signal: AbortSignal.timeout(1000),
		}).then(
			(response) => response.ok,
			() => false,
		);
		if (!ready) await new Promise((resolve) => setTimeout(resolve, 500));
	}
	assert(ready, "Disposable Tranquil PDS did not become ready");

	const scope = smoke(["--scope", "--expand-core"], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	}).trim();
	const token = await authorize(scope);
	console.log("PASS Tranquil OAuth PAR, consent, PKCE and DPoP");
	// The signing key and synthetic token go over stdin, never argv or logs.
	smoke([], {
		input: JSON.stringify({
			...token,
			privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
		}),
		stdio: ["pipe", "inherit", "inherit"],
		env: {
			PRIVACY_REFERENCE_PDS_URL: base,
			PRIVACY_REFERENCE_PUBLIC_ORIGIN: origin,
			PRIVACY_REFERENCE_SESSION_STDIN: "1",
		},
	});
} finally {
	cleanup();
}
