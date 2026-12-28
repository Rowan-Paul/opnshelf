import { afterEach, beforeEach, expect, it, vi } from "vitest";

const tap = vi.hoisted(() => ({
	onRecord: undefined as ((event: unknown) => Promise<void>) | undefined,
}));
vi.mock("@atproto/tap", () => ({
	Tap: vi.fn(function () {
		return {
			channel: () => ({ start: async () => {}, destroy: async () => {} }),
		};
	}),
	SimpleIndexer: vi.fn(function () {
		return {
			record: (handler: typeof tap.onRecord) => {
				tap.onRecord = handler;
			},
			identity: () => {},
			error: () => {},
		};
	}),
}));

import { IngesterService } from "../ingester/ingester.service";
import { LetterboxdTransferService } from "../letterboxd-transfer/letterboxd-transfer.service";
import { NotificationWorkerService } from "../notifications/notification-worker.service";
import { PopfeedSyncService } from "../popfeed-sync/popfeed-sync.service";
import { isBackground } from "./tmdb-pacer";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

/** Builds a service without its dependencies; only its entry point is run. */
function bare<T extends object>(service: { prototype: T }): T {
	return Object.assign(Object.create(service.prototype) as T, {
		config: { NODE_ENV: "production" },
		logger: { log: () => {}, error: () => {} },
	});
}

it.each([
	["Integration sync", PopfeedSyncService],
	["Letterboxd transfer", LetterboxdTransferService],
	["notification worker", NotificationWorkerService],
])("%s runs its timer in the TMDB background lane", async (_name, type) => {
	const service = bare(type as { prototype: NotificationWorkerService });
	const lanes: boolean[] = [];
	service["tick"] = async () => {
		lanes.push(isBackground());
	};

	service.onModuleInit();
	await vi.advanceTimersByTimeAsync(5 * 60_000);
	service.onModuleDestroy();

	expect(lanes.length).toBeGreaterThan(0);
	expect(lanes).not.toContain(false);
});

it("indexes Tab events in the TMDB background lane", async () => {
	const service = bare(IngesterService);
	const lanes: boolean[] = [];
	service["processRecordEventWithRetry"] = async () => {
		lanes.push(isBackground());
	};
	service["keepChannelOpen"] = async () => {};
	service["startIngester"]();

	await tap.onRecord?.({});

	expect(lanes).toEqual([true]);
});
