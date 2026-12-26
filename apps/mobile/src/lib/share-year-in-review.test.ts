import { beforeEach, expect, it, vi } from "vitest";
import {
	openYearInReviewCard,
	shareYearInReviewLink,
} from "./share-year-in-review";

const mocks = vi.hoisted(() => ({
	platform: { OS: "ios" },
	share: vi.fn(),
	open: vi.fn(),
	download: vi.fn(),
}));
vi.mock("react-native", () => ({
	Platform: mocks.platform,
	Share: { share: mocks.share, sharedAction: "sharedAction" },
}));
vi.mock("expo-web-browser", () => ({ openBrowserAsync: mocks.open }));
vi.mock("expo-file-system", () => ({
	Paths: { cache: "cache" },
	File: Object.assign(vi.fn(), { downloadFileAsync: mocks.download }),
}));
vi.mock("@/lib/env", () => ({ env: { siteUrl: "https://site.test" } }));

const card = "https://site.test/api/og?handle=a.test&year=2026&format=portrait";
beforeEach(() => vi.clearAllMocks());

it("shares the public page and reports a dismissed sheet", async () => {
	mocks.share.mockResolvedValueOnce({ action: "dismissedAction" });
	expect(await shareYearInReviewLink("a.test", 2026)).toBe(false);
	expect(mocks.share).toHaveBeenCalledWith({
		message: "https://site.test/profile/a.test/year/2026",
		title: "2026 in Review",
	});
});

it("shares the downloaded file on iOS", async () => {
	mocks.platform.OS = "ios";
	mocks.download.mockResolvedValueOnce({ uri: "file:///card.png" });
	await openYearInReviewCard("a.test", 2026);
	expect(mocks.download.mock.calls[0][0]).toBe(card);
	expect(mocks.share).toHaveBeenCalledWith({ url: "file:///card.png" });
	expect(mocks.open).not.toHaveBeenCalled();
});

it("opens the image in the browser on Android", async () => {
	mocks.platform.OS = "android";
	await openYearInReviewCard("a.test", 2026);
	expect(mocks.open).toHaveBeenCalledWith(card);
	expect(mocks.download).not.toHaveBeenCalled();
});
