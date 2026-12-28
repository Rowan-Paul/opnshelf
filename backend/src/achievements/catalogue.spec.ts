import { ACHIEVEMENTS } from "./catalogue";

describe("Achievement catalogue", () => {
	it("keeps tier keys unique and URL-safe, because links and unlocks use them", () => {
		const keys = ACHIEVEMENTS.flatMap(({ tiers }) => tiers.map((t) => t.key));
		expect(new Set(keys).size).toBe(36);
		for (const key of keys) expect(key).toMatch(/^[a-z]+(-[a-z]+)*$/);
	});

	it("orders tiers by threshold", () => {
		for (const { tiers } of ACHIEVEMENTS) {
			const thresholds = tiers.map((t) => t.threshold);
			expect(thresholds).toEqual([...thresholds].sort((a, b) => a - b));
		}
	});
});
