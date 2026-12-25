/** Achievements and their tiers, the only place that holds their text and
 * thresholds. Tier keys are stored with unlocks and used in shared links, so a
 * tier may be renamed or tuned but its key never changes (ADR 0059). */

export type AchievementKey =
	| "movies"
	| "episodes"
	| "seasons"
	| "streak"
	| "reviews"
	| "ratings";

type Achievement = {
	key: AchievementKey;
	name: string;
	description: string;
	/** Derived from Watches, so other people see it only with a Public Shelf. */
	fromWatches: boolean;
	requirement: (threshold: string) => string;
	summary: (threshold: string) => string;
	tiers: { key: string; name: string; threshold: number }[];
};

const tier = (threshold: number, key: string, name: string) => ({
	key,
	name,
	threshold,
});

const reviews = (count: string) =>
	`${count} ${count === "1" ? "Review" : "Reviews"}`;

export const ACHIEVEMENTS: Achievement[] = [
	{
		key: "movies",
		name: "Movies",
		description: "Different movies watched. Rewatches do not add to it.",
		fromWatches: true,
		requirement: (n) => `Watch ${n} different movies`,
		summary: (n) => `${n} different movies watched`,
		tiers: [
			tier(10, "opening-night", "Opening Night"),
			tier(50, "regular", "Regular"),
			tier(100, "matinee-idol", "Matinee Idol"),
			tier(250, "season-ticket", "Season Ticket"),
			tier(500, "projectionist", "Projectionist"),
			tier(1000, "cinematheque", "Cinematheque"),
		],
	},
	{
		key: "episodes",
		name: "Episodes",
		description:
			"Different episodes watched, specials included. Rewatches do not add to it.",
		fromWatches: true,
		requirement: (n) => `Watch ${n} different episodes`,
		summary: (n) => `${n} different episodes watched`,
		tiers: [
			tier(50, "pilot", "Pilot"),
			tier(250, "just-one-more", "Just One More"),
			tier(1000, "prime-time", "Prime Time"),
			tier(2500, "showrunner", "Showrunner"),
			tier(5000, "syndicated", "Syndicated"),
			tier(10_000, "never-off-air", "Never Off Air"),
		],
	},
	{
		key: "seasons",
		name: "Seasons",
		description:
			"Seasons with every episode aired and watched. Specials do not count.",
		fromWatches: true,
		requirement: (n) => `Complete ${n} seasons`,
		summary: (n) => `${n} seasons completed`,
		tiers: [
			tier(5, "season-finale", "Season Finale"),
			tier(25, "box-set", "Box Set"),
			tier(50, "back-to-back", "Back to Back"),
			tier(100, "completionist", "Completionist"),
			tier(250, "the-archive", "The Archive"),
			tier(500, "final-cut", "Final Cut"),
		],
	},
	{
		key: "streak",
		name: "Watch Streak",
		description: "Most days in a row with a dated Watch.",
		fromWatches: true,
		requirement: (n) => `Watch something ${n} days in a row`,
		summary: (n) => `${n} days in a row`,
		tiers: [
			tier(3, "three-night-run", "Three-Night Run"),
			tier(7, "full-week", "Full Week"),
			tier(14, "fortnight", "Fortnight"),
			tier(30, "monthly-pass", "Monthly Pass"),
			tier(100, "long-run", "Long Run"),
			tier(365, "every-single-day", "Every Single Day"),
		],
	},
	{
		key: "reviews",
		name: "Reviews",
		description: "Reviews written on Opnshelf.",
		fromWatches: false,
		requirement: (n) => `Write ${reviews(n)}`,
		summary: (n) => `${reviews(n)} written`,
		tiers: [
			tier(1, "first-word", "First Word"),
			tier(5, "columnist", "Columnist"),
			tier(10, "critic", "Critic"),
			tier(25, "front-page", "Front Page"),
			tier(50, "byline", "Byline"),
			tier(100, "critic-at-large", "Critic at Large"),
		],
	},
	{
		key: "ratings",
		name: "Ratings",
		description: "Movies, shows, seasons and episodes rated.",
		fromWatches: false,
		requirement: (n) => `Rate ${n} titles`,
		summary: (n) => `${n} titles rated`,
		tiers: [
			tier(10, "first-impression", "First Impression"),
			tier(50, "tastemaker", "Tastemaker"),
			tier(100, "strong-opinions", "Strong Opinions"),
			tier(250, "panel-of-one", "Panel of One"),
			tier(500, "the-jury", "The Jury"),
			tier(1000, "final-verdict", "Final Verdict"),
		],
	},
];
