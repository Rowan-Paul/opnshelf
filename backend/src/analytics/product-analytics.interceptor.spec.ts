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
