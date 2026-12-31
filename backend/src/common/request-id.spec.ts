import { Controller, Get, Logger } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import request from "supertest";
import { assignRequestId, requestContext } from "./request-id";

@Controller()
class RequestIdController {
	@Get()
	async get() {
		await new Promise((resolve) => setImmediate(resolve));
		return { requestId: requestContext.getStore()?.requestId };
	}
}

it("keeps each generated request ID through async work without leaking to other requests", async () => {
	const module = await Test.createTestingModule({
		controllers: [RequestIdController],
	}).compile();
	const app = module.createNestApplication();
	app.use(assignRequestId);
	await app.init();
	try {
		const responses = await Promise.all([
			request(app.getHttpServer()).get("/").set("X-Request-ID", "untrusted"),
			request(app.getHttpServer()).get("/"),
		]);
		for (const response of responses) {
			expect(response.status).toBe(200);
			expect(response.body.requestId).toBe(response.headers["x-request-id"]);
			expect(response.body.requestId).toMatch(/^[0-9a-f-]{36}$/);
		}
		expect(responses[0].body.requestId).not.toBe(responses[1].body.requestId);
		expect(requestContext.getStore()).toBeUndefined();
	} finally {
		await app.close();
	}
});

it.each([
	[
		"DELETE",
		"/shows/watched/private-show",
		"77d4e205-552a-45b0-baaa-c49fa635acdf",
		false,
		true,
	],
	["DELETE", "/shows/watched/private-show", "unvalidated secret", false, true],
	[
		"DELETE",
		"/shows/watched/private-show",
		"77d4e205-552a-45b0-baaa-c49fa635acdf",
		true,
		false,
	],
	[
		"GET",
		"/shows/watched/private-show",
		"77d4e205-552a-45b0-baaa-c49fa635acdf",
		false,
		false,
	],
] as const)(
	"logs scoped and validated show disconnect details (%s %s)",
	(method, path, incoming, finished, logged) => {
		const logger = vi
			.spyOn(Logger.prototype, "warn")
			.mockImplementation(() => {});
		try {
			const response = Object.assign(new EventEmitter(), {
				locals: { requestId: "" },
				setHeader: vi.fn(),
				writableFinished: finished,
			});
			let context: ReturnType<typeof requestContext.getStore>;
			assignRequestId(
				{ method, path, get: () => incoming } as unknown as Request,
				response as unknown as Response,
				() => {
					context = requestContext.getStore();
				},
			);
			response.emit("close");
			expect(response.locals.requestId).not.toBe(incoming);
			expect(logger).toHaveBeenCalledTimes(logged ? 1 : 0);
			if (logged) {
				const record = JSON.parse(String(logger.mock.lastCall?.[0]));
				expect(record).toMatchObject({
					event: "watch_delete.client_disconnected",
					requestId: response.locals.requestId,
				});
				expect(record.clientRequestId).toBe(context?.clientRequestId);
				expect(record.clientRequestId).toBe(
					incoming.startsWith("77d4") ? incoming : undefined,
				);
				expect(JSON.stringify(record)).not.toMatch(
					/unvalidated secret|private-show/,
				);
			}
		} finally {
			logger.mockRestore();
		}
	},
);

it.each([
	{
		method: "POST",
		path: "/shows/show/watched",
		state: "finished",
		valid: true,
	},
	{
		method: "POST",
		path: "/shows/show/watched",
		state: "headers",
		valid: true,
	},
	{
		method: "POST",
		path: "/shows/show/watched",
		state: "no headers",
		valid: true,
	},
	{
		method: "POST",
		path: "/shows/show/watched",
		state: "finished",
		valid: false,
	},
	{ method: "POST", path: "/shows/watched", state: "finished", valid: true },
	{
		method: "GET",
		path: "/shows/show/watched",
		state: "finished",
		valid: true,
	},
])(
	"correlates whole-show Watch completion or disconnect ($method $path, $state, valid=$valid)",
	({ method, path, state, valid }) => {
		const logger = vi
			.spyOn(Logger.prototype, "log")
			.mockImplementation(() => {});
		const clientRequestId = "77d4e205-552a-45b0-baaa-c49fa635acdf";
		try {
			const response = Object.assign(new EventEmitter(), {
				locals: { requestId: "" },
				setHeader: vi.fn(),
				writableFinished: state === "finished",
				headersSent: state !== "no headers",
				statusCode: 201,
			});
			assignRequestId(
				{
					method,
					path,
					get: () => (valid ? clientRequestId : "private text"),
				} as unknown as Request,
				response as unknown as Response,
				vi.fn(),
			);
			expect(response.locals.requestId).not.toBe(clientRequestId);
			expect(logger).not.toHaveBeenCalled();
			response.emit("close");
			if (!valid || method !== "POST" || path !== "/shows/show/watched") {
				expect(logger).not.toHaveBeenCalled();
				return;
			}
			expect(logger).toHaveBeenCalledTimes(1);
			expect(JSON.parse(String(logger.mock.lastCall?.[0]))).toEqual({
				event: "watch_show.request_closed",
				requestId: response.locals.requestId,
				clientRequestId,
				responseFinished: state === "finished",
				httpStatus: state === "no headers" ? null : 201,
				elapsedMs: expect.any(Number),
			});
		} finally {
			logger.mockRestore();
		}
	},
);

it.each([
	{
		method: "POST",
		path: "/integrations/trakt/connect",
		valid: true,
		finished: true,
		headers: true,
	},
	{
		method: "POST",
		path: "/integrations/trakt/connect",
		valid: true,
		finished: false,
		headers: false,
	},
	{
		method: "POST",
		path: "/integrations/trakt/connect/",
		valid: true,
		finished: false,
		headers: true,
	},
	{
		method: "POST",
		path: "/integrations/trakt/connect",
		valid: false,
		finished: true,
		headers: true,
	},
	{
		method: "POST",
		path: "/integrations/popfeed/connect",
		valid: true,
		finished: true,
		headers: true,
	},
	{
		method: "GET",
		path: "/integrations/trakt/connect",
		valid: true,
		finished: true,
		headers: true,
	},
])(
	"correlates Trakt connection receipt and closure ($method $path, valid=$valid, finished=$finished)",
	({ method, path, valid, finished, headers }) => {
		const logger = vi
			.spyOn(Logger.prototype, "log")
			.mockImplementation(() => {});
		const clientRequestId = "77d4e205-552a-45b0-baaa-c49fa635acdf";
		try {
			const response = Object.assign(new EventEmitter(), {
				locals: { requestId: "" },
				setHeader: vi.fn(),
				writableFinished: finished,
				headersSent: headers,
				statusCode: 201,
			});
			assignRequestId(
				{
					method,
					path,
					get: () => (valid ? clientRequestId : "private text"),
				} as unknown as Request,
				response as unknown as Response,
				vi.fn(),
			);
			const expected =
				valid &&
				method === "POST" &&
				/^\/integrations\/trakt\/connect\/?$/.test(path);
			expect(response.locals.requestId).not.toBe(clientRequestId);
			if (expected) {
				expect(logger).toHaveBeenCalledTimes(1);
				expect(JSON.parse(String(logger.mock.lastCall?.[0]))).toEqual({
					event: "trakt_connect.request_received",
					requestId: response.locals.requestId,
					clientRequestId,
				});
			}
			response.emit("close");
			if (!expected) {
				expect(logger).not.toHaveBeenCalled();
				return;
			}
			expect(logger).toHaveBeenCalledTimes(2);
			expect(JSON.parse(String(logger.mock.lastCall?.[0]))).toEqual({
				event: "trakt_connect.request_closed",
				requestId: response.locals.requestId,
				clientRequestId,
				responseFinished: finished,
				httpStatus: headers ? 201 : null,
				elapsedMs: expect.any(Number),
			});
		} finally {
			logger.mockRestore();
		}
	},
);
