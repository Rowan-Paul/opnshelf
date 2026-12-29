import {
	createContext,
	createElement,
	type PropsWithChildren,
	useContext,
	useEffect,
} from "react";
import {
	SafeAreaInsetsContext,
	useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
	act,
	create,
	type ReactTestInstance,
	type ReactTestRenderer,
} from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WatchingDockLayout } from "@/components/detail/WatchingDock";

const state = vi.hoisted(() => ({
	pathname: "/",
	authenticated: true,
	otaPending: false,
	banner: null as null | {
		message: string;
		error: boolean;
		progress?: number;
		review?: boolean;
	},
}));
const insets = { top: 44, right: 48, bottom: 24, left: 8 };

function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}

vi.mock("expo-router", () => ({
	Link: host("link"),
	usePathname: () => state.pathname,
	useSegments: () => (state.pathname === "/" ? ["(tabs)"] : ["movies"]),
}));
vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove: vi.fn() }),
	},
	ActivityIndicator: host("spinner"),
	View: host("view"),
	Pressable: host("pressable"),
}));
vi.mock("react-native-safe-area-context", () => {
	const context = createContext<null | typeof insets>(null);
	return {
		SafeAreaInsetsContext: context,
		useSafeAreaInsets: () => useContext(context) ?? insets,
	};
});
vi.mock("lucide-react-native", () => ({
	AlertTriangle: host("warning"),
	Check: host("check"),
	Play: host("play"),
	X: host("x"),
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({}),
	useQueries: () => [],
}));
vi.mock("@opnshelf/api", () => ({
	INTEGRATIONS: [],
	moviesControllerGetMovieDetailsOptions: () => ({}),
	showsControllerGetShowDetailsOptions: () => ({}),
}));
vi.mock("@opnshelf/api/integration-banner-react", () => ({
	useIntegrationBanner: () =>
		state.banner && {
			...state.banner,
			integration: { id: "trakt", name: "Trakt" },
		},
}));
vi.mock("@/components/UpdateBanner", () => ({
	UpdateBanner: ({ children }: PropsWithChildren) => {
		const parentInsets = useSafeAreaInsets();
		return (
			<SafeAreaInsetsContext.Provider
				value={state.otaPending ? { ...parentInsets, top: 0 } : parentInsets}
			>
				{children}
			</SafeAreaInsetsContext.Provider>
		);
	},
}));
vi.mock("@/components/media/PosterImage", () => ({ PosterImage: () => null }));
vi.mock("@/components/navigation/native-tab-screen", () => ({
	TabOverlayHeightContext: createContext(0),
}));
vi.mock("@/components/ui/button", () => ({ Button: host("button") }));
vi.mock("@/components/ui/screen-frame", () => ({ ScreenFrame: host("frame") }));
vi.mock("@/components/ui/text", () => ({ Text: host("text") }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: state.authenticated }),
}));
vi.mock("@/lib/use-watching-check-in", () => ({
	useWatchingCheckIn: () => ({}),
	useCheckInSuggestion: () => ({}),
}));
vi.mock("@/lib/use-wide-layout", () => ({ useWideLayout: () => false }));
vi.mock("@/theme/colors", () => ({
	useThemeColors: () => ({ mutedForeground: "#5e6d83", warning: "#d97706" }),
}));

let renderer: ReactTestRenderer | undefined;
const mounted = vi.fn();
function Screen() {
	const screenInsets = useSafeAreaInsets();
	useEffect(() => {
		mounted();
	}, []);
	return createElement("screen", { insets: screenInsets });
}

function render() {
	const tree = (
		<SafeAreaInsetsContext.Provider value={insets}>
			<WatchingDockLayout>
				<Screen />
			</WatchingDockLayout>
		</SafeAreaInsetsContext.Provider>
	);
	act(() => {
		if (renderer) renderer.update(tree);
		else renderer = create(tree);
	});
	if (!renderer) throw new Error("Missing renderer");
	return renderer.root;
}

function isHost(name: string) {
	return (node: ReactTestInstance) =>
		typeof node.type === "string" && node.type === name;
}

beforeEach(() => {
	state.pathname = "/";
	state.authenticated = true;
	state.otaPending = false;
	state.banner = null;
	mounted.mockClear();
});
afterEach(() => {
	act(() => renderer?.unmount());
	renderer = undefined;
});

it("keeps the navigator mounted as the large Trakt bar appears and moves from tabs to details", () => {
	const root = render();
	expect(root.find(isHost("screen")).props.insets).toEqual(insets);
	state.banner = {
		message: "2,500 Watches remaining",
		error: false,
		progress: 0,
	};
	render();
	expect(root.find(isHost("screen")).props.insets).toEqual({
		...insets,
		top: 0,
	});
	expect(
		root.findAllByProps({ accessibilityRole: "progressbar" }),
	).toHaveLength(0);
	expect(root.find(isHost("pressable")).props.style).toMatchObject({
		paddingTop: 48,
		paddingLeft: 24,
		paddingRight: 64,
	});
	expect(root.find(isHost("link")).props.href.params.provider).toBe("trakt");

	state.pathname = "/movies/42/example";
	state.banner.message = "700 Watches remaining";
	render();
	expect(
		root
			.findAll(isHost("text"))
			.some((node) =>
				String(node.children.join("")).includes("700 Watches remaining"),
			),
	).toBe(true);
	expect(root.findAll(isHost("pressable"))).toHaveLength(1);
	state.banner = null;
	render();
	expect(root.find(isHost("screen")).props.insets).toEqual(insets);
	expect(mounted).toHaveBeenCalledOnce();
});

it("shows indeterminate progress and keeps warning links without a percentage", () => {
	state.banner = { message: "Comparing with Trakt", error: false };
	const root = render();
	expect(root.find(isHost("spinner")).props.color).toBe("#5e6d83");
	expect(
		root.findAllByProps({ accessibilityRole: "progressbar" }),
	).toHaveLength(0);
	state.banner = {
		message: "Trakt sync error",
		error: true,
	};
	render();
	expect(root.find(isHost("warning")).props.color).toBe("#d97706");
	expect(root.findAll(isHost("link"))).toHaveLength(1);
	expect(
		root.findAllByProps({ accessibilityRole: "progressbar" }),
	).toHaveLength(0);
});

it.each([
	"/auth/complete",
	"/onboarding",
	"/integrations/trakt",
])("hides the status bar on %s and when signed out", (pathname) => {
	state.banner = {
		message: "2,500 Watches remaining",
		error: false,
	};
	state.pathname = pathname;
	const root = render();
	expect(root.findAll(isHost("pressable"))).toHaveLength(0);
	state.pathname = "/movies/42/example";
	state.authenticated = false;
	render();
	expect(root.findAll(isHost("pressable"))).toHaveLength(0);
	expect(root.find(isHost("screen")).props.insets).toEqual(insets);
});

it("opens the items directly when only they need the User, and not from their own screen", () => {
	state.banner = {
		message: "2 Trakt items need your attention",
		error: true,
		review: true,
	};
	state.pathname = "/integrations/trakt";
	const root = render();
	expect(root.find(isHost("link")).props.href.pathname).toBe(
		"/integrations/[provider]/attention",
	);
	state.pathname = "/integrations/trakt/attention";
	render();
	expect(root.findAll(isHost("warning"))).toHaveLength(0);
	expect(root.find(isHost("screen")).props.insets).toEqual(insets);
});

it("keeps qualified progress on the integration screen without linking back to itself", () => {
	state.pathname = "/integrations/trakt";
	state.banner = {
		message: "2,500 Watches remaining",
		error: true,
	};
	const root = render();
	expect(root.findAll(isHost("warning"))).toHaveLength(1);
	expect(root.findAll(isHost("link"))).toHaveLength(0);
	expect(
		root.findAllByProps({ accessibilityRole: "progressbar" }),
	).toHaveLength(0);
});

it("does not consume the top inset twice with an OTA banner or remount the stack on a modal route", () => {
	state.otaPending = true;
	state.banner = {
		message: "2,500 Watches remaining",
		error: false,
	};
	const root = render();
	expect(root.find(isHost("pressable")).props.style.paddingTop).toBe(4);
	expect(root.find(isHost("screen")).props.insets).toEqual({
		...insets,
		top: 0,
	});
	state.pathname = "/changelogs";
	render();
	expect(root.findAll(isHost("pressable"))).toHaveLength(1);
	expect(root.find(isHost("screen")).props.insets).toEqual({
		...insets,
		top: 0,
	});
	expect(mounted).toHaveBeenCalledOnce();
});
