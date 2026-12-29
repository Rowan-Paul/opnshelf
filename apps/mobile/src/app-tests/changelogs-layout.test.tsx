import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ChangelogsLayout from "@/app/changelogs/_layout";

const state = vi.hoisted(() => ({
	pathname: "",
	back: vi.fn(),
	dismissTo: vi.fn(),
	closeAll: vi.fn(),
}));

function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}

vi.mock("react-native-keyboard-controller", () => ({}));
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({}));
vi.mock("expo-router", () => ({
	router: { back: state.back, dismissTo: state.dismissTo },
	Slot: host("slot"),
	useNavigation: () => ({ goBack: state.closeAll }),
	usePathname: () => state.pathname,
}));
vi.mock("expo-router/stack", () => ({ Stack: host("stack") }));
vi.mock("react-native", () => ({
	Modal: host("modal"),
	Pressable: host("pressable"),
	View: host("view"),
}));
vi.mock("react-native-safe-area-context", () => ({
	initialWindowMetrics: null,
	SafeAreaProvider: host("safe-area"),
	useSafeAreaInsets: () => ({ top: 44, right: 0, bottom: 24, left: 0 }),
}));
vi.mock("lucide-react-native", () => ({
	ChevronLeft: host("chevron"),
	X: host("x"),
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("@/components/ui/text", () => ({ Text: host("text") }));

let view: ReactTestRenderer;
function open(platform: "ios" | "android", pathname: string) {
	vi.stubEnv("EXPO_OS", platform);
	state.pathname = pathname;
	act(() => {
		view = create(<ChangelogsLayout />);
	});
}
const all = (type: string) => view.root.findAllByType(type as never);
const button = (label: string) =>
	all("pressable").filter((p) => p.props.accessibilityLabel === label);

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
	act(() => view.unmount());
	vi.unstubAllEnvs();
});

it("opens a Changelog in a card on Android", () => {
	open("android", "/changelogs/a-release");
	expect(all("slot")).toHaveLength(1);
	expect(all("stack")).toHaveLength(0);

	button("Back")[0].props.onPress();
	expect(state.dismissTo).toHaveBeenCalledWith("/changelogs");
	all("modal")[0].props.onRequestClose();
	expect(state.back).toHaveBeenCalledOnce();
	expect(state.closeAll).not.toHaveBeenCalled();
});

it("closes the card with the button or a tap outside it", () => {
	open("android", "/changelogs");
	expect(button("Back")).toHaveLength(0);

	button("Close")[0].props.onPress();
	all("pressable")
		.filter((p) => p.props.accessible === false)[0]
		.props.onPress();
	expect(state.closeAll).toHaveBeenCalledTimes(2);
});

it("keeps the native modal on iOS", () => {
	open("ios", "/changelogs/a-release");
	expect(all("stack")).toHaveLength(1);
	expect(all("modal")).toHaveLength(0);
});
