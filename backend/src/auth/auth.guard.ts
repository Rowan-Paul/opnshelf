import {
	type CanActivate,
	type ExecutionContext,
	Injectable,
	UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthService } from "./auth.service";
import { LOCAL_READ } from "./local-read";
import { extractSessionId } from "./session-id";
import type { AuthenticatedRequest, AuthUser } from "./types";
import { nowMs } from "../common/time";

/** Read a single request header value, ignoring the repeated-header array form. */
function header(
	request: AuthenticatedRequest,
	name: string,
): string | undefined {
	const value = request.headers?.[name];
	return Array.isArray(value) ? value[0] : value;
}

@Injectable()
export class AuthGuard implements CanActivate {
	constructor(
		private readonly authService: AuthService,
		private readonly reflector: Reflector,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

		// Prefer native Bearer auth, then fall back to the web session cookie.
		const sessionId = extractSessionId(request);

		if (!sessionId) {
			throw new UnauthorizedException("Not authenticated");
		}

		const sessionRecord = await this.authService.getSessionById(sessionId);
		if (!sessionRecord) {
			throw new UnauthorizedException("Session not found or expired");
		}

		// Server-side expiry: reject a session whose absolute lifetime has
		// elapsed, regardless of whether the cookie/Bearer token itself is
		// still being presented. This is what stops a captured token from
		// living forever. Applies to both web (cookie) and mobile (Bearer).
		if (sessionRecord.expiresAt.getTime() <= nowMs()) {
			throw new UnauthorizedException("Session not found or expired");
		}

		// A route that only reads our own database needs no PDS session, so it
		// doesn't wait for a token refresh (ADR 0066). The method check keeps a
		// misplaced @LocalRead() from ever admitting a write.
		const localRead =
			(request.method === "GET" || request.method === "HEAD") &&
			this.reflector.get<boolean>(LOCAL_READ, context.getHandler()) === true;
		const admitted = localRead
			? this.authService.admitLocalRead(sessionRecord)
			: undefined;
		if (admitted === "refreshing") {
			// The PDS hasn't confirmed this session yet, so don't extend it or let
			// it take over a device. The refresh itself slides the lifetime.
			request.user = {
				did: sessionRecord.userDid,
				session: undefined,
				unconfirmed: true,
			};
			return true;
		}

		// Restore THIS device's session (OAuth or credential), refreshing
		// tokens if needed. Per-device (by row id) so concurrent devices for
		// the same DID don't clobber each other — see AuthService.restoreBySession.
		const session =
			admitted === "current"
				? { did: sessionRecord.userDid }
				: await this.authService.restoreBySession(sessionRecord);
		if (!session || !session.did) {
			throw new UnauthorizedException("Session not found or expired");
		}

		// Sliding refresh: extend the lifetime on activity (rate-limited
		// inside touchSession so it isn't a DB write on every request).
		await this.authService.touchSession(
			sessionRecord.id,
			sessionRecord.lastUsedAt,
		);

		// Claim the device this session belongs to (ADR-0015). Only written when
		// the headers differ from what's stored, so it's one write per session
		// lifetime — it can't ride on touchSession, which is throttled to a day
		// and would leave a fresh session nameless until tomorrow.
		const device = this.authService.parseDeviceHeaders({
			id: header(request, "x-opnshelf-device"),
			name: header(request, "x-opnshelf-device-name"),
			platform: header(request, "x-opnshelf-device-platform"),
		});
		if (
			device &&
			(sessionRecord.deviceId !== device.deviceId ||
				sessionRecord.deviceName !== device.name ||
				sessionRecord.devicePlatform !== device.platform)
		) {
			await this.authService.stampDevice({
				sessionId: sessionRecord.id,
				userDid: sessionRecord.userDid,
				...device,
			});
		}

		// Attach user info to request
		const authUser: AuthUser = {
			did: session.did,
			// Always absent on a local read, not only during a refresh, so a handler
			// that does need it fails in every test instead of once in a while.
			session: localRead ? undefined : session,
		};
		request.user = authUser;

		return true;
	}
}
