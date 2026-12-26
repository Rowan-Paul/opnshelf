import { emailButton, emailDocument, escapeHtml } from "../email/email-layout";
import type { UnifiedSearchResultDto } from "../search/dto/search.dto";
import { mediaPath } from "./notification-media-path";
import type { BackendEnv } from "../config/env.schema";
import type { Prisma } from "../generated/client";
import { dbDateOf, utcToday } from "../common/time";

/** One key per User, so the unique delivery index allows a single email ever. */
export const FIRST_WATCH_EVENT_KEY = "onboarding:first-watch";
export const FIRST_WATCH_CATEGORY = "Onboarding";
export const FIRST_WATCH_DELAY_MS = 24 * 3_600_000;
export const FIRST_WATCH_TITLE = "Log your first movie on Opnshelf";
export const FIRST_WATCH_BODY =
	"Your Shelf is still empty. Search for the last movie you watched and mark it as watched to get started.";

/**
 * Who may still receive the email; null while the feature is off. Checked when
 * queuing and again just before sending, because a User can log a Watch between.
 */
export function firstWatchEligibility(
	config: BackendEnv,
): Prisma.NotificationSettingsWhereInput | null {
	if (!config.FIRST_WATCH_EMAIL_LAUNCH_AT) return null;
	return {
		email: { not: null },
		emailVerifiedAt: { not: null },
		emailOnboarding: true,
		// Someone who switched off every other email does not want this one.
		OR: [
			{ emailNewReleases: true },
			{ emailWatchlistReleases: true },
			{ emailNewSeasons: true },
			{ emailStats: true },
		],
		user: {
			createdAt: { gte: dbDateOf(config.FIRST_WATCH_EMAIL_LAUNCH_AT) },
			trackedMovies: { none: {} },
			trackedEpisodes: { none: {} },
			watchingCheckIn: { is: null },
			letterboxdTransfers: {
				none: { status: { in: ["transferring", "completed"] } },
			},
			integrationConnections: {
				none: { OR: [{ status: "active" }, { initialised: true }] },
			},
		},
	};
}

type Suggestion = { title: string; path: string; posterPath: string };
type Suggestions = { popular: Suggestion[]; trending: Suggestion[] };

const ROW_SIZE = 3;

/**
 * Movies many people have seen, then what is trending. The Onboarding deck mixes
 * in current titles, so those are kept to the trending row.
 */
export function firstWatchSuggestions(
	deck: UnifiedSearchResultDto[],
	trending: UnifiedSearchResultDto[],
): Suggestions {
	const today = utcToday();
	const row = (items: UnifiedSearchResultDto[]) =>
		items
			.flatMap((item): Suggestion[] => {
				const title = item.title ?? item.name;
				const released = item.release_date ?? item.first_air_date;
				if (!title || !item.poster_path || !released || released > today)
					return [];
				const kind = item.media_type === "movie" ? "movies" : "shows";
				return [
					{
						title,
						path: mediaPath(kind, String(item.id), title),
						posterPath: item.poster_path,
					},
				];
			})
			.slice(0, ROW_SIZE);
	const current = new Set(
		trending.map((item) => `${item.media_type}:${item.id}`),
	);
	return {
		popular: row(
			deck.filter(
				(item) =>
					item.media_type === "movie" && !current.has(`movie:${item.id}`),
			),
		),
		trending: row(trending),
	};
}

/** Logos are served by the Web App; email clients do not show SVG. */
const IMPORT_SOURCES = [
	{ id: "letterboxd", name: "Letterboxd", path: "/letterboxd-transfer" },
	{ id: "trakt", name: "Trakt", path: "/integrations/trakt" },
	{ id: "popfeed", name: "Popfeed", path: "/integrations/popfeed" },
	{ id: "bingers", name: "Bingers", path: "/integrations/bingers" },
];

const CELL_TEXT =
	"font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.4;color:#0f172a";
const LINK_TEXT = "color:#0f172a;text-decoration:none";

function section(heading: string, cells: string[], intro = ""): string {
	return `<h2 class="email-text" style="margin:28px 0 12px;font-size:20px;line-height:1.3;color:#0f172a">${heading}</h2>${intro ? `<p class="email-muted" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#475569">${intro}</p>` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed"><tr>${cells.join("")}</tr></table>`;
}

export function firstWatchEmail(
	input: { baseUrl: string; unsubscribeUrl?: string } & Suggestions,
): { text: string; html: string } {
	const absolute = (path: string) => new URL(path, input.baseUrl).toString();
	const search = absolute("/search?type=movies");
	const why =
		"You get this email once, because you recently joined Opnshelf and have not logged a Watch yet.";
	const rows = [
		{ heading: "Seen one of these?", items: input.popular },
		{ heading: "Trending this week", items: input.trending },
	].filter(({ items }) => items.length > 0);
	const importHeading = "Already track somewhere else?";
	const importBody = "Bring your Watches with you.";
	const posters = (items: Suggestion[]) => {
		const cells = items.map(
			({ title, path, posterPath }) =>
				`<td width="33%" valign="top" class="email-text" style="padding-right:12px;${CELL_TEXT}"><a href="${escapeHtml(absolute(path))}" class="email-text" style="${LINK_TEXT}"><img src="https://image.tmdb.org/t/p/w342${escapeHtml(posterPath)}" alt="" width="160" style="display:block;width:100%;max-width:160px;margin:0 0 8px;border:0;border-radius:8px">${escapeHtml(title)}</a></td>`,
		);
		// Keep posters the same size when a row is short.
		while (cells.length < ROW_SIZE) cells.push('<td width="33%"></td>');
		return cells;
	};
	const sources = IMPORT_SOURCES.map(
		({ id, name, path }) =>
			`<td width="25%" align="center" valign="top" class="email-text" style="${CELL_TEXT}"><a href="${escapeHtml(absolute(path))}" class="email-text" style="${LINK_TEXT}"><img src="${escapeHtml(absolute(`/integrations/${id}.png`))}" alt="" width="40" height="40" style="display:block;margin:0 auto 8px;border:0;border-radius:9px">${name}</a></td>`,
	);
	return {
		text: [
			FIRST_WATCH_TITLE,
			FIRST_WATCH_BODY,
			`Log your first movie: ${search}`,
			...rows.map(({ heading, items }) =>
				[
					heading,
					...items.map(({ title, path }) => `${title}: ${absolute(path)}`),
				].join("\n"),
			),
			[
				`${importHeading} ${importBody}`,
				...IMPORT_SOURCES.map(({ name, path }) => `${name}: ${absolute(path)}`),
			].join("\n"),
			why,
			input.unsubscribeUrl ? `Unsubscribe: ${input.unsubscribeUrl}` : "",
		]
			.filter(Boolean)
			.join("\n\n"),
		html: emailDocument({
			baseUrl: input.baseUrl,
			heading: FIRST_WATCH_TITLE,
			body: FIRST_WATCH_BODY,
			content: `${emailButton("Log your first movie", search)}${rows.map(({ heading, items }) => section(heading, posters(items))).join("")}${section(importHeading, sources, importBody)}`,
			footer: `${why}${input.unsubscribeUrl ? ` <a href="${escapeHtml(input.unsubscribeUrl)}" class="email-muted" style="color:#475569">Unsubscribe</a>` : ""}`,
		}),
	};
}
