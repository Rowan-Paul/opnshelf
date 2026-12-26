import {
	ACHIEVEMENT_SHELL,
	type AchievementCase,
	type AchievementsDto,
	achievementArtwork,
	type CanonicalReviewResponseDto,
	findAchievementCase,
	type ListWithItemsDto,
	type PublicUserProfileDto,
	type ShelfResponseDto,
	type YearInReviewDto,
	type YearInReviewTitleDto,
	yearInReviewCase,
	yearInReviewCaseWidth,
	yearInReviewCovers,
	yearInReviewLook,
	yearInReviewMonthChart,
	yearInReviewPath,
	yearInReviewStreak,
	yearInReviewSummary,
	yearInReviewWeekdayChart,
} from "@opnshelf/api";
import sharp from "sharp";
import { env } from "#/env";

const WIDTH = 1200;
const HEIGHT = 630;
const BACKGROUND = "#0F172A";
const POSTER_PATH = /^\/[A-Za-z0-9_-]+\.(jpg|png|webp)$/;

function escapeXml(value: string) {
	return value.replace(
		/[<>&"']/g,
		(char) =>
			({
				"<": "&lt;",
				">": "&gt;",
				"&": "&amp;",
				'"': "&quot;",
				"'": "&apos;",
			})[char] || char,
	);
}

async function textImage(
	value: string,
	width: number,
	height: number,
	size: number,
	color: string,
	bold = false,
	font = "DejaVu Sans",
) {
	const { data, info } = await sharp({
		text: {
			text: `<span foreground="${color}">${escapeXml(value.slice(0, 180))}</span>`,
			font: `${font} ${bold ? "Bold " : ""}${size}`,
			width,
			dpi: 72,
			wrap: "word-char",
			rgba: true,
		},
	})
		.png()
		.toBuffer({ resolveWithObject: true });
	return info.height > height
		? sharp(data).resize(width, height, { fit: "inside" }).png().toBuffer()
		: data;
}

type SharingCard = {
	title: string;
	subtitle: string;
	footer?: string;
	items?: Array<{ title: string; posterPath?: unknown }>;
	posterPath?: string;
	achievement?: AchievementCase;
};

/** The Opnshelf mark, drawn at 256 units and scaled by the caller. */
const LOGO = `<path fill="#F8FAFC" d="M67 42h124c7 0 10 8 6 13l-14 17h-70c-27 0-47 20-47 46 0 15 7 28 19 37l-20 28h129v31H67c-23 0-39-16-39-39V81c0-23 16-39 39-39Z"/><path fill="#F3BC00" d="M96 158h52l13 22H81l15-22Z"/>`;

/** One bounded TMDB poster as PNG, or null when it is unsafe or unavailable. */
async function posterImage(
	path: unknown,
	size: "w185" | "w342" | "w500",
	width: number,
	height: number,
) {
	if (typeof path !== "string" || !POSTER_PATH.test(path)) return null;
	try {
		const response = await fetch(`https://image.tmdb.org/t/p/${size}${path}`, {
			signal: AbortSignal.timeout(3000),
			redirect: "error",
		});
		if (!response.ok) return null;
		const input = Buffer.from(await response.arrayBuffer());
		if (input.length > 1_000_000) return null;
		return await sharp(input, { limitInputPixels: 2_000_000 })
			.resize(width, height, { fit: "contain", background: BACKGROUND })
			.png()
			.toBuffer();
	} catch {
		return null;
	}
}

const CASE_LEFT = 690;
const CASE_TOP = 125;

/** The case and disc from the profile shelf, without the name on the cover. */
function achievementCaseSvg({ achievement, index }: AchievementCase) {
	const { cover, ink, shapes } = achievementArtwork(achievement.key, index);
	const art = shapes
		.map(({ shape, fill, ...attributes }) => {
			const paint = fill === "ink" ? ink : fill === "cover" ? cover : undefined;
			const list = Object.entries({
				...attributes,
				...(paint && { fill: paint }),
			}).map(([key, value]) => `${key}="${value}"`);
			return `<${shape} ${list.join(" ")}/>`;
		})
		.join("");
	return `<g transform="translate(${CASE_LEFT} ${CASE_TOP})">
	<circle cx="292" cy="190" r="160" fill="${cover}"/>
	<path d="M292 190L372 51A160 160 0 0 1 436 120ZM292 190L212 329A160 160 0 0 1 148 260Z" fill="#fff" opacity=".28"/>
	<circle cx="292" cy="190" r="157" fill="none" stroke="#fff" stroke-width="5" opacity=".3"/>
	<circle cx="292" cy="190" r="27" fill="#94a3b8"/><circle cx="292" cy="190" r="12" fill="${BACKGROUND}"/>
	<rect width="276" height="380" rx="14" fill="#475569"/><rect x="20" y="10" width="246" height="360" rx="5" fill="${cover}"/>
	<path d="M20 15a5 5 0 0 1 5-5h236a5 5 0 0 1 5 5v29H20Z" fill="#fff" opacity=".3"/>
	<text x="38" y="34" font-family="DejaVu Sans, sans-serif" font-size="18" font-weight="bold" fill="${ink}">${escapeXml(achievement.name)}</text>
	<g transform="translate(54 142) scale(1.48)" fill="none" stroke="${ink}" stroke-width="4">${art}</g></g>`;
}

/** Render only trusted local shapes and bounded TMDB images; SVG text is escaped. */
export async function renderOpenGraphImage(card?: SharingCard) {
	const single = Boolean(card?.posterPath);
	const items = single
		? [{ title: card?.title || "", posterPath: card?.posterPath }]
		: card?.items?.slice(0, 8) || [];
	const itemWidth = single ? 324 : 146;
	const itemHeight = single ? 450 : 219;
	const left = (index: number) => (single ? 790 : 528 + (index % 4) * 158);
	const top = (index: number) =>
		single ? 92 : 84 + Math.floor(index / 4) * 231;
	const textWidth = card?.achievement
		? 590
		: single
			? 640
			: card?.items
				? 420
				: 1088;
	const posters = await Promise.all(
		items.map(async (item, index) => {
			const input = await posterImage(
				item.posterPath,
				single ? "w500" : "w185",
				itemWidth,
				itemHeight,
			);
			return input && { input, left: left(index), top: top(index) };
		}),
	);
	const text = [
		{
			input: await textImage(
				card?.title || "Track what you watch.",
				textWidth,
				210,
				card?.items ? 48 : 60,
				"#F8FAFC",
				true,
			),
			left: 56,
			top: 194,
		},
		{
			input: await textImage(
				card?.subtitle || "Movies, shows, and your taste in good company.",
				textWidth,
				70,
				card ? 23 : 28,
				"#CBD5E1",
			),
			left: 56,
			top: card ? 448 : 383,
		},
	];
	if (card?.achievement) {
		const { achievement, index, tier } = card.achievement;
		text.push({
			input: await textImage(
				tier.name,
				212,
				80,
				23,
				achievementArtwork(achievement.key, index).ink,
				true,
			),
			left: CASE_LEFT + 38,
			top: CASE_TOP + 56,
		});
	}
	const tiles = await Promise.all(
		items.map(async (item, index) => ({
			input:
				posters[index]?.input ||
				(await textImage(
					typeof item.title === "string" && item.title.trim()
						? item.title
						: "Media Item",
					122,
					190,
					18,
					"#CBD5E1",
				)),
			left: left(index) + (posters[index] ? 0 : 12),
			top: top(index) + (posters[index] ? 0 : 24),
		})),
	);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
	<rect width="1200" height="630" fill="${BACKGROUND}"/>
	<g transform="translate(52 58) scale(.25)">${LOGO}</g>
	<g font-family="DejaVu Sans, sans-serif" fill="#F8FAFC">
	<text x="128" y="103" font-size="32" font-weight="bold">Opnshelf</text>
	<text x="56" y="568" font-size="23" fill="#F3BC00">${escapeXml(card?.footer || "opnshelf.xyz")}</text>
	${items.map((_, index) => `<rect x="${left(index)}" y="${top(index)}" width="${itemWidth}" height="${itemHeight}" rx="6" fill="#1E293B"/>`).join("")}
	</g>${card?.achievement ? achievementCaseSvg(card.achievement) : ""}</svg>`;
	return sharp(Buffer.from(svg))
		.composite([...text, ...tiles])
		.png()
		.toBuffer();
}

type YearImage = {
	width: number;
	height: number;
	margin: number;
	logoTop: number;
	/** Height of the digits and the covers beside them, and where they stand. */
	digits: number;
	planks: number[];
	/** Digits in one row with both covers in between, or a row for each half. */
	split: boolean;
	text: { top: number; size: number; height: number };
	shelf: { planks: number[]; height: number };
	/** Where the month chart stands; the year's habits come below it. */
	chartPlank?: number;
	linkTop?: number;
};

const YEAR_IMAGES: Record<"wide" | "portrait", YearImage> = {
	wide: {
		width: 1200,
		height: 630,
		margin: 56,
		logoTop: 30,
		digits: 196,
		planks: [296],
		split: false,
		text: { top: 334, size: 42, height: 104 },
		shelf: { planks: [598], height: 136 },
	},
	/** Sized for stories and phone screens. */
	portrait: {
		width: 1080,
		height: 1920,
		margin: 80,
		logoTop: 64,
		digits: 296,
		planks: [466, 790],
		split: true,
		text: { top: 842, size: 54, height: 130 },
		shelf: { planks: [1236], height: 210 },
		chartPlank: 1586,
		linkTop: 1836,
	},
};

/** The app's own font, which the Docker image installs. DejaVu fills in for other scripts. */
const YEAR_FONT = "Timeless Sans, DejaVu Sans";
const PLANK = 5;
const COVER_GAP = 26;

/** Digits cut to their ink, so they stand on a plank in whichever font drew them. */
async function digitsImage(value: string, height: number, color: string) {
	const ink = await sharp(
		await textImage(value, 2000, 2000, height * 1.4, color, true, YEAR_FONT),
	)
		.trim()
		.png()
		.toBuffer();
	const { data, info } = await sharp(ink)
		.resize({ height })
		.png()
		.toBuffer({ resolveWithObject: true });
	return { input: data, width: info.width };
}

/** Bold lettering's average advance in the wider DejaVu, as a share of the font size. */
const ADVANCE = 0.68;

/** The largest lettering for a spine: one to three lines, cut short only at the end. */
function spineText(
	title: string,
	width: number,
	room: number,
	largest: number,
) {
	const words = title.split(" ");
	const layouts = [1, 2, 3].map((count) => {
		const target = title.length / count;
		const lines = [""];
		for (const word of words) {
			const line = lines[lines.length - 1] ?? "";
			if (line && lines.length < count && line.length + word.length > target)
				lines.push(word);
			else lines[lines.length - 1] = line ? `${line} ${word}` : word;
		}
		const longest = Math.max(...lines.map((line) => line.length));
		return {
			lines,
			size: Math.min((width * 0.74) / lines.length, room / (longest * ADVANCE)),
		};
	});
	const best = layouts.reduce((a, b) => (b.size > a.size ? b : a));
	const size = Math.min(largest, Math.max(11, best.size));
	const fits = Math.floor(room / (size * ADVANCE) + 0.01);
	return {
		size,
		lines: best.lines
			.slice(0, Math.max(1, Math.floor(width / (size * 1.1))))
			.map((line) =>
				line.length > fits
					? `${line.slice(0, Math.max(1, fits - 1)).trimEnd()}…`
					: line,
			),
	};
}

/** One case per title of the year, most-watched first, while the planks have room. */
function shelfSvg(review: YearInReviewDto, image: YearImage) {
	const titles = new Map<string, YearInReviewTitleDto>();
	for (const title of review.months.flatMap((month) => month.titles)) {
		const key = `${title.mediaType}:${title.mediaId}`;
		const watchCount = title.watchCount + (titles.get(key)?.watchCount ?? 0);
		titles.set(key, { ...title, watchCount });
	}
	const cases = [...titles.values()].sort(
		(a, b) => b.watchCount - a.watchCount,
	);
	const right = image.width - image.margin;
	const units = cases.reduce(
		(sum, title) => sum + yearInReviewCaseWidth(title.watchCount),
		0,
	);
	// A quiet year gets thicker cases, so the planks still look like a shelf.
	const room = (right - image.margin) * image.shelf.planks.length * 0.85;
	const scale = Math.min(2.6, Math.max(1.3, room / Math.max(1, units)));
	return image.shelf.planks
		.map((plank) => {
			let x = image.margin;
			let row = "";
			for (;;) {
				const title = cases[0];
				const width = title && yearInReviewCaseWidth(title.watchCount) * scale;
				if (!title || x + width > right) return row;
				cases.shift();
				const { height } = image.shelf;
				const { cover, ink } = yearInReviewCase(title);
				// The page's case, in proportion to its height.
				const unit = height / 162;
				const edge = 3 * unit;
				const band = edge + 13 * unit;
				const ring = 9 * unit;
				const middle = width / 2;
				const ringTop = height - edge - 6 * unit - ring * 2;
				const start = band + 8 * unit;
				const { lines, size } = spineText(
					title.title,
					width - edge * 2,
					ringTop - 6 * unit - start,
					15 * unit,
				);
				const inner = `x="${edge}" y="${edge}" width="${width - edge * 2}"`;
				row += `<svg x="${x}" y="${plank - height}" width="${width}" height="${height}">
	<rect width="${width}" height="${height}" rx="${5 * unit}" fill="${ACHIEVEMENT_SHELL}"/>
	<rect ${inner} height="${height - edge * 2}" rx="${2 * unit}" fill="${cover}"/>
	<rect ${inner} height="${band - edge}" fill="#fff" fill-opacity=".3"/>
	<circle cx="${middle}" cy="${ringTop + ring}" r="${ring}" fill="none" stroke="${ink}" stroke-width="${unit}"/>
	<text x="${middle}" y="${ringTop + ring * 1.36}" font-size="${title.watchCount > 99 ? ring * 0.8 : ring}" font-weight="bold" text-anchor="middle" fill="${ink}">${title.watchCount}</text>
	<svg width="${width}" height="${ringTop - 2 * unit}">`;
				lines.forEach((line, index) => {
					const baseline =
						middle +
						((lines.length - 1) / 2 - index) * size * 1.1 -
						size * 0.36;
					row += `<text transform="translate(${baseline} ${start}) rotate(90)" font-size="${size}" font-weight="bold" fill="${ink}">${escapeXml(line)}</text>`;
				});
				row += "</svg></svg>";
				x += width + 4;
			}
		})
		.join("");
}

/** Watches per month on a plank, with the favourite weekday and the streak below. */
function habitsSvg(
	review: YearInReviewDto,
	{ width, margin }: YearImage,
	plank: number,
) {
	const { ink, muted, plank: line } = yearInReviewLook(review.year);
	const months = yearInReviewMonthChart(review);
	if (!months) return "";
	const text = (
		x: number,
		y: number,
		size: number,
		value: string,
		attributes = `fill="${muted}"`,
	) =>
		`<text x="${x}" y="${y}" font-size="${size}" ${attributes}>${escapeXml(value)}</text>`;
	const headline = `font-weight="bold" fill="${ink}"`;
	const step = (width - margin * 2) / months.bars.length;
	const bars = months.bars.map(({ tick, watches, share }, index) => {
		const middle = margin + step * (index + 0.5);
		const height = Math.max(3, share * 150);
		return `${
			watches
				? `<rect x="${middle - step / 2 + 4}" y="${plank - height}" width="${step - 8}" height="${height}" rx="3" fill="${ink}" fill-opacity="${share === 1 ? 1 : 0.5}"/>
	${text(middle, plank - height - 10, 22, String(watches), `text-anchor="middle" fill="${ink}"`)}`
				: ""
		}${text(middle, plank + 34, 22, tick, `text-anchor="middle" fill="${muted}"`)}`;
	});
	const weekdays = yearInReviewWeekdayChart(review);
	const habits = [
		weekdays && { headline: weekdays.headline, detail: "Most popular day" },
		yearInReviewStreak(review),
	].filter((habit) => !!habit);
	return `${text(margin, plank - 262, 48, months.headline, headline)}
	${text(margin, plank - 220, 26, months.detail)}
	<rect y="${plank}" width="${width}" height="${PLANK}" fill="${line}"/>
	${bars.join("")}
	${habits
		.map((habit, index) => {
			const x = margin + index * step * 6;
			return `${text(x, plank + 122, 48, habit.headline, headline)}${text(x, plank + 164, 26, habit.detail)}`;
		})
		.join("")}`;
}

/** The Year in Review page as an image: its opening, its shelf and, with room, its habits. */
export async function renderYearInReviewImage(
	review: YearInReviewDto,
	owner: { name: string; handle: string },
	format: keyof typeof YEAR_IMAGES,
) {
	const image = YEAR_IMAGES[format];
	const { width, height, margin, digits: size } = image;
	const { wall, ink, muted, plank } = yearInReviewLook(review.year);
	const coverWidth = Math.round((size * 2) / 3);
	const [first, second, ...covers] = await Promise.all([
		digitsImage(String(review.year).slice(0, 2), size, ink),
		digitsImage(String(review.year).slice(2), size, ink),
		...yearInReviewCovers(review)
			.slice(0, 2)
			.map(async ({ posterPath }) => {
				const input = await posterImage(posterPath, "w500", coverWidth, size);
				return input && { input, width: coverWidth };
			}),
	]);
	const [left, right] = covers;
	const rows = image.split
		? [
				[first, left],
				[right, second],
			]
		: [[first, left, right, second]];
	const standing = rows.flatMap((row, index) => {
		const items = row.filter((item) => !!item);
		const total =
			items.reduce((sum, item) => sum + item.width, 0) +
			COVER_GAP * (items.length - 1);
		let x = Math.round((width - total) / 2);
		return items.map((item) => {
			const at = {
				input: item.input,
				left: Math.max(0, x),
				top: (image.planks[index] ?? 0) - size,
			};
			x += item.width + COVER_GAP;
			return at;
		});
	});
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
	<rect width="${width}" height="${height}" fill="${wall}"/>
	${[...image.planks, ...image.shelf.planks].map((y) => `<rect y="${y}" width="${width}" height="${PLANK}" fill="${plank}"/>`).join("")}
	<g font-family="${YEAR_FONT}, sans-serif">
	<rect x="${margin}" y="${image.logoTop}" width="52" height="52" rx="12" fill="${BACKGROUND}"/>
	<g transform="translate(${margin + 4} ${image.logoTop + 4}) scale(.172)">${LOGO}</g>
	<text x="${margin + 68}" y="${image.logoTop + 37}" font-size="30" font-weight="bold" fill="${ink}">Opnshelf</text>
	${shelfSvg(review, image)}
	${image.chartPlank ? habitsSvg(review, image, image.chartPlank) : ""}
	</g></svg>`;
	const site = new URL(env.VITE_SITE_URL || "https://opnshelf.xyz").host;
	return sharp(Buffer.from(svg))
		.composite([
			...standing,
			{
				input: await textImage(
					`${owner.name} watched ${yearInReviewSummary(review)}.`,
					width - margin * 2,
					image.text.height,
					image.text.size,
					ink,
					true,
					YEAR_FONT,
				),
				left: margin,
				top: image.text.top,
			},
			...(image.linkTop
				? [
						{
							input: await textImage(
								`${site}${yearInReviewPath(owner.handle, review.year)}`,
								width - margin * 2,
								40,
								27,
								muted,
								false,
								YEAR_FONT,
							),
							left: margin,
							top: image.linkTop,
						},
					]
				: []),
		])
		.png()
		.toBuffer();
}

async function publicJson<T>(path: string): Promise<T> {
	const response = await fetch(new URL(path, env.VITE_API_URL), {
		credentials: "omit",
		headers: { Accept: "application/json" },
		signal: AbortSignal.timeout(5000),
		redirect: "error",
	});
	if (!response.ok) throw response;
	return response.json();
}

export async function openGraphImageResponse(request: Request) {
	const params = new URL(request.url).searchParams;
	if ([...params.values()].some((value) => value.length > 500))
		return new Response("Invalid image parameters", { status: 400 });
	const handle = params.get("handle");
	const slug = params.get("list");
	const reviewKey = params.get("review");
	const release = params.get("release");
	const year = params.get("year");
	if (year && !/^\d{4}$/.test(year))
		return new Response("Invalid image parameters", { status: 400 });
	const achievement = params.get("achievement");
	if (
		[handle, slug, reviewKey].some((value) => value === "." || value === "..")
	)
		return new Response("Invalid image parameters", { status: 400 });
	let card: SharingCard | undefined;
	let yearImage: Buffer | undefined;
	let status = 200;
	try {
		if (release) {
			const { publishedReleaseNotes } = await import("./release-notes.server");
			const entry = publishedReleaseNotes().find(
				(entry) => entry.slug === release,
			);
			if (!entry) throw new Response(null, { status: 404 });
			card = {
				title: entry.title,
				subtitle: entry.summary,
				footer: "Release Notes",
			};
		} else if (handle && reviewKey) {
			const review = await publicJson<CanonicalReviewResponseDto>(
				`/reviews/canonical/${encodeURIComponent(handle)}/${encodeURIComponent(reviewKey)}`,
			);
			card = {
				title: review.reviewTitle,
				subtitle: `by ${review.author.displayName || review.author.handle}`,
				footer: review.mediaLabel || review.mediaTitle || "Review",
				posterPath: review.posterPath,
			};
		} else if (handle) {
			const profile = await publicJson<PublicUserProfileDto>(
				`/users/${encodeURIComponent(handle)}/profile`,
			);
			const owner = profile.displayName || profile.handle;
			if (achievement) {
				// Signed out, so a hidden Achievement is missing here as well.
				const { items } = await publicJson<AchievementsDto>(
					`/users/${encodeURIComponent(handle)}/achievements`,
				);
				const shared = findAchievementCase(items, achievement);
				if (!shared?.tier.unlocked) throw new Response(null, { status: 404 });
				card = {
					title: shared.tier.name,
					subtitle: shared.tier.summary,
					footer: `Unlocked by ${owner}`,
					achievement: shared,
				};
			} else if (slug) {
				const list = await publicJson<ListWithItemsDto>(
					`/lists/user/${encodeURIComponent(profile.did)}/${encodeURIComponent(slug)}?sort=position&page=1&pageSize=8`,
				);
				card = {
					title: list.name,
					subtitle: `by ${owner}`,
					footer: `${list.total} ${list.total === 1 ? "item" : "items"}`,
					items: list.items.map((item) => ({
						title:
							typeof item.media.title === "string"
								? item.media.title
								: "Media Item",
						posterPath: item.media.posterPath,
					})),
				};
			} else if (year) {
				// The API refuses this anonymous read when the Watches are private.
				const review = await publicJson<YearInReviewDto>(
					`/users/${encodeURIComponent(profile.did)}/year-in-review/${year}`,
				);
				yearImage = await renderYearInReviewImage(
					review,
					{ name: owner, handle: profile.handle },
					params.get("format") === "portrait" ? "portrait" : "wide",
				);
			} else {
				card = {
					title: params.get("view") === "shelf" ? `${owner}'s Shelf` : owner,
					subtitle: `@${profile.handle}`,
					items: [],
				};
				// Privacy applies to derived images too. Never query a private Shelf.
				if (profile.watchesPublic === true) {
					const shelf = await publicJson<ShelfResponseDto>(
						`/users/${encodeURIComponent(profile.did)}/shelf?page=1&pageSize=8&sortOrder=desc`,
					);
					card.items = shelf.items.map((item) => ({
						title: item.type === "movie" ? item.title : item.showTitle,
						posterPath: item.posterPath,
					}));
				}
			}
		} else if (slug || reviewKey || year || achievement || params.has("view")) {
			return new Response("Missing profile handle", { status: 400 });
		} else if (params.get("title")) {
			const posterPath = params.get("poster");
			if (posterPath && !POSTER_PATH.test(posterPath))
				return new Response("Invalid poster", { status: 400 });
			card = {
				title: params.get("title") || "Opnshelf",
				subtitle:
					params.get("subtitle") ||
					"Movies, shows, and your taste in good company.",
				posterPath: posterPath || undefined,
			};
		}
	} catch (error) {
		status =
			error instanceof Response && [401, 403, 404].includes(error.status)
				? 404
				: 503;
	}
	const image =
		yearImage ??
		(await renderOpenGraphImage(status === 200 ? card : undefined));
	return new Response(new Uint8Array(image), {
		status,
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
