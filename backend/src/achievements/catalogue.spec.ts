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

	it("uses the singular for one Review", () => {
		const reviews = ACHIEVEMENTS.find(({ key }) => key === "reviews");
		expect(reviews?.requirement("1")).toBe("Write 1 Review");
		expect(reviews?.requirement("5")).toBe("Write 5 Reviews");
	});
});
