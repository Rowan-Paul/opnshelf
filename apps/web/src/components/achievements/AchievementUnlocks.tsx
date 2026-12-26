import {
	type AchievementUnlockDto,
	achievementNews,
	achievementPath,
	useAchievementCheck,
} from "@opnshelf/api";
import { Link } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { ShareButton } from "#/components/ShareButton";
import { requestAchievementCheckOnReturn } from "#/lib/achievement-return";
import { useAuth } from "#/lib/auth-context";
import { AchievementDisc } from "./AchievementDisc";

const MESSAGE_MS = 10_000;

/** Checks for new unlocks after the User logs something and announces them. */
export function AchievementUnlocks() {
	const { user } = useAuth();
	const handle = user?.handle;
	const did = user?.did;
	const announce = useCallback(
		(unlocks: AchievementUnlockDto[]) => {
			if (!handle || !did) return;
			toast.custom(
				(id) => (
					<UnlockMessage
						unlocks={unlocks}
						handle={handle}
						did={did}
						onDismiss={() => toast.dismiss(id)}
					/>
				),
				{ duration: MESSAGE_MS },
			);
		},
		[handle, did],
	);
	useAchievementCheck(
		user && !user.needsOnboarding ? user.did : undefined,
		announce,
	);
	useEffect(() => requestAchievementCheckOnReturn(), []);
	return null;
}

export function UnlockMessage({
	unlocks,
	handle,
	did,
	onDismiss,
}: {
	unlocks: AchievementUnlockDto[];
	handle: string;
	/** Shared links name the User by DID (ADR 0067). */
	did: string;
	onDismiss: () => void;
}) {
	const { title, detail } = achievementNews(unlocks);
	const [first] = unlocks;
	const single =
		unlocks.length === 1 && first.unlockedAt !== null ? first : undefined;
	return (
		<div className="flex w-(--width) max-w-full items-start gap-1 rounded-xl border border-(--border-strong) bg-(--background-elevated) p-3 text-(--foreground) shadow-lg">
			<div className="min-w-0 flex-1">
				<Link
					to="/profile/$handle"
					params={{ handle }}
					search={single ? { achievement: single.key } : {}}
					hash={single ? undefined : "achievements"}
					onClick={onDismiss}
					className="focus-ring flex items-center gap-3 rounded-md"
				>
					<AchievementDisc
						small
						achievement={first.achievement}
						achievementName={first.achievementName}
						name={first.name}
						tierIndex={first.position - 1}
					/>
					<span className="min-w-0">
						{single && (
							<span className="block text-(--foreground-muted) text-sm">
								Achievement unlocked
							</span>
						)}
						<strong className="block font-bold text-lg leading-tight">
							{title}
						</strong>
						<span className="block text-(--foreground-muted) text-sm">
							{detail}
						</span>
					</span>
				</Link>
				{single?.public && (
					<div className="mt-2 flex justify-end">
						<ShareButton
							url={achievementPath(did, single.key)}
							surface="achievement_unlock"
						/>
					</div>
				)}
			</div>
			<button
				type="button"
				aria-label="Dismiss"
				onClick={onDismiss}
				className="btn btn-ghost size-8 shrink-0 p-0"
			>
				<XIcon className="size-4" />
			</button>
		</div>
	);
}
