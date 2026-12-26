import { createHash } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import { coded } from "../common/error-codes";

/**
 * Insertion/manual order; createdAt, then id, break ties between rows that
 * share a position (possible from concurrent adds before any manual reorder).
 * The List's cover in `itemSummaries` uses the same order.
 */
export const LIST_ORDER: [
	{ position: "asc" },
	{ createdAt: "asc" },
	{ id: "asc" },
] = [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }];

/** Changes when an item is added, removed or moved. */
export function orderVersion(ids: string[]) {
	return createHash("sha256").update(JSON.stringify(ids)).digest("base64url");
}

export function listOrderChanged() {
	return new ConflictException(
		coded(
			"LIST_ORDER_CHANGED",
			"List changed while reordering. Reload and retry.",
		),
	);
}
