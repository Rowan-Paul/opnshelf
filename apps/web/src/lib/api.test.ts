// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
	configureApiClient: vi.fn(),
	client: {
		interceptors: { request: { use: vi.fn() }, error: { use: vi.fn() } },
	},
	setDeviceIdentity: vi.fn(),
	setOnUnauthorized: vi.fn(),
}));

vi.mock("@opnshelf/api", () => apiMocks);
vi.mock("./device", () => ({
	browserDeviceIdentity: vi.fn(() => ({ id: "device-a", platform: "web" })),
}));
vi.mock("@tanstack/react-start", () => ({
	createIsomorphicFn: () => ({
		server: () => ({ client: (clientFn: () => unknown) => clientFn }),
	}),
}));
vi.mock("@tanstack/react-start/server", () => ({
	getRequestHeader: vi.fn(),
}));
vi.mock("#/env", () => ({
	env: { VITE_API_URL: "https://api.example.test" },
}));

describe("setupApiClient", () => {
	beforeEach(() => {
		vi.resetModules();
		apiMocks.configureApiClient.mockClear();
		apiMocks.client.interceptors.request.use.mockClear();
		apiMocks.client.interceptors.error.use.mockClear();
		apiMocks.setDeviceIdentity.mockClear();
		apiMocks.setOnUnauthorized.mockClear();
	});

	it("configures the stable API URL once without registering a callback", async () => {
		const { setupApiClient } = await import("./api");

		expect(setupApiClient()).toEqual({
			apiUrl: "https://api.example.test",
		});
		expect(setupApiClient()).toEqual({
			apiUrl: "https://api.example.test",
		});

		expect(apiMocks.configureApiClient).toHaveBeenCalledTimes(1);
		expect(apiMocks.configureApiClient).toHaveBeenCalledWith(
			"https://api.example.test",
		);
		expect(apiMocks.setOnUnauthorized).not.toHaveBeenCalled();
	});

	it("claims this browser as a device and installs Watch correlation once", async () => {
		const { setupApiClient } = await import("./api");

		setupApiClient();
		setupApiClient();

		expect(apiMocks.setDeviceIdentity).toHaveBeenCalledTimes(1);
		expect(apiMocks.client.interceptors.request.use).toHaveBeenCalledTimes(2);
		expect(apiMocks.client.interceptors.error.use).toHaveBeenCalledOnce();
		expect(apiMocks.setDeviceIdentity).toHaveBeenCalledWith({
			id: "device-a",
			platform: "web",
		});
	});
});

describe("hasSessionCookie", () => {
	it("finds the current host-only session cookie among others", async () => {
		const { hasSessionCookie } = await import("./api");

		expect(hasSessionCookie("theme=dark; opnshelf_session=abc; ph=1")).toBe(
			true,
		);
	});

	it("still accepts the legacy parent-domain cookie", async () => {
		const { hasSessionCookie } = await import("./api");

		expect(hasSessionCookie("session=abc")).toBe(true);
	});

	it("ignores an empty value and unrelated cookies", async () => {
		const { hasSessionCookie } = await import("./api");

		expect(hasSessionCookie("opnshelf_session=; theme=dark")).toBe(false);
		expect(hasSessionCookie("opnshelf_session_hint=1; theme=dark")).toBe(false);
	});

	it("is false without a Cookie header", async () => {
		const { hasSessionCookie } = await import("./api");

		expect(hasSessionCookie(undefined)).toBe(false);
		expect(hasSessionCookie("")).toBe(false);
	});
});
