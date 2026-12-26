import { describe, expect, it } from "vitest";
import { labelFromUserAgent } from "./device";

describe("labelFromUserAgent", () => {
	it("names mobile platforms before the desktop ones they mention", () => {
		// Every iOS UA says "like Mac OS X"; Android's says "Linux".
		expect(
			labelFromUserAgent(
				"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
			),
		).toBe("Safari on iOS");
		expect(
			labelFromUserAgent(
				"Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/121.0 Mobile/15E148 Safari/604.1",
			),
		).toBe("Chrome on iOS");
		expect(
			labelFromUserAgent(
				"Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0",
			),
		).toBe("Firefox on Android");
	});
});
