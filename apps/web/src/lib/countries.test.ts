import { afterEach, describe, expect, it, vi } from "vitest";
import { guessWatchCountry } from "./countries";

function withLanguage(language: string) {
	vi.stubGlobal("navigator", { language });
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("guessWatchCountry", () => {
	it.each([
		["Europe/Amsterdam", "NL"],
		["Europe/London", "GB"],
		["Europe/Berlin", "DE"],
		["America/Toronto", "CA"],
		["America/Los_Angeles", "US"],
		["Australia/Perth", "AU"],
		["Asia/Kolkata", "IN"],
		["Asia/Calcutta", "IN"],
		["US/Eastern", "US"],
		["Pacific/Chatham", "NZ"],
	])("prefers timezone %s over the locale region (%s)", (timezone, expected) => {
		withLanguage("en-US");
		expect(guessWatchCountry(timezone)).toBe(expected);
	});

	it.each([
		"UTC",
		"Etc/GMT-1",
		"Africa/Cairo",
		"invalid",
		"",
	])("uses the locale fallback for unmapped timezone %s", (timezone) => {
		withLanguage("nl-NL");
		expect(guessWatchCountry(timezone)).toBe("NL");
	});

	it.each([
		"la-VA",
		"not a locale",
		"",
	])("falls back to US for %s", (language) => {
		withLanguage(language);
		expect(guessWatchCountry("UTC")).toBe("US");
	});
});
