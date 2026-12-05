import { moviesControllerGetMovieDetailsOptions } from "@opnshelf/api";
import type { QueryClient } from "@tanstack/react-query";

export const movieDetailRouteId = "/movies/$movieId/$movieName/";

type MovieLoaderDiagnostics = {
	movie_loader_runtime: "browser" | "server";
	movie_loader_stage: "before_fetch" | "fetch" | "after_response";
	api_status?: number;
	api_request_id?: string;
	api_content_type?: "json" | "html" | "other" | "missing";
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const browserDiagnostics = new WeakMap<Error, MovieLoaderDiagnostics>();

export async function loadMovieDetails(
	queryClient: QueryClient,
	movieId: string,
) {
	let stage: MovieLoaderDiagnostics["movie_loader_stage"] = "before_fetch";
	let response: Response | undefined;

	const options = moviesControllerGetMovieDetailsOptions({
		path: { movieId },
		fetch: async (input, init) => {
			stage = "fetch";
			response = undefined;
			response = await globalThis.fetch(input, init);
			stage = "after_response";
			return response;
		},
	});
	const queryFn = options.queryFn;
	if (typeof queryFn !== "function") {
		throw new Error("Missing Movie details query function");
	}
	const runtime = typeof window === "undefined" ? "server" : "browser";
	try {
		return await queryClient.ensureQueryData({
			...options,
			queryFn: async (context) => {
				try {
					return await queryFn(context);
				} catch (error) {
					if (!response || response.status < 500 || response.status >= 600) {
						throw error;
					}
					// Sanitize before React Query caches the failure for SSR hydration.
					// This plain object also survives the router's SSR error transport.
					throw {
						statusCode: response.status,
						message: "Internal server error",
						movieLoaderHttpFailure: {
							runtime,
							requestId: safeRequestId(response.headers.get("x-request-id")),
							contentType: responseContentType(response),
							category: movieErrorCategory(
								response.headers.get("x-opnshelf-upstream-error"),
							),
						},
					};
				}
			},
		});
	} catch (error) {
		if (error instanceof SyntaxError) {
			const diagnostics: MovieLoaderDiagnostics = {
				movie_loader_runtime: runtime,
				movie_loader_stage: stage,
			};
			if (response) {
				const requestId = safeRequestId(response.headers.get("x-request-id"));
				if (requestId) diagnostics.api_request_id = requestId;
				diagnostics.api_status = response.status;
				diagnostics.api_content_type = responseContentType(response);
			}
			if (diagnostics.movie_loader_runtime === "server") {
				// TanStack's SSR error serializer only sends the message to the browser.
				console.warn("movie_loader_syntax_error", {
					...diagnostics,
					release: webRelease(),
				});
			} else if (!browserDiagnostics.has(error)) {
				browserDiagnostics.set(error, diagnostics);
			}
		}
		throw error;
	}
}

export function movieBoundaryDiagnostics(routeId: string, error: unknown) {
	if (routeId !== movieDetailRouteId) return {};
	const http = movieHttpDiagnostics(error);
	if (http) return { ...http, release: webRelease() };
	if (
		!(error instanceof Error) ||
		(!(error instanceof SyntaxError) &&
			error.message !== "Unexpected end of input")
	) {
		return {};
	}
	return {
		release: webRelease(),
		...(browserDiagnostics.get(error) ?? {
			movie_loader_stage: "unattributed",
		}),
	};
}

function safeRequestId(value: unknown) {
	return typeof value === "string" && UUID.test(value) ? value : undefined;
}

function movieErrorCategory(value: unknown) {
	switch (value) {
		case "tmdb_rate_limit":
		case "tmdb_http_error":
		case "tmdb_unavailable":
			return value;
		default:
			return "unclassified";
	}
}

function movieHttpDiagnostics(error: unknown) {
	if (typeof error !== "object" || error === null) return;
	const { statusCode, movieLoaderHttpFailure } = error as Record<
		string,
		unknown
	>;
	if (
		typeof statusCode !== "number" ||
		!Number.isInteger(statusCode) ||
		statusCode < 500 ||
		statusCode >= 600 ||
		typeof movieLoaderHttpFailure !== "object" ||
		movieLoaderHttpFailure === null
	)
		return;
	const { runtime, requestId, contentType, category } =
		movieLoaderHttpFailure as Record<string, unknown>;
	if (runtime !== "browser" && runtime !== "server") return;
	const id = safeRequestId(requestId);
	return {
		movie_loader_runtime: runtime,
		movie_loader_stage: "after_response",
		api_status: statusCode,
		...(id ? { api_request_id: id } : {}),
		api_content_type:
			contentType === "json" ||
			contentType === "html" ||
			contentType === "missing"
				? contentType
				: "other",
		api_error_category: movieErrorCategory(category),
	};
}

function webRelease(): string | undefined {
	const release = import.meta.env.VITE_RELEASE_SHA;
	return typeof release === "string" && /^[a-f0-9]{7,40}$/i.test(release)
		? release
		: undefined;
}

function responseContentType(
	response: Response,
): MovieLoaderDiagnostics["api_content_type"] {
	const mime = response.headers
		.get("content-type")
		?.split(";")[0]
		?.trim()
		.toLowerCase();
	if (!mime) return "missing";
	if (mime === "application/json" || mime.endsWith("+json")) return "json";
	if (mime === "text/html") return "html";
	return "other";
}
