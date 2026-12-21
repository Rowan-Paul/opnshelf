import { nowMs } from "@opnshelf/api/time";
import { useSyncExternalStore } from "react";

/**
 * Per-device state for the Mobile App ask and the Home prompt slot.
 *
 * Deliberately `localStorage`, not the server, unlike the two existing Prompts.
 * Installing an app is a per-device act: dismissing "get the app" on the phone
 * you just installed it on must not also hide it on a desktop where you never
 * will. A new browser re-asking is correct — that is a new device.
 */
export const DISMISSED_KEY = "opnshelf.mobile-app.dismissed";
const COOLDOWN_KEY = "opnshelf.prompt-cooldown-until";
const COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;
const COOLDOWN_EVENT = "opnshelf:prompt-cooldown";

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		// Storage blocked (Safari private mode, hardened settings). Treat as
		// "never dismissed" — one extra Banner beats a crash.
		return null;
	}
}

function write(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Nothing to do. The ask reappears next visit, which is the safe failure.
	}
}

/** One key for both surfaces: the Banner on mobile and the Prompt on desktop
 *  are the same ask, so dismissing at one width must not resurrect the other. */
export function isMobileAppDismissed(): boolean {
	return read(DISMISSED_KEY) === "1";
}

export function dismissMobileApp(): void {
	write(DISMISSED_KEY, "1");
}

/** Silence the whole Home prompt slot for a few days after any dismissal, so
 *  saying no to one card does not immediately produce the next one. */
export function startPromptCooldown(): void {
	write(COOLDOWN_KEY, String(nowMs() + COOLDOWN_MS));
	window.dispatchEvent(new Event(COOLDOWN_EVENT));
}

export function isPromptCooldownActive(): boolean {
	const until = read(COOLDOWN_KEY);
	return until ? Number(until) > nowMs() : false;
}

function subscribeCooldown(listener: () => void): () => void {
	window.addEventListener(COOLDOWN_EVENT, listener);
	window.addEventListener("storage", listener);
	return () => {
		window.removeEventListener(COOLDOWN_EVENT, listener);
		window.removeEventListener("storage", listener);
	};
}

/** Keep every Home slot in sync with dismissals in this tab and other tabs. */
export function usePromptCooldownActive(): boolean {
	return useSyncExternalStore(
		subscribeCooldown,
		isPromptCooldownActive,
		isServer,
	);
}

/**
 * False during SSR and the hydrating render, true everywhere else.
 *
 * `localStorage` does not exist on the server, so anything reading it must wait
 * for hydration or React reports a mismatch. A component mounted after
 * hydration reads true on its very first render: an effect-based flag started
 * every late-mounted component at false and popped its content in a frame
 * later, which pushed the rest of Home down.
 */
export function useHydrated(): boolean {
	return useSyncExternalStore(subscribeNever, isClient, isServer);
}

function subscribeNever(): () => void {
	return () => {};
}
function isClient(): boolean {
	return true;
}
function isServer(): boolean {
	return false;
}
