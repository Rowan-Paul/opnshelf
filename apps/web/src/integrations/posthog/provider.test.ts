import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));
vi.mock("posthog-js", () => ({
	default: {
		init: mocks.init,
		capture: mocks.capture,
		startExceptionAutocapture: vi.fn(),
	},
}));

beforeEach(() => {
	vi.resetModules();
	mocks.init.mockClear();
	mocks.capture.mockClear();
	vi.stubGlobal("window", {
		location: { hostname: "opnshelf.xyz", pathname: "/" },
	});
	vi.stubEnv("VITE_POSTHOG_KEY", "test-project-key");
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("PostHog lazy loading", () => {
	it("replays calls made before posthog-js loads, after it is initialised", async () => {
		const { posthog, posthogLoaded } = await import("./provider");
		posthog.capture("watch_logged", { media_type: "movie" });
		expect(mocks.capture).not.toHaveBeenCalled();

		await posthogLoaded;
		expect(mocks.init).toHaveBeenCalledBefore(mocks.capture);
		expect(mocks.init.mock.calls[0][1]).toMatchObject({
			autocapture: false,
			capture_heatmaps: false,
			capture_dead_clicks: false,
			disable_session_recording: true,
		});
		expect(mocks.capture).toHaveBeenCalledWith("watch_logged", {
			media_type: "movie",
		});
	});

	it("drops calls off the production origin without loading posthog-js", async () => {
		vi.stubGlobal("window", { location: { hostname: "localhost" } });
		const { posthog, posthogLoaded } = await import("./provider");
		posthog.capture("watch_logged");
		expect(posthogLoaded).toBeUndefined();
		expect(mocks.capture).not.toHaveBeenCalled();
	});
});

describe("PostHog exception titles", () => {
	it("keeps categorical pageview location while redacting other event URLs", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const pageview = beforeSend({
			event: "$pageview",
			properties: {
				$current_url: "https://opnshelf.xyz",
				$pathname: "/movies",
				$referrer: "https://example.com/private",
				title: "A different page | Opnshelf",
				resolved_page_title: "Love (2015) | Movies | Opnshelf",
			},
		});
		expect(pageview.properties).toEqual({
			platform: "web",
			$current_url: "https://opnshelf.xyz",
			$pathname: "/movies",
			title: "Love (2015) | Movies | Opnshelf",
		});
	});

	// Field names as posthog-js 1.438 sends them, checked against the real SDK.
	it("strips the addresses the SDK adds to the session, the person and web vitals", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const secret = "https://opnshelf.xyz/search?q=private";
		const person = {
			$initial_current_url: secret,
			$initial_pathname: "/private",
			$initial_referrer: secret,
			$initial_referring_domain: "example.com",
			$current_url: secret,
			$pathname: "/private",
			$referrer: secret,
		};
		const event = beforeSend({
			event: "$web_vitals",
			properties: {
				$session_entry_url: secret,
				$session_entry_pathname: "/private",
				$session_entry_referrer: secret,
				$session_entry_referring_domain: "example.com",
				$prev_pageview_pathname: "/private",
				$referring_domain: "example.com",
				$set_once: { ...person },
				$web_vitals_LCP_value: 12,
				$web_vitals_LCP_event: {
					name: "LCP",
					value: 12,
					$current_url: secret,
					navigationURL: secret,
					attribution: { url: secret, timeToFirstByte: 3 },
				},
			},
			$set: { ...person },
			$set_once: { ...person },
		});
		expect(event).toEqual({
			event: "$web_vitals",
			properties: {
				platform: "web",
				$session_entry_referring_domain: "example.com",
				$referring_domain: "example.com",
				$set_once: { $initial_referring_domain: "example.com" },
				$web_vitals_LCP_value: 12,
				$web_vitals_LCP_event: {
					name: "LCP",
					value: 12,
					attribution: { timeToFirstByte: 3 },
				},
			},
			$set: { $initial_referring_domain: "example.com" },
			$set_once: { $initial_referring_domain: "example.com" },
		});
	});

	it("drops the SDK's own rate-limit warning, whose text holds the address", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		expect(
			beforeSend({
				event: "$$client_ingestion_warning",
				properties: {
					$$client_ingestion_warning_message:
						"triggered on https://opnshelf.xyz/profile/private",
				},
			}),
		).toBeNull();
	});

	it("adds the current page to events that do not name one", async () => {
		const provider = await import("./provider");
		await provider.posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		provider.setAnalyticsPage("/profile/*");
		expect(
			beforeSend({ event: "user_followed", properties: {} }).properties,
		).toEqual({ platform: "web", page: "/profile/*" });
		expect(
			beforeSend({ event: "$pageview", properties: { page: "/search" } })
				.properties.page,
		).toBe("/search");
	});

	it("drops the document title when the tracker did not supply one", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const event = beforeSend({
			event: "$pageview",
			properties: { $pathname: "/search", title: "private query | Opnshelf" },
		});
		expect(event.properties).toEqual({ platform: "web", $pathname: "/search" });
	});

	it("keeps the rebuilt show link but strips browser URLs from show 404 events", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const event = beforeSend({
			event: "show_page_not_found",
			properties: {
				show_url: "https://opnshelf.xyz/shows/32637/-",
				$current_url: "https://opnshelf.xyz/shows/32637/private?token=secret",
				$pathname: "/shows/32637/private",
				$referrer: "https://example.com/private",
			},
		});
		expect(event.properties).toEqual({
			platform: "web",
			show_url: "https://opnshelf.xyz/shows/32637/-",
		});
	});

	it("uses the captured message as the issue title without changing grouping or URL redaction", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const exception = {
			type: "Error",
			value: "Internal server error",
		};
		const event = beforeSend({
			event: "$exception",
			properties: {
				$exception_list: [exception],
				$exception_fingerprint: "existing-fingerprint",
				$current_url: "https://opnshelf.xyz/private",
				$pathname: "/private",
				$referrer: "https://example.com/private",
			},
		});
		expect(event.properties).toEqual({
			platform: "web",
			$exception_list: [exception],
			$exception_fingerprint: "existing-fingerprint",
			$issue_name: "Internal server error",
		});
	});

	it.each([
		undefined,
		null,
		[],
		[{}],
		[{ value: 123 }],
		[{ value: "  " }],
	])("leaves the default title for a missing or malformed message (%j)", async (exceptions) => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const event = {
			event: "$exception",
			properties: { $exception_list: exceptions },
		};
		expect(beforeSend(event).properties).not.toHaveProperty("$issue_name");
	});

	it("preserves explicit titles, ordinary events and dropped events", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const properties = {
			$issue_name: "Custom title",
			$exception_list: [{ value: "Message" }],
		};
		expect(
			beforeSend({ event: "$exception", properties }).properties.$issue_name,
		).toBe("Custom title");
		const ordinary = { event: "watch_logged", properties: {} };
		expect(beforeSend(ordinary)).toEqual(ordinary);
		expect(beforeSend(null)).toBeNull();
	});

	it("trims and limits titles to PostHog's 255 characters", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const event = beforeSend({
			event: "$exception",
			properties: { $exception_list: [{ value: `  ${"x".repeat(300)}  ` }] },
		});
		expect(event.properties.$issue_name).toBe("x".repeat(255));
	});

	it("keeps the title valid Unicode when the limit falls inside a character", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const event = beforeSend({
			event: "$exception",
			properties: {
				$exception_list: [{ value: `${"x".repeat(254)}\u{1f600}x` }],
			},
		});
		expect(event.properties.$issue_name).toBe("x".repeat(254));
	});
});

describe("PostHog rate-limit filtering", () => {
	it.each([
		{ http_status: 429 },
		{ http_status: "429" },
		{
			$exception_list: [
				{ type: "Error", value: "ThrottlerException: Too Many Requests" },
			],
		},
		{
			$exception_list: [
				{ type: "ThrottlerException", value: "Request throttled" },
			],
		},
		{ $exception_list: [{ type: "Error", value: "Too Many Requests" }] },
		{
			$exception_list: [
				{ type: "Error", value: "Minified React error #520" },
				{ type: "Error", value: "ThrottlerException: Too Many Requests" },
			],
		},
	])("drops rate-limit exceptions before sending (%j)", async (properties) => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		expect(beforeSend({ event: "$exception", properties })).toBeNull();
	});

	it("drops categorical mutation 429 reports but keeps 500 reports", async () => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const { describeMutationFailure } = await import("@opnshelf/api");
		for (const status of [429, 500]) {
			const report = describeMutationFailure({ status }, ["updateProfile"]);
			expect(report).not.toBeNull();
			const event = {
				event: "$exception",
				properties: {
					...report?.properties,
					$exception_list: [
						{ type: "MutationFailedError", value: report?.error.message },
					],
				},
			};
			if (status === 429) expect(beforeSend(event)).toBeNull();
			else expect(beforeSend(event)).not.toBeNull();
		}
	});

	it.each([
		{ event: "request_completed", properties: { http_status: 429 } },
		{ event: "$exception", properties: { http_status: 500 } },
		{
			event: "$exception",
			properties: { $exception_list: [{ value: "Internal server error" }] },
		},
		{
			event: "$exception",
			properties: { $exception_list: [{ value: "Minified React error #520" }] },
		},
		{
			event: "$exception",
			properties: { $exception_list: [null, {}, { value: 429 }] },
		},
	])("keeps unrelated events (%j)", async (event) => {
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		expect(beforeSend(event)).not.toBeNull();
	});
});

describe("early hydration diagnostics", () => {
	it.each([
		["/", "home"],
		["/login", "login"],
		["/auth/complete", "auth"],
		["/onboarding", "onboarding"],
		["/movies/123/private-name", "movies"],
		["/private-handle.example", "other"],
	])("categorizes %s without exposing identifiers", async (pathname, category) => {
		vi.stubGlobal("window", {
			location: { hostname: "opnshelf.xyz", pathname },
		});
		await (await import("./provider")).posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const event = beforeSend({
			event: "$exception",
			properties: {
				$exception_list: [
					{
						type: "Error",
						value:
							"Minified React error #418; visit https://react.dev/errors/418?args[]=text&args[]=",
					},
				],
				$pathname: pathname,
				$current_url: `https://opnshelf.xyz${pathname}?token=private`,
			},
		});
		expect(event.properties.hydration_route_section).toBe(category);
		expect(event.properties).not.toHaveProperty("$pathname");
		expect(event.properties).not.toHaveProperty("$current_url");
	});

	it("keeps existing page context and unrelated exceptions unchanged", async () => {
		const provider = await import("./provider");
		await provider.posthogLoaded;
		const beforeSend = mocks.init.mock.calls[0][1].before_send;
		const other = beforeSend({
			event: "$exception",
			properties: { $exception_list: [{ value: "Minified React error #420" }] },
		});
		expect(other.properties).not.toHaveProperty("hydration_route_section");
		provider.setAnalyticsPage("/movies/*/*");
		const tracked = beforeSend({
			event: "$exception",
			properties: {
				$exception_list: [{ value: "Minified React error #418; details" }],
			},
		});
		expect(tracked.properties.page).toBe("/movies/*/*");
		expect(tracked.properties).not.toHaveProperty("hydration_route_section");
	});
});
