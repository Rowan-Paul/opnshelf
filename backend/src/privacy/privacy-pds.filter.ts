import {
	Catch,
	type ArgumentsHost,
	type ExceptionFilter,
	Logger,
} from "@nestjs/common";
import type { Response } from "express";
import { requestContext } from "../common/request-id";
import { WatchMigrationPdsError } from "./watch-migration-pds";

// The PDS controls its error code. Log only known, fixed codes; an
// unexpected code or response body must never end up in diagnostics.
const privacyPdsErrorCodes = new Set([
	"InsufficientScope",
	"SpaceNotPrivate",
	"SpaceNotFound",
	"InvalidRequest",
	"InvalidResponse",
	"InvalidRecord",
	"ResponseTooLarge",
	"RateLimitExceeded",
]);

@Catch(WatchMigrationPdsError)
export class WatchPrivacyPdsFilter implements ExceptionFilter {
	private readonly logger = new Logger(WatchPrivacyPdsFilter.name);

	catch(error: WatchMigrationPdsError, host: ArgumentsHost) {
		const messages: Record<string, string> = {
			InsufficientScope:
				"Authorize Private data access before changing or syncing private content.",
			SpaceNotPrivate:
				"Your content Space is shared. Restore owner-only access before continuing.",
			SpaceNotFound:
				"Your private content Space is missing. Restore it on your PDS before retrying; authorizing access alone cannot recover deleted records.",
		};
		const status =
			error.status >= 400 && error.status < 500 ? error.status : 502;
		this.logger.warn(
			JSON.stringify({
				event: "privacy.pds_request_failed",
				requestId: requestContext.getStore()?.requestId ?? null,
				httpStatus: status,
				pdsStatus: error.status,
				code: privacyPdsErrorCodes.has(error.code)
					? error.code
					: "UnknownError",
			}),
		);
		host
			.switchToHttp()
			.getResponse<Response>()
			.status(status)
			.json({
				message:
					messages[error.code] ??
					"The PDS could not complete this privacy request. Try again; an interrupted privacy change can be resumed.",
			});
	}
}
