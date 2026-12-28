import type { Stack } from "expo-router";
import type { ComponentProps } from "react";

type ScreenProps = ComponentProps<typeof Stack.Screen>;

/** Marks a Settings page opened from the list beside another Settings page. */
export const PANE_SWITCH_PARAMS = { paneSwitch: "1" };

/**
 * On wide screens every Settings page draws the list next to its content, so
 * swapping one page for another must look like only the content changes. The
 * stack would otherwise slide in a second copy of the list. Once the page is
 * showing it gets the normal animation back, so leaving it still animates.
 */
export const settingsPaneScreen = {
	options: ({ route }) => ({
		headerShown: true,
		animation:
			(route.params as { paneSwitch?: string } | undefined)?.paneSwitch ===
			PANE_SWITCH_PARAMS.paneSwitch
				? "none"
				: "default",
	}),
	listeners: ({ navigation }) => ({
		transitionEnd: ({ data }) => {
			if (!data.closing) navigation.setOptions({ animation: "default" });
		},
	}),
} satisfies Pick<ScreenProps, "options" | "listeners">;
