import { describe, expect, it, vi } from "vitest";
import { PANE_SWITCH_PARAMS, settingsPaneScreen } from "./settings-pane-screen";

function animationFor(params?: object) {
	return settingsPaneScreen.options({
		route: { key: "k", name: "settings/privacy", params },
		navigation: {},
	} as never).animation;
}

describe("settingsPaneScreen", () => {
	it("skips the animation only when switching between panes", () => {
		expect(animationFor(PANE_SWITCH_PARAMS)).toBe("none");
		expect(animationFor()).toBe("default");
	});

	it("restores the animation once the page is showing", () => {
		const setOptions = vi.fn();
		const { transitionEnd } = settingsPaneScreen.listeners({
			navigation: { setOptions },
		} as never);
		transitionEnd({ data: { closing: true } } as never);
		expect(setOptions).not.toHaveBeenCalled();
		transitionEnd({ data: { closing: false } } as never);
		expect(setOptions).toHaveBeenCalledWith({ animation: "default" });
	});
});
