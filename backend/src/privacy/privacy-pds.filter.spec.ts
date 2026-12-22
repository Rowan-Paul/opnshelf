import { type ArgumentsHost, Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestContext } from "../common/request-id";
import { WatchPrivacyPdsFilter } from "./privacy-pds.filter";
import { WatchMigrationPdsError } from "./watch-migration-pds";

describe("WatchPrivacyPdsFilter diagnostics", () => {
	afterEach(() => vi.restoreAllMocks());

	it.each([
		["InvalidRequest", 400, 400, "InvalidRequest"],
		["SpaceNotFound", 400, 400, "SpaceNotFound"],
		["UntrustedUpstreamIdentifier", 503, 502, "UnknownError"],
	])(
		"logs a safe category for %s without changing the response",
		(code, upstream, status, diagnostic) => {
			const logger = vi
				.spyOn(Logger.prototype, "warn")
				.mockImplementation(() => {});
			const response = {
				status: vi.fn().mockReturnThis(),
				json: vi.fn(),
			};
			const host = {
				switchToHttp: () => ({ getResponse: () => response }),
			} as unknown as ArgumentsHost;

			requestContext.run({ requestId: "test-request" }, () => {
				new WatchPrivacyPdsFilter().catch(
					new WatchMigrationPdsError(code, upstream),
					host,
				);
			});

			expect(logger).toHaveBeenCalledOnce();
			expect(JSON.parse(logger.mock.calls[0][0])).toEqual({
				event: "privacy.pds_request_failed",
				requestId: "test-request",
				httpStatus: status,
				pdsStatus: upstream,
				code: diagnostic,
			});
			expect(response.status).toHaveBeenCalledWith(status);
			expect(response.json).toHaveBeenCalledWith({
				message:
					code === "SpaceNotFound"
						? "Your private content Space is missing. Restore it on your PDS before retrying; authorizing access alone cannot recover deleted records."
						: "The PDS could not complete this privacy request. Try again; an interrupted privacy change can be resumed.",
			});
		},
	);
});
