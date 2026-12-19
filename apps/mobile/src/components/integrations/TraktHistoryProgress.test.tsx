import type { SyncStatusDto } from "@opnshelf/api";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { TraktHistoryProgress } from "./TraktHistoryProgress";

vi.mock("react-native", () => ({ Text: "text", View: "view" }));

it("keeps remaining and review counts visible during automatic retry", async () => {
	const status: SyncStatusDto = {
		configured: true,
		status: "active",
		direction: "inbound",
		watches: true,
		ratings: false,
		historyScope: "all",
		publicationConsent: true,
		remaining: 18_000,
		progress: 40,
		needsAttention: 12,
		ignored: 0,
		syncState: "running",
		lastSuccessAt: "2026-12-19T10:00:00Z",
		catchUpStartedAt: "2026-12-19T10:00:00Z",
	};
	let renderer: ReactTestRenderer | undefined;
	try {
		await act(() => {
			renderer = create(
				<TraktHistoryProgress
					status={status}
					checkedAt={Date.parse("2026-12-19T10:12:00Z")}
				/>,
			);
		});
		expect(JSON.stringify(renderer?.toJSON())).toContain(
			"New Watches are added from most recent to oldest.",
		);
		await act(() => {
			renderer?.update(
				<TraktHistoryProgress
					status={{ ...status, syncState: "waiting" }}
					checkedAt={Date.parse("2026-12-19T10:13:00Z")}
				/>,
			);
		});
		const output = JSON.stringify(renderer?.toJSON());
		expect(output).toContain("Waiting to retry");
		expect(output).toContain(
			"18,000 items left to sync · 12 items need attention",
		);
		expect(output).toContain("13 min elapsed");
		expect(output).toContain("40% of known backlog processed");
		expect(
			renderer?.root.findByProps({ accessibilityRole: "progressbar" }).props
				.accessibilityValue,
		).toEqual({ min: 0, max: 100, now: 40 });
	} finally {
		await act(() => renderer?.unmount());
	}
});
