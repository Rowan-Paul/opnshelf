import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExecutionContext } from "@nestjs/common";
import { lastValueFrom, of, throwError } from "rxjs";
import { beforeEach, expect, it, vi } from "vitest";
import { parseEnvironment } from "../config/env.schema";
import { captureProductEvent } from "./capture";
import { ProductAnalyticsInterceptor } from "./product-analytics.interceptor";

vi.mock("./capture", () => ({ captureProductEvent: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
const env = parseEnvironment({});
function context(
	controller: string,
	handler: string,
	body: Record<string, unknown>,
	query: Record<string, unknown> = {},
) {
	return {
		getClass: () => ({ name: controller }),
		getHandler: () => ({ name: handler }),
		switchToHttp: () => ({
			getRequest: () => ({ user: { did: "did:plc:fixture" }, body, query }),
		}),
	} as unknown as ExecutionContext;
}
it("does not report success when a controller fails", async () => {
	const stream = new ProductAnalyticsInterceptor(env).intercept(
		context("NotesController", "upsertNote", { content: "private" }),
		{ handle: () => throwError(() => new Error("failed")) },
	);
	await expect(lastValueFrom(stream)).rejects.toThrow("failed");
	expect(captureProductEvent).not.toHaveBeenCalled();
});
it("calls a visibility migration a request, excluding dynamic list identifiers", async () => {
	await lastValueFrom(
		new ProductAnalyticsInterceptor(env).intercept(
			context("PrivacyController", "change", {
				category: "notes",
				visibility: "private",
				listRkey: "private-id",
			}),
			{ handle: () => of({}) },
		),
	);
	expect(captureProductEvent).toHaveBeenCalledWith(
		env,
		"did:plc:fixture",
		"data_visibility_change_requested",
		{ category: "notes", visibility: "private" },
	);
});
it.each([
	["MoviesController", "markWatched", {}, "movie"],
	["ShowsController", "markWatched", {}, "episode"],
	["ShowsController", "markSeasonWatched", { count: 2 }, "season"],
	["ShowsController", "markShowWatched", { count: 2 }, "show"],
	["ShowsController", "markShowWatched", { count: 0 }, null],
])(
	"reports a saved Watch from %s.%s",
	async (controller, handler, result, scope) => {
		await lastValueFrom(
			new ProductAnalyticsInterceptor(env).intercept(
				context(controller, handler, { movieId: "42" }),
				{ handle: () => of(result) },
			),
		);
		expect(vi.mocked(captureProductEvent).mock.calls).toEqual(
			scope
				? [
						[
							env,
							"did:plc:fixture",
							"watch_saved",
							{ watch_scope: scope, via: "manual" },
						],
					]
				: [],
		);
	},
);

it.each<[string, string, object, unknown, string | null, object?]>([
	[
		"CheckInsController",
		"start",
		{ mediaId: "private", seasonNumber: 1, episodeNumber: 2, replaceId: "x" },
		{},
		"check_in_started",
		{ media_type: "episode", replaced: true },
	],
	[
		"CheckInsController",
		"start",
		{ mediaId: "private" },
		{},
		"check_in_started",
		{ media_type: "movie", replaced: false },
	],
	[
		"CheckInsController",
		"answerBlueskyPrompt",
		{ post: false },
		{ saved: true },
		"check_in_bluesky_prompt_answered",
		{ accepted: false },
	],
	["CheckInsController", "answerBlueskyPrompt", {}, { saved: false }, null],
	[
		"CheckInsController",
		"postToBluesky",
		{},
		{ status: "posted", url: "https://private" },
		"check_in_bluesky_post_finished",
		{ status: "posted" },
	],
	[
		"CheckInsController",
		"postToBluesky",
		{},
		{ status: "not_requested" },
		null,
	],
	[
		"LetterboxdTransferController",
		"upload",
		{},
		{},
		"letterboxd_transfer_uploaded",
	],
	[
		"LetterboxdTransferController",
		"confirm",
		{},
		{},
		"letterboxd_transfer_started",
	],
	[
		"LetterboxdTransferController",
		"retry",
		{},
		{},
		"letterboxd_transfer_retried",
	],
	[
		"ListsController",
		"updateListItemNote",
		{ notes: "private" },
		undefined,
		"list_item_note_saved",
	],
	[
		"ListsController",
		"updateListItemNote",
		{ notes: " " },
		undefined,
		"list_item_note_removed",
	],
	[
		"ListsController",
		"reorderListItems",
		{ ids: ["private"] },
		{},
		"list_reordered",
	],
	[
		"UsersController",
		"updateMyProfile",
		{ showAtmochiOnProfile: true },
		{},
		"atmochi_visibility_changed",
		{ visible: true },
	],
	["UsersController", "updateMyProfile", { displayName: "private" }, {}, null],
])(
	"reports %s.%s without content or identifiers",
	async (controller, handler, body, result, event, properties) => {
		await lastValueFrom(
			new ProductAnalyticsInterceptor(env).intercept(
				context(controller, handler, { ...body }),
				{ handle: () => of(result) },
			),
		);
		expect(vi.mocked(captureProductEvent).mock.calls).toEqual(
			event ? [[env, "did:plc:fixture", event, properties ?? {}]] : [],
		);
	},
);

it.each<[string, string, object, object, string, object?]>([
	[
		"MoviesController",
		"unmarkWatched",
		{},
		{},
		"watch_removed",
		{ watch_scope: "movie", mode: "latest" },
	],
	[
		"ShowsController",
		"unmarkWatched",
		{},
		{ mode: "all" },
		"watch_removed",
		{ watch_scope: "show", mode: "all" },
	],
	[
		"ShowsController",
		"unmarkWatched",
		{},
		{ seasonNumber: "0" },
		"watch_removed",
		{ watch_scope: "season", mode: "latest" },
	],
	[
		"ShowsController",
		"unmarkWatched",
		{},
		{ seasonNumber: "1", episodeNumber: "2" },
		"watch_removed",
		{ watch_scope: "episode", mode: "latest" },
	],
	[
		"ShowsController",
		"deleteEpisodeWatchHistoryEntry",
		{},
		{},
		"watch_removed",
		{ watch_scope: "episode", mode: "single" },
	],
	[
		"MoviesController",
		"updateMovieWatchDate",
		{ watchedAt: null },
		{},
		"watch_date_changed",
		{ watch_scope: "movie", date_kind: "undated" },
	],
	[
		"ShowsController",
		"updateEpisodeWatchDate",
		{ watchedAt: "2026-01-02" },
		{},
		"watch_date_changed",
		{ watch_scope: "episode", date_kind: "specified" },
	],
	["RatingsController", "clearRating", {}, {}, "rating_cleared"],
	[
		"ReviewsController",
		"updateReview",
		{ content: "private" },
		{},
		"review_updated",
	],
	["ReviewsController", "deleteReview", {}, {}, "review_deleted"],
	["ReviewsController", "unlikeReview", {}, {}, "review_unliked"],
	[
		"ReviewsController",
		"retryBlueskyCrossPost",
		{},
		{},
		"review_bluesky_post_retried",
		{ status: "failed" },
	],
	["ListsController", "updateList", { name: "private" }, {}, "list_updated"],
	["ListsController", "deleteList", {}, {}, "list_deleted"],
	[
		"ListsController",
		"acceptListAddRetry",
		{ mediaId: "private" },
		{},
		"list_add_retry_queued",
	],
	[
		"ListsController",
		"cancelListAddRetry",
		{},
		{},
		"list_add_retry_finished",
		{ outcome: "cancelled_by_user" },
	],
	[
		"SocialController",
		"createCircle",
		{ name: "private" },
		{},
		"circle_created",
	],
	[
		"SocialController",
		"renameCircle",
		{ name: "private" },
		{},
		"circle_renamed",
	],
	["SocialController", "deleteCircle", {}, {}, "circle_deleted"],
	["SocialController", "addCircleMember", {}, {}, "circle_member_added"],
	["SocialController", "removeCircleMember", {}, {}, "circle_member_removed"],
	[
		"NotificationsController",
		"confirmEmail",
		{ code: "private" },
		{},
		"notification_email_confirmed",
	],
	[
		"UsersController",
		"updateMySettings",
		{ streamingServiceIds: [8, 8, 337] },
		{},
		"streaming_services_saved",
		{ service_count: 2 },
	],
	[
		"UsersController",
		"updateMySettings",
		{ blueskyCheckInPosts: false },
		{},
		"check_in_bluesky_posting_changed",
		{ enabled: false },
	],
])(
	"reports %s.%s with categories only",
	async (controller, handler, body, query, event, properties = {}) => {
		await lastValueFrom(
			new ProductAnalyticsInterceptor(env).intercept(
				context(controller, handler, { ...body }, { ...query }),
				{ handle: () => of({ status: "failed", url: "private" }) },
			),
		);
		expect(vi.mocked(captureProductEvent).mock.calls).toEqual([
			[env, "did:plc:fixture", event, properties],
		]);
	},
);

it("names only handlers that exist", () => {
	const src = join(__dirname, "..");
	const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
		(file) => file.endsWith(".controller.ts"),
	);
	const controllers = new Map(
		files.flatMap((file) => {
			const source = readFileSync(join(src, file), "utf8");
			return [...source.matchAll(/export class (\w+Controller)\b/g)].map(
				([, name]) => [name, source] as const,
			);
		}),
	);
	const interceptor = readFileSync(
		join(__dirname, "product-analytics.interceptor.ts"),
		"utf8",
	);
	const operations = [...interceptor.matchAll(/case "(\w+)\.(\w+)"/g)];
	expect(operations.length).toBeGreaterThan(30);
	for (const [, controller, handler] of operations)
		expect(controllers.get(controller), `${controller}.${handler}`).toMatch(
			new RegExp(`\\t(async )?${handler}\\(`),
		);
});
