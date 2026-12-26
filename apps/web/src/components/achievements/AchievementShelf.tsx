import {
	type AchievementCase,
	achievementProgress,
	achievementShelf,
	achievementsControllerGetAchievementsOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { cn } from "#/lib/utils";
import { AchievementDialog, achievementCaseId } from "./AchievementDialog";
import { achievementColors } from "./AchievementDisc";

const GRID = "grid grid-cols-2 gap-y-6 lg:grid-cols-3";

/**
 * A profile's Achievements as a shelf of disc cases, one per tier. Owners see
 * all of them, empty until unlocked; other people see only unlocked cases, and
 * no section at all when there are none.
 */
export function AchievementShelf({
	handle,
	did,
	isOwner,
	openTier,
	onClose,
}: {
	handle: string;
	/** Shared links name the User by DID (ADR 0067). */
	did: string;
	isOwner: boolean;
	/** Tier key from a shared link, opened once it is on the shelf. */
	openTier?: string;
	onClose?: () => void;
}) {
	const { data, isPending, isError, refetch } = useQuery({
		...achievementsControllerGetAchievementsOptions({ path: { handle } }),
		// SSR reads a shared link signed out, without the owner's progress.
		refetchOnMount: "always",
	});
	const [selectedKey, setSelectedKey] = useState(openTier);
	// Back removes the tier from the address, which closes its case too.
	useEffect(() => setSelectedKey(openTier), [openTier]);

	if (!data) {
		if (isPending) return <AchievementShelfSkeleton />;
		if (!isError || !isOwner) return null;
		return (
			<section id="achievements" className="scroll-mt-20">
				<h2 className="mb-3 text-display-3">Achievements</h2>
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
			</section>
		);
	}

	const shelf = achievementShelf(data.items);
	if (shelf.tracks.length === 0) return null;
	const openTrack = shelf.tracks.find(({ cases }) =>
		cases.some(({ tier }) => tier.key === selectedKey),
	);

	return (
		<section id="achievements" className="scroll-mt-20">
			<div className="mb-4 flex items-baseline justify-between gap-3">
				<h2 className="text-display-3">Achievements</h2>
				<span className="text-(--foreground-muted) text-sm">
					{shelf.unlocked} of {shelf.total} unlocked
				</span>
			</div>
			<div className={GRID}>
				{shelf.tracks.map(({ achievement, cases, unlocked, caption }) => (
					<div key={achievement.key} className="min-w-0">
						<div
							className="achievement-shelf"
							style={achievementColors(achievement.key)}
						>
							{cases.map((item) => (
								<Spine
									key={item.tier.key}
									item={item}
									isNext={item.index === unlocked}
									onSelect={() => setSelectedKey(item.tier.key)}
								/>
							))}
						</div>
						<div className="px-1 pt-2">
							<h3 className="font-semibold">{achievement.name}</h3>
							<p className="text-(--foreground-muted) text-sm">{caption}</p>
						</div>
					</div>
				))}
			</div>
			<AchievementDialog
				selected={openTrack?.cases.find(({ tier }) => tier.key === selectedKey)}
				cases={openTrack?.cases ?? []}
				did={did}
				isOwner={shelf.isOwner}
				onSelect={(tierKey) => {
					setSelectedKey(tierKey);
					if (!tierKey) onClose?.();
				}}
			/>
		</section>
	);
}

function Spine({
	item: { achievement, tier, index },
	isNext,
	onSelect,
}: {
	item: AchievementCase;
	isNext: boolean;
	onSelect: () => void;
}) {
	return (
		<button
			type="button"
			id={achievementCaseId(tier.key)}
			className={cn("achievement-case", !tier.unlocked && "is-locked")}
			aria-label={`${tier.name}, ${tier.unlocked ? "unlocked" : "locked"}`}
			onClick={onSelect}
		>
			<span className="achievement-insert">
				{isNext && !tier.unlocked && (
					<span
						className="achievement-fill"
						style={{
							height: `${achievementProgress(achievement, tier).fraction * 100}%`,
						}}
					/>
				)}
				<b>{tier.name}</b>
				<em>{index + 1}</em>
			</span>
		</button>
	);
}

function AchievementShelfSkeleton() {
	return (
		<section
			id="achievements"
			className="scroll-mt-20"
			aria-busy="true"
			aria-label="Achievements"
		>
			<div className="mb-4 h-7 w-40 animate-pulse rounded bg-(--background-subtle)" />
			<div className={GRID}>
				{["a", "b", "c", "d", "e", "f"].map((key) => (
					<div key={key}>
						<div className="achievement-shelf">
							<div className="h-[162px] w-[207px] animate-pulse rounded bg-(--background-subtle)" />
						</div>
						<div className="mt-3 h-10 w-28 animate-pulse rounded bg-(--background-subtle)" />
					</div>
				))}
			</div>
		</section>
	);
}
