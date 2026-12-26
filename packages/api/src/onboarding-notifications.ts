import type { UpdateNotificationSettingsDto } from "./generated";

type Toggle = keyof UpdateNotificationSettingsDto;

export const ONBOARDING_NOTIFICATION_TOPICS = [
	{
		label: "Watchlist releases",
		example: "The Long Way Home releases today",
		push: "pushWatchlistReleases",
		email: "emailWatchlistReleases",
	},
	{
		label: "New seasons",
		example: "A show you follow is back",
		push: "pushNewSeasons",
		email: "emailNewSeasons",
	},
	{
		label: "Weekly new releases",
		example: "Your weekend watch starts here",
		push: "pushNewReleases",
		email: "emailNewReleases",
	},
	{
		label: "Your Watch Recap",
		example: "Your week in review",
		push: "pushStats",
		email: "emailStats",
	},
] as const satisfies readonly {
	label: string;
	example: string;
	push: Toggle;
	email: Toggle;
}[];

export type OnboardingNotificationTopic =
	(typeof ONBOARDING_NOTIFICATION_TOPICS)[number];
