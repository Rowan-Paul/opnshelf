import {
	HttpException,
	HttpStatus,
	Logger,
	type ArgumentsHost,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { TmdbServiceError, tmdbErrorForResponse } from "../tmdb/tmdb-http";
import { AllExceptionsFilter } from "./http-exception.filter";
import { withPdsWriteRateLimit } from "./pds-request-error";

describe("AllExceptionsFilter", () => {
	afterEach(() => vi.restoreAllMocks());

	it("logs a safe conflict reason and route without sensitive request data", () => {
		const log = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const response = {
			locals: { requestId: "request-456" },
			setHeader: vi.fn(),
			status: vi.fn().mockReturnThis(),
			json: vi.fn(),
		};
		const request = {
			method: "POST",
			url: "/users/private-account/privacy?code=secret-code",
			route: { path: "/users/:id/privacy" },
			headers: { authorization: "Bearer secret-token" },
			body: { password: "secret-password" },
		};
		const host = {
			switchToHttp: () => ({
				getResponse: () => response,
				getRequest: () => request,
			}),
		} as ArgumentsHost;
		const filter = new AllExceptionsFilter();
		filter.catch(
			new HttpException(
				"Another Watch operation is in progress. Try again.",
				HttpStatus.CONFLICT,
			),
			host,
		);
		expect(log).toHaveBeenLastCalledWith(
			"POST /users/:id/privacy request_id=request-456 -> 409 code=PRIVACY_ACCOUNT_BUSY",
		);
		filter.catch(
			new HttpException(
				"Finish this privacy change before reversing it.",
				HttpStatus.CONFLICT,
			),
			host,
		);
		expect(log).toHaveBeenLastCalledWith(
			"POST /users/:id/privacy request_id=request-456 -> 409 code=PRIVACY_MIGRATION_CONFLICT",
		);
		filter.catch(
			new HttpException(
				"Upstream failed with secret-password",
				HttpStatus.CONFLICT,
			),
			host,
		);
		expect(log).toHaveBeenLastCalledWith(
			"POST /users/:id/privacy request_id=request-456 -> 409",
		);
		filter.catch(new HttpException("constructor", HttpStatus.CONFLICT), host);
		expect(log).toHaveBeenLastCalledWith(
			"POST /users/:id/privacy request_id=request-456 -> 409",
		);
		expect(JSON.stringify(log.mock.calls)).not.toMatch(
			/secret|private-account/,
		);
	});

	it("excludes query parameters when no route was matched", () => {
		const log = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const response = {
			setHeader: vi.fn(),
			status: vi.fn().mockReturnThis(),
			json: vi.fn(),
		};
		const host = {
			switchToHttp: () => ({
				getResponse: () => response,
				getRequest: () => ({
					method: "GET",
					url: "/auth/callback?code=private",
				}),
			}),
		} as ArgumentsHost;
		new AllExceptionsFilter().catch(
			new HttpException("Not found", HttpStatus.NOT_FOUND),
			host,
		);
		expect(log).toHaveBeenCalledWith(
			"GET /auth/callback request_id=unknown -> 404",
		);
	});

	it("prevents an exception response from inheriting public caching", () => {
		const log = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const response = {
			locals: { requestId: "request-123" },
			setHeader: vi.fn(),
			status: vi.fn().mockReturnThis(),
			json: vi.fn(),
		} as unknown as Response;
		const request = { method: "GET", url: "/movies/tmdb/0" } as Request;
		const host = {
			switchToHttp: () => ({
				getResponse: () => response,
				getRequest: () => request,
			}),
		} as ArgumentsHost;

		new AllExceptionsFilter().catch(
			new HttpException("Not found", HttpStatus.NOT_FOUND),
			host,
		);

		expect(response.setHeader).toHaveBeenCalledWith(
			"Cache-Control",
			"private, no-store",
		);
		expect(response.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
		expect(log).toHaveBeenCalledWith(
			"GET /movies/tmdb/0 request_id=request-123 -> 404",
		);
		log.mockRestore();
	});
});

const catalogueErrorCases: [Error, number, string][] = [
	...[401, 403, 422, 429, 503].map<[Error, number, string]>((status) => [
		tmdbErrorForResponse(new Response(null, { status }), "Episode not found"),
		500,
		"Internal server error",
	]),
	[
		tmdbErrorForResponse(
			new Response(null, { status: 404 }),
			"Episode not found",
		),
		404,
		"Episode not found",
	],
	[
		tmdbErrorForResponse(
			new Response(null, { status: 404 }),
			"Season not found",
		),
		404,
		"Season not found",
	],
	[
		new TmdbServiceError("upstream private details", 503),
		500,
		"Internal server error",
	],
	[new Error("private details"), 500, "Internal server error"],
];
it.each(catalogueErrorCases)(
	"maps catalogue errors at the HTTP boundary: %s",
	(error, status, message) => {
		const warn = vi
			.spyOn(Logger.prototype, "warn")
			.mockImplementation(() => {});
		const logError = vi
			.spyOn(Logger.prototype, "error")
			.mockImplementation(() => {});
		const response = {
			setHeader: vi.fn(),
			status: vi.fn().mockReturnThis(),
			json: vi.fn(),
		};
		const host = {
			switchToHttp: () => ({
				getResponse: () => response,
				getRequest: () => ({
					method: "GET",
					url: "/shows/tmdb/252608/season/2/episode/1",
				}),
			}),
		} as ArgumentsHost;
		new AllExceptionsFilter().catch(error, host);
		expect(response.status).toHaveBeenCalledWith(status);
		expect(response.json).toHaveBeenCalledWith({
			statusCode: status,
			message,
			error: status === 404 ? "Not Found" : "Internal Server Error",
		});
		expect(response.setHeader).toHaveBeenCalledWith(
			"Cache-Control",
			"private, no-store",
		);
		warn.mockRestore();
		logError.mockRestore();
	},
);

it.each([
	[409, "SYNC_BUSY", "SYNC_BUSY"],
	[409, "PRIVATE_UPSTREAM_CODE", undefined],
	[500, "SYNC_BUSY", undefined],
])(
	"only exposes the safe sync busy code on conflicts (%s, %s)",
	(status, code, expected) => {
		const warn = vi
			.spyOn(Logger.prototype, "warn")
			.mockImplementation(() => {});
		const error = vi
			.spyOn(Logger.prototype, "error")
			.mockImplementation(() => {});
		const response = {
			setHeader: vi.fn(),
			status: vi.fn().mockReturnThis(),
			json: vi.fn(),
		};
		const host = {
			switchToHttp: () => ({
				getResponse: () => response,
				getRequest: () => ({ method: "PATCH", url: "/popfeed-sync" }),
			}),
		} as ArgumentsHost;
		new AllExceptionsFilter().catch(
			new HttpException({ message: "Busy", code }, status),
			host,
		);
		expect(response.json.mock.calls[0][0].code).toBe(expected);
		warn.mockRestore();
		error.mockRestore();
	},
);

it.each([
	[429, "tmdb_rate_limit"],
	[503, "tmdb_http_error"],
	[undefined, "tmdb_unavailable"],
] as const)(
	"labels Movie details failures with safe upstream categories (%s)",
	(status, category) => {
		const log = vi
			.spyOn(Logger.prototype, "error")
			.mockImplementation(() => {});
		const response = {
			locals: { requestId: "request-123" },
			setHeader: vi.fn(),
			status: vi.fn().mockReturnThis(),
			json: vi.fn(),
		};
		const host = {
			switchToHttp: () => ({
				getResponse: () => response,
				getRequest: () => ({
					method: "GET",
					url: "/movies/tmdb/792",
					route: { path: "/movies/tmdb/:movieId" },
				}),
			}),
		} as ArgumentsHost;
		const filter = new AllExceptionsFilter();
		const error = new TmdbServiceError("private upstream error", status);
		filter.catch(error, host);
		expect(response.setHeader).toHaveBeenCalledWith(
			"X-Opnshelf-Upstream-Error",
			category,
		);
		expect(response.status).toHaveBeenCalledWith(500);
		expect(response.json).toHaveBeenCalledWith({
			statusCode: 500,
			message: "Internal server error",
			error: "Internal Server Error",
		});
		expect(log.mock.calls[0][0]).toContain(
			`request_id=request-123 -> 500 upstream_category=${category}`,
		);
		log.mockRestore();
	},
);

it("exposes a retry delay only for an explicitly rate-limited PDS write", async () => {
	const log = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		const response = {
			setHeader: vi.fn(),
			status: vi.fn().mockReturnThis(),
			json: vi.fn(),
		};
		const host = {
			switchToHttp: () => ({
				getResponse: () => response,
				getRequest: () => ({ method: "POST", url: "/lists/watchlist/items" }),
			}),
		} as ArgumentsHost;
		const filter = new AllExceptionsFilter();
		const rejection = await withPdsWriteRateLimit(() =>
			Promise.reject({ status: 429, headers: { "retry-after": "900" } }),
		).catch((error: unknown) => error);

		filter.catch(rejection, host);
		expect(response.setHeader).toHaveBeenCalledWith("Retry-After", "900");
		expect(response.status).toHaveBeenCalledWith(429);
		expect(response.json).toHaveBeenCalledWith({
			statusCode: 429,
			code: "PDS_WRITE_RATE_LIMITED",
			message: "Too many writes to your repository. Try again later.",
			error: "Too Many Requests",
		});

		response.setHeader.mockClear();
		filter.catch(new HttpException("Other rate limit", 429), host);
		expect(response.setHeader).not.toHaveBeenCalledWith(
			"Retry-After",
			expect.anything(),
		);
	} finally {
		log.mockRestore();
	}
});
