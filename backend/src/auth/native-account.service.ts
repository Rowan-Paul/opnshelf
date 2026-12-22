import { AtpAgent } from "@atproto/api";
import { Injectable } from "@nestjs/common";
import { BackendEnv } from "../config/env.schema";
import { PrismaService } from "../prisma/prisma.service";
import { dbNow } from "../common/time";

/** An identity provider the PDS can verify an id_token from. */
export type SsoProvider = "google" | "apple";

/**
 * Accounts Opnshelf creates on its own Tranquil PDS: password signup with an
 * invite code, the emailed verification step that unlocks record writes, and
 * the delegated provider registrations the PDS verifies for us. Sign-in through
 * an external PDS never touches this service.
 */
@Injectable()
export class NativeAccountService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly configService: BackendEnv,
	) {}

	/**
	 * Create an account directly on our Tranquil PDS.
	 *
	 * Requires a valid (single-use) invite code because the PDS runs with
	 * `invite_code_required = true`. Returns the credential tokens for the new
	 * account so the caller can persist a session.
	 */
	async registerAccount(params: {
		handle: string;
		email: string;
		password: string;
		inviteCode: string;
	}): Promise<{
		did: string;
		handle: string;
		accessJwt: string;
		refreshJwt: string;
		pdsUrl: string;
	}> {
		const pdsUrl = this.configService.PDS_URL;
		if (!pdsUrl) {
			throw new Error("PDS_URL not configured");
		}

		const agent = new AtpAgent({ service: pdsUrl });
		await agent.createAccount({
			handle: params.handle,
			email: params.email,
			password: params.password,
			inviteCode: params.inviteCode,
		});

		const session = agent.session;
		if (!session) {
			throw new Error("createAccount returned no session");
		}

		return {
			did: session.did,
			handle: session.handle,
			accessJwt: session.accessJwt,
			refreshJwt: session.refreshJwt,
			pdsUrl,
		};
	}

	/** Verify Tranquil's signup code for the account authenticated by the guard. */
	async confirmEmailWithCode(session: unknown, code: string): Promise<boolean> {
		const did = (session as { did?: unknown } | undefined)?.did;
		if (typeof did !== "string" || !did.startsWith("did:")) {
			throw new Error("Session not found");
		}
		const pdsUrl = this.configService.PDS_URL;
		if (!pdsUrl) throw new Error("PDS_URL not configured");
		// getSession deliberately omits email without an email-read grant.
		// confirmSignup validates the emailed code against this DID directly;
		// no additional OAuth access to the account's email is needed.
		const response = await fetch(
			`${pdsUrl}/xrpc/com.atproto.server.confirmSignup`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ did, verificationCode: code.trim() }),
				signal: AbortSignal.timeout(15_000),
			},
		);
		if (!response.ok) {
			const failure: unknown = await response.json().catch(() => null);
			const error =
				failure &&
				typeof failure === "object" &&
				"error" in failure &&
				typeof failure.error === "string"
					? failure.error
					: "SignupVerificationFailed";
			throw Object.assign(new Error("Signup verification failed"), { error });
		}
		const result: {
			did?: string;
			emailVerified?: boolean;
			accessJwt?: string;
		} = await response.json();
		// confirmSignup issues a credential session that this OAuth flow never uses.
		// Revoke it before accepting verification, including malformed account replies.
		if (typeof result.accessJwt !== "string" || !result.accessJwt) {
			throw new Error("PDS did not return a signup session to revoke");
		}
		const revoked = await fetch(
			`${pdsUrl}/xrpc/com.atproto.server.deleteSession`,
			{
				method: "POST",
				headers: { Authorization: `Bearer ${result.accessJwt}` },
				signal: AbortSignal.timeout(15_000),
			},
		);
		if (!revoked.ok) throw new Error("Could not revoke the signup session");
		if (result.did !== did || result.emailVerified !== true) {
			throw new Error("PDS did not verify this account's email");
		}
		return true;
	}

	/**
	 * Ask the PDS to (re)send the signup verification email for this account.
	 *
	 * Tranquil exposes this as `com.atproto.server.resendVerification` and does
	 * NOT implement the standard `com.atproto.server.requestEmailConfirmation`.
	 * The endpoint is unauthenticated and keyed by DID — it re-enqueues the same
	 * signup code `createAccount` originally sent — so no session/agent is needed.
	 */
	async resendEmailConfirmation(did: string): Promise<void> {
		const pdsUrl = this.configService.PDS_URL;
		if (!pdsUrl) {
			throw new Error("PDS_URL not configured");
		}
		const res = await fetch(
			`${pdsUrl}/xrpc/com.atproto.server.resendVerification`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ did }),
				signal: AbortSignal.timeout(30_000),
			},
		);
		if (!res.ok) {
			const body = await res.text().catch(() => "");
			throw new Error(`resendVerification failed (${res.status}): ${body}`);
		}
	}

	/**
	 * Mirror the PDS verification status into our DB so `/auth/me` stays a pure
	 * DB read. Idempotent.
	 */
	async markEmailVerified(did: string): Promise<void> {
		await this.prisma.user.update({
			where: { did },
			data: { emailVerifiedAt: dbNow() },
		});
	}

	/**
	 * Trade a provider `id_token` for a pending PDS registration.
	 *
	 * `POST /oauth/sso/register-token` is our own addition to the Tranquil fork.
	 * The PDS verifies the token against the provider's JWKS itself (signature,
	 * audience, issuer, expiry), so opnshelf can never assert an identity it
	 * hasn't proven. The returned token is what `completeSsoRegistration` spends.
	 *
	 * The same call serves the browser and native flows: by this point both hold
	 * nothing but a signed identity token, and the PDS accepts either audience
	 * (ADR 0027).
	 */
	async startSsoRegistration(
		idToken: string,
		requestUri: string,
		provider: SsoProvider = "google",
	): Promise<{
		token: string | null;
		email: string | null;
		emailVerified: boolean;
		providerUsername: string | null;
		redirectUrl: string | null;
	}> {
		const data = (await this.pdsSsoPost("register-token", {
			provider,
			id_token: idToken,
			request_uri: requestUri,
		})) as {
			token?: string | null;
			email?: string | null;
			emailVerified?: boolean;
			providerUsername?: string | null;
			redirectUrl?: string | null;
		};
		const pdsUrl = this.configService.PDS_URL;
		return {
			token: data.token ?? null,
			email: data.email ?? null,
			emailVerified: data.emailVerified === true,
			providerUsername: data.providerUsername ?? null,
			redirectUrl:
				data.redirectUrl && pdsUrl
					? new URL(data.redirectUrl, pdsUrl).toString()
					: null,
		};
	}

	/**
	 * Spend a pending SSO registration: this is what actually creates the account.
	 *
	 * We deliberately send no `email`. The PDS then falls back to the email the
	 * provider reported, which is the only value its auto-verify check accepts
	 * (it compares character for character). Sending our own copy would risk a
	 * mismatch that drops the user onto an emailed code Tranquil cannot send.
	 *
	 * A registration bound to Core OAuth returns its consent redirect. Legacy
	 * standalone registrations may additionally return session JWTs.
	 */
	async completeSsoRegistration(params: {
		token: string;
		handle: string;
		inviteCode: string;
	}): Promise<{
		did: string;
		handle: string;
		redirectUrl: string;
		accessJwt: string | null;
		refreshJwt: string | null;
	}> {
		const data = (await this.pdsSsoPost("complete-registration", {
			token: params.token,
			handle: params.handle,
			invite_code: params.inviteCode,
		})) as {
			did: string;
			handle: string;
			redirectUrl: string;
			accessJwt?: string;
			refreshJwt?: string;
		};
		const pdsUrl = this.configService.PDS_URL;
		if (!pdsUrl) {
			throw new Error("PDS_URL not configured");
		}
		return {
			did: data.did,
			handle: data.handle,
			redirectUrl: new URL(data.redirectUrl, pdsUrl).toString(),
			accessJwt: data.accessJwt ?? null,
			refreshJwt: data.refreshJwt ?? null,
		};
	}

	/**
	 * POST to one of the PDS's `/oauth/sso/*` endpoints. These are plain JSON
	 * routes, not XRPC, and need no auth — the invite code is the only gate.
	 *
	 * Errors are rethrown in the `{ error, message }` shape the rest of the
	 * signup path already maps to HTTP responses.
	 */
	private async pdsSsoPost(
		path: string,
		body: Record<string, unknown>,
	): Promise<unknown> {
		const pdsUrl = this.configService.PDS_URL;
		if (!pdsUrl) {
			throw new Error("PDS_URL not configured");
		}
		const res = await fetch(`${pdsUrl}/oauth/sso/${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(30_000),
		});
		const data = await res.json().catch(() => null);
		if (!res.ok) {
			const parsed = (data ?? {}) as { error?: string; message?: string };
			throw {
				status: res.status,
				error: parsed.error ?? "PdsSsoRequestFailed",
				message: parsed.message ?? `sso/${path} failed (${res.status})`,
			};
		}
		return data;
	}
}
