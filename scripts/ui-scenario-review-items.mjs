// One item for every question Needs attention can ask, plus enough Watch dates
// and Ratings to settle a group at once.
const poster = "/q6y0Go1tsGEsmtFryDOJo3dEmqu.jpg";
const DATE = "Choose which watch date to keep.";
const RATING = "Both services have different Ratings. Choose which to use.";

const record = (kind, title, displayValue, extra = {}) => ({
	key: `${kind}:${title}`,
	kind,
	mediaType: ["list", "watchlist", "favorites"].includes(kind) ? "list" : "movie",
	mediaId: "1",
	season: 0,
	episode: 0,
	title,
	displayValue,
	...extra,
});
const item = (id, kind, title, local, remote, extra = {}) => ({
	id,
	kind,
	ignored: false,
	recovery: "choose",
	remoteState: remote === undefined ? "missing" : "present",
	issue: DATE,
	posterPath: poster,
	...(local !== undefined && { opnshelf: record(kind, title, local, extra.record) }),
	...(remote !== undefined && { remote: record(kind, title, remote, extra.record) }),
	opnshelfVersion: `${id}-local`,
	remoteVersion: `${id}-remote`,
	candidates: [],
	...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "record")),
});
const date = (id, title, year, local, remote) => item(id, "watch", title, local, remote, { year });
const rating = (id, title, year, local, remote) => item(id, "rating", title, String(local), String(remote), { year, issue: RATING });

export const reviewItems = () => [
	date("date-1", "Inception", 2010, "2024-03-03T19:15:00.000Z", "2024-03-04T00:15:00.000Z"),
	rating("rating-1", "Dune", 2021, 8, 5),
	item("duplicate", "watch", "Past Lives", "2023-09-02T18:00:00.000Z", undefined, {
		year: 2023,
		recovery: "retry",
		issue: "Confirm whether these Watches are the same viewing.",
		candidates: [record("watch", "Past Lives", "2023-09-02T18:04:00.000Z")],
	}),
	item("list", "list", "Rainy Sunday films", "Rainy Sunday films · 11 titles · private", "Rainy Sunday films · 9 titles · private", {
		issue: "Both services changed this List. Choose which version to keep; choosing a missing version deletes the other.",
		posterPath: undefined,
		listComparison: {
			onlyOpnshelf: ["Aftersun (2022)", "Paterson (2016)", "Columbus (2017)"],
			onlyRemote: ["Arrival (2016)"],
			inBoth: ["Before Sunrise (1995)", "Lost in Translation (2003)", "Severance · Season 1", "Perfect Days (2023)", "The Holdovers (2023)", "Frances Ha (2013)", "Amélie (2001)", "Her (2013)"],
			changes: ["notes", "order"],
			opnshelf: {
				notes: [{ title: "Her (2013)", note: "With headphones" }],
				order: ["Before Sunrise (1995)", "Lost in Translation (2003)", "Severance · Season 1", "Perfect Days (2023)", "The Holdovers (2023)", "Frances Ha (2013)", "Amélie (2001)", "Her (2013)"],
			},
			remote: {
				notes: [{ title: "Her (2013)", note: "" }],
				order: ["Her (2013)", "Before Sunrise (1995)", "Lost in Translation (2003)", "Severance · Season 1", "Perfect Days (2023)", "The Holdovers (2023)", "Frances Ha (2013)", "Amélie (2001)"],
			},
			removedFromOpnshelf: ["Aftersun (2022)", "Paterson (2016)", "Columbus (2017)"],
			removedFromRemote: ["Arrival (2016)"],
		},
	}),
	item("missing", "watch", "Perfect Days", "2024-01-14T20:30:00.000Z", undefined, {
		year: 2023,
		issue: "Both services changed this Watch. Choose which version to keep; choosing a missing version deletes the other.",
	}),
	item("match", "watch", "Monster", undefined, "2024-02-08T18:00:00.000Z", {
		recovery: "retry",
		issue: "Choose a TMDB match for this title.",
		posterPath: undefined,
		record: { mediaId: null },
	}),
	item("unconfirmed", "review", "Anatomy of a Fall", "The courtroom scenes never tell you who to believe, and that is the point.", undefined, {
		year: 2023,
		recovery: "verify",
		remoteState: "unknown",
		issue: "The outcome of creating this Trakt Review is unknown.",
	}),
	item("gap", "list", "Every Hitchcock", "Every Hitchcock · 12 titles · public", "Trakt could not return the complete List. Its contents are preserved.", {
		recovery: "retry",
		issue: "Trakt returned an incomplete List.",
		posterPath: undefined,
		missingItems: 1,
		listVersion: "gap-1",
		removals: ["Rope (1948)"],
	}),
	item("stuck", "library", "Heat", undefined, "Unknown format", {
		year: 1995,
		recovery: "retry",
		issue: "Trakt did not supply a supported ownership format. No Digital format was assumed.",
	}),
	date("date-2", "Parasite", 2019, "2020-02-11T20:00:00.000Z", "2020-02-12T01:00:00.000Z"),
	date("date-3", "The Holdovers", 2023, "2023-12-26T15:40:00.000Z", "2023-12-26T20:40:00.000Z"),
	rating("rating-2", "Barbie", 2023, 6, 8),
	rating("rating-3", "Tár", 2022, 10, 7),
];

export const reviewMatches = () => [
	["1050035", "Monster", 2023, "A mother demands answers from a teacher when her son begins acting strangely."],
	["504", "Monster", 2003, "An emotionally scarred highway drifter shoots a sadistic trick."],
	["43933", "Monsters", 2010, "A journalist agrees to escort an American tourist through an infected zone."],
].map(([tmdbId, title, year, overview]) => ({ tmdbId, mediaType: "movie", title, year, overview, posterPath: poster }));

export const reviewGroup = (item) =>
	item.kind === "watch" && item.issue === DATE
		? "watchDates"
		: item.kind === "rating" && item.issue === RATING
			? "ratings"
			: ["list", "watchlist", "favorites"].includes(item.kind)
				? "lists"
				: "other";
