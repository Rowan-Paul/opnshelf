import type {
	AchievementDto,
	AchievementTierDto,
	AchievementUnlockDto,
} from "./generated/types.gen";
import { userSegment } from "./user-link";

type Paint = { fill?: "ink" | "cover" };
export type AchievementShape = Paint &
	(
		| { shape: "circle"; cx: number; cy: number; r: number }
		| { shape: "ellipse"; cx: number; cy: number; rx: number; ry: number }
		| { shape: "path"; d: string }
		| { shape: "polygon"; points: string }
		| {
				shape: "rect";
				x: number;
				y: number;
				width: number;
				height: number;
				rx: number;
		  }
	);

type Artwork = {
	cover: string;
	ink: string;
	draw: (parts: number) => AchievementShape[];
};

const times = <T>(count: number, make: (index: number) => T) =>
	Array.from({ length: count }, (_, index) => make(index));

const around = (angle: number, distance: number) => ({
	x: Number((60 + distance * Math.sin(angle)).toFixed(2)),
	y: Number((60 - distance * Math.cos(angle)).toFixed(2)),
});

const DEFAULT_ARTWORK: Artwork = {
	cover: "#475569",
	ink: "#ffffff",
	draw: () => [
		{ shape: "circle", cx: 60, cy: 60, r: 54 },
		{ shape: "circle", cx: 60, cy: 60, r: 14 },
	],
};

const ARTWORK: Record<string, Artwork> = {
	movies: {
		cover: "#f3bc00",
		ink: "#3f2e00",
		draw: (parts) => [
			{ shape: "circle", cx: 60, cy: 60, r: 54 },
			{ shape: "circle", cx: 60, cy: 60, r: 6 },
			...times(parts + 2, (index): AchievementShape => {
				const { x, y } = around((index * 2 * Math.PI) / (parts + 2), 32);
				return {
					shape: "circle",
					cx: x,
					cy: y,
					r: parts > 4 ? 9 : 11,
					fill: "ink",
				};
			}),
		],
	},
	episodes: {
		cover: "#2b66a3",
		ink: "#ffffff",
		draw: (parts) =>
			times(parts, (index) => ({
				shape: "rect",
				x: 6 + index * 8,
				y: 14 + index * 7,
				width: 108 - index * 16,
				height: 92 - index * 14,
				rx: 7,
			})),
	},
	seasons: {
		cover: "#b23c31",
		ink: "#ffffff",
		draw: (parts) => [
			...times(
				parts,
				(index): AchievementShape => ({
					shape: "ellipse",
					cx: 60,
					cy: 98 - index * 14,
					rx: 48,
					ry: 13,
					fill: "cover",
				}),
			),
			{ shape: "ellipse", cx: 60, cy: 112 - parts * 14, rx: 9, ry: 3 },
		],
	},
	streak: {
		cover: "#27714f",
		ink: "#ffffff",
		draw: (parts) => [
			...times(parts, (index): AchievementShape => {
				const radius = 46 - index * 7;
				return {
					shape: "path",
					d: `M${60 - radius} 96a${radius} ${radius} 0 0 1 ${radius * 2} 0`,
				};
			}),
			{ shape: "path", d: "M4 96h112" },
		],
	},
	reviews: {
		cover: "#e6dcc6",
		ink: "#2b2417",
		draw: (parts) => [
			{
				shape: "path",
				d: "M10 40V22a12 12 0 0 1 12-12M38 40V22a12 12 0 0 1 12-12M10 28h16v14H10zM38 28h16v14H38z",
			},
			...times(
				parts,
				(index): AchievementShape => ({
					shape: "path",
					d: `M10 ${56 + index * 11}h${index === parts - 1 ? 56 : 100}`,
				}),
			),
		],
	},
	ratings: {
		cover: "#6a4c9c",
		ink: "#ffffff",
		draw: (parts) => [
			{
				shape: "polygon",
				fill: "ink",
				points: times((parts + 4) * 2, (index) => {
					const { x, y } = around(
						(index * Math.PI) / (parts + 4),
						index % 2 ? 28 : 56,
					);
					return `${x},${y}`;
				}).join(" "),
			},
		],
	},
};

export const ACHIEVEMENT_COVERS = Object.values(ARTWORK).map(
	({ cover, ink }) => ({ cover, ink }),
);

export const ACHIEVEMENT_SHELL = "#334155";

export function achievementArtwork(achievement: string, tierIndex: number) {
	const { cover, ink, draw } = Object.hasOwn(ARTWORK, achievement)
		? ARTWORK[achievement]
		: DEFAULT_ARTWORK;
	return { cover, ink, shapes: draw(Math.min(Math.max(tierIndex, 0), 5) + 1) };
}

export type AchievementCase = {
	achievement: AchievementDto;
	tier: AchievementTierDto;
	index: number;
};

export function findAchievementCase(
	items: AchievementDto[] | undefined,
	tierKey: string | undefined,
): AchievementCase | undefined {
	if (!tierKey) return undefined;
	for (const achievement of items ?? []) {
		const index = achievement.tiers.findIndex((tier) => tier.key === tierKey);
		if (index >= 0)
			return { achievement, tier: achievement.tiers[index], index };
	}
	return undefined;
}

export type AchievementShelfTrack = {
	achievement: AchievementDto;
	cases: AchievementCase[];
	unlocked: number;
	caption: string;
};

const hasOwnerProgress = (items: AchievementDto[]) =>
	items.some((item) => item.value !== undefined);

export function currentAchievements(query: {
	data: { items: AchievementDto[] } | undefined;
	isError: boolean;
}): AchievementDto[] | undefined {
	const items = query.data?.items;
	return items && query.isError && !hasOwnerProgress(items) ? undefined : items;
}

export function achievementShelf(items: AchievementDto[]) {
	const isOwner = hasOwnerProgress(items);
	const tracks = items.flatMap((achievement): AchievementShelfTrack[] => {
		const all = achievement.tiers.map((tier, index) => ({
			achievement,
			tier,
			index,
		}));
		const unlocked = all.filter(({ tier }) => tier.unlocked).length;
		if (!isOwner && unlocked === 0) return [];
		const next = all.find(({ tier }) => !tier.unlocked)?.tier;
		return [
			{
				achievement,
				cases: isOwner ? all : all.filter(({ tier }) => tier.unlocked),
				unlocked,
				caption:
					isOwner && next
						? `${achievementProgress(achievement, next).remaining} to go for ${next.name}`
						: `${unlocked} of ${all.length}`,
			},
		];
	});
	const sum = (count: (item: AchievementDto) => number) =>
		items.reduce((total, item) => total + count(item), 0);
	return {
		isOwner,
		tracks,
		unlocked: sum((item) => item.tiers.filter((t) => t.unlocked).length),
		total: sum((item) => item.tiers.length),
	};
}

const RECENT_COUNT = 4;

export function recentAchievements(items: AchievementDto[]): AchievementCase[] {
	return items
		.flatMap((achievement) =>
			achievement.tiers.map((tier, index) => ({ achievement, tier, index })),
		)
		.filter(({ tier }) => tier.unlocked)
		.sort(
			(a, b) =>
				(b.tier.unlockedAt ?? "").localeCompare(a.tier.unlockedAt ?? "") ||
				b.index - a.index,
		)
		.slice(0, RECENT_COUNT);
}

export function achievementProgress(
	achievement: Pick<AchievementDto, "value">,
	tier: Pick<AchievementTierDto, "threshold">,
) {
	const value = Math.min(achievement.value ?? 0, tier.threshold);
	const format = (count: number) => count.toLocaleString("en-US");
	const remaining = format(tier.threshold - value);
	return {
		fraction: value / tier.threshold,
		remaining,
		label: `${format(value)} of ${format(tier.threshold)}, ${remaining} to go`,
	};
}

export function achievementNews(unlocks: AchievementUnlockDto[]) {
	if (unlocks.some((unlock) => !unlock.unlockedAt)) {
		return {
			title: "Achievements are here",
			detail: `Your history already unlocked ${unlocks.length} of them`,
		};
	}
	if (unlocks.length === 1)
		return { title: unlocks[0].name, detail: unlocks[0].summary };
	const [first, second, ...others] = unlocks.map((unlock) => unlock.name);
	return {
		title: `${unlocks.length} achievements unlocked`,
		detail: others.length
			? `${first}, ${second} and ${others.length} more`
			: `${first} and ${second}`,
	};
}

export const achievementsPath = (handleOrDid: string) =>
	`/profile/${userSegment(handleOrDid)}/achievements`;

export const achievementPath = (handleOrDid: string, tierKey: string) =>
	`${achievementsPath(handleOrDid)}?achievement=${encodeURIComponent(tierKey)}`;
