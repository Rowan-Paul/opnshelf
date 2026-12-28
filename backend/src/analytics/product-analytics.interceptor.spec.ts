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
) {
	return {
		getClass: () => ({ name: controller }),
		getHandler: () => ({ name: handler }),
		switchToHttp: () => ({
			getRequest: () => ({ user: { did: "did:plc:fixture" }, body }),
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
