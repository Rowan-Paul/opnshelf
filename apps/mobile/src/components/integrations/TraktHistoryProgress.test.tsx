import type { SyncStatusDto } from "@opnshelf/api";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { TraktHistoryProgress } from "./TraktHistoryProgress";

vi.mock("react-native", () => ({ Text: "text", View: "view" }));

it("keeps the accessible catch-up value visible during automatic retry", async () => {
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
	};
	let renderer: ReactTestRenderer | undefined;
	try {
		await act(() => {
			renderer = create(<TraktHistoryProgress status={status} />);
		});
		expect(JSON.stringify(renderer?.toJSON())).toContain(
			"New Watches are added from most recent to oldest.",
		);
		await act(() => {
			renderer?.update(
				<TraktHistoryProgress status={{ ...status, syncState: "waiting" }} />,
			);
		});
		const output = JSON.stringify(renderer?.toJSON());
		expect(output).toContain("Waiting to retry");
		expect(output).toContain(
			"18,000 items left to sync · 12 items need attention",
		);
		expect(
			renderer?.root.findAllByProps({ accessibilityRole: "progressbar" })[0]
				?.props.accessibilityValue,
		).toEqual({ min: 0, max: 100, now: 40 });
	} finally {
		await act(() => renderer?.unmount());
	}
});
