import { useHotkey } from "@tanstack/react-hotkeys";
import type { RefObject } from "react";

const OPEN_OVERLAY = [
	"dialog[open]",
	// Radix keeps a closing overlay mounted for its exit animation.
	...["dialog", "alertdialog", "menu"].map(
		(role) => `[role="${role}"]:not([data-state="closed"])`,
	),
	'[role="listbox"][data-state="open"]',
].join(",");

/** Whether a dialog, menu or the Welcome Tour covers the page. */
export function isOverlayOpen(): boolean {
	return document.querySelector(OPEN_OVERLAY) !== null;
}

/** Whether focus is in a sideways scroller, where arrow keys already scroll. */
function isInSidewaysScroller(): boolean {
	return !!document.activeElement?.closest(".overflow-x-auto");
}

/**
 * ← and → step through sibling pages. Leave a side undefined when there is
 * nothing there. Holding a key down steps once.
 */
export function usePrevNextHotkeys(
	onPrevious: (() => void) | undefined,
	onNext: (() => void) | undefined,
) {
	const canStep = () => !isOverlayOpen() && !isInSidewaysScroller();
	useHotkey("ArrowLeft", () => onPrevious?.(), {
		enabled: () => !!onPrevious && canStep(),
		requireReset: true,
	});
	useHotkey("ArrowRight", () => onNext?.(), {
		enabled: () => !!onNext && canStep(),
		requireReset: true,
	});
}

interface SubmitHotkeyProps {
	/** The dialog the shortcut belongs to; keys pressed elsewhere are ignored. */
	target: RefObject<HTMLElement | null>;
	enabled: boolean;
	onSubmit: () => void;
}

/**
 * ⌘/Ctrl+Enter submits a dialog. Render it inside the dialog's content, so a
 * page with several closed dialogs registers nothing. Pass `enabled` as false
 * while a submit is pending and once the dialog is closing.
 */
export function SubmitHotkey({ target, enabled, onSubmit }: SubmitHotkeyProps) {
	useHotkey("Mod+Enter", onSubmit, { target, enabled, requireReset: true });
	return null;
}
