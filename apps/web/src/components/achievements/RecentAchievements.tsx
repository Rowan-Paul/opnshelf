import {
	achievementsControllerGetAchievementsOptions,
	currentAchievements,
	recentAchievements,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { AchievementDisc } from "./AchievementDisc";

// The row clips what it scrolls, so the padding leaves room for a card's hover
// lift, shadow and focus outline.
const ROW =
	"-mx-2 -mt-2 flex gap-3 overflow-x-auto p-2 [scrollbar-width:none] lg:grid lg:grid-cols-4 lg:overflow-visible [&::-webkit-scrollbar]:hidden";
const ITEM = "w-[260px] shrink-0 lg:w-auto";

/**
 * The newest unlocks on a profile, linking to the Achievements page. Other
 * people see no section when there are none or they cannot be loaded.
 */
export function RecentAchievements({
	handle,
	isOwner,
}: {
	handle: string;
	isOwner: boolean;
}) {
	const { data, isPending, isError, refetch } = useQuery({
		...achievementsControllerGetAchievementsOptions({ path: { handle } }),
		// The owner may have made the Shelf Private since it was cached.
		refetchOnMount: "always",
	});
	// After a failed refresh, someone else's cached unlocks may be hidden by now.
	const items = currentAchievements({ data, isError });
	const recent = recentAchievements(items ?? []);
	if (!isPending && recent.length === 0 && !isOwner) return null;

	let content: ReactNode;
	if (isPending) {
		content = (
			<div className={ROW} aria-busy="true">
				{["a", "b", "c", "d"].map((key) => (
					<div
						key={key}
						className={`${ITEM} card h-[114px] animate-pulse bg-(--background-subtle)`}
					/>
				))}
			</div>
		);
	} else if (!items) {
		content = (
			<div className="card flex flex-col items-center gap-3 p-6 text-center">
				<p className="text-(--foreground-muted)">
					Couldn't load your achievements.
				</p>
				<button
					type="button"
					className="btn btn-secondary"
					onClick={() => void refetch()}
				>
					Try again
				</button>
			</div>
		);
	} else if (recent.length === 0) {
		content = (
			<div className="card p-6 text-center">
				<p className="text-(--foreground-muted)">
					No achievements unlocked yet.
				</p>
			</div>
		);
	} else {
		content = (
			<div className={ROW}>
				{recent.map(({ achievement, tier, index }) => (
					<Link
						key={tier.key}
						to="/profile/$handle/achievements"
						params={{ handle }}
						search={{ achievement: tier.key }}
						className={`${ITEM} card card-interactive flex items-center gap-3 p-3`}
					>
						<AchievementDisc
							small
							still
							achievement={achievement.key}
							achievementName={achievement.name}
							name={tier.name}
							tierIndex={index}
						/>
						<span className="min-w-0">
							<span className="block font-semibold">{tier.name}</span>
							<span className="block text-(--foreground-muted) text-sm">
								{tier.summary}
							</span>
						</span>
					</Link>
				))}
			</div>
		);
	}

	return (
		<section>
			<div className="mb-3 flex items-center justify-between">
				<h2 className="text-display-3">Recent Achievements</h2>
				<Link
					to="/profile/$handle/achievements"
					params={{ handle }}
					className="flex items-center gap-1 font-medium text-(--accent-text) text-sm hover:text-(--accent-text-hover)"
				>
					View all
					<ChevronRight className="size-4" />
				</Link>
			</div>
			{content}
		</section>
	);
}
