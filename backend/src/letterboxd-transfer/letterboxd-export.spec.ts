import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
	ExportError,
	parseCsv,
	parseExport,
	reviewMarkdown,
} from "./letterboxd-export";

// Headers copied from a real account export of 2026-11-27; rows are synthetic.
const DIARY = "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date";
const REVIEWS =
	"Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date";
const FILMS = "Date,Name,Year,Letterboxd URI";
const exportZip = (files: Record<string, string>) =>
	zipSync(
		Object.fromEntries(
			Object.entries(files).map(([name, text]) => [name, strToU8(text)]),
		),
	);
const account = () =>
	exportZip({
		"profile.csv":
			"Date Joined,Username,Given Name,Family Name,Email Address\n2026-01-01,someone,,,someone@example.com\n",
		"watched.csv": `${FILMS}\n2026-11-28,Interstellar,2014,https://boxd.it/4VZ8\n2026-11-28,Knives Out,2019,https://boxd.it/jWEA\n`,
		"ratings.csv": `${FILMS},Rating\n2026-11-28,Knives Out,2019,https://boxd.it/jWEA,3.5\n`,
		"diary.csv": `${DIARY}\n2026-11-28,Knives Out,2019,https://boxd.it/hw77Kj,5,,,2026-11-27\n2026-11-29,Knives Out,2019,https://boxd.it/hw88Kk,4,Yes,,2026-11-29\n`,
		"reviews.csv": `${REVIEWS}\n2026-11-28,Knives Out,2019,https://boxd.it/hw77Kj,5,,"I like this, a lot",,2026-11-27\n`,
		"watchlist.csv": `${FILMS}\n2026-11-28,The Odyssey,2026,https://boxd.it/QFQU\n`,
		"comments.csv": "Date,Content,Comment\n",
		"deleted/diary.csv": `${DIARY}\n2026-11-20,Barbie,2023,https://boxd.it/del1,,,,2026-11-19\n`,
		"deleted/reviews.csv": `${REVIEWS}\n`,
		"orphaned/diary.csv": `${DIARY}\n`,
		"likes/films.csv": `${FILMS}\n2026-11-28,Knives Out,2019,https://boxd.it/jWEA\n`,
		"lists/favourites.csv": [
			"Letterboxd list export v7",
			"Date,Name,Tags,URL,Description",
			'2026-11-28,Favourites,,https://boxd.it/list1,"Best, ever"',
			"",
			"Position,Name,Year,URL,Description",
			"1,Knives Out,2019,https://boxd.it/jWEA,Twisty",
			"2,Interstellar,2014,https://boxd.it/4VZ8,",
			"",
		].join("\n"),
	});

describe("parseCsv", () => {
	it("reads quoted commas, doubled quotes and line breaks", () => {
		expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n')).toEqual([
			["a", "b"],
			["x, y", 'say "hi"\nthere'],
		]);
	});
});

describe("parseExport", () => {
	const parsed = parseExport(account());
	const of = (kind: string) => parsed.items.filter((i) => i.kind === kind);

	it("reads a dated Watch per diary entry, rewatches included", () => {
		expect(of("watch").filter((i) => i.data.watchedDate)).toEqual([
			expect.objectContaining({
				sourceKey: "https://boxd.it/hw77Kj",
				name: "Knives Out",
				year: 2019,
				deleted: false,
				data: { watchedDate: "2026-11-27" },
			}),
			expect.objectContaining({
				sourceKey: "https://boxd.it/hw88Kk",
				data: { watchedDate: "2026-11-29" },
			}),
			expect.objectContaining({
				sourceKey: "https://boxd.it/del1",
				deleted: true,
			}),
		]);
	});

	it("reads watched films without a date", () => {
		expect(of("watch").filter((i) => !i.data.watchedDate)).toHaveLength(2);
	});

	it("doubles a star Rating onto the half-star scale", () => {
		expect(of("rating")).toEqual([
			expect.objectContaining({ name: "Knives Out", data: { rating: 7 } }),
		]);
	});

	it("reads Reviews keyed by their diary entry", () => {
		expect(of("review")).toEqual([
			expect.objectContaining({
				sourceKey: "https://boxd.it/hw77Kj",
				data: { review: "I like this, a lot", loggedDate: "2026-11-28" },
			}),
		]);
	});

	it("reads the watchlist and Lists with their notes", () => {
		expect(of("watchlist")).toHaveLength(1);
		expect(of("listItem")).toEqual([
			expect.objectContaining({
				sourceKey: "https://boxd.it/list1|https://boxd.it/jWEA",
				data: {
					listName: "Favourites",
					listDescription: "Best, ever",
					notes: "Twisty",
				},
			}),
			expect.objectContaining({
				name: "Interstellar",
				data: { listName: "Favourites", listDescription: "Best, ever" },
			}),
		]);
	});

	it("reports files it does not transfer and never reads the profile", () => {
		const unsupported = parsed.files.filter((file) => !file.supported);
		expect(unsupported.map((file) => file.name).sort()).toEqual([
			"comments.csv",
			"likes/films.csv",
			"orphaned/diary.csv",
			"profile.csv",
		]);
		expect(JSON.stringify(parsed)).not.toContain("someone@example.com");
	});

	it("reports a file with unknown columns instead of guessing", () => {
		const changed = parseExport(
			exportZip({
				"watched.csv": `${FILMS}\n2026-11-28,Heat,1995,https://boxd.it/a\n`,
				"ratings.csv": "Date,Film,Stars\n2026-11-28,Heat,5\n",
			}),
		);
		expect(changed.items).toHaveLength(1);
		expect(changed.files.find((f) => f.name === "ratings.csv")).toMatchObject({
			supported: false,
			rows: 1,
		});
	});

	it("rejects a file that is not an export", () => {
		expect(() => parseExport(strToU8("not a zip"))).toThrow(ExportError);
		expect(() => parseExport(exportZip({ "notes.txt": "hello" }))).toThrow(
			ExportError,
		);
	});

	it("leaves out a diary row whose date is not a real day", () => {
		const { items } = parseExport(
			exportZip({
				"diary.csv": `${DIARY}\n2026-03-01,Knives Out,2019,https://boxd.it/a1,,,,2026-02-31\n2026-03-01,Knives Out,2019,https://boxd.it/a2,,,,2026-02-28\n`,
			}),
		);
		expect(items.map((item) => item.data.watchedDate)).toEqual(["2026-02-28"]);
	});

	it("leaves out a row with a month that does not exist instead of failing", () => {
		const { items } = parseExport(
			exportZip({
				"diary.csv": `${DIARY}\n2026-03-01,Knives Out,2019,https://boxd.it/a1,,,,2026-13-01\n`,
			}),
		);
		expect(items).toEqual([]);
	});

	it("leaves out a Review dated on a day that does not exist, keeps an undated one", () => {
		const { items } = parseExport(
			exportZip({
				"reviews.csv": `${REVIEWS}\n2026-02-31,Knives Out,2019,https://boxd.it/r1,,,Bad date,,\n,Knives Out,2019,https://boxd.it/r2,,,No date,,\n`,
			}),
		);
		expect(items.map((item) => item.data)).toEqual([{ review: "No date" }]);
	});

	it("counts a List note in characters, as the List editor does", () => {
		const list = (note: string) =>
			parseExport(
				exportZip({
					"lists/emoji.csv": [
						"Letterboxd list export v7",
						"Date,Name,Tags,URL,Description",
						"2026-11-28,Emoji,,https://boxd.it/list2,",
						"",
						"Position,Name,Year,URL,Description",
						`1,Knives Out,2019,https://boxd.it/jWEA,${note}`,
					].join("\n"),
				}),
			).items[0].data.notes;
		expect(list("🎬".repeat(600))).toBe("🎬".repeat(600));
		expect(list("🎬".repeat(1001))).toBeUndefined();
	});
});

describe("reviewMarkdown", () => {
	it("converts Letterboxd's HTML tags to Markdown", () => {
		expect(
			reviewMarkdown(
				'<i>Great</i> and <b>bold</b>, see <a href="https://example.com">this</a>.\n<blockquote>a line</blockquote>',
			),
		).toBe(
			"*Great* and **bold**, see [this](https://example.com).\n\n> a line",
		);
	});

	it("keeps tags it cannot pair as the text they are", () => {
		expect(reviewMarkdown('2 < 3, <a href="https://example.com">open')).toBe(
			'2 < 3, <a href="https://example.com">open',
		);
		expect(reviewMarkdown("closed</a> and <blockquote>open")).toBe(
			"closed</a> and <blockquote>open",
		);
		expect(reviewMarkdown("line<br/>two\r\nthree")).toBe("line\ntwo\nthree");
	});

	it("reads tags written with spaces and in capitals", () => {
		expect(
			reviewMarkdown(
				'< B >x</ b >< BR />< A  HREF = "https://e.com" >y< / a >',
			),
		).toBe("**x**\n[y](https://e.com)");
	});

	it("converts a link however long its address is", () => {
		const href = `https://example.com/${"a".repeat(5000)}`;
		expect(reviewMarkdown(`<a href="${href}">long</a>`)).toBe(
			`[long](${href})`,
		);
	});

	it("reads a Review full of unclosed links in linear time", () => {
		// CPU time, so that other work on the machine does not count.
		const started = process.cpuUsage();
		reviewMarkdown('<a href="x">'.repeat(200_000));
		reviewMarkdown("<a ".repeat(800_000));
		reviewMarkdown("<blockquote>".repeat(200_000));
		reviewMarkdown(`<a ${"href = ".repeat(300_000)}>`);
		reviewMarkdown(`<${" ".repeat(400_000)}>`);
		reviewMarkdown(`<a${" ".repeat(400_000)}>`);
		reviewMarkdown(`</${" ".repeat(400_000)}a${" ".repeat(400_000)}`);
		expect(process.cpuUsage(started).user / 1000).toBeLessThan(2000);
	});
});
