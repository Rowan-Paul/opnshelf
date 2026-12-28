import { shelfDayLabel } from "@opnshelf/api";
import { expect, it } from "vitest";

it("uses the owner calendar across midnight and daylight saving", () => {
	const label = shelfDayLabel("2026-03-30");
	expect(label("2026-03-30")).toMatch(/^Today/);
	expect(label("2026-03-29")).toMatch(/^Yesterday/);
});
