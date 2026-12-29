import {
	INTEGRATIONS,
	integrationBanner,
	type SyncStatusDto,
} from "@opnshelf/api";
import { describe, expect, it } from "vitest";

const trakt: SyncStatusDto = {
	configured: true,
	status: "active",
	direction: "inbound",
	watches: true,
	ratings: false,
	historyScope: "all",
	publicationConsent: true,
	remaining: 23_400,
	catchUpTotal: 30_000,
	progress: 22,
	needsAttention: 0,
	ignored: 0,
	syncState: "running",
};

function select(
	traktStatus?: SyncStatusDto,
	popfeedStatus?: SyncStatusDto,
	now?: number,
) {
	return integrationBanner(
		INTEGRATIONS.map(({ id }) =>
			id === "trakt"
				? traktStatus
				: id === "popfeed"
					? popfeedStatus
					: undefined,
		),
		now,
	);
}

describe("large Trakt import banner", () => {
	it("qualifies only above 500 known catch-up items", () => {
		expect(select({ ...trakt, remaining: 500, catchUpTotal: 500 })).toBeNull();
		expect(
			select({ ...trakt, remaining: 501, catchUpTotal: 501, progress: 0 }),
		).toMatchObject({
			message: "Trakt import in progress · 501 items left",
		});
		expect(select({ ...trakt, remaining: 0, status: "preparing" })).toBeNull();
	});

	it("keeps the bar below the threshold until the backlog is finished", () => {
		expect(select({ ...trakt, remaining: 1, progress: 100 })).toMatchObject({
			message: "Trakt import in progress · 1 item left",
		});
		expect(select({ ...trakt, remaining: 0 })).toBeNull();
	});

	it("distinguishes an automatic retry from an alert and preserves attention", () => {
		expect(
			select({ ...trakt, syncState: "waiting", lastError: "rate limited" }),
		).toMatchObject({
			message: "Trakt import waiting to retry · 23,400 items left",
			error: false,
		});
		expect(select({ ...trakt, remaining: 0, needsAttention: 2 })).toMatchObject(
			{
				message: "2 Trakt items need your attention",
				error: true,
				review: true,
			},
		);
		expect(
			select({
				...trakt,
				remaining: 500,
				catchUpTotal: 500,
				needsAttention: 1,
			}),
		).toMatchObject({ error: true });
	});

	it("shows a rate limit even during comparison or for a small sync", () => {
		const limited = {
			...trakt,
			rateLimited: true,
			syncState: "waiting" as const,
		};
		expect(
			select({ ...limited, status: "preparing", remaining: 0 }),
		).toMatchObject({
			message: "Trakt sync hit a rate limit · Retries automatically",
			error: true,
		});
		expect(
			select({ ...limited, remaining: 25, catchUpTotal: 25 }),
		).toMatchObject({
			message: "Trakt sync hit a rate limit · Retries automatically",
			error: true,
		});
		expect(select({ ...limited, remaining: 240, progress: 99 })).toMatchObject({
			message:
				"Trakt import hit a rate limit · Retries automatically · 240 items left",
			error: true,
		});
		expect(select({ ...trakt, remaining: 0, rateLimited: false })).toBeNull();
		expect(select(undefined, { ...limited, remaining: 0 })).toMatchObject({
			message: "Popfeed sync hit a rate limit · Retries automatically",
		});
	});

	it("falls back to known remaining items when talking to an older server", () => {
		expect(
			select({ ...trakt, catchUpTotal: undefined, progress: undefined }),
		).toMatchObject({
			message: "Trakt import in progress · 23,400 items left",
		});
	});

	it("shows measured elapsed time without styling review items as an import error", () => {
		const now = Date.parse("2026-12-19T20:42:00Z");
		expect(
			select(
				{
					...trakt,
					catchUpStartedAt: "2026-12-19T19:11:00Z",
					needsAttention: 2,
				},
				undefined,
				now,
			),
		).toMatchObject({
			message:
				"Trakt import in progress · 23,400 items left · 1h 31m elapsed · 2 items need attention",
			error: false,
		});
		expect(
			select({ ...trakt, catchUpStartedAt: "not-a-date" }, undefined, now)
				?.message,
		).not.toContain("elapsed");
		expect(
			select(
				{ ...trakt, catchUpStartedAt: "2026-12-19T20:43:00Z" },
				undefined,
				now,
			)?.message,
		).not.toContain("elapsed");
	});

	it("shows the scheduled retry instead of elapsed time and drops stale times", () => {
		const now = Date.parse("2026-12-19T20:42:00Z");
		const waiting = {
			...trakt,
			catchUpStartedAt: "2026-12-19T19:11:00Z",
			syncState: "waiting" as const,
			rateLimited: true,
			nextCheckAt: "2026-12-19T20:50:00Z",
		};
		const pending = select(waiting, undefined, now);
		expect(pending?.message).toContain("Retry scheduled for");
		expect(pending?.message).not.toContain("elapsed");
		expect(pending?.error).toBe(true);
		expect(select(waiting, undefined, now + 600_000)?.message).toContain(
			"Retries automatically",
		);
	});

	it("preserves other integration alerts and non-import sync messages", () => {
		expect(select(trakt, { ...trakt, needsAttention: 1 })).toMatchObject({
			integration: { id: "popfeed" },
			error: true,
		});
		expect(select({ ...trakt, direction: "outbound" })).toMatchObject({
			message: "Syncing with Trakt — 22%",
		});
		expect(select({ ...trakt, historyScope: "future" })).toMatchObject({
			message: "Syncing with Trakt — 22%",
		});
		expect(select({ ...trakt, status: "paused" })).toBeNull();
	});
});
