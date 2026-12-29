import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { PageSheetModal, usePageSheetInsets } from "./page-sheet-modal";

function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}

vi.mock("react-native", () => ({
	Modal: host("modal"),
	Pressable: host("pressable"),
	View: host("view"),
}));
vi.mock("react-native-keyboard-controller", () => ({
	KeyboardAvoidingView: host("keyboard-avoiding"),
}));
vi.mock("react-native-safe-area-context", () => ({
	initialWindowMetrics: null,
	SafeAreaProvider: host("safe-area"),
	useSafeAreaInsets: () => ({ top: 44, right: 0, bottom: 24, left: 0 }),
}));
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({
	KeyboardSheetModal: host("sheet"),
}));

function Content() {
	return createElement("content", { top: usePageSheetInsets().top });
}

let view: ReactTestRenderer;
const close = vi.fn();
function open(platform: "ios" | "android") {
	vi.stubEnv("EXPO_OS", platform);
	act(() => {
		view = create(
			<PageSheetModal visible onRequestClose={close}>
				<Content />
			</PageSheetModal>,
		);
	});
}
const all = (type: string) => view.root.findAllByType(type as never);

afterEach(() => {
	act(() => view.unmount());
	vi.unstubAllEnvs();
	vi.clearAllMocks();
});

it("shows a card on Android that a tap outside closes", () => {
	open("android");
	expect(all("modal")).toHaveLength(0);
	expect(all("sheet")[0].props.visible).toBe(true);
	// The card already keeps clear of the system bars.
	expect(all("content")[0].props.top).toBe(0);

	all("pressable")[0].props.onPress();
	expect(close).toHaveBeenCalledOnce();
});

it("keeps the page sheet on iOS", () => {
	open("ios");
	expect(all("modal")[0].props.presentationStyle).toBe("pageSheet");
	expect(all("sheet")).toHaveLength(0);
	expect(all("content")[0].props.top).toBe(44);
});
