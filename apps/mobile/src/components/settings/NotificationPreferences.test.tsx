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
vi.mock("@/components/ui/states", () => ({ ErrorState: () => null }));
function render(onboarding = true) {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(<NotificationPreferences onboarding={onboarding} />);
	});
	return renderer;
}
function buttons(renderer: ReactTestRenderer, label: string) {
	return renderer.root.findAll(
		(node) => node.type === "button" && node.props.label === label,
	);
}
describe("onboarding email disclosure", () => {
	it("opens and closes verified email options with an accessible expanded state", () => {
		const renderer = render();
		expect(buttons(renderer, "Send test email")).toHaveLength(0);
		expect(
			buttons(renderer, "Email options")[0].props.accessibilityState.expanded,
		).toBe(false);
		act(() => buttons(renderer, "Email options")[0].props.onPress());
		expect(buttons(renderer, "Send test email")).toHaveLength(1);
		expect(
			buttons(renderer, "Hide email options")[0].props.accessibilityState
				.expanded,
		).toBe(true);
		act(() => buttons(renderer, "Hide email options")[0].props.onPress());
		expect(buttons(renderer, "Send test email")).toHaveLength(0);
	});
	it("shows unverified setup without an ineffective toggle and collapses after verification", () => {
		mocks.settings.emailVerified = false;
		const renderer = render();
		expect(buttons(renderer, "Email options")).toHaveLength(0);
		expect(renderer.root.findAllByType("input")).toHaveLength(1);
		mocks.settings = {
			...mocks.settings,
			emailVerified: true,
			pushSyncErrors: true,
		};
		act(() => renderer.update(<NotificationPreferences onboarding />));
		expect(renderer.root.findAllByType("input")).toHaveLength(0);
		expect(buttons(renderer, "Email options")).toHaveLength(1);
		expect(renderer.root.findAllByType("switch")).toHaveLength(9);
	});
	it("keeps Settings maintenance options visible without a disclosure", () => {
		const renderer = render(false);
		expect(buttons(renderer, "Send test email")).toHaveLength(1);
		expect(buttons(renderer, "Email options")).toHaveLength(0);
	});
});

it("saves the dedicated sync preference without changing other categories", async () => {
	const renderer = render(false);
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
		expect(buttons(renderer, "Refresh mobile registration")).toHaveLength(1);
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
		expect(buttons(renderer, "Refresh mobile registration")).toHaveLength(0);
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
