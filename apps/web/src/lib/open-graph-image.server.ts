import {
	type AchievementCase,
	type AchievementsDto,
	achievementArtwork,
	type CanonicalReviewResponseDto,
	findAchievementCase,
	type ListWithItemsDto,
	type PublicUserProfileDto,
	type ShelfResponseDto,
	type YearInReviewDto,
	yearInReviewPath,
	yearInReviewSummary,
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
) {
	const { data, info } = await sharp({
		text: {
			text: `<span foreground="${color}">${escapeXml(value.slice(0, 180))}</span>`,
			font: `DejaVu Sans ${bold ? "Bold " : ""}${size}`,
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

const PORTRAIT = { width: 1080, height: 1920, margin: 80 };

/** The six titles a card shows: the year's shows and movies, alternating. */
function yearTitles(review: YearInReviewDto, count: number) {
	const titles = [];
	for (let i = 0; i < 5; i++)
		for (const title of [review.topShows[i], review.topMovies[i]])
			if (title) titles.push(title);
	return titles.slice(0, count);
}

/** The portrait Year in Review card, sized for stories and phone screens. */
export async function renderYearInReviewCard(
	review: YearInReviewDto,
	owner: { name: string; handle: string },
) {
	const { width, height, margin } = PORTRAIT;
	const inner = width - margin * 2;
	const gap = 28;
	const posterWidth = Math.floor((inner - gap * 2) / 3);
	const posterHeight = Math.floor(posterWidth * 1.5);
	const titles = yearTitles(review, 6);
	const tiles = await Promise.all(
		titles.map(async (title, index) => {
			const left = margin + (index % 3) * (posterWidth + gap);
			const top = 706 + Math.floor(index / 3) * (posterHeight + gap);
			const poster = await posterImage(
				title.posterPath,
				"w342",
				posterWidth,
				posterHeight,
			);
			return {
				input:
					poster ??
					(await textImage(
						title.title,
						posterWidth - 32,
						posterHeight - 48,
						28,
						"#CBD5E1",
					)),
				left: poster ? left : left + 16,
				top: poster ? top : top + 24,
				tile: { left, top },
			};
		}),
	);
	const stats = [
		[review.movieWatches, "Movie Watches"],
		[review.episodeWatches, "Episode Watches"],
		[review.longestStreak, "Days in a row"],
	] as const;
	const column = inner / 3;
	const barWidth = (inner - 11 * 14) / 12;
	const max = Math.max(1, ...review.monthlyWatches);
	const bars = review.monthlyWatches
		.map((count, month) => {
			const barHeight = count ? Math.max(8, (count / max) * 104) : 4;
			return `<rect x="${margin + month * (barWidth + 14)}" y="${1758 - barHeight}" width="${barWidth}" height="${barHeight}" rx="6" fill="${count ? "#F3BC00" : "#1E293B"}"/><text x="${margin + month * (barWidth + 14) + barWidth / 2}" y="1792" font-size="22" fill="#CBD5E1" text-anchor="middle">${"JFMAMJJASOND"[month]}</text>`;
		})
		.join("");
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
	<rect width="${width}" height="${height}" fill="${BACKGROUND}"/>
	<g transform="translate(66 76) scale(.3)">${LOGO}</g>
	<g font-family="DejaVu Sans, sans-serif" fill="#F8FAFC">
	<text x="156" y="130" font-size="38" font-weight="bold">Opnshelf</text>
	<text x="${margin - 8}" y="420" font-size="200" font-weight="bold">${review.year}</text>
	<text x="${margin}" y="488" font-size="52" fill="#F3BC00" font-weight="bold">in Review</text>
	${stats.map(([value, label], i) => `<text x="${margin + i * column}" y="612" font-size="68" font-weight="bold">${value}</text><text x="${margin + i * column}" y="656" font-size="27" fill="#CBD5E1">${label}</text>`).join("")}
	${tiles.map(({ tile }) => `<rect x="${tile.left}" y="${tile.top}" width="${posterWidth}" height="${posterHeight}" rx="8" fill="#1E293B"/>`).join("")}
	${bars}
	</g></svg>`;
	const site = new URL(env.VITE_SITE_URL || "https://opnshelf.xyz").host;
	return sharp(Buffer.from(svg))
		.composite([
			{
				input: await textImage(owner.name, inner, 64, 44, "#F8FAFC", true),
				left: margin,
				top: 186,
			},
			{
				input: await textImage(
					`${site}${yearInReviewPath(owner.handle, review.year)}`,
					inner,
					40,
					26,
					"#CBD5E1",
				),
				left: margin,
				top: 1832,
			},
			...tiles.map(({ input, left, top }) => ({ input, left, top })),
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
	let portrait: Buffer | undefined;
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
				if (params.get("format") === "portrait")
					portrait = await renderYearInReviewCard(review, {
						name: owner,
						handle: profile.handle,
					});
				else
					card = {
						title: `${year} in Review`,
						subtitle: `by ${owner}`,
						footer: yearInReviewSummary(review),
						items: yearTitles(review, 8),
					};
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
		portrait ?? (await renderOpenGraphImage(status === 200 ? card : undefined));
	return new Response(new Uint8Array(image), {
		status,
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
