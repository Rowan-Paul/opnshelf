import type { SyncStatusDto } from "@opnshelf/api";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TraktHistoryProgress } from "./TraktHistoryProgress";

const active: SyncStatusDto = {
	configured: true,
	status: "active",
	direction: "inbound",
	watches: true,
	ratings: false,
	historyScope: "all",
	publicationConsent: true,
	remaining: 0,
	needsAttention: 0,
	ignored: 0,
	syncState: "idle",
	lastSuccessAt: "2026-12-19T10:00:00Z",
};

afterEach(cleanup);

it("distinguishes reading from transferring, waiting, reviewing and catching up", () => {
	const { rerender } = render(
		<TraktHistoryProgress
			status={{ ...active, status: "preparing", syncState: "running" }}
		/>,
	);
	const panel = screen.getByRole("region", { name: "Trakt import progress" });
	expect(within(panel).getByText("Reading Trakt history")).toBeTruthy();
	expect(within(panel).queryByRole("progressbar")).toBeNull();

	const transfer = {
		...active,
		remaining: 22_500,
		progress: 25,
		needsAttention: 1,
	};
	rerender(<TraktHistoryProgress status={transfer} />);
	expect(within(panel).getByText("Syncing Trakt history")).toBeTruthy();
	expect(
		within(panel).getByText(
			"22,500 items left to sync · 1 item needs attention",
		),
	).toBeTruthy();
	expect(
		within(panel)
			.getByRole("progressbar", { name: "Estimated Trakt import progress" })
			.getAttribute("aria-valuenow"),
	).toBe("25");

	rerender(
		<TraktHistoryProgress status={{ ...transfer, syncState: "waiting" }} />,
	);
	expect(within(panel).getByText("Waiting to retry")).toBeTruthy();
	expect(
		within(panel).getByRole("progressbar").getAttribute("aria-valuenow"),
	).toBe("25");

	rerender(<TraktHistoryProgress status={{ ...active, needsAttention: 1 }} />);
	expect(within(panel).getByText("Trakt history needs review")).toBeTruthy();
	expect(within(panel).queryByRole("progressbar")).toBeNull();

	rerender(<TraktHistoryProgress status={active} />);
	expect(
		within(panel)
			.getByRole("heading", { name: "Trakt history is caught up" })
			.getAttribute("aria-live"),
	).toBe("polite");
});

it("does not claim completion for a first check or promise a percentage from the backlog estimate", () => {
	const { rerender } = render(
		<TraktHistoryProgress
			status={{ ...active, lastSuccessAt: undefined, syncState: "queued" }}
		/>,
	);
	expect(screen.getByText("Trakt sync is queued")).toBeTruthy();
	rerender(<TraktHistoryProgress status={{ ...active, remaining: 30_000 }} />);
	expect(screen.getByText("30,000 items left to sync")).toBeTruthy();
	expect(screen.queryByRole("progressbar")).toBeNull();
});

it.each([
	{ direction: "outbound" },
	{ historyScope: "future" },
	{ watches: false },
	{ status: "paused" },
	{ status: "reconnect" },
] as const)("does not show an import when the connection is out of scope (%j)", (settings) => {
	render(<TraktHistoryProgress status={{ ...active, ...settings }} />);
	expect(
		screen.queryByRole("region", { name: "Trakt import progress" }),
	).toBeNull();
});

it("uses the singular when one item remains", () => {
	render(<TraktHistoryProgress status={{ ...active, remaining: 1 }} />);
	expect(screen.getByText("1 item left to sync")).toBeTruthy();
});

it("updates elapsed time on a fresh poll and shows small imports without the global threshold", () => {
	const status = {
		...active,
		remaining: 30,
		progress: 40,
		catchUpStartedAt: "2026-12-19T10:00:00Z",
	};
	const { rerender } = render(
		<TraktHistoryProgress
			status={status}
			checkedAt={Date.parse("2026-12-19T10:12:59Z")}
		/>,
	);
	expect(screen.getByText("40% of known backlog processed")).toBeTruthy();
	expect(screen.getByText("12 min elapsed")).toBeTruthy();
	rerender(
		<TraktHistoryProgress
			status={{ ...status, syncState: "waiting" }}
			checkedAt={Date.parse("2026-12-19T10:13:04Z")}
		/>,
	);
	expect(screen.getByText("13 min elapsed")).toBeTruthy();
	expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
		"40",
	);
	rerender(<TraktHistoryProgress status={active} />);
	expect(screen.queryByText(/elapsed/)).toBeNull();
	expect(screen.queryByRole("progressbar")).toBeNull();
});

it("never displays 100% while transfers remain and omits an unknown start time", () => {
	render(
		<TraktHistoryProgress
			status={{ ...active, remaining: 1, progress: 100 }}
		/>,
	);
	expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
		"99",
	);
	expect(screen.queryByText(/elapsed/)).toBeNull();
});
