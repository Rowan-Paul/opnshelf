import { Logger } from "@nestjs/common";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { nowMs } from "./time";

export const requestContext = new AsyncLocalStorage<{
	requestId: string;
	clientRequestId?: string;
}>();
const logger = new Logger("RequestCorrelation");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Give every request a correlation ID. It is returned as X-Request-ID (CORS
 * exposes it in main.ts), stored for AllExceptionsFilter's log line, and
 * forwarded by the clients' mutation failure reports, so a PostHog event leads
 * to the backend log line for the same request. Generated server-side only: an
 * inbound header is never trusted, so a client cannot inject log content.
 */
export const assignRequestId: RequestHandler = (request, response, next) => {
	const requestId = randomUUID();
	response.locals.requestId = requestId;
	response.setHeader("X-Request-ID", requestId);
	// Account data is never a shared cache entry. Explicit catalogue routes
	// may override this header with their public metadata cache policy.
	response.setHeader("Cache-Control", "private, no-store");
	// This client ID is untrusted and never replaces the server's request ID.
	// Only the explicitly listed routes below opt into client correlation.
	const showDelete =
		request.method === "DELETE" &&
		/^\/shows\/watched\/[^/]+\/?$/.test(request.path);
	const wholeShowWatch =
		request.method === "POST" &&
		/^\/shows\/show\/watched\/?$/.test(request.path);
	const traktConnect =
		request.method === "POST" &&
		/^\/integrations\/trakt\/connect\/?$/.test(request.path);
	const incoming =
		showDelete || wholeShowWatch || traktConnect
			? request.get("X-Opnshelf-Client-Request-ID")
			: undefined;
	const clientRequestId =
		incoming && uuid.test(incoming) ? incoming : undefined;
	if (showDelete) {
		const started = nowMs();
		response.once("close", () => {
			if (!response.writableFinished) {
				logger.warn(
					JSON.stringify({
						event: "watch_delete.client_disconnected",
						requestId,
						clientRequestId,
						elapsedMs: nowMs() - started,
					}),
				);
			}
		});
	}
	if (wholeShowWatch && clientRequestId) {
		const started = nowMs();
		response.once("close", () => {
			logger.log(
				JSON.stringify({
					event: "watch_show.request_closed",
					requestId,
					clientRequestId,
					responseFinished: response.writableFinished,
					httpStatus: response.headersSent ? response.statusCode : null,
					elapsedMs: nowMs() - started,
				}),
			);
		});
	}
	if (traktConnect && clientRequestId) {
		const started = nowMs();
		logger.log(
			JSON.stringify({
				event: "trakt_connect.request_received",
				requestId,
				clientRequestId,
			}),
		);
		response.once("close", () => {
			logger.log(
				JSON.stringify({
					event: "trakt_connect.request_closed",
					requestId,
					clientRequestId,
					responseFinished: response.writableFinished,
					httpStatus: response.headersSent ? response.statusCode : null,
					elapsedMs: nowMs() - started,
				}),
			);
		});
	}
	requestContext.run({ requestId, clientRequestId }, next);
};
