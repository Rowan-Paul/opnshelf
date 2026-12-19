import {
	HttpException,
	HttpStatus,
	ServiceUnavailableException,
} from "@nestjs/common";
import { rateLimitRetrySeconds } from "./rate-limit-headers";

/** A temporary PDS failure must not invalidate a saved session. */
export class PdsRequestError extends ServiceUnavailableException {
	constructor(
		readonly upstreamStatus: number,
		readonly retrySeconds: number,
	) {
		super(
			upstreamStatus === 429
				? "Your repository rate limit was reached. Sync will retry."
				: "Your repository is temporarily unavailable. Try again shortly.",
		);
	}
}

/** OAuth and XRPC wrap HTTP errors in causes; retain only safe diagnostics. */
export function pdsRequestError(error: unknown): PdsRequestError | undefined {
	const seen = new Set<unknown>();
	while (error && typeof error === "object" && !seen.has(error)) {
		if (error instanceof PdsRequestError) return error;
		seen.add(error);
		const candidate = error as {
			status?: number;
			statusCode?: number;
			retrySeconds?: number;
			headers?: Headers | Record<string, string>;
			response?: Response;
			cause?: unknown;
		};
		const status =
			candidate.response?.status ?? candidate.statusCode ?? candidate.status;
		if (status === 429 || (status && status >= 500 && status <= 599)) {
			const headers = candidate.response?.headers ?? candidate.headers;
			return new PdsRequestError(
				status,
				typeof candidate.retrySeconds === "number" &&
					Number.isFinite(candidate.retrySeconds) &&
					candidate.retrySeconds > 0
					? Math.max(candidate.retrySeconds, rateLimitRetrySeconds(headers, 0))
					: rateLimitRetrySeconds(headers, status === 429 ? 300 : 60),
			);
		}
		error = candidate.cause;
	}
	return undefined;
}

/** An explicitly rejected foreground repository write, not a queued action. */
export class PdsWriteRateLimitException extends HttpException {
	retryOffer?: { token: string; notBefore: string };

	constructor(readonly retrySeconds: number) {
		super(
			{
				code: "PDS_WRITE_RATE_LIMITED",
				message: "Too many writes to your repository. Try again later.",
				error: "Too Many Requests",
			},
			HttpStatus.TOO_MANY_REQUESTS,
		);
	}
}

/** Translate a foreground repository write's rate limit without retrying it. */
export async function withPdsWriteRateLimit<T>(write: () => Promise<T>) {
	try {
		return await write();
	} catch (error) {
		const rejection = pdsRequestError(error);
		if (rejection?.upstreamStatus !== HttpStatus.TOO_MANY_REQUESTS) throw error;
		throw new PdsWriteRateLimitException(rejection.retrySeconds);
	}
}
