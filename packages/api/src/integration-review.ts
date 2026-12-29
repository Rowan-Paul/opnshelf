import type {
	IntegrationIssueDto,
	IntegrationIssueGroupsDto,
	IntegrationMatchCandidateDto,
	IntegrationResolveDto,
	SyncRecordDto,
	SyncStatusDto,
} from "./generated/types.gen";
import {
	acceptMissingItemsCopy,
	acceptMissingItemsLabel,
	type IntegrationDefinition,
	integrationIssueRecovery,
} from "./integrations";
import { epochMs, formatInstant } from "./time";
import { traktRecordTitle } from "./trakt-sync";

export type IntegrationReviewGroup = keyof IntegrationIssueGroupsDto;

const GROUP_LABELS: Record<IntegrationReviewGroup, string> = {
	watchDates: "Watch dates",
	ratings: "Ratings",
	lists: "Lists",
	other: "Other",
};

export type IntegrationReviewValue =
	| {
			type: "date";
			date: string;
			time: string;
			dateDiffers: boolean;
			timeDiffers: boolean;
	  }
	| { type: "rating"; value: number; label: string }
	| {
			type: "titles";
			name?: string;
			sections: { heading: string; titles: string[] }[];
	  }
	| { type: "text"; text: string; muted: boolean };

export type IntegrationReviewConfirmation = {
	title: string;
	body?: string;
	change?: { label: string; from: string; to: string };
	lists: { heading: string; titles: string[] }[];
	check?: string;
	label: string;
	destructive: boolean;
};

export type IntegrationReviewChoice = {
	label: string;
	tone: "primary" | "secondary" | "destructive";
	body: IntegrationResolveDto;
	saved: string;
	confirm?: IntegrationReviewConfirmation;
};

export type IntegrationReviewSide = {
	side: "opnshelf" | "remote";
	service: string;
	value: IntegrationReviewValue;
	choice?: IntegrationReviewChoice;
};

export type IntegrationReviewCard = {
	kind: string;
	title: string;
	showPoster: boolean;
	posterPath?: string;
	question: string;
	detail: string;
	sides: IntegrationReviewSide[];
	shared: string[];
	choices: IntegrationReviewChoice[];
	match?: { search: string; prominent: boolean };
	retry?: IntegrationReviewChoice;
};

const KIND_LABELS: Record<string, string> = {
	watch: "Watch",
	rating: "Rating",
	list: "List",
	watchlist: "Watchlist",
	favorites: "Favorites",
	library: "Library Item",
	note: "Note",
	review: "Review",
};
const LIST_KINDS = ["list", "watchlist", "favorites"];
const MATCH_ISSUES = [
	"Choose a TMDB match for this title.",
	"TMDB doesn’t have the title linked to this item. Find the matching title.",
];
const BOTH_CHANGED = /^Both services changed this (Watch|List)\./;
const COVERED_ISSUES = [
	"Choose which watch date to keep.",
	"Both services have different Ratings. Choose which to use.",
	"Confirm whether these Watches are the same viewing.",
	"Choose which version to keep.",
	MATCH_ISSUES[0],
];

export function integrationKindLabel(kind: string) {
	return KIND_LABELS[kind] ?? "Item";
}

function kindPhrase(kind: string) {
	if (kind === "watchlist") return "your watchlist";
	if (kind === "favorites") return "your Favorites";
	return `this ${KIND_LABELS[kind] ?? "item"}`;
}

export function integrationItemTitle(
	item: Pick<IntegrationIssueDto, "opnshelf" | "remote"> & { year?: number },
) {
	const title =
		traktRecordTitle(item.opnshelf) ?? traktRecordTitle(item.remote);
	if (!title) return "Removed item";
	const { mediaType } = item.opnshelf ?? item.remote ?? {};
	return item.year && (mediaType === "movie" || mediaType === "show")
		? `${title} (${item.year})`
		: title;
}

const isDate = (value: string | undefined): value is string =>
	value !== undefined &&
	/^\d{4}-\d{2}-\d{2}T/.test(value) &&
	Number.isFinite(epochMs(value));
const dateOf = (value: string) =>
	formatInstant(value, [], { dateStyle: "medium" });
const timeOf = (value: string) =>
	formatInstant(value, [], { timeStyle: "short" });

export function integrationDisplayValue(value: string) {
	return isDate(value) ? `${dateOf(value)}, ${timeOf(value)}` : value;
}

export function integrationStarsLabel(value: number) {
	const stars = value / 2;
	return `${stars} ${stars === 1 ? "star" : "stars"}`;
}

const countOf = (count: number, one: string, many = `${one}s`) =>
	`${count.toLocaleString("en")} ${count === 1 ? one : many}`;

function plainValue(kind: string, record: SyncRecordDto) {
	return kind === "rating" && Number(record.displayValue)
		? integrationStarsLabel(Number(record.displayValue))
		: integrationDisplayValue(record.summary ?? record.displayValue);
}

function sideValue(
	item: IntegrationIssueDto,
	side: "opnshelf" | "remote",
	service: string,
): IntegrationReviewValue {
	const record = item[side];
	const other = item[side === "remote" ? "opnshelf" : "remote"];
	if (!record)
		return {
			type: "text",
			text:
				side === "remote" && integrationIssueRecovery(item) === "verify"
					? "Not confirmed yet"
					: side === "remote"
						? `Not on ${service}`
						: `Not in ${service}`,
			muted: true,
		};
	const lists = item.listComparison;
	if (lists) {
		const titles = side === "opnshelf" ? lists.onlyOpnshelf : lists.onlyRemote;
		const { description, notes, order } = lists[side];
		return {
			type: "titles",
			...(lists.changes.includes("name") ? { name: record.title } : {}),
			sections: [
				{
					heading: !other
						? countOf(titles.length, "title")
						: titles.length
							? `Only ${side === "remote" ? "on" : "in"} ${service} (${titles.length.toLocaleString("en")})`
							: "No extra titles",
					titles,
				},
				...(description === undefined
					? []
					: [
							{
								heading: "Description",
								titles: [description || "No description"],
							},
						]),
				{
					heading: "Notes that differ",
					titles: notes.map(
						({ title, note }) => `${title}: ${note || "no note"}`,
					),
				},
				{
					heading: "Order of the titles in both",
					titles: order.map((title, index) => `${index + 1}. ${title}`),
				},
			].filter(({ titles }, index) => index === 0 || titles.length > 0),
		};
	}
	const value = record.summary ?? record.displayValue;
	if (item.kind === "rating" && Number(value))
		return {
			type: "rating",
			value: Number(value),
			label: integrationStarsLabel(Number(value)),
		};
	if (item.kind === "watch" && isDate(value)) {
		const compared = isDate(other?.displayValue) ? other.displayValue : null;
		return {
			type: "date",
			date: dateOf(value),
			time: timeOf(value),
			dateDiffers: compared !== null && dateOf(value) !== dateOf(compared),
			timeDiffers: compared !== null && timeOf(value) !== timeOf(compared),
		};
	}
	return { type: "text", text: integrationDisplayValue(value), muted: false };
}

const CHANGE_LABELS = {
	name: "the name",
	description: "the description",
	notes: "notes",
	order: "the order",
};
const joined = (parts: string[]) =>
	parts.length < 2
		? parts.join("")
		: `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

export function integrationReviewCard(
	item: IntegrationIssueDto,
	{ name, directions }: Pick<IntegrationDefinition, "name" | "directions">,
): IntegrationReviewCard {
	const canSend = directions.some((direction) => direction !== "inbound");
	const recovery = integrationIssueRecovery(item);
	const { opnshelf: local, remote, kind } = item;
	const isList = LIST_KINDS.includes(kind);
	const title = integrationItemTitle(item);
	const phrase = kindPhrase(kind);
	const versions = {
		opnshelfVersion: item.opnshelfVersion,
		remoteVersion: item.remoteVersion,
	};
	const at = { opnshelf: "in Opnshelf", remote: `on ${name}` };
	const services = { opnshelf: "Opnshelf", remote: name };
	const issue = COVERED_ISSUES.includes(item.issue) ? "" : item.issue;
	const retry = (
		label: string,
		tone: "primary" | "secondary" = "secondary",
	): IntegrationReviewChoice => ({
		label,
		tone,
		body: { action: "retry" },
		saved: `We’ll check this again on the next ${name} sync.`,
	});
	const sides = (["opnshelf", "remote"] as const).map(
		(side): IntegrationReviewSide => ({
			side,
			service: services[side],
			value: sideValue(item, side, services[side]),
		}),
	);
	const unmatched =
		!isList && remote?.mediaId === null && remote.mediaType !== "list";
	const card = {
		kind: integrationKindLabel(kind),
		title,
		showPoster: !isList,
		...(item.posterPath ? { posterPath: item.posterPath } : {}),
		sides,
		shared: item.listComparison?.inBoth ?? [],
		choices: [] as IntegrationReviewChoice[],
		...(unmatched && remote
			? { match: { search: remote.title, prominent: false } }
			: {}),
		retry: retry("Check again"),
	};

	const keep = (side: "opnshelf" | "remote"): IntegrationReviewChoice => {
		const target = side === "opnshelf" ? "remote" : "opnshelf";
		const kept = item[side];
		const replaced = item[target];
		const body = { action: side, ...versions };
		if (isList) {
			const lists = item.listComparison;
			const added =
				(side === "opnshelf" ? lists?.onlyOpnshelf : lists?.onlyRemote) ?? [];
			const removed =
				(side === "opnshelf"
					? lists?.removedFromRemote
					: lists?.removedFromOpnshelf) ?? [];
			const extra =
				(side === "opnshelf" ? lists?.onlyRemote : lists?.onlyOpnshelf) ?? [];
			const stays = extra.length - removed.length;
			const other = lists?.changes.map((change) => CHANGE_LABELS[change]) ?? [];
			return {
				label: `Keep ${services[side]} version`,
				tone: "secondary",
				body,
				saved: `Saved. The version ${at[target]} will be updated.`,
				confirm: {
					title: `Change ${phrase} ${at[target]}?`,
					body: [
						...(other.length
							? [`This also replaces ${joined(other)} ${at[target]}.`]
							: []),
						...(stays > 0
							? [
									`${countOf(stays, "title")} only ${at[target]} ${stays === 1 ? "stays" : "stay"} there, because you sync one way.`,
								]
							: []),
					].join(" "),
					lists: [
						{ heading: `Removed ${at[target]}`, titles: removed },
						{ heading: `Added ${at[target]}`, titles: added },
					].filter(({ titles }) => titles.length),
					label:
						removed.length && added.length
							? `Remove ${removed.length} and add ${added.length}`
							: removed.length
								? `Remove ${countOf(removed.length, "title")}`
								: added.length
									? `Add ${countOf(added.length, "title")}`
									: "Replace this version",
					destructive: removed.length > 0,
				},
			};
		}
		const noun = kind === "watch" ? "watch date" : integrationKindLabel(kind);
		const from = replaced ? plainValue(kind, replaced) : "";
		const to = kept ? plainValue(kind, kept) : "";
		return {
			label:
				kind === "watch"
					? "Keep this date"
					: kind === "rating"
						? `Keep ${to}`
						: `Keep ${services[side]} version`,
			tone: "secondary",
			body,
			saved:
				kind === "watch" || kind === "rating"
					? `Saved. ${services[target]} gets ${to}.`
					: `Saved. ${services[target]} gets the ${services[side]} version.`,
			confirm: {
				title: `Replace the ${noun} ${at[target]}?`,
				change: { label: `${title} ${at[target]}`, from, to },
				lists: [],
				label: `Replace ${noun}`,
				destructive: false,
			},
		};
	};
	const link = (
		candidate: IntegrationIssueDto["candidates"][number],
		label: string,
		tone: "primary" | "secondary",
	): IntegrationReviewChoice => ({
		label,
		tone,
		body: {
			action: "link",
			candidateKey: candidate.key,
			opnshelfVersion: candidate.version ?? item.opnshelfVersion,
		},
		saved: "Linked. If they differ, we’ll ask which one to keep.",
		confirm: {
			title:
				kind === "watch" ? "Link these Watches?" : `Link ${phrase} on both?`,
			body:
				kind === "watch"
					? "They become one viewing. This keeps both dates; if they differ, we’ll ask which one is right next."
					: "They become one item. If they differ, we’ll ask which version to keep next.",
			lists: [],
			label: kind === "watch" ? "Link Watches" : "Link them",
			destructive: false,
		},
	});
	const candidateLabel = (
		candidate: IntegrationIssueDto["candidates"][number],
	) =>
		`Link with ${plainValue(kind, candidate)} ${at[local ? "remote" : "opnshelf"]}`;

	if (recovery === "verify") {
		const check = `I looked on ${name} and ${phrase} isn’t there.`;
		return {
			...card,
			retry: undefined,
			question: `Did ${name} receive ${phrase}?`,
			detail: `It’s saved in Opnshelf, but ${name} didn’t confirm it. Checking again changes nothing.`,
			choices: [
				retry("Check again", "primary"),
				...(canSend
					? [
							{
								label: `It’s not on ${name}, send it again`,
								tone: "secondary" as const,
								body: {
									action: "opnshelf" as const,
									confirmedRemoteMissing: true,
									...versions,
								},
								saved: `Saved. ${integrationKindLabel(kind)} goes to ${name} on the next sync.`,
								confirm: {
									title: `Send ${phrase} to ${name} again?`,
									body: `If the first attempt still arrives, you’ll have it on ${name} twice.`,
									lists: [],
									check,
									label: "Send again",
									destructive: false,
								},
							},
						]
					: []),
				{
					label: "Remove from Opnshelf",
					tone: "destructive",
					body: {
						action: "remote",
						confirmedRemoteMissing: true,
						...versions,
					},
					saved: `Saved. ${title} will be removed from Opnshelf.`,
					confirm: {
						title: `Remove ${phrase} from Opnshelf?`,
						body: `${title} isn’t on ${name} either, so it will be gone from both. An earlier attempt could still arrive on ${name}.`,
						lists: [],
						check,
						label: "Remove from Opnshelf",
						destructive: true,
					},
				},
			],
		};
	}

	if (item.missingItems)
		return {
			...card,
			question: `${name} didn’t return all of ${phrase}`,
			detail: `${countOf(item.missingItems, "title")} ${item.missingItems === 1 ? "is" : "are"} missing from what ${name} sent, so nothing was changed.`,
			choices: [
				retry("Try again", "primary"),
				{
					label: acceptMissingItemsLabel(item.missingItems),
					tone: "secondary",
					body: {
						action: "acceptMissing",
						listVersion: item.listVersion,
						opnshelfVersion: item.opnshelfVersion,
					},
					saved: `Saved. The titles ${name} returns will sync.`,
					confirm: {
						title: `${acceptMissingItemsLabel(item.missingItems)}?`,
						body: acceptMissingItemsCopy(item.missingItems, name),
						lists: item.removals?.length
							? [{ heading: "Removed in Opnshelf", titles: item.removals }]
							: [],
						label: item.removals?.length
							? `Sync and remove ${countOf(item.removals.length, "title")}`
							: acceptMissingItemsLabel(item.missingItems),
						destructive: Boolean(item.removals?.length),
					},
				},
			],
			retry: undefined,
		};

	if (unmatched && remote && MATCH_ISSUES.includes(item.issue)) {
		const watched =
			kind === "watch" && isDate(remote.displayValue)
				? `, watched ${dateOf(remote.displayValue)}`
				: "";
		return {
			...card,
			sides: [],
			question: "Which title is this?",
			detail:
				item.issue === MATCH_ISSUES[0]
					? `${name} calls it “${traktRecordTitle(remote)}”${watched}, but doesn’t say which one.`
					: `${name} calls it “${traktRecordTitle(remote)}”${watched}, but TMDB no longer has the title it points to.`,
			match: { search: remote.title, prominent: true },
		};
	}

	const twoSides = Boolean(local && remote);
	if (item.candidates.length && recovery === "retry") {
		const [first, ...others] = item.candidates;
		const side = local ? "remote" : "opnshelf";
		return {
			...card,
			sides: others.length
				? sides.filter((shown) => item[shown.side])
				: sides.map((shown) => ({
						...shown,
						value: sideValue(
							{ ...item, [side]: first },
							shown.side,
							shown.service,
						),
					})),
			question:
				kind === "watch"
					? "Is this the same viewing?"
					: "Is this the same on both?",
			detail:
				kind === "watch"
					? "Both services have a Watch around the same time. Nothing is removed either way."
					: `Both services have ${kind === "library" ? "a Library Item" : `a ${integrationKindLabel(kind)}`} for this title. Nothing is removed either way.`,
			choices: [
				...(others.length
					? item.candidates.map((candidate) =>
							link(candidate, candidateLabel(candidate), "secondary"),
						)
					: [
							link(
								first,
								kind === "watch"
									? "Same viewing, link them"
									: "Same one, link them",
								"primary",
							),
						]),
				{
					label:
						kind === "watch"
							? "Different viewings, keep both"
							: "Different ones, keep both",
					tone: "secondary",
					body: { action: "separate" },
					saved: "Saved. Both stay.",
				},
			],
		};
	}

	if (recovery === "choose" && twoSides) {
		const change = item.listComparison?.changes.map(
			(part) => CHANGE_LABELS[part],
		);
		return {
			...card,
			sides: sides.map((side) =>
				side.side === "opnshelf" && !canSend
					? side
					: { ...side, choice: keep(side.side) },
			),
			question:
				kind === "watch"
					? "Which watch date is right?"
					: kind === "rating"
						? "Which Rating do you want to keep?"
						: `Which version of ${phrase} do you want to keep?`,
			detail: [
				issue && !BOTH_CHANGED.test(issue)
					? issue
					: kind === "watch"
						? "The highlighted parts differ."
						: kind === "rating"
							? "It replaces the other one."
							: "The other one will be changed to match.",
				...(change?.length ? [`They also differ in ${joined(change)}.`] : []),
			].join(" "),
		};
	}

	if (recovery === "choose" && (local || remote)) {
		const present = local ? "opnshelf" : "remote";
		const absent = local ? "remote" : "opnshelf";
		const words = {
			opnshelf: {
				keep: `Keep it and send to ${name}`,
				keepTitle: `Send ${phrase} to ${name} again?`,
				keepLabel: `Send to ${name}`,
				keepSaved: `Saved. It goes back to ${name}.`,
			},
			remote: {
				keep: "Keep it and add to Opnshelf",
				keepTitle: `Add ${phrase} to Opnshelf again?`,
				keepLabel: "Add to Opnshelf",
				keepSaved: "Saved. It goes back into Opnshelf.",
			},
		}[present];
		const from = present === "opnshelf" ? "Opnshelf" : name;
		const record = item[present];
		const what =
			record && !isList
				? `${title}, ${plainValue(kind, record)}.`
				: `${title}.`;
		const titles =
			(present === "opnshelf"
				? item.listComparison?.onlyOpnshelf
				: item.listComparison?.onlyRemote) ?? [];
		return {
			...card,
			question: `${phrase[0].toUpperCase()}${phrase.slice(1)} isn’t ${at[absent]}. Do you still want it?`,
			detail: BOTH_CHANGED.test(item.issue)
				? `You also changed it ${at[present]}, so we won’t remove it without asking.`
				: issue || "We won’t remove it without asking.",
			choices: [
				...(present === "remote" || canSend
					? [
							{
								label: words.keep,
								tone: "primary" as const,
								body: { action: present, ...versions } as IntegrationResolveDto,
								saved: words.keepSaved,
								confirm: {
									title: words.keepTitle,
									body: what,
									lists: [],
									label: words.keepLabel,
									destructive: false,
								},
							},
						]
					: []),
				...item.candidates.map((candidate) =>
					link(candidate, candidateLabel(candidate), "secondary"),
				),
				...(absent === "remote" || canSend
					? [
							{
								label: `Delete from ${from}`,
								tone: "destructive" as const,
								body: { action: absent, ...versions } as IntegrationResolveDto,
								saved: `Saved. It will be deleted from ${from}.`,
								confirm: {
									title: `Delete ${phrase} from ${from}?`,
									body: `${what} It isn’t ${at[absent]} either, so it will be gone from both.`,
									lists: titles.length
										? [{ heading: "Titles on it", titles }]
										: [],
									label: `Delete from ${from}`,
									destructive: true,
								},
							},
						]
					: []),
			],
		};
	}

	if (recovery === "choose")
		return {
			...card,
			sides: [],
			question: "This item is gone from both services",
			detail: "There’s nothing left to sync. You can clear it from this page.",
			choices: [
				{
					label: "Clear this item",
					tone: "primary",
					body: { action: "remote", ...versions },
					saved: "Cleared.",
				},
			],
		};

	return {
		...card,
		sides: local || remote ? sides : [],
		question: `${phrase[0].toUpperCase()}${phrase.slice(1)} can’t sync yet`,
		detail: item.issue,
		choices: [retry("Try again", "primary")],
		retry: undefined,
	};
}

export type IntegrationBulkReview = {
	prompt: string;
	open: string;
	title: string;
	body: string;
	choices: IntegrationReviewChoice[];
};

export function integrationBulkGroup(
	groups: IntegrationIssueGroupsDto | undefined,
	selected: IntegrationReviewGroup | undefined,
) {
	if (selected || !groups) return selected;
	const present = (
		Object.keys(GROUP_LABELS) as IntegrationReviewGroup[]
	).filter((group) => groups[group] > 0);
	return present.length === 1 ? present[0] : undefined;
}

export function integrationBulkReview(
	group: IntegrationReviewGroup | undefined,
	count: number,
	{ name, directions }: Pick<IntegrationDefinition, "name" | "directions">,
): IntegrationBulkReview | null {
	if ((group !== "watchDates" && group !== "ratings") || count < 2) return null;
	const what = group === "watchDates" ? "watch dates" : "Ratings";
	const total = count.toLocaleString("en");
	return {
		prompt: `Is one service right for all ${total}?`,
		open: `Resolve all ${total}`,
		title: `Which ${what} are right?`,
		body: `This replaces ${total} ${what} on the other service. No other items change.`,
		choices: (["opnshelf", "remote"] as const)
			.filter(
				(action) =>
					action === "remote" ||
					directions.some((direction) => direction !== "inbound"),
			)
			.map((action) => {
				const service = action === "remote" ? name : "Opnshelf";
				return {
					label: `Keep ${service} for all ${total}`,
					tone: "secondary",
					body: {
						action,
						...(group === "watchDates"
							? { applyToAll: true }
							: { allRatings: true }),
						expectedCount: count,
					},
					saved: `Saved. ${service} ${what} kept for ${total} items.`,
				};
			}),
	};
}

export function integrationIgnoreAll(count: number): IntegrationReviewChoice {
	const items = countOf(count, "item");
	return {
		label: `Ignore all ${items}`,
		tone: "secondary",
		body: { action: "ignore", applyToAll: true, expectedCount: count },
		saved: `${items} ignored.`,
		confirm: {
			title: `Ignore all ${items}?`,
			body: "They stop syncing until you restore them. You can restore them all at once from Ignored.",
			lists: [],
			label: `Ignore ${items}`,
			destructive: false,
		},
	};
}

export function integrationMatchLabel(match: IntegrationMatchCandidateDto) {
	return match.year ? `${match.title} (${match.year})` : match.title;
}

export function integrationMatchChoice(
	match: IntegrationMatchCandidateDto,
	kind: string,
	name: string,
): IntegrationReviewChoice {
	const label = integrationMatchLabel(match);
	return {
		label,
		tone: "secondary",
		body: { action: "match", mediaId: match.tmdbId },
		saved: `Saved. Matched with ${label}.`,
		confirm: {
			title: `Is it ${label}?`,
			body: `We’ll use it for this title on ${name}${kind === "watch" ? ", including its watch dates" : ""}.`,
			lists: [],
			label: "Use this title",
			destructive: false,
		},
	};
}

export function integrationIgnoreOne(title: string): IntegrationReviewChoice {
	return {
		label: "Ignore this item",
		tone: "secondary",
		body: { action: "ignore" },
		saved: `${title} is ignored and won’t sync.`,
	};
}

export function integrationReviewFilters(
	groups: IntegrationIssueGroupsDto | undefined,
	selected: IntegrationReviewGroup | undefined,
) {
	if (!groups) return [];
	const present = (
		Object.keys(GROUP_LABELS) as IntegrationReviewGroup[]
	).filter((group) => groups[group] > 0 || group === selected);
	if (present.length < 2 && !selected) return [];
	return [
		{
			group: undefined,
			label: "All",
			count: Object.values(groups).reduce((sum, count) => sum + count, 0),
		},
		...present.map((group) => ({
			group,
			label: GROUP_LABELS[group],
			count: groups[group],
		})),
	];
}

export function integrationReviewSummary(left: number, done: number) {
	return `${left.toLocaleString("en")} left${done ? `, ${done.toLocaleString("en")} done` : ""}. Everything else keeps syncing.`;
}

export function integrationReviewNotice(
	status: Pick<SyncStatusDto, "status">,
	name: string,
): { text: string; reconnect: boolean } | null {
	if (status.status === "disconnected" || status.status === "reconnect")
		return {
			text: `Reconnect ${name} to decide on these items. Until then you can only ignore them.`,
			reconnect: true,
		};
	if (status.status === "paused")
		return {
			text: "Sync is paused. Your choices are applied when you resume it.",
			reconnect: false,
		};
	return null;
}

export function integrationCaughtUpCopy(name: string) {
	return {
		title: "All caught up",
		body: `Your choices are applied on the next ${name} sync. If something changes before then, we’ll ask you again.`,
	};
}
