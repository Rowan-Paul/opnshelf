import { strFromU8, unzipSync } from "fflate";

/**
 * Reads a Letterboxd account export (ADR 0056). The schema here is the one
 * observed in real exports, documented in docs/letterboxd-transfer.md. A file
 * whose columns differ is reported as unread rather than guessed at.
 */
export type TransferKind =
	| "watch"
	| "rating"
	| "review"
	| "watchlist"
	| "listItem";

export type ItemData = {
	/** Calendar date of the viewing, `YYYY-MM-DD`. Absent means No date. */
	watchedDate?: string;
	/** Calendar date the entry was logged on Letterboxd. */
	loggedDate?: string;
	/** 1 to 10, Opnshelf's half-star scale. */
	rating?: number;
	review?: string;
	listName?: string;
	listDescription?: string;
	notes?: string;
};

export type ParsedItem = {
	kind: TransferKind;
	/** Letterboxd's own link for the row; unique per kind. */
	sourceKey: string;
	name: string;
	/** 0 when the export has no year. */
	year: number;
	deleted: boolean;
	data: ItemData;
};

export type ParsedFile = {
	name: string;
	rows: number;
	supported: boolean;
	note?: string;
};

export type ParsedExport = { files: ParsedFile[]; items: ParsedItem[] };

export class ExportError extends Error {}

const MAX_FILES = 2000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
/** Far above any real account; bounds the work one upload can ask for. */
const MAX_ROWS = 300_000;
export const LIST_NAME_MAX = 100;
export const LIST_DESCRIPTION_MAX = 500;
export const LIST_NOTE_MAX = 1000;
export const REVIEW_MAX = 20000;

const UNSUPPORTED: [RegExp, string][] = [
	[/^(deleted\/|orphaned\/)?comments\.csv$/, "Opnshelf has no comments."],
	[/^likes\//, "Likes have no Opnshelf equivalent."],
	[
		/^orphaned\//,
		"Letterboxd no longer links these entries to a film, so they cannot be matched.",
	],
];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day: 2026-02-31 is not one, and must not become 3 March. */
const isDate = (value: string) =>
	DATE.test(value) &&
	new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** RFC 4180: quoted fields may hold commas, doubled quotes and line breaks. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	for (let i = 0; i < source.length; i++) {
		const char = source[i];
		if (quoted) {
			if (char !== '"') field += char;
			else if (source[i + 1] === '"') {
				field += '"';
				i++;
			} else quoted = false;
		} else if (char === '"') quoted = true;
		else if (char === ",") {
			row.push(field);
			field = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && source[i + 1] === "\n") i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else field += char;
	}
	if (field || row.length) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}

type Row = Record<string, string>;
/** Rows keyed by header, or null when a required column is missing. */
function table(rows: string[][], required: string[]): Row[] | null {
	const [header, ...body] = rows;
	if (!header || required.some((column) => !header.includes(column)))
		return null;
	return body
		.filter((cells) => cells.some((cell) => cell.trim()))
		.map((cells) =>
			Object.fromEntries(header.map((column, i) => [column, cells[i] ?? ""])),
		);
}

const FILM = ["Name", "Year", "Letterboxd URI"];
function film(row: Row, uriColumn = "Letterboxd URI") {
	const year = Number.parseInt(row.Year, 10);
	return {
		name: row.Name.trim(),
		year: Number.isInteger(year) ? year : 0,
		sourceKey: row[uriColumn].trim(),
	};
}

/**
 * Letterboxd reviews are plain text with a small set of HTML tags. Opnshelf
 * Reviews are Markdown, so those tags are converted and nothing else changes.
 */
export function reviewMarkdown(text: string): string {
	return text
		.replace(/<\s*br\s*\/?\s*>/gi, "\n")
		.replace(/<\s*\/?\s*(b|strong)\s*>/gi, "**")
		.replace(/<\s*\/?\s*(i|em)\s*>/gi, "*")
		.replace(
			/<\s*a\s+[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\s*\/\s*a\s*>/gi,
			(_match, href: string, label: string) => `[${label}](${href})`,
		)
		.replace(
			/<\s*blockquote\s*>([\s\S]*?)<\s*\/\s*blockquote\s*>/gi,
			(_match, quote: string) =>
				`\n${quote
					.trim()
					.split("\n")
					.map((line) => `> ${line}`)
					.join("\n")}\n`,
		)
		.replace(/\r\n?/g, "\n")
		.trim();
}

/**
 * A list file holds two tables: the List itself, then its films. Returns null
 * when either header is not the one this reader knows.
 */
function listItems(
	rows: string[][],
	deleted: boolean,
): { items: ParsedItem[]; note?: string } | null {
	const metaAt = rows.findIndex(
		(row) =>
			row.includes("Name") && row.includes("URL") && row.includes("Date"),
	);
	const filmsAt = rows.findIndex(
		(row) =>
			row.includes("Position") && row.includes("Name") && row.includes("URL"),
	);
	if (metaAt < 0 || filmsAt <= metaAt) return null;
	const [meta] = table(rows.slice(metaAt, filmsAt), ["Name", "URL"]) ?? [];
	const films = table(rows.slice(filmsAt), ["Name", "Year", "URL"]);
	if (!meta || !films) return null;
	const listName = meta.Name.trim();
	const description = (meta.Description ?? "").trim();
	const notes: string[] = [];
	if (!listName || listName.length > LIST_NAME_MAX)
		return {
			items: [],
			note: `The List name must be 1 to ${LIST_NAME_MAX} characters. Rename it on Letterboxd and export again.`,
		};
	if (description.length > LIST_DESCRIPTION_MAX)
		notes.push(
			`The description is longer than ${LIST_DESCRIPTION_MAX} characters and is left out.`,
		);
	let longNotes = 0;
	const items = films
		.filter((row) => row.Name.trim() && row.URL.trim())
		.map((row): ParsedItem => {
			const note = (row.Description ?? "").trim();
			if (note.length > LIST_NOTE_MAX) longNotes++;
			return {
				kind: "listItem",
				...film(row, "URL"),
				sourceKey: `${meta.URL.trim()}|${row.URL.trim()}`,
				deleted,
				data: {
					listName,
					...(description && description.length <= LIST_DESCRIPTION_MAX
						? { listDescription: description }
						: {}),
					...(note && note.length <= LIST_NOTE_MAX ? { notes: note } : {}),
				},
			};
		});
	if (longNotes)
		notes.push(
			`${longNotes} ${longNotes === 1 ? "note is" : "notes are"} longer than ${LIST_NOTE_MAX} characters and left out.`,
		);
	return { items, ...(notes.length ? { note: notes.join(" ") } : {}) };
}

function readFile(
	name: string,
	rows: string[][],
): { items: ParsedItem[]; note?: string } | null {
	const deleted = name.startsWith("deleted/");
	const base = deleted ? name.slice("deleted/".length) : name;
	if (/^lists\/[^/]+\.csv$/.test(base)) return listItems(rows, deleted);
	if (base === "diary.csv") {
		const body = table(rows, [...FILM, "Watched Date"]);
		return (
			body && {
				items: body
					.filter((row) => isDate(row["Watched Date"]))
					.map((row) => ({
						kind: "watch",
						...film(row),
						deleted,
						data: { watchedDate: row["Watched Date"] },
					})),
			}
		);
	}
	if (base === "reviews.csv") {
		const body = table(rows, [...FILM, "Review"]);
		return (
			body && {
				items: body
					.filter((row) => row.Review.trim())
					.map((row) => ({
						kind: "review",
						...film(row),
						deleted,
						data: {
							review: reviewMarkdown(row.Review),
							...(isDate(row.Date ?? "") ? { loggedDate: row.Date } : {}),
						},
					})),
			}
		);
	}
	if (deleted) return null;
	if (base === "watched.csv" || base === "watchlist.csv") {
		const body = table(rows, FILM);
		return (
			body && {
				items: body.map((row) => ({
					kind: base === "watched.csv" ? "watch" : "watchlist",
					...film(row),
					deleted,
					data: {},
				})),
			}
		);
	}
	if (base === "ratings.csv") {
		const body = table(rows, [...FILM, "Rating"]);
		if (!body) return null;
		const items = body.flatMap((row): ParsedItem[] => {
			const rating = Number(row.Rating) * 2;
			return Number.isInteger(rating) && rating >= 1 && rating <= 10
				? [{ kind: "rating", ...film(row), deleted, data: { rating } }]
				: [];
		});
		return { items };
	}
	return null;
}

export function parseExport(zip: Uint8Array): ParsedExport {
	let total = 0;
	let count = 0;
	let profile = false;
	let entries: Record<string, Uint8Array>;
	try {
		entries = unzipSync(zip, {
			filter: (file) => {
				if (!file.name.toLowerCase().endsWith(".csv")) return false;
				total += file.originalSize;
				if (
					++count > MAX_FILES ||
					file.originalSize > MAX_FILE_BYTES ||
					total > MAX_TOTAL_BYTES
				)
					throw new ExportError("This export is too large to read.");
				// Profile details include an email address; they are never read.
				if (!/(^|\/)profile\.csv$/.test(file.name)) return true;
				profile = true;
				return false;
			},
		});
	} catch (error) {
		if (error instanceof ExportError) throw error;
		throw new ExportError(
			"This file is not a Letterboxd export. Upload the ZIP from Letterboxd Settings → Data.",
		);
	}
	const files: ParsedFile[] = [];
	const items: ParsedItem[] = [];
	const seen = new Set<string>();
	// A fixed order keeps diary Watches ahead of the films they cover.
	const order = [
		"diary.csv",
		"deleted/diary.csv",
		"watched.csv",
		"ratings.csv",
		"reviews.csv",
		"deleted/reviews.csv",
		"watchlist.csv",
	];
	const rank = (name: string) => {
		const at = order.indexOf(name);
		return at < 0 ? order.length : at;
	};
	const names = Object.keys(entries).sort(
		(a, b) => rank(a) - rank(b) || a.localeCompare(b),
	);
	let rowCount = 0;
	for (const name of names) {
		const text = strFromU8(entries[name]);
		const unsupported = UNSUPPORTED.find(([pattern]) => pattern.test(name));
		if (unsupported) {
			// Never parsed: only its line count is reported.
			files.push({
				name,
				rows: Math.max(0, text.split("\n").filter(Boolean).length - 1),
				supported: false,
				note: unsupported[1],
			});
			continue;
		}
		const rows = parseCsv(text);
		rowCount += rows.length;
		if (rowCount > MAX_ROWS)
			throw new ExportError("This export is too large to read.");
		const read = readFile(name, rows);
		if (!read) {
			files.push({
				name,
				rows: Math.max(0, rows.length - 1),
				supported: false,
				note: "Opnshelf does not recognise this file, so nothing was read from it.",
			});
			continue;
		}
		let added = 0;
		for (const item of read.items) {
			const key = `${item.kind}:${item.sourceKey}`;
			if (!item.name || !item.sourceKey || seen.has(key)) continue;
			seen.add(key);
			items.push(item);
			added++;
		}
		files.push({
			name,
			rows: added,
			supported: !(read.note && !read.items.length),
			...(read.note ? { note: read.note } : {}),
		});
	}
	if (!files.some((file) => file.supported))
		throw new ExportError(
			"This file is not a Letterboxd export. Upload the ZIP from Letterboxd Settings → Data.",
		);
	if (profile)
		files.push({
			name: "profile.csv",
			rows: 0,
			supported: false,
			note: "Profile details stay on Letterboxd and are not read.",
		});
	return { files, items };
}
