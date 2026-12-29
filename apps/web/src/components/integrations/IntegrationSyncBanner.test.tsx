import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntegrationSyncBanner } from "./IntegrationSyncBanner";

const mockPathname = vi.fn(() => "/");
const mockUseAuth = vi.fn();
const mockUseSyncQuery = vi.fn();
vi.mock("#/lib/auth-context", () => ({ useAuth: () => mockUseAuth() }));
// One status per Integration, in INTEGRATIONS order: Trakt, Popfeed, Bingers.
const mockOthers = vi.fn((): unknown[] => [
	{ data: undefined },
	{ data: undefined },
]);
vi.mock("@tanstack/react-query", () => ({
	useQueries: () => [mockUseSyncQuery(), ...mockOthers()],
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		params,
	}: {
		children: React.ReactNode;
		to: string;
		params: { provider: string };
	}) => <a href={to.replace("$provider", params.provider)}>{children}</a>,
	useLocation: () => ({ pathname: mockPathname() }),
}));
describe("IntegrationSyncBanner", () => {
	beforeEach(() => {
		mockUseAuth.mockReturnValue({ isAuthenticated: true });
		mockUseSyncQuery.mockReturnValue({ data: undefined });
	});
	afterEach(() => {
		cleanup();
		mockOthers.mockReset();
		mockOthers.mockReturnValue([{ data: undefined }, { data: undefined }]);
	});
	it("reports a Popfeed problem, ahead of Trakt still catching up", () => {
		mockUseSyncQuery.mockReturnValue({
			data: { status: "active", remaining: 15 },
		});
		mockOthers.mockReturnValue([
			{ data: { status: "active", remaining: 0, needsAttention: 2 } },
			{ data: undefined },
		]);
		render(<IntegrationSyncBanner />);
		const link = screen.getByRole("link", {
			name: /2 Popfeed items need your attention.*Review/,
		});
		expect(link.getAttribute("href")).toBe("/integrations/popfeed/attention");
		expect(screen.queryByText(/Syncing with Trakt/)).toBeNull();
	});
	it("does not point at the review page from the review page", () => {
		mockUseSyncQuery.mockReturnValue({
			data: { status: "active", remaining: 0, needsAttention: 2 },
		});
		mockPathname.mockReturnValueOnce("/integrations/trakt/attention/");
		expect(render(<IntegrationSyncBanner />).container.firstChild).toBeNull();
	});
	it("reports Bingers reconnecting when nothing else needs the User", () => {
		mockOthers.mockReturnValue([
			{ data: undefined },
			{ data: { status: "reconnect", remaining: 0, lastError: "Reconnect." } },
		]);
		render(<IntegrationSyncBanner />);
		expect(
			screen.getByRole("link", { name: /Bingers sync error/ }),
		).toBeTruthy();
	});
	it("renders nothing when logged out", () => {
		mockUseAuth.mockReturnValue({ isAuthenticated: false });
		mockUseSyncQuery.mockReturnValue({ data: { status: "preparing" } });
		expect(render(<IntegrationSyncBanner />).container.firstChild).toBeNull();
	});
	describe("Trakt Sync catch-up", () => {
		const sync = (overrides: Record<string, unknown>) => ({
			data: { status: "active", remaining: 0, ...overrides },
		});
		it("shows a sync error instead of comparison progress", () => {
			mockUseSyncQuery.mockReturnValue(
				sync({
					status: "preparing",
					lastError: "Trakt could not finish the request.",
				}),
			);
			render(<IntegrationSyncBanner />);
			expect(
				screen.getByRole("link", { name: /Trakt sync error.*View details/ }),
			).toBeTruthy();
			expect(screen.queryByText(/Comparing with Trakt/)).toBeNull();
			expect(screen.queryByRole("progressbar")).toBeNull();
			expect(
				screen.queryByText(/Trakt could not finish the request/),
			).toBeNull();
		});
		it("shows Needs attention while other records catch up", () => {
			mockUseSyncQuery.mockReturnValue(
				sync({ remaining: 15, needsAttention: 1 }),
			);
			render(<IntegrationSyncBanner />);
			expect(
				screen.getByRole("link", {
					name: /1 Trakt item needs your attention.*Review/,
				}),
			).toBeTruthy();
			expect(screen.queryByText(/Syncing with Trakt/)).toBeNull();
		});

		it("shows progress while sync works through a backlog", () => {
			mockUseSyncQuery.mockReturnValue(sync({ remaining: 15, progress: 40 }));
			render(<IntegrationSyncBanner />);
			expect(screen.getByText(/Syncing with Trakt — 40%/)).toBeTruthy();
		});

		it.each([
			0, 40,
		])("shows the app-wide remaining count without an estimated percentage (%s)", (progress) => {
			const remaining = 30_000 - (30_000 * progress) / 100;
			mockUseSyncQuery.mockReturnValue(
				sync({
					configured: true,
					watches: true,
					direction: "inbound",
					historyScope: "all",
					catchUpTotal: 30_000,
					remaining,
					progress,
				}),
			);
			render(<IntegrationSyncBanner />);
			const link = screen.getByRole("link", { name: /Trakt.*View details/i });
			expect(link.getAttribute("href")).toBe("/integrations/trakt");
			expect(link.textContent).toContain(remaining.toLocaleString("en-US"));
			expect(screen.queryByRole("progressbar")).toBeNull();
		});

		it("keeps the import progress visible while Trakt waits to retry", () => {
			mockUseSyncQuery.mockReturnValue(
				sync({
					configured: true,
					watches: true,
					direction: "inbound",
					historyScope: "all",
					catchUpTotal: 30_000,
					remaining: 300,
					progress: 99,
					syncState: "waiting",
					lastError: "Trakt rate limit reached.",
					rateLimited: true,
				}),
			);
			render(<IntegrationSyncBanner />);
			expect(
				screen.getByRole("link", {
					name: /Trakt import hit a rate limit.*300/,
				}),
			).toBeTruthy();
			expect(screen.queryByRole("progressbar")).toBeNull();
		});

		it("separates remaining items from review items", () => {
			mockUseSyncQuery.mockReturnValue(
				sync({
					configured: true,
					watches: true,
					direction: "inbound",
					historyScope: "all",
					catchUpTotal: 30_000,
					remaining: 18_000,
					progress: 40,
					needsAttention: 2,
				}),
			);
			render(<IntegrationSyncBanner />);
			expect(
				screen.getByRole("link", {
					name: /Trakt import.*18,000 items left.*2 items need attention/,
				}),
			).toBeTruthy();
			expect(screen.queryByRole("progressbar")).toBeNull();
		});

		it("refreshes elapsed time when the poll succeeds with identical data", () => {
			const result = sync({
				configured: true,
				watches: true,
				direction: "inbound",
				historyScope: "all",
				catchUpTotal: 30_000,
				remaining: 18_000,
				catchUpStartedAt: "2026-12-19T20:00:00Z",
			});
			mockUseSyncQuery.mockReturnValue({
				...result,
				dataUpdatedAt: Date.parse("2026-12-19T20:12:59Z"),
			});
			const { rerender } = render(<IntegrationSyncBanner />);
			expect(screen.getByRole("link", { name: /12 min elapsed/ })).toBeTruthy();
			mockUseSyncQuery.mockReturnValue({
				...result,
				dataUpdatedAt: Date.parse("2026-12-19T20:13:04Z"),
			});
			rerender(<IntegrationSyncBanner />);
			expect(screen.getByRole("link", { name: /13 min elapsed/ })).toBeTruthy();
		});

		it("expires a stale retry label even when polling stops updating", () => {
			vi.useFakeTimers();
			try {
				vi.setSystemTime(new Date("2026-12-19T20:12:59Z"));
				mockUseSyncQuery.mockReturnValue({
					...sync({
						configured: true,
						watches: true,
						direction: "inbound",
						historyScope: "all",
						catchUpTotal: 30_000,
						remaining: 18_000,
						syncState: "waiting",
						rateLimited: true,
						nextCheckAt: "2026-12-19T20:13:00Z",
					}),
					dataUpdatedAt: Date.parse("2026-12-19T20:12:50Z"),
					isRefetchError: true,
				});
				render(<IntegrationSyncBanner />);
				expect(screen.getByText(/Retry scheduled for/)).toBeTruthy();
				act(() => vi.advanceTimersByTime(1_000));
				expect(screen.queryByText(/Retry scheduled for/)).toBeNull();
				expect(screen.getByText(/Retries automatically/)).toBeTruthy();
			} finally {
				vi.useRealTimers();
			}
		});

		it("shows the first comparison", () => {
			mockUseSyncQuery.mockReturnValue(sync({ status: "preparing" }));
			render(<IntegrationSyncBanner />);
			expect(screen.getByText(/Comparing with Trakt/)).toBeTruthy();
			expect(screen.queryByRole("progressbar")).toBeNull();
		});

		it("renders nothing once sync has caught up", () => {
			mockUseSyncQuery.mockReturnValue(sync({}));
			const { container } = render(<IntegrationSyncBanner />);
			expect(container.firstChild).toBeNull();
		});
	});
});
