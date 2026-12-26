import type { Request } from "express";

export interface AuthUser {
	did: string;
	session: unknown;
	/**
	 * Set on a local read while the PDS still has to accept the session (ADR 0066).
	 * The handler may only read.
	 */
	unconfirmed?: boolean;
}

export interface AuthenticatedRequest extends Request {
	user: AuthUser;
}
