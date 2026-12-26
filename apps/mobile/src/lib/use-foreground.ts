import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

function subscribe(onChange: () => void) {
	const subscription = AppState.addEventListener("change", onChange);
	return () => subscription.remove();
}

/**
 * False while the app is in the background. React Query keeps polling there,
 * because React Native has no page visibility. Using this for a query's
 * `enabled` stops its polling and refetches stale data on return.
 */
export function useForeground(): boolean {
	return useSyncExternalStore(
		subscribe,
		() => AppState.currentState !== "background",
	);
}
