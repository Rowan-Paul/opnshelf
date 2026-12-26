import { getHttpStatus } from "./http-errors";

export function isListOrderChanged(error: unknown): boolean {
	return (
		getHttpStatus(error) === 409 &&
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		error.code === "LIST_ORDER_CHANGED"
	);
}

export function listReorderErrorMessage(error: unknown): string {
	if (getHttpStatus(error) === 413)
		return "This list is too long to save a new order.";
	return error instanceof Error ? error.message : "Failed to save order";
}
