import { act, create, type ReactTestRenderer } from "react-test-renderer";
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
	pending: false,
	isDevice: false,
	granted: false,
	registered: false,
	listeners: new Set<() => void>(),
	invalidateQueries: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@opnshelf/api", () => ({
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
	useMutation: () => ({
		mutateAsync: mocks.mutateAsync,
		isPending: mocks.pending,
	}),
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
	mocks.pending = false;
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
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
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
vi.mock("@/components/ui/states", () => ({ ErrorState: () => null }));
function render() {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(<NotificationPreferences />);
	});
	return renderer;
}
function buttons(renderer: ReactTestRenderer, label: string) {
	return renderer.root.findAll(
		(node) =>
			node.type === "button" &&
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

	it("keeps an unfinished email change when switching tabs, and can cancel it", () => {
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		act(() => buttons(renderer, "Use a different email")[0].props.onPress());
		const field = () => renderer.root.findAllByType("input");
		act(() => field()[0].props.onChangeText(""));
		// Clearing the address must not close the field.
		expect(field()).toHaveLength(1);
		act(() => field()[0].props.onChangeText("new@example.com"));
		act(() => tab(renderer, "Mobile").props.onPress());
		act(() => tab(renderer, "Email").props.onPress());
		expect(field()[0].props.value).toBe("new@example.com");
		act(() => buttons(renderer, "Cancel")[0].props.onPress());
		expect(field()).toHaveLength(0);
	});

	it("locks the address form while the code is being sent", () => {
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		act(() => buttons(renderer, "Use a different email")[0].props.onPress());
		mocks.pending = true;
		act(() => renderer.update(<NotificationPreferences />));
		expect(renderer.root.findAllByType("input")[0].props.editable).toBe(false);
		expect(buttons(renderer, "Cancel")[0].props.disabled).toBe(true);
	});

	it("closes the address form after the code is confirmed", async () => {
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		act(() => buttons(renderer, "Use a different email")[0].props.onPress());
		await act(async () =>
			buttons(renderer, "Send confirmation code")[0].props.onPress(),
		);
		act(() =>
			renderer.root.findAllByType("input")[0].props.onChangeText("123456"),
		);
		await act(async () =>
			buttons(renderer, "Confirm email")[0].props.onPress(),
		);
		expect(renderer.root.findAllByType("input")).toHaveLength(0);
		expect(buttons(renderer, "Send test email")).toHaveLength(1);
	});

	it("asks for an address and disables choices until email is confirmed", () => {
		mocks.settings.emailVerified = false;
		const renderer = render();
		act(() => tab(renderer, "Email").props.onPress());
		expect(renderer.root.findAllByType("input")).toHaveLength(1);
		expect(buttons(renderer, "Cancel")).toHaveLength(0);
		for (const toggle of renderer.root.findAll(
			(node) => String(node.type) === "switch",
		))
			expect(toggle.props.disabled).toBe(true);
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
