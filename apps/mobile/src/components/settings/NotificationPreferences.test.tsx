import {
	act,
	create,
	type ReactTestInstance,
	type ReactTestRenderer,
} from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationPreferences } from "./NotificationPreferences";

const mocks = vi.hoisted(() => ({
	settings: {
		email: "viewer@example.com",
		emailVerified: true,
		pushSyncErrors: true,
		pushDeviceCount: 0,
	},
	mutateAsync: vi.fn(),
	isDevice: false,
	granted: false,
	registered: false,
	listeners: new Set<() => void>(),
	invalidateQueries: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@opnshelf/api", () => ({
	getErrorMessage: (error: { message: string }) => error.message,
	integrationNames: () => "Trakt, Popfeed, and Bingers",
	notificationsControllerSettingsOptions: () => ({
		queryKey: ["notifications"],
	}),
	notificationsControllerConfirmEmailMutation: () => ({}),
	notificationsControllerRequestEmailMutation: () => ({}),
	notificationsControllerTestNotificationMutation: () => ({}),
	notificationsControllerUpdateSettingsMutation: () => ({}),
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: mocks.settings, isLoading: false, isError: false }),
	useMutation: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
	useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}));
beforeEach(() => {
	mocks.settings = {
		email: "viewer@example.com",
		emailVerified: true,
		pushSyncErrors: true,
		pushDeviceCount: 0,
	};
	mocks.isDevice = false;
	mocks.granted = false;
	mocks.registered = false;
	mocks.listeners.clear();
	mocks.mutateAsync.mockReset();
	vi.clearAllMocks();
});

vi.mock("expo-device", () => ({
	get isDevice() {
		return mocks.isDevice;
	},
}));
vi.mock("expo-notifications", () => ({
	getPermissionsAsync: async () => ({ granted: mocks.granted }),
	IosAuthorizationStatus: { PROVISIONAL: 3 },
}));
vi.mock("@/lib/push-notifications", () => ({
	requestAndRegisterPush: vi.fn(),
	isCurrentPushRegistered: () => mocks.registered,
	subscribeToPushRegistration: (listener: () => void) => {
		mocks.listeners.add(listener);
		return () => mocks.listeners.delete(listener);
	},
	invalidatePushRegistration: () => {
		mocks.registered = false;
		for (const listener of mocks.listeners) listener();
	},
}));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	const host = (name: string) => (props: Record<string, unknown>) =>
		createElement(name, props, props.children as never);
	return {
		View: host("view"),
		Switch: host("switch"),
		Pressable: host("pressable"),
		AppState: { addEventListener: () => ({ remove: vi.fn() }) },
	};
});
vi.mock("@/components/ui/text", async () => {
	const { createElement } = await import("react");
	return {
		Text: (props: Record<string, unknown>) =>
			createElement("text", props, props.children as never),
	};
});
vi.mock("@/components/ui/button", async () => {
	const { createElement } = await import("react");
	return {
		Button: (props: Record<string, unknown>) => createElement("button", props),
	};
});
vi.mock("@/components/ui/text-field", async () => {
	const { createElement } = await import("react");
	return {
		TextField: (props: Record<string, unknown>) =>
			createElement("input", props),
	};
});
vi.mock("@/components/ui/keyboard-sheet-modal", async () => {
	const { createElement } = await import("react");
	return {
		KeyboardSheetModal: (props: Record<string, unknown>) =>
			props.visible
				? createElement("sheet", props, props.children as never)
				: null,
	};
});
vi.mock("react-native-keyboard-controller", async () => {
	const { createElement } = await import("react");
	return {
		KeyboardAvoidingView: (props: Record<string, unknown>) =>
			createElement("view", props, props.children as never),
	};
});
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("lucide-react-native", () => ({ X: () => null }));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("@/components/ui/states", () => ({ ErrorState: () => null }));
function render() {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(<NotificationPreferences />);
	});
	return renderer;
}
/** The Email card stays mounted, but hidden, while the Mobile tab is open. */
function isHidden(node: ReactTestInstance): boolean {
	return (
		/(^| )hidden( |$)/.test(node.props.className ?? "") ||
		(node.parent !== null && isHidden(node.parent))
	);
}
function buttons(renderer: ReactTestRenderer, label: string) {
	return renderer.root.findAll(
		(node) =>
			node.type === "button" &&
			!isHidden(node) &&
			(node.props.accessibilityLabel ?? node.props.label) === label,
	);
}
function tab(renderer: ReactTestRenderer, label: string) {
	return renderer.root.find(
		(node) =>
			String(node.type) === "pressable" &&
			node.props.accessibilityRole === "tab" &&
			node.props.accessibilityLabel === label,
	);
}
function toggles(renderer: ReactTestRenderer) {
	return renderer.root
		.findAll((node) => String(node.type) === "switch")
		.map((node) => node.props.accessibilityLabel);
}
const MEDIA = [
	"New releases",
	"Watchlist releases",
	"New seasons",
	"Watch stats",
];

describe("channel tabs", () => {
	it("opens on Mobile with sync alerts, and shows only email choices on Email", () => {
		const renderer = render();
		expect(tab(renderer, "Mobile").props.accessibilityState.selected).toBe(
			true,
		);
		expect(toggles(renderer)).toEqual([
			...MEDIA,
			"Sync errors and disconnections",
		]);
		expect(buttons(renderer, "Send test email")).toHaveLength(0);
		act(() => tab(renderer, "Email").props.onPress());
		expect(tab(renderer, "Email").props.accessibilityState.selected).toBe(true);
		expect(toggles(renderer)).toEqual(MEDIA);
		expect(buttons(renderer, "Send test email")).toHaveLength(1);
		expect(buttons(renderer, "Enable mobile notifications")).toHaveLength(0);
	});

	it("saves the category of the open channel", async () => {
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		await act(async () => {
			renderer.root
				.findAll((node) => String(node.type) === "switch")[0]
				.props.onValueChange(false);
		});
		expect(mocks.mutateAsync).toHaveBeenCalledWith({
			body: { emailNewReleases: false },
		});
	});

	it("keeps a sent code pending when switching tabs", async () => {
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		act(() => buttons(renderer, "Use a different email")[0].props.onPress());
		act(() =>
			renderer.root
				.findAllByType("input")[0]
				.props.onChangeText("new@example.com"),
		);
		await act(async () =>
			buttons(renderer, "Send confirmation code")[0].props.onPress(),
		);
		act(() => tab(renderer, "Mobile").props.onPress());
		act(() => tab(renderer, "Email").props.onPress());
		expect(buttons(renderer, "Enter confirmation code")).toHaveLength(1);
	});

	it("asks for an address and disables choices until email is confirmed", () => {
		mocks.settings.emailVerified = false;
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		expect(buttons(renderer, "Add email address")).toHaveLength(1);
		expect(buttons(renderer, "Send test email")).toHaveLength(0);
		for (const toggle of renderer.root.findAll(
			(node) => String(node.type) === "switch",
		))
			expect(toggle.props.disabled).toBe(true);
	});
});

describe("confirming an email address", () => {
	const field = (renderer: ReactTestRenderer) =>
		renderer.root.findAll((node) => node.type === "input")[0];
	const press = (renderer: ReactTestRenderer, label: string) =>
		act(async () => buttons(renderer, label)[0].props.onPress());
	const sheets = (renderer: ReactTestRenderer) =>
		renderer.root.findAll((node) => String(node.type) === "sheet");

	const renderEmailTab = () => {
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		return renderer;
	};

	it("runs in a sheet that reopens on the code step", async () => {
		mocks.mutateAsync.mockResolvedValue(undefined);
		const renderer = renderEmailTab();
		expect(field(renderer)).toBeUndefined();
		await press(renderer, "Use a different email");
		act(() => field(renderer).props.onChangeText(" new@example.com "));
		await press(renderer, "Send confirmation code");
		expect(mocks.mutateAsync).toHaveBeenCalledWith({
			body: { email: "new@example.com" },
		});

		act(() => sheets(renderer)[0].props.onRequestClose());
		expect(sheets(renderer)).toHaveLength(0);
		await press(renderer, "Enter confirmation code");
		act(() => field(renderer).props.onChangeText("123456"));
		await press(renderer, "Confirm email");
		expect(mocks.mutateAsync).toHaveBeenLastCalledWith({
			body: { code: "123456" },
		});
		expect(sheets(renderer)).toHaveLength(0);
	});

	it("stays on the code step when the code is rejected", async () => {
		mocks.mutateAsync.mockResolvedValueOnce(undefined);
		const renderer = renderEmailTab();
		await press(renderer, "Use a different email");
		act(() => field(renderer).props.onChangeText("new@example.com"));
		await press(renderer, "Send confirmation code");
		mocks.mutateAsync.mockRejectedValueOnce({ message: "Invalid code" });
		act(() => field(renderer).props.onChangeText("000000"));
		await press(renderer, "Confirm email");
		expect(sheets(renderer)).toHaveLength(1);
		expect(buttons(renderer, "Confirm email")).toHaveLength(1);
	});
});

it("saves the dedicated sync preference without changing other categories", async () => {
	const renderer = render();
	const toggle = renderer.root.findAll(
		(node) =>
			node.type === "switch" &&
			node.props.accessibilityLabel === "Sync errors and disconnections",
	)[0];
	expect(toggle.props.value).toBe(true);
	// Like the other push categories, it needs OS permission first.
	expect(toggle.props.disabled).toBe(true);
	await act(async () => {
		await toggle.props.onValueChange(false);
	});
	expect(mocks.mutateAsync).toHaveBeenCalledWith({
		body: { pushSyncErrors: false },
	});
});

describe("mobile notification connection status", () => {
	it("hides reconnect when this device is confirmed registered", async () => {
		mocks.isDevice = true;
		mocks.granted = true;
		mocks.registered = true;
		mocks.settings.pushDeviceCount = 1;
		let renderer!: ReactTestRenderer;
		await act(async () => {
			renderer = create(<NotificationPreferences />);
		});
		expect(buttons(renderer, "Reconnect mobile notifications")).toHaveLength(0);
		expect(buttons(renderer, "Send test mobile notification")).toHaveLength(1);
	});

	it("restores reconnect following a failed push test even with another account device", async () => {
		mocks.isDevice = true;
		mocks.granted = true;
		mocks.registered = true;
		mocks.settings.pushDeviceCount = 2;
		mocks.mutateAsync.mockRejectedValueOnce(new Error("test failed"));
		let renderer!: ReactTestRenderer;
		await act(async () => {
			renderer = create(<NotificationPreferences />);
		});
		await act(async () =>
			buttons(renderer, "Send test mobile notification")[0].props.onPress(),
		);
		expect(buttons(renderer, "Reconnect mobile notifications")).toHaveLength(1);
		expect(mocks.invalidateQueries).toHaveBeenCalledWith({
			queryKey: ["notifications"],
		});
	});

	it("keeps reconnect available when only another device is registered", async () => {
		mocks.isDevice = true;
		mocks.granted = true;
		mocks.settings.pushDeviceCount = 1;
		let renderer!: ReactTestRenderer;
		await act(async () => {
			renderer = create(<NotificationPreferences />);
		});
		expect(buttons(renderer, "Reconnect mobile notifications")).toHaveLength(1);
		expect(buttons(renderer, "Send test mobile notification")).toHaveLength(0);
	});
});
