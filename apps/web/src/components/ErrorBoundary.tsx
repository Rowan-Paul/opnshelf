import { getHttpStatus } from "@opnshelf/api";
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { AlertTriangle, ArrowLeft, Home, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect } from "react";
import { posthog } from "#/integrations/posthog/provider";
import {
	movieBoundaryDiagnostics,
	movieDetailRouteId,
} from "#/lib/movie-loader-diagnostics";
import { buildMovieUrl, buildShowUrl } from "#/lib/url-utils";

interface ErrorComponentProps {
	// The router types thrown values as unknown: anything can be thrown.
	error?: unknown;
}

const RETRY_BUTTON_ID = "error-try-again";

// The router mounts the error page anew during a retry, so what has to outlive
// one instance is kept here.
const retryingRouters = new WeakSet<object>();
const reportedErrors = new WeakSet<object>();
/** The page whose Try Again button had focus when it was replaced. */
let focusedRetryPage: string | undefined;

/**
 * A retry replaces the pressed button, with the page or with a new error page.
 * Keep a keyboard user in place, unless they moved focus in the meantime.
 */
function restoreFocus() {
	if (document.activeElement && document.activeElement !== document.body)
		return;
	(
		document.getElementById(RETRY_BUTTON_ID) ??
		document.querySelector<HTMLElement>("main")
	)?.focus({ preventScroll: true });
}

export function DefaultErrorComponent({ error: thrown }: ErrorComponentProps) {
	const router = useRouter();
	const isLoading = useRouterState({ select: (state) => state.isLoading });
	const isRetrying = isLoading && retryingRouters.has(router);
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
		if (typeof thrown === "object" && thrown !== null) {
			if (reportedErrors.has(thrown)) return;
			reportedErrors.add(thrown);
		}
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

	useLayoutEffect(() => {
		const page = router.latestLocation.href;
		if (focusedRetryPage === page) restoreFocus();
		focusedRetryPage = undefined;
		return () => {
			if (document.activeElement?.id === RETRY_BUTTON_ID)
				focusedRetryPage = page;
		};
	}, [router]);

	const handleRetry = async () => {
		if (retryingRouters.has(router)) return;
		// Browsers cache rejected module imports. Resetting the route cannot fetch
		// a new asset manifest after a deploy; a user-requested reload can.
		if (
			error &&
			/error loading dynamically imported module|Failed to fetch dynamically imported module|Importing a module script failed/.test(
				error.message,
			)
		) {
			window.location.reload();
			return;
		}
		// The boundary's own reset() only renders the route again. The router still
		// holds the failed load, so it would throw the same error straight back.
		const page = router.latestLocation.href;
		retryingRouters.add(router);
		try {
			// Without `sync`, a page that loaded but failed to render reloads in the
			// background, and this resolves before the loaders are done.
			await router.invalidate({ sync: true });
		} finally {
			retryingRouters.delete(router);
			if (router.latestLocation.href === page) restoreFocus();
		}
	};

	return (
		<div className="container-app flex min-h-[60vh] flex-col items-center justify-center py-16 text-center">
			{/* Error Icon */}
			<div className="mb-6 flex h-20 w-20 items-center justify-center rounded-2xl bg-red-50 dark:bg-red-950/20">
				<AlertTriangle className="size-10 text-destructive" />
			</div>

			{/* Announces a new failure, but not the old one while a retry runs. */}
			<div role={isRetrying ? undefined : "alert"}>
				<h1 className="mb-3 text-(--foreground) text-display-2">
					Something went wrong
				</h1>
				<p className="mb-8 max-w-md text-(--foreground-muted) text-lg">
					{error?.message ||
						"We encountered an unexpected error. Please try again or go back to the home page."}
				</p>
			</div>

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
					id={RETRY_BUTTON_ID}
					onClick={handleRetry}
					// Not `disabled`: that would drop keyboard focus mid-retry.
					aria-disabled={isRetrying}
					className="inline-flex items-center justify-center gap-2 rounded-md bg-(--accent) px-6 py-3 font-medium text-[#3f2e00] text-sm transition-colors hover:bg-(--accent-hover)"
				>
					<RefreshCw
						className={`size-4 ${isRetrying ? "motion-safe:animate-spin" : ""}`}
					/>
					{isRetrying ? "Trying again…" : "Try Again"}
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
