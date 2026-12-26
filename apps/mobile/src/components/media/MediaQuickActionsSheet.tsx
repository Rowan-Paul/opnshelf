import type { StartCheckInDto } from "@opnshelf/api";
import {
	Check,
	ListPlus,
	type LucideIcon,
	Pencil,
	Play,
	Plus,
	Star,
	StickyNote,
	X,
} from "lucide-react-native";
import { useEffect, useRef } from "react";
import { Pressable, View } from "react-native";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { Text } from "@/components/ui/text";
import {
	confirmWatchingCheckIn,
	useWatchingCheckIn,
} from "@/lib/use-watching-check-in";
import { useThemeColors } from "@/theme/colors";

/**
 * A single tappable row in the quick-actions sheet. A row that edits a value
 * still being read is held back while it loads, and reads again when that
 * failed, so it never opens as if there were nothing to edit.
 */
function ActionRow({
	icon: Icon,
	label,
	onPress,
	disabled,
	loading,
	loadError,
	onRetry,
	primary,
}: {
	icon: LucideIcon;
	label: string;
	onPress: () => void;
	disabled?: boolean;
	/** The value this row edits is still being read. */
	loading?: boolean;
	/** What to say when that read failed; shown while `onRetry` is set. */
	loadError?: string;
	onRetry?: () => void;
	/** Render as the filled accent CTA (the sheet's one focal action). */
	primary?: boolean;
}) {
	const colors = useThemeColors();
	const waiting = !!loading && !onRetry;
	const blocked = !!disabled || waiting;
	const status = onRetry ? "Try again" : waiting ? "Loading…" : null;
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={onRetry ? `${loadError}. Try again` : undefined}
			accessibilityState={{ disabled: blocked, busy: waiting }}
			onPress={onRetry ?? onPress}
			disabled={blocked}
			className={
				primary
					? "flex-row items-center gap-3 rounded-lg border border-primary bg-primary p-3"
					: "flex-row items-center gap-3 rounded-lg border border-border p-3"
			}
			style={{ opacity: blocked ? 0.5 : 1 }}
		>
			<Icon
				color={primary ? colors.accentForeground : colors.mutedForeground}
				size={20}
			/>
			<Text
				className={
					primary
						? "flex-1 font-medium text-primary-foreground text-sm"
						: "flex-1 font-medium text-foreground text-sm"
				}
			>
				{onRetry ? loadError : label}
			</Text>
			{status ? (
				<Text
					className={
						onRetry
							? "font-semibold text-accent-text text-sm"
							: "text-muted-foreground text-xs"
					}
				>
					{status}
				</Text>
			) : null}
		</Pressable>
	);
}

/**
 * Long-press quick-actions launcher for a `MediaCard`. It's a thin action list:
 * each row dismisses this sheet and opens the corresponding real sheet
 * (rating / list / note) owned by `MediaCard`, except the shelf toggle which
 * fires inline. Both movies and shows expose an add/remove-to-shelf toggle.
 * Rate / list / note apply to both.
 */
export function MediaQuickActionsSheet({
	visible,
	checkInTarget,
	onDismiss,
	title,
	watched,
	onToggleWatched,
	onRate,
	onAddToList,
	onEditNote,
	hasNote,
	noteDisabled,
	onRetryNote,
	rateDisabled,
	onRetryRate,
	shelfDisabled,
	onRetryShelf,
	isWatchPending,
}: {
	visible: boolean;
	checkInTarget?: StartCheckInDto;
	onDismiss: () => void;
	title: string;
	/** Whether the item is currently on the user's shelf. */
	watched: boolean;
	/** Absent when the item's shelf state can't be known; the row is left out. */
	onToggleWatched?: () => void;
	onRate: () => void;
	onAddToList: () => void;
	onEditNote: () => void;
	hasNote: boolean;
	/** Holds the note row back until the existing note, if any, has loaded. */
	noteDisabled?: boolean;
	/** Set when the note could not be read; the row then reads it again. */
	onRetryNote?: () => void;
	/** Holds the rate row back until the existing rating, if any, has loaded. */
	rateDisabled?: boolean;
	/** Set when the rating could not be read; the row then reads it again. */
	onRetryRate?: () => void;
	/**
	 * Holds the shelf row back until progress has loaded: until then it could
	 * mark every remaining episode without asking.
	 */
	shelfDisabled?: boolean;
	/** Set when progress could not be read; the row then reads it again. */
	onRetryShelf?: () => void;
	isWatchPending?: boolean;
}) {
	const colors = useThemeColors();
	const checkIn = useWatchingCheckIn(false, visible && !!checkInTarget);
	const afterClose = useRef<(() => void) | undefined>(undefined);
	// Reopened before it was gone: the earlier choice no longer counts.
	useEffect(() => {
		if (visible) afterClose.current = undefined;
	}, [visible]);
	const active = checkIn.active;
	const watching =
		!!checkInTarget &&
		active?.mediaId === checkInTarget.mediaId &&
		active.seasonNumber === (checkInTarget.seasonNumber ?? null) &&
		active.episodeNumber === (checkInTarget.episodeNumber ?? null);
	// Every row that opens something else waits for this sheet to be gone: iOS
	// dismisses what is presented on top of it, and the next sheet then counts as
	// open while nobody can see or close it.
	const closeThen = (next: () => void) => {
		afterClose.current = next;
		onDismiss();
	};
	const watchLabel = shelfDisabled
		? "Shelf"
		: watched
			? "Remove from shelf"
			: "Add to shelf";

	return (
		<BottomSheetModal
			visible={visible}
			onRequestClose={onDismiss}
			onClosed={() => {
				const next = afterClose.current;
				afterClose.current = undefined;
				next?.();
			}}
		>
			<View className="flex-1 justify-end">
				<Pressable className="flex-1" onPress={onDismiss} />
				<View className="gap-3 rounded-t-2xl border border-border bg-card p-5">
					<View className="flex-row items-center justify-between">
						<Text
							className="flex-1 font-display-bold text-foreground text-lg"
							numberOfLines={1}
						>
							{title}
						</Text>
						<Pressable hitSlop={8} onPress={onDismiss}>
							<X color={colors.mutedForeground} size={22} />
						</Pressable>
					</View>

					<View className="gap-2">
						{watching ? (
							<>
								<ActionRow
									icon={Check}
									label={active.finishing ? "Try logging again" : "I’m done"}
									disabled={checkIn.pending}
									onPress={() => closeThen(() => checkIn.finish())}
								/>
								<ActionRow
									icon={X}
									label="Cancel check-in"
									disabled={active.finishing || checkIn.pending}
									onPress={() => closeThen(() => checkIn.cancel())}
								/>
							</>
						) : (
							<>
								{onToggleWatched && (
									<ActionRow
										icon={watched ? X : Plus}
										label={watchLabel}
										// A whole show can answer with a dialog, which iOS would
										// dismiss together with this sheet if it opened on top.
										onPress={
											checkInTarget
												? onToggleWatched
												: () => closeThen(onToggleWatched)
										}
										disabled={isWatchPending || checkIn.pending}
										loading={shelfDisabled}
										loadError="Couldn’t load your progress"
										onRetry={onRetryShelf}
										primary={!watched && !shelfDisabled && !onRetryShelf}
									/>
								)}
								{checkInTarget && (
									<ActionRow
										icon={Play}
										label="Start watching now"
										disabled={active?.finishing || checkIn.pending}
										onPress={() =>
											closeThen(() =>
												confirmWatchingCheckIn(checkInTarget, checkIn),
											)
										}
									/>
								)}
							</>
						)}
						<ActionRow
							icon={Star}
							label="Rate"
							onPress={() => closeThen(onRate)}
							loading={rateDisabled}
							loadError="Couldn’t load your rating"
							onRetry={onRetryRate}
						/>
						<ActionRow
							icon={ListPlus}
							label="Add to list"
							onPress={() => closeThen(onAddToList)}
						/>
						<ActionRow
							icon={hasNote ? Pencil : StickyNote}
							label={noteDisabled ? "Note" : hasNote ? "Edit note" : "Add note"}
							onPress={() => closeThen(onEditNote)}
							loading={noteDisabled}
							loadError="Couldn’t load your note"
							onRetry={onRetryNote}
						/>
					</View>
				</View>
			</View>
		</BottomSheetModal>
	);
}
