import { achievementArtwork } from "@opnshelf/api";
import { type CSSProperties, createElement } from "react";
import { cn } from "#/lib/utils";

/** Artwork colours for one track, read by the `.achievement-*` styles. */
export function achievementColors(achievement: string) {
	const { cover, ink } = achievementArtwork(achievement, 0);
	return { "--cover": cover, "--ink": ink } as CSSProperties;
}

function AchievementArt({
	achievement,
	tierIndex,
}: {
	achievement: string;
	tierIndex: number;
}) {
	return (
		<svg
			viewBox="0 0 120 120"
			fill="none"
			stroke="currentColor"
			strokeWidth="4"
			aria-hidden="true"
		>
			{achievementArtwork(achievement, tierIndex).shapes.map(
				({ shape, fill, ...attributes }, index) =>
					createElement(shape, {
						...attributes,
						key: index,
						fill:
							fill === "ink"
								? "currentColor"
								: fill === "cover"
									? "var(--cover)"
									: undefined,
					}),
			)}
		</svg>
	);
}

/**
 * The front of a case with its disc sliding out from behind it. Decorative:
 * whatever shows it also states the name and the state in text.
 */
export function AchievementDisc({
	achievement,
	achievementName,
	name,
	tierIndex,
	unlocked = true,
	small = false,
	still = false,
}: {
	achievement: string;
	achievementName: string;
	name: string;
	tierIndex: number;
	unlocked?: boolean;
	/** Unlock message size: the disc loads into the case, which has no text. */
	small?: boolean;
	/** Leaves the disc half out of its case, without motion. */
	still?: boolean;
}) {
	return (
		<div
			className={cn(
				"achievement-set",
				small && "achievement-set-small",
				still && "achievement-set-still",
				!unlocked && "achievement-set-empty",
			)}
			style={achievementColors(achievement)}
			aria-hidden="true"
		>
			{unlocked && <div className="achievement-disc" />}
			<div className="achievement-front">
				<div className="achievement-paper">
					<span className="achievement-band">
						{small ? null : unlocked ? achievementName : "Locked"}
					</span>
					{!small && <strong>{name}</strong>}
					{unlocked ? (
						<AchievementArt achievement={achievement} tierIndex={tierIndex} />
					) : (
						<span className="achievement-hub" />
					)}
				</div>
			</div>
		</div>
	);
}
