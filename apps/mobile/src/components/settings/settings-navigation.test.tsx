import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import EditProfileScreen from "@/app/edit-profile";
import { SettingsNavigation } from "./settings-navigation";

const mocks = vi.hoisted(() => ({
	wide: true,
	user: { displayName: "Example" } as { displayName: string } | null,
	editMounted: vi.fn(),
	showDialog: vi.fn(),
	signOut: vi.fn(),
}));

vi.mock("@opnshelf/api", () => ({ integrationNames: () => "Trakt" }));
vi.mock("expo-application", () => ({ nativeApplicationVersion: "1.0.0" }));
vi.mock("expo-updates", () => ({ isEnabled: false, channel: null }));
vi.mock("expo-router", async () => {
	const { createElement } = await import("react");
	return {
		Link: (props: Record<string, unknown>) =>
			createElement("link", props, props.children as never),
		Stack: { Screen: () => null },
	};
});
vi.mock("lucide-react-native", () => ({
	ArrowLeftRight: () => null,
	Bell: () => null,
	ChevronRight: () => null,
	CircleHelp: () => null,
	LogOut: () => null,
	PlugZap: () => null,
	ShieldCheck: () => null,
	SlidersHorizontal: () => null,
	UserCog: () => null,
	UserRound: () => null,
}));
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	const host = (name: string) => (props: Record<string, unknown>) =>
		createElement(name, props, props.children as never);
	return {
		View: host("view"),
		ScrollView: host("scroll"),
		Pressable: host("pressable"),
		ActivityIndicator: host("spinner"),
	};
});
vi.mock("@/components/ui/screen", async () => {
	const { createElement } = await import("react");
	return {
		Screen: (props: Record<string, unknown>) =>
			createElement("screen", props, props.children as never),
	};
});
vi.mock("@/components/ui/text", async () => {
	const { createElement } = await import("react");
	return {
		Text: (props: Record<string, unknown>) =>
			createElement("text", props, props.children as never),
	};
});
vi.mock("@/components/ui/dialog", () => ({
	useDialog: () => ({ showDialog: mocks.showDialog }),
}));
vi.mock("@/components/ui/states", () => ({
	ErrorState: () => "Sign in needed",
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: mocks.user, signOut: mocks.signOut }),
}));
vi.mock("@/lib/use-wide-layout", () => ({
	useWideLayout: () => mocks.wide,
	usePaneWidth: () => 400,
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("@/components/profile/EditProfile", async () => {
	const { useEffect } = await import("react");
	return {
		EditProfile: () => {
			useEffect(() => {
				mocks.editMounted();
			}, []);
			return "Profile form";
		},
	};
});

function render() {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(<EditProfileScreen />);
	});
	return renderer;
}

describe("profile settings navigation", () => {
	beforeEach(() => {
		mocks.wide = true;
		mocks.user = { displayName: "Example" };
		mocks.editMounted.mockClear();
	});

	it("shows the shared category navigation with Profile selected", () => {
		const renderer = render();
		const links = renderer.root.findAllByType("link");
		expect(links).toHaveLength(7);
		expect(links.some((node) => node.props.href === "/edit-profile")).toBe(
			false,
		);
		const profile = renderer.root.find(
			(node) =>
				String(node.type) === "pressable" &&
				node.props.accessibilityState?.selected === true,
		);
		expect(profile.props.disabled).toBe(true);
		expect(profile.props.onPress).toBeUndefined();
		expect(links.every((node) => node.props.replace)).toBe(true);
		expect(mocks.editMounted).toHaveBeenCalledTimes(1);
	});

	it("keeps the existing form on narrow screens and across width changes", () => {
		mocks.wide = false;
		const renderer = render();
		expect(renderer.root.findAllByType("link")).toHaveLength(0);
		expect(mocks.editMounted).toHaveBeenCalledTimes(1);
		mocks.wide = true;
		act(() => renderer.update(<EditProfileScreen />));
		expect(renderer.root.findAllByType("link")).toHaveLength(7);
		expect(mocks.editMounted).toHaveBeenCalledTimes(1);
		mocks.wide = false;
		act(() => renderer.update(<EditProfileScreen />));
		expect(renderer.root.findAllByType("link")).toHaveLength(0);
		expect(mocks.editMounted).toHaveBeenCalledTimes(1);
	});

	it("keeps the signed-out screen free of account navigation", () => {
		mocks.user = null;
		const renderer = render();
		expect(renderer.root.findAllByType("link")).toHaveLength(0);
		expect(mocks.editMounted).not.toHaveBeenCalled();
		expect(JSON.stringify(renderer.toJSON())).toContain("Sign in needed");
	});
});

describe("Sign out row", () => {
	beforeEach(() => {
		mocks.user = { displayName: "Example" };
		mocks.showDialog.mockReset();
		mocks.signOut.mockReset();
	});

	function renderNavigation(active?: string) {
		let renderer!: ReactTestRenderer;
		act(() => {
			renderer = create(<SettingsNavigation active={active} />);
		});
		const rows = () =>
			renderer.root.findAll(
				(node) =>
					String(node.type) === "pressable" &&
					node.props.accessibilityRole === "button",
			);
		return { renderer, rows };
	}

	it("signs out only after the dialog is confirmed", async () => {
		let finish!: () => void;
		mocks.signOut.mockReturnValue(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		const { renderer, rows } = renderNavigation();
		act(() => rows()[0].props.onPress());
		expect(mocks.signOut).not.toHaveBeenCalled();

		const { title, actions } = mocks.showDialog.mock.calls[0][0];
		expect(title).toBe("Sign out of Opnshelf?");
		expect(actions[0]).toEqual({ label: "Cancel" });
		act(() => actions[1].onPress());
		expect(mocks.signOut).toHaveBeenCalledTimes(1);
		expect(rows()[0].props.disabled).toBe(true);
		expect(
			renderer.root.findAll((node) => String(node.type) === "spinner"),
		).toHaveLength(1);

		await act(async () => finish());
		expect(rows()[0].props.disabled).toBe(false);
	});

	it("stays under the list while Account is open", () => {
		expect(renderNavigation("Account").rows()).toHaveLength(1);
	});

	it("is hidden from guests", () => {
		mocks.user = null;
		expect(renderNavigation().rows()).toHaveLength(0);
	});
});
