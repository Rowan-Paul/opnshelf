import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AuthGuard } from "../auth/auth.guard";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { AllExceptionsFilter } from "../common/http-exception.filter";
import { ContentPrivacyInterceptor } from "../privacy/content-privacy.interceptor";
import { ListAddRetryService } from "./list-add-retry.service";
import { listOrderChanged } from "./list-order";
import { ListsController } from "./lists.controller";
import { ListsService } from "./lists.service";

const lists = { reorderListItems: vi.fn() };
let app: INestApplication;
beforeAll(async () => {
	const mod = await Test.createTestingModule({
		controllers: [ListsController],
		providers: [
			{ provide: ListsService, useValue: lists },
			{ provide: ListAddRetryService, useValue: {} },
		],
	})
		.overrideGuard(AuthGuard)
		.useValue({
			canActivate(ctx: { switchToHttp(): { getRequest(): object } }) {
				Object.assign(ctx.switchToHttp().getRequest(), {
					user: { did: "did:plc:owner" },
				});
				return true;
			},
		})
		.overrideGuard(OptionalAuthGuard)
		.useValue({ canActivate: () => true })
		.overrideInterceptor(ContentPrivacyInterceptor)
		.useValue({
			intercept: (_: unknown, next: { handle(): unknown }) => next.handle(),
		})
		.compile();
	app = mod.createNestApplication({ logger: false });
	app.useGlobalPipes(
		new ValidationPipe({
			whitelist: true,
			forbidNonWhitelisted: true,
			transform: true,
		}),
	);
	app.useGlobalFilters(new AllExceptionsFilter());
	await app.init();
});
beforeEach(() => {
	lists.reorderListItems.mockReset().mockResolvedValue(undefined);
});
afterAll(async () => app?.close());

const save = (body: object) =>
	request(app.getHttpServer()).put("/lists/mine/items/order").send(body);

it("passes the version on, and accepts an older app without one", async () => {
	expect((await save({ ids: ["a"], orderVersion: "v1" })).status).toBe(200);
	expect(lists.reorderListItems).toHaveBeenLastCalledWith(
		"did:plc:owner",
		"mine",
		["a"],
		"v1",
	);
	expect((await save({ ids: ["a"] })).status).toBe(200);
	expect(lists.reorderListItems).toHaveBeenLastCalledWith(
		"did:plc:owner",
		"mine",
		["a"],
		undefined,
	);
});

it("answers a changed List with a coded 409", async () => {
	lists.reorderListItems.mockRejectedValue(listOrderChanged());
	const response = await save({ ids: ["a"], orderVersion: "v1" });
	expect(response.status).toBe(409);
	expect(response.body.code).toBe("LIST_ORDER_CHANGED");
});

it("answers a body over the size limit with 413 instead of 500", async () => {
	const ids = Array.from({ length: 4000 }, (_, i) => `${i}`.padStart(25, "c"));
	const response = await save({ ids });
	expect(response.status).toBe(413);
	expect(response.body).toEqual({
		statusCode: 413,
		message: "The request is too large.",
		error: "Payload Too Large",
	});
	expect(lists.reorderListItems).not.toHaveBeenCalled();
});
