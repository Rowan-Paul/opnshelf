import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	register: vi.fn(),
	PostHog: vi.fn(),
	env: {
		apiUrl: "https://api.opnshelf.xyz",
		posthogApiKey: "test-project-key" as string | undefined,
		posthogHost: "https://eu.i.posthog.com",
	},
}));

vi.mock("posthog-react-native", () => ({ default: mocks.PostHog }));
vi.mock("./env", () => ({ env: mocks.env }));
vi.mock("expo-updates", () => ({
	updateId: "0199f40c-1111-4222-8333-444455556666",
	channel: "production",
	runtimeVersion: "1.2.0",
}));
vi.mock("expo-constants", () => ({
	default: {
		expoConfig: {
			owner: "rowanpaul",
			extra: { eas: { projectId: "87d86952-59ab-4711-9f5f-f9477b2d14f6" } },
		},
	},
}));

beforeEach(() => {
	vi.resetModules();
	mocks.register.mockClear();
	mocks.PostHog.mockReset();
	mocks.PostHog.mockImplementation(function PostHogMock() {
		return { register: mocks.register };
	});
	mocks.env.apiUrl = "https://api.opnshelf.xyz";
	mocks.env.posthogApiKey = "test-project-key";
	vi.stubGlobal("__DEV__", false);
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("PostHog environment isolation", () => {
	it.each([
		"https://api.staging.opnshelf.xyz",
		"http://127.0.0.1:3001",
		"https://api.opnshelf.xyz.example.com",
		"http://api.opnshelf.xyz",
		"invalid-url",
	])("does not construct the SDK for %s even with a real key", async (url) => {
		mocks.env.apiUrl = url;
		const { posthog } = await import("./posthog");
		expect(posthog).toBeNull();
		expect(mocks.PostHog).not.toHaveBeenCalled();
		expect(mocks.register).not.toHaveBeenCalled();
		expect(console.warn).not.toHaveBeenCalled();
	});

	it.each([
		"https://api.opnshelf.xyz",
		"https://api.opnshelf.xyz/",
	])("constructs the SDK for a production build using %s", async (url) => {
		mocks.env.apiUrl = url;
		await import("./posthog");
		expect(mocks.PostHog).toHaveBeenCalledWith(
			"test-project-key",
			expect.objectContaining({ host: mocks.env.posthogHost }),
		);
	});

	it("does not construct the SDK in development with production config", async () => {
		vi.stubGlobal("__DEV__", true);
		const { posthog } = await import("./posthog");
		expect(posthog).toBeNull();
		expect(mocks.PostHog).not.toHaveBeenCalled();
	});

	it.each([
		undefined,
		"",
		"   ",
		"phc_your_api_key_here",
	])("disables analytics with an absent or placeholder key (%s)", async (key) => {
		mocks.env.posthogApiKey = key;
		const { posthog } = await import("./posthog");
		expect(posthog).toBeNull();
		expect(mocks.PostHog).not.toHaveBeenCalled();
		expect(console.warn).toHaveBeenCalledOnce();
	});
});

describe("PostHog release tagging", () => {
	it("registers the EAS release as super properties on every event", async () => {
		await import("./posthog");
		expect(mocks.register).toHaveBeenCalledOnce();
		expect(mocks.register).toHaveBeenCalledWith({
			"eas/update_id": "0199f40c-1111-4222-8333-444455556666",
			"eas/channel": "production",
			"eas/runtime_version": "1.2.0",
			"eas/project_id": "87d86952-59ab-4711-9f5f-f9477b2d14f6",
			"eas/account": "rowanpaul",
		});
	});
});

describe("PostHog exception titles", () => {
	it("names exceptions from their captured message, including categorical mutation reports", async () => {
		await import("./posthog");
		const { describeMutationFailure } = await import("@opnshelf/api");
		const beforeSend = mocks.PostHog.mock.calls[0][1].before_send;
		const report = describeMutationFailure(
			new Error("private server response"),
			["updateProfile"],
		);
		expect(report).not.toBeNull();
		for (const message of ["Internal server error", report?.error.message]) {
			const event = {
				event: "$exception",
				properties: { $exception_list: [{ type: "Error", value: message }] },
			};
			expect(beforeSend(event).properties.$issue_name).toBe(message);
			expect(JSON.stringify(event)).not.toContain("private server response");
		}
	});
});

describe("Mutation failure grouping", () => {
	it("fingerprints each report by mutation key and status, not by its shared stack", async () => {
		const { describeMutationFailure } = await import("@opnshelf/api");
		const show = describeMutationFailure({ status: 500 }, [
			"shows",
			"124101",
			"markShowWatched",
		]);
		const trakt = describeMutationFailure({ status: 400 }, [
			"trakt-sync",
			"issues",
			"resolve",
		]);
		expect(show?.properties.$exception_fingerprint).toBe(
			"MutationFailedError: shows/markShowWatched failed with HTTP 500",
		);
		expect(trakt?.properties.$exception_fingerprint).not.toBe(
			show?.properties.$exception_fingerprint,
		);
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
		await import("./posthog");
		const beforeSend = mocks.PostHog.mock.calls[0][1].before_send;
		expect(beforeSend({ event: "$exception", properties })).toBeNull();
	});

	it("drops categorical mutation 429 reports but keeps 500 reports", async () => {
		await import("./posthog");
		const beforeSend = mocks.PostHog.mock.calls[0][1].before_send;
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
		await import("./posthog");
		const beforeSend = mocks.PostHog.mock.calls[0][1].before_send;
		expect(beforeSend(event)).not.toBeNull();
	});
});

it("tags product events and strips inherited URL fields", async () => {
	await import("./posthog");
	const beforeSend = mocks.PostHog.mock.calls[0][1].before_send;
	expect(
		beforeSend({
			event: "integration_connected",
			properties: {
				provider: "popfeed",
				$current_url: "opnshelf://auth/complete?code=private",
				$pathname: "/private",
				$referrer: "private",
			},
		}),
	).toEqual({
		event: "integration_connected",
		properties: { provider: "popfeed", platform: "mobile" },
	});
});

it("strips the link the app was opened with", async () => {
	await import("./posthog");
	const beforeSend = mocks.PostHog.mock.calls[0][1].before_send;
	expect(
		beforeSend({
			event: "Application Opened",
			properties: {
				from_background: false,
				url: "opnshelf://auth/complete?code=private",
			},
		}).properties,
	).toEqual({ from_background: false, platform: "mobile" });
});

it("adds the current page to events that do not name one", async () => {
	const { setAnalyticsPage } = await import("./posthog");
	const beforeSend = mocks.PostHog.mock.calls[0][1].before_send;
	setAnalyticsPage("/profile/*");
	expect(
		beforeSend({ event: "user_followed", properties: {} }).properties,
	).toEqual({ platform: "mobile", page: "/profile/*" });
	expect(
		beforeSend({ event: "$screen", properties: { page: "/search" } }).properties
			.page,
	).toBe("/search");
});
