import { getHttpStatus } from "@opnshelf/api";
import { Link, useRouter } from "@tanstack/react-router";
import { AlertTriangle, ArrowLeft, Home, RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { posthog } from "#/integrations/posthog/provider";
import {
	movieBoundaryDiagnostics,
	movieDetailRouteId,
} from "#/lib/movie-loader-diagnostics";
import { buildMovieUrl, buildShowUrl } from "#/lib/url-utils";

interface ErrorComponentProps {
	// The router types thrown values as unknown: anything can be thrown.
	error?: unknown;
	reset?: () => void;
}

export function DefaultErrorComponent({
	error: thrown,
	reset,
}: ErrorComponentProps) {
	const router = useRouter();
	const error = thrown instanceof Error ? thrown : undefined;
	// Do not send the browser URL: slugs, private routes and query strings
	// can all contain user data. Only known public catalogue IDs get a link.
	const match = router.state.matches.at(-1);
	const routeId = match?.routeId ?? "__root__";
	const params = match?.params as Record<string, unknown> | undefined;
	const movieId = params?.movieId;
	const showId = params?.showId;
	const publicId = (id: unknown): id is string =>
		typeof id === "string" && /^[1-9][0-9]{0,9}$/.test(id);
	const pagePath =
		(routeId === movieDetailRouteId ||
			routeId === "/movies/$movieId/$movieName/credits") &&
		publicId(movieId)
			? `${buildMovieUrl(movieId, "")}${routeId === movieDetailRouteId ? "" : "/credits"}`
			: routeId === "/shows/$showId/$showName/" && publicId(showId)
				? buildShowUrl(showId, "")
				: undefined;
	const status = getHttpStatus(thrown);

	useEffect(() => {
		if (thrown) {
			posthog.captureException(thrown, {
				error_boundary: "tanstack_router",
				route_template: routeId,
				...(pagePath ? { page_url: `https://opnshelf.xyz${pagePath}` } : {}),
				...(status === undefined ? {} : { http_status: status }),
				...movieBoundaryDiagnostics(routeId, thrown),
				$issue_name: `Page failed: ${routeId}${status === undefined ? "" : ` (HTTP ${status})`}`,
			});
		}
	}, [thrown, routeId, pagePath, status]);

	const handleRetry = () => {
		// Browsers cache rejected module imports. Resetting the route cannot fetch
		// a new asset manifest after a deploy; a user-requested reload can.
		if (
			error &&
			/error loading dynamically imported module|Failed to fetch dynamically imported module|Importing a module script failed/.test(
				error.message,
			)
		) {
			window.location.reload();
		} else if (reset) {
			reset();
		} else {
			router.invalidate();
		}
	};

	return (
		<div className="container-app flex min-h-[60vh] flex-col items-center justify-center py-16 text-center">
			{/* Error Icon */}
			<div className="mb-6 flex h-20 w-20 items-center justify-center rounded-2xl bg-red-50 dark:bg-red-950/20">
				<AlertTriangle className="size-10 text-destructive" />
			</div>

			{/* Error Title */}
			<h1 className="mb-3 text-(--foreground) text-display-2">
				Something went wrong
			</h1>

			{/* Error Description */}
			<p className="mb-8 max-w-md text-(--foreground-muted) text-lg">
				{error?.message ||
					"We encountered an unexpected error. Please try again or go back to the home page."}
			</p>

			{/* Error Details (only in development) */}
			{import.meta.env.DEV && error?.stack && (
				<div className="mb-8 max-w-2xl overflow-auto rounded-lg border border-red-200 bg-red-50 p-4 text-left dark:border-red-900 dark:bg-red-950/20">
					<p className="mb-2 font-semibold text-red-700 text-sm dark:text-red-400">
						Stack trace:
					</p>
					<pre className="text-destructive text-xs dark:text-red-300">
						{error.stack}
					</pre>
				</div>
			)}

			{/* Action Buttons */}
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center">
				<button
					type="button"
					onClick={handleRetry}
					className="inline-flex items-center justify-center gap-2 rounded-md bg-(--accent) px-6 py-3 font-medium text-[#3f2e00] text-sm transition-colors hover:bg-(--accent-hover)"
				>
					<RefreshCw className="size-4" />
					Try Again
				</button>

				<Link
					to="/"
					className="inline-flex items-center justify-center gap-2 rounded-md border border-(--border) bg-(--background-elevated) px-6 py-3 font-medium text-(--foreground) text-sm transition-colors hover:border-(--border-strong) hover:bg-(--background-subtle)"
				>
					<Home className="size-4" />
					Go Home
				</Link>

				<button
					type="button"
					onClick={() => router.history.back()}
					className="inline-flex items-center justify-center gap-2 rounded-md border border-transparent px-6 py-3 font-medium text-(--foreground-muted) text-sm transition-colors hover:bg-(--background-subtle) hover:text-(--foreground)"
				>
					<ArrowLeft className="size-4" />
					Go Back
				</button>
			</div>
		</div>
	);
}

export function NotFoundComponent() {
	const router = useRouter();

	return (
		<div className="container-app flex min-h-[60vh] flex-col items-center justify-center py-16 text-center">
			{/* 404 Icon */}
			<div className="mb-6 flex h-20 w-20 items-center justify-center rounded-2xl bg-(--accent-subtle)">
				<span className="font-bold text-(--accent-text) text-4xl">404</span>
			</div>

			{/* Title */}
			<h1 className="mb-3 text-(--foreground) text-display-2">
				Page not found
			</h1>

			{/* Description */}
			<p className="mb-8 max-w-md text-(--foreground-muted) text-lg">
				The page you&apos;re looking for doesn&apos;t exist or has been moved.
			</p>

			{/* Action Buttons */}
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center">
				<Link
					to="/"
					className="inline-flex items-center justify-center gap-2 rounded-md bg-(--accent) px-6 py-3 font-medium text-[#3f2e00] text-sm transition-colors hover:bg-(--accent-hover)"
				>
					<Home className="size-4" />
					Go Home
				</Link>

				<button
					type="button"
					onClick={() => router.history.back()}
					className="inline-flex items-center justify-center gap-2 rounded-md border border-(--border) bg-(--background-elevated) px-6 py-3 font-medium text-(--foreground) text-sm transition-colors hover:border-(--border-strong) hover:bg-(--background-subtle)"
				>
					<ArrowLeft className="size-4" />
					Go Back
				</button>
			</div>
		</div>
	);
}

export default DefaultErrorComponent;
