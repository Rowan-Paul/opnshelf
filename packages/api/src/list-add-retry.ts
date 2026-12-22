import { getHttpStatus } from "./http-errors";
import { epochMs } from "./time";

export interface ListAddRetryOffer {
	token: string;
	notBefore: string;
}

export function readListAddRetryOffer(
	error: unknown,
): ListAddRetryOffer | null {
	if (
		getHttpStatus(error) !== 429 ||
		!error ||
		typeof error !== "object" ||
		!("code" in error) ||
		error.code !== "PDS_WRITE_RATE_LIMITED" ||
		!("retryOffer" in error) ||
		!error.retryOffer ||
		typeof error.retryOffer !== "object"
	)
		return null;
	const { token, notBefore } = error.retryOffer as Record<string, unknown>;
	if (
		typeof token !== "string" ||
		!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(token) ||
		typeof notBefore !== "string" ||
		!Number.isFinite(epochMs(notBefore))
	)
		return null;
	return { token, notBefore };
}
