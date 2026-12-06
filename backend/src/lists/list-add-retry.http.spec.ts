import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AuthGuard } from "../auth/auth.guard";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { AllExceptionsFilter } from "../common/http-exception.filter";
import { PdsWriteRateLimitException } from "../common/pds-request-error";
import { ContentPrivacyInterceptor } from "../privacy/content-privacy.interceptor";
import { ListAddRetryService } from "./list-add-retry.service";
import { ListsController } from "./lists.controller";
import { ListsService } from "./lists.service";

const token = "b9c5406e-a96e-4074-bf05-c07d7cafbd82";
const notBefore = "2026-12-06T20:30:00.000Z";
const media = { mediaType: "movie", mediaId: "128" };
const retry = {
	attempt: vi.fn(),
	accept: vi.fn().mockResolvedValue({ notBefore }),
	cancel: vi.fn(),
	pending: vi.fn().mockResolvedValue([]),
};
let app: INestApplication;
beforeAll(async () => {
	const mod = await Test.createTestingModule({
		controllers: [ListsController],
		providers: [
			{ provide: ListsService, useValue: {} },
			{ provide: ListAddRetryService, useValue: retry },
		],
	})
		.overrideGuard(AuthGuard)
		.useValue({
			canActivate(ctx: {
				switchToHttp(): {
					getRequest(): { user?: unknown; headers: Record<string, string> };
				};
			}) {
				const req = ctx.switchToHttp().getRequest();
				if (!req.headers.authorization) return false;
				req.user = { did: "did:plc:owner", session: { did: "did:plc:owner" } };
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
afterAll(async () => app?.close());

it("returns a retry offer with a confirmed 429 without marking the item saved", async () => {
	const error = new PdsWriteRateLimitException(300);
	error.retryOffer = { token, notBefore };
	retry.attempt.mockRejectedValueOnce(error);
	const res = await request(app.getHttpServer())
		.post("/lists/watchlist/items")
		.set("Authorization", "Bearer fixture")
		.send({ ...media, offerRetry: true });
	expect(res.status).toBe(429);
	expect(res.body).toMatchObject({
		code: "PDS_WRITE_RATE_LIMITED",
		retryOffer: { token, notBefore },
	});
	expect(res.headers["retry-after"]).toBe("300");
	expect(retry.attempt).toHaveBeenLastCalledWith(
		"did:plc:owner",
		{ did: "did:plc:owner" },
		"watchlist",
		expect.objectContaining(media),
		true,
	);
	expect(retry.accept).not.toHaveBeenCalled();
});
it("requires authentication and a valid retry token, then replies as pending (202)", async () => {
	const url = "/lists/watchlist/items/retry";
	expect(
		(
			await request(app.getHttpServer())
				.post(url)
				.send({ ...media, token })
		).status,
	).toBe(403);
	expect(
		(
			await request(app.getHttpServer())
				.post(url)
				.set("Authorization", "Bearer fixture")
				.send({ ...media, token: "bad" })
		).status,
	).toBe(400);
	const accepted = await request(app.getHttpServer())
		.post(url)
		.set("Authorization", "Bearer fixture")
		.send({ ...media, token });
	expect(accepted.status).toBe(202);
	expect(accepted.body).toEqual({ notBefore });
	expect(retry.accept).toHaveBeenLastCalledWith(
		"did:plc:owner",
		"watchlist",
		expect.objectContaining(media),
		token,
	);
	const cancelled = await request(app.getHttpServer())
		.post(`${url}/cancel`)
		.set("Authorization", "Bearer fixture")
		.send({ ...media, token });
	expect(cancelled.status).toBe(204);
	expect(retry.cancel).toHaveBeenLastCalledWith(
		"did:plc:owner",
		"watchlist",
		expect.objectContaining(media),
		token,
	);
});
