import {
	type AchievementCase,
	achievementPath,
	achievementProgress,
} from "@opnshelf/api";
import { formatInstant } from "@opnshelf/api/time";
import { useRef } from "react";
import { ShareButton } from "#/components/ShareButton";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "#/components/ui/dialog";
import { AchievementDisc } from "./AchievementDisc";

/** Id of a case on the shelf, which gets the focus back from the dialog. */
export function achievementCaseId(tierKey: string) {
	return `achievement-${tierKey}`;
}

/** One case taken off the shelf, with Previous and Next inside its track. */
export function AchievementDialog({
	selected,
	cases,
	handle,
	isOwner,
	onSelect,
}: {
	selected: AchievementCase | undefined;
	/** The cases of the selected track that this viewer may see. */
	cases: AchievementCase[];
	handle: string;
	isOwner: boolean;
	onSelect: (tierKey: string | undefined) => void;
}) {
	// Keep the last case on screen while the dialog fades away.
	const shown = useRef({ selected, cases });
	if (selected) shown.current = { selected, cases };
	return (
		<Dialog
			open={!!selected}
			onOpenChange={(open) => {
				if (!open) onSelect(undefined);
			}}
		>
			{shown.current.selected && (
				<DialogContent
					className="p-6 sm:max-w-[640px]"
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						const tierKey = shown.current.selected?.tier.key;
						if (tierKey)
							document
								.getElementById(achievementCaseId(tierKey))
								?.focus({ preventScroll: true });
					}}
				>
					<Details
						selected={shown.current.selected}
						cases={shown.current.cases}
						handle={handle}
						isOwner={isOwner}
						onSelect={onSelect}
					/>
				</DialogContent>
			)}
		</Dialog>
	);
}

function Details({
	selected: { achievement, tier, index },
	cases,
	handle,
	isOwner,
	onSelect,
}: {
	selected: AchievementCase;
	cases: AchievementCase[];
	handle: string;
	isOwner: boolean;
	onSelect: (tierKey: string) => void;
}) {
	const position = cases.findIndex((item) => item.tier.key === tier.key);
	const previous = cases[position - 1]?.tier.key;
	const next = cases[position + 1]?.tier.key;
	const progress = achievementProgress(achievement, tier);

	return (
		<div className="flex flex-col items-center gap-5 text-center sm:flex-row sm:items-stretch sm:gap-6 sm:text-left">
			<AchievementDisc
				key={tier.key}
				achievement={achievement.key}
				achievementName={achievement.name}
				name={tier.name}
				tierIndex={index}
				unlocked={tier.unlocked}
			/>
			<div className="flex w-full min-w-0 flex-1 flex-col">
				<DialogTitle className="text-display-3 sm:pr-8">
					{tier.name}
				</DialogTitle>
				<DialogDescription className="mt-1 text-(--foreground-muted) text-base">
					{tier.requirement}
				</DialogDescription>

				{tier.unlocked ? (
					<p className="mt-3">
						{tier.unlockedAt
							? `Unlocked ${formatInstant(tier.unlockedAt, "en-GB", {
									day: "numeric",
									month: "long",
									year: "numeric",
								})}`
							: "Unlocked before achievements arrived"}
					</p>
				) : (
					<div className="mt-4">
						<div className="h-2 overflow-hidden rounded-full bg-(--background-strong)">
							<div
								className="h-full bg-(--accent)"
								style={{ width: `${progress.fraction * 100}%` }}
							/>
						</div>
						<p className="mt-1.5 text-sm">{progress.label}</p>
					</div>
				)}

				{isOwner && tier.unlocked && !achievement.public && (
					<p className="mt-3 text-(--foreground-muted) text-sm">
						Your Shelf is Private, so other people can't open this achievement.
					</p>
				)}

				<div className="mt-auto flex flex-wrap justify-center gap-2 pt-5 sm:justify-start">
					{isOwner && tier.unlocked && achievement.public && (
						<ShareButton
							url={achievementPath(handle, tier.key)}
							surface="achievement"
							className="btn btn-primary"
						/>
					)}
					{cases.length > 1 && (
						<>
							<button
								type="button"
								className="btn btn-secondary"
								disabled={!previous}
								onClick={() => previous && onSelect(previous)}
							>
								Previous
							</button>
							<button
								type="button"
								className="btn btn-secondary"
								disabled={!next}
								onClick={() => next && onSelect(next)}
							>
								Next
							</button>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
