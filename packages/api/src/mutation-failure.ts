import { getHttpStatus, isUnauthorizedError } from "./http-errors";

export interface MutationFailureReport {
	/** Synthetic error whose message groups by mutation key and status. */
	error: Error;
	properties: {
		/**
		 * Every report is built on the same line, so PostHog's default
		 * stack-based grouping would merge all mutation failures into one
		 * issue. Group by the message (mutation key and status) instead.
		 */
		$exception_fingerprint: string;
		mutation_key: string;
		http_status: number | null;
		error_name: string;
		failure_reason: "http" | "aborted" | "timeout" | "network" | "unknown";
		/** Observed client boundaries; null for errors outside the API client. */
		request_created: boolean | null;
		response_received: boolean | null;
		request_id: string | null;
		error_code: string | null;
		/** API call that failed, e.g. "POST /auth/verify-email". */
		api_operation: string | null;
		/** First path segment of the screen, e.g. "/settings". */
		route: string | null;
		release: string | null;
	};
}

/** Where the failure happened, supplied by each client. */
export interface MutationFailureContext {
	/** Current pathname; only its first segment is reported. */
	pathname?: string | null;
	release?: string | null;
}

export class MutationFailedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MutationFailedError";
	}
}

/**
 * Returns null when the failure is not worth reporting: a 401 means the
 * session expired, which the client's unauthorized flow already handles.
 */
export function describeMutationFailure(
	error: unknown,
	mutationKey: ReadonlyArray<unknown> | undefined,
	context: MutationFailureContext = {},
): MutationFailureReport | null {
	const status = responseErrorStatus(error) ?? getHttpStatus(error);
	if (isUnauthorizedError(error) || status === 401) return null;

	const apiOperation = errorField(error, "apiOperation", API_OPERATION);
	const key = formatMutationKey(mutationKey, apiOperation);
	const suffix = status === undefined ? "" : ` with HTTP ${status}`;

	const message = `${key} failed${suffix}`;

	return {
		error: new MutationFailedError(message),
		properties: {
			$exception_fingerprint: `MutationFailedError: ${message}`,
			mutation_key: key,
			http_status: status ?? null,
			error_name: errorName(error),
			failure_reason:
				status === undefined ? transportFailureReason(error) : "http",
			request_created: booleanField(error, "apiRequestCreated"),
			response_received: booleanField(error, "apiResponseReceived"),
			request_id: errorField(error, "requestId", UUID),
			error_code: errorField(error, "code", ERROR_CODE),
			api_operation: apiOperation,
			route: routeSection(context.pathname),
			release: matching(context.release, RELEASE),
		},
	};
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The backend's ErrorCode registry is SCREAMING_SNAKE_CASE.
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
// Path templates keep parameters as `{name}`, so no identifier fills them.
const API_OPERATION = /^[A-Z]{3,7} \/[A-Za-z0-9_/{}.-]{0,200}$/;
const RELEASE = /^[0-9a-f]{7,40}$/;
const KEY_STEP = /^(?!.*[a-z]{20})[A-Za-z]+(-[A-Za-z]+)*$/;
const ROUTE_SECTION = /^[a-z0-9-]{1,40}$/;

function errorField(error: unknown, key: string, shape: RegExp): string | null {
	if (typeof error !== "object" || error === null) return null;
	return matching((error as Record<string, unknown>)[key], shape);
}

function matching(value: unknown, shape: RegExp): string | null {
	return typeof value === "string" && shape.test(value) ? value : null;
}

/**
 * Same granularity as the clients' pageview and screen events: the first path
 * segment only, because deeper segments are handles, DIDs and media IDs.
 */
function routeSection(pathname: string | null | undefined): string | null {
	if (typeof pathname !== "string") return null;
	const section = pathname.split(/[?#]/)[0].split("/")[1] ?? "";
	if (!section) return "/";
	return ROUTE_SECTION.test(section) ? `/${section}` : null;
}

function formatMutationKey(
	key: ReadonlyArray<unknown> | undefined,
	apiOperation: string | null,
): string {
	const steps = (key ?? []).filter(
		(part) => typeof part === "string" && KEY_STEP.test(part),
	);
	return steps.length > 0 ? steps.join("/") : (apiOperation ?? "unknown");
}

function errorName(error: unknown): string {
	if (error instanceof Error && error.name) return error.name;
	if (typeof error === "object" && error !== null) return "object";
	return typeof error;
}

function responseErrorStatus(error: unknown): number | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const { apiHttpErrorStatus: status } = error as Record<string, unknown>;
	if (
		typeof status === "number" &&
		Number.isInteger(status) &&
		status >= 400 &&
		status <= 599
	)
		return status;
	return undefined;
}

/** Exact known transport messages are mapped locally; raw text never leaves. */
function transportFailureReason(
	error: unknown,
): MutationFailureReport["properties"]["failure_reason"] {
	if (!(error instanceof Error)) return "unknown";
	if (error.name === "AbortError") return "aborted";
	if (
		error.name === "TimeoutError" ||
		error.message === "Network request timed out"
	)
		return "timeout";
	if (
		[
			"Network request failed",
			"Failed to fetch",
			"NetworkError when attempting to fetch resource.",
			"Load failed",
		].includes(error.message)
	)
		return "network";
	return "unknown";
}

function booleanField(error: unknown, key: string): boolean | null {
	if (typeof error !== "object" || error === null) return null;
	const value = (error as Record<string, unknown>)[key];
	return typeof value === "boolean" ? value : null;
}
