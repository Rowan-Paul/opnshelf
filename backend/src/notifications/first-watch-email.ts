import { emailButton, emailDocument, escapeHtml } from "../email/email-layout";
import type { BackendEnv } from "../config/env.schema";
import type { Prisma } from "../generated/client";
import { dbDateOf } from "../common/time";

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
	if (!config.FIRST_WATCH_EMAIL_FROM) return null;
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
			createdAt: { gte: dbDateOf(config.FIRST_WATCH_EMAIL_FROM) },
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

export function firstWatchEmail(input: {
	baseUrl: string;
	unsubscribeUrl?: string;
}): { text: string; html: string } {
	const search = new URL("/search?type=movies", input.baseUrl).toString();
	const transfer = new URL("/letterboxd-transfer", input.baseUrl).toString();
	const why =
		"You get this email once, because you recently joined Opnshelf and have not logged a Watch yet.";
	return {
		text: [
			FIRST_WATCH_TITLE,
			FIRST_WATCH_BODY,
			`Log your first movie: ${search}`,
			`Already keep a diary on Letterboxd? Import from Letterboxd: ${transfer}`,
			why,
			input.unsubscribeUrl ? `Unsubscribe: ${input.unsubscribeUrl}` : "",
		]
			.filter(Boolean)
			.join("\n\n"),
		html: emailDocument({
			baseUrl: input.baseUrl,
			heading: FIRST_WATCH_TITLE,
			body: FIRST_WATCH_BODY,
			content: `${emailButton("Log your first movie", search)}<p class="email-muted" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#475569">Already keep a diary on Letterboxd? <a href="${escapeHtml(transfer)}" class="email-link" style="color:#654c00">Import from Letterboxd</a></p>`,
			footer: `${why}${input.unsubscribeUrl ? ` <a href="${escapeHtml(input.unsubscribeUrl)}" class="email-muted" style="color:#475569">Unsubscribe</a>` : ""}`,
		}),
	};
}
