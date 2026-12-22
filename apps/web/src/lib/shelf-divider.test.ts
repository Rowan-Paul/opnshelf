import { shelfDayLabel, shelfItemCount } from "@opnshelf/api";
import { expect, it } from "vitest";

it("uses the owner calendar across midnight and daylight saving", () => {
	const label = shelfDayLabel("2026-03-30");
	expect(label("2026-03-30")).toMatch(/^Today/);
	expect(label("2026-03-29")).toMatch(/^Yesterday/);
});
it("uses the full filtered day total and falls back on older responses", () => {
	expect(shelfItemCount([{ dayCount: 27 }])).toBe("27 items");
	expect(shelfItemCount([{}])).toBe("1 item");
	expect(shelfItemCount([{}, {}])).toBe("2 items");
});
