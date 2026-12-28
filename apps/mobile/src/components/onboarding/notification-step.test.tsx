import { useState } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type NotificationStage, NotificationStep } from "./notification-step";

const mocks = vi.hoisted(() => ({
	noData: false,
	loadFailed: false,
	settings: {
		email: null as string | null,
		emailVerified: false,
		pushDeviceCount: 0,
		pushWatchlistReleases: false,
		pushNewSeasons: false,
		pushNewReleases: false,
		pushStats: false,
		emailWatchlistReleases: true,
		emailNewSeasons: true,
		emailNewReleases: true,
		emailStats: true,
	},
	request: vi.fn(),
	confirm: vi.fn(),
	update: vi.fn(),
	push: vi.fn(),
	refresh: vi.fn(),
	next: vi.fn(),
	busy: vi.fn(),
}));
vi.mock("@opnshelf/api", async () => ({
	ONBOARDING_NOTIFICATION_TOPICS: (
		await import("../../../../../packages/api/src/onboarding-notifications")
	).ONBOARDING_NOTIFICATION_TOPICS,
	getErrorMessage: (error: { message?: string }, fallback: string) =>
		error.message ?? fallback,
	notificationsControllerSettingsOptions: () => ({
		queryKey: ["notifications"],
	}),
	notificationsControllerRequestEmailMutation: () => ({
		mutationFn: mocks.request,
	}),
	notificationsControllerConfirmEmailMutation: () => ({
		mutationFn: mocks.confirm,
	}),
	notificationsControllerUpdateSettingsMutation: () => ({
		mutationFn: mocks.update,
	}),
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({
		data: mocks.noData ? undefined : mocks.settings,
		isError: mocks.loadFailed,
	}),
	useMutation: (options: { mutationFn: unknown }) => ({
		mutateAsync: options.mutationFn,
	}),
	useQueryClient: () => ({ invalidateQueries: mocks.refresh }),
}));
vi.mock("expo-device", () => ({ isDevice: true }));
vi.mock("@/lib/push-notifications", () => ({
	requestAndRegisterPush: mocks.push,
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	const host = (name: string) => (props: Record<string, unknown>) =>
		createElement(name, props, props.children as never);
	return {
		View: host("view"),
		Pressable: host("pressable"),
		ScrollView: host("scroll"),
		Switch: host("switch"),
	};
});
vi.mock("lucide-react-native", () => ({
	Bookmark: () => null,
	CalendarDays: () => null,
	ChartNoAxesColumn: () => null,
	Tv: () => null,
}));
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

function Harness() {
	const [stage, setStage] = useState<NotificationStage>("topics");
	return (
		<NotificationStep
			stage={stage}
			onStageChange={setStage}
			onBusyChange={mocks.busy}
			onNext={mocks.next}
		/>
	);
}
function render() {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(<Harness />);
	});
	return renderer;
}
function button(renderer: ReactTestRenderer, label: string) {
	return renderer.root.find(
		(node) =>
			(node.type === "button" && node.props.label === label) ||
			(String(node.type) === "pressable" &&
				node.props.accessibilityLabel === label),
	);
}
async function press(renderer: ReactTestRenderer, label: string) {
	await act(async () => {
		button(renderer, label).props.onPress();
	});
}
function input(renderer: ReactTestRenderer, label: string, value: string) {
	act(() => {
		renderer.root
			.find((node) => node.type === "input" && node.props.label === label)
			.props.onChangeText(value);
	});
}
const topics = (channel: "push" | "email", on: boolean) => ({
	[`${channel}WatchlistReleases`]: on,
	[`${channel}NewSeasons`]: on,
	[`${channel}NewReleases`]: on,
	[`${channel}Stats`]: on,
});
function alerts(renderer: ReactTestRenderer) {
	return renderer.root.findAll(
		(node) => node.type === "text" && node.props.accessibilityRole === "alert",
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.noData = false;
	mocks.loadFailed = false;
	mocks.settings.email = null;
	mocks.settings.emailVerified = false;
	mocks.settings.pushDeviceCount = 0;
	mocks.settings.pushStats = false;
	mocks.push.mockResolvedValue(true);
	mocks.request.mockResolvedValue(undefined);
	mocks.confirm.mockResolvedValue({});
	mocks.update.mockResolvedValue({});
	mocks.refresh.mockResolvedValue(undefined);
});

describe("notification onboarding", () => {
	it.each([
		false,
		true,
	])("allows skipping unavailable settings (error: %s)", async (failed) => {
		mocks.noData = true;
		mocks.loadFailed = failed;
		const renderer = render();
		await press(renderer, "Not now");
		expect(mocks.next).toHaveBeenCalledOnce();
		expect(mocks.update).not.toHaveBeenCalled();
	});
	it("turns on every topic for a new User with one tap", async () => {
		const renderer = render();
		await press(renderer, "Turn on mobile alerts");
		expect(mocks.push).toHaveBeenCalledOnce();
		expect(mocks.update).toHaveBeenCalledWith({
			body: { ...topics("push", true), ...topics("email", false) },
		});
		expect(mocks.next).toHaveBeenCalledOnce();
	});
	it("keeps the choices of a User who already set up delivery", () => {
		mocks.settings.pushDeviceCount = 1;
		mocks.settings.pushStats = true;
		const renderer = render();
		const checked = (label: string) =>
			button(renderer, label).props.accessibilityState.checked;
		expect(checked("Your Watch Recap")).toBe(true);
		expect(checked("New seasons")).toBe(false);
	});
	it("keeps topic choices local, then saves only the ones left on", async () => {
		const renderer = render();
		await press(renderer, "Weekly new releases");
		expect(mocks.update).not.toHaveBeenCalled();
		await press(renderer, "Turn on mobile alerts");
		expect(mocks.update).toHaveBeenCalledWith({
			body: {
				...topics("push", true),
				pushNewReleases: false,
				...topics("email", false),
			},
		});
	});
	it("turns delivery off without asking permission when no topic is left on", async () => {
		const renderer = render();
		for (const label of [
			"Watchlist releases",
			"New seasons",
			"Weekly new releases",
			"Your Watch Recap",
		])
			await press(renderer, label);
		await press(renderer, "Continue without alerts");
		expect(mocks.push).not.toHaveBeenCalled();
		expect(mocks.update).toHaveBeenCalledWith({
			body: { ...topics("push", false), ...topics("email", false) },
		});
		expect(mocks.next).toHaveBeenCalledOnce();
	});
	it("skips without registering, sending email or changing existing preferences", async () => {
		const renderer = render();
		await press(renderer, "Use email instead");
		await press(renderer, "Not now");
		expect(mocks.next).toHaveBeenCalledOnce();
		expect(mocks.push).not.toHaveBeenCalled();
		expect(mocks.request).not.toHaveBeenCalled();
		expect(mocks.update).not.toHaveBeenCalled();
	});
	it("uses a confirmed address straight away", async () => {
		mocks.settings.email = "viewer@example.com";
		mocks.settings.emailVerified = true;
		const renderer = render();
		await press(renderer, "Use email instead");
		expect(mocks.push).not.toHaveBeenCalled();
		expect(mocks.request).not.toHaveBeenCalled();
		expect(mocks.update).toHaveBeenCalledWith({
			body: { ...topics("push", false), ...topics("email", true) },
		});
		expect(mocks.next).toHaveBeenCalledOnce();
	});
	it("confirms a new address before saving email delivery", async () => {
		const renderer = render();
		await press(renderer, "Use email instead");
		expect(button(renderer, "Send code").props.disabled).toBe(true);
		input(renderer, "Email address", " Viewer@Example.com ");
		await press(renderer, "Send code");
		expect(mocks.request).toHaveBeenCalledWith({
			body: { email: "viewer@example.com" },
		});
		expect(mocks.update).not.toHaveBeenCalled();
		input(renderer, "Six-digit code", "123456");
		await press(renderer, "Confirm and continue");
		expect(mocks.confirm).toHaveBeenCalledWith({ body: { code: "123456" } });
		expect(mocks.push).not.toHaveBeenCalled();
		expect(mocks.update).toHaveBeenCalledWith({
			body: { ...topics("push", false), ...topics("email", true) },
		});
		expect(mocks.next).toHaveBeenCalledOnce();
	});
	it("offers email and a retry after denied permission", async () => {
		mocks.push.mockResolvedValueOnce(false);
		const renderer = render();
		await press(renderer, "Turn on mobile alerts");
		// Only the inactive channel is written; email stays as it was.
		expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
			body: topics("push", true),
		});
		expect(mocks.next).not.toHaveBeenCalled();
		expect(alerts(renderer)).toHaveLength(1);
		expect(button(renderer, "Use email instead")).toBeDefined();
		await press(renderer, "Turn on mobile alerts");
		expect(alerts(renderer)).toHaveLength(0);
		expect(mocks.next).toHaveBeenCalledOnce();
	});
	it("does not advance on invalid codes or failed saves", async () => {
		mocks.confirm.mockRejectedValueOnce(new Error("Invalid code"));
		const renderer = render();
		await press(renderer, "Use email instead");
		input(renderer, "Email address", "viewer@example.com");
		await press(renderer, "Send code");
		input(renderer, "Six-digit code", "123456");
		await press(renderer, "Confirm and continue");
		expect(mocks.update).toHaveBeenCalledTimes(1);
		mocks.update.mockResolvedValueOnce({});
		mocks.update.mockRejectedValueOnce(new Error("Could not save"));
		await press(renderer, "Confirm and continue");
		expect(mocks.next).not.toHaveBeenCalled();
		await press(renderer, "Continue");
		expect(mocks.confirm).toHaveBeenCalledTimes(2);
		expect(mocks.request).toHaveBeenCalledOnce();
		expect(mocks.next).toHaveBeenCalledOnce();
	});
	it("guards double submits while setup is in flight", async () => {
		let resolvePush!: (registered: boolean) => void;
		mocks.push.mockReturnValue(
			new Promise<boolean>((resolve) => {
				resolvePush = resolve;
			}),
		);
		const renderer = render();
		await act(async () => {
			const submit = button(renderer, "Turn on mobile alerts").props.onPress;
			submit();
			submit();
		});
		expect(mocks.push).toHaveBeenCalledOnce();
		expect(button(renderer, "Not now").props.disabled).toBe(true);
		expect(button(renderer, "Use email instead").props.disabled).toBe(true);
		await act(async () => {
			resolvePush(true);
		});
		expect(mocks.next).toHaveBeenCalledOnce();
	});
	it("does not start delivery when the choices cannot be saved first", async () => {
		mocks.update.mockRejectedValue(new Error("Could not save"));
		const renderer = render();
		await press(renderer, "Turn on mobile alerts");
		expect(mocks.push).not.toHaveBeenCalled();
		await press(renderer, "Use email instead");
		input(renderer, "Email address", "viewer@example.com");
		await press(renderer, "Send code");
		input(renderer, "Six-digit code", "123456");
		await press(renderer, "Confirm and continue");
		expect(mocks.confirm).not.toHaveBeenCalled();
		expect(mocks.next).not.toHaveBeenCalled();
	});
	it("only writes changed topics when channels already differ", async () => {
		const before = { ...mocks.settings };
		Object.assign(mocks.settings, {
			email: "viewer@example.com",
			emailVerified: true,
			pushDeviceCount: 1,
			...topics("push", false),
			pushNewSeasons: true,
			pushNewReleases: true,
			...topics("email", false),
			emailStats: true,
			emailNewReleases: true,
		});
		const renderer = render();
		await press(renderer, "Weekly new releases");
		await press(renderer, "Turn on mobile alerts");
		expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
			body: { pushNewReleases: false, emailNewReleases: false },
		});
		Object.assign(mocks.settings, before);
	});
	it("starts over when the User leaves halfway and comes back", async () => {
		const renderer = render();
		await press(renderer, "Use email instead");
		await press(renderer, "Not now");
		expect(button(renderer, "Turn on mobile alerts")).toBeDefined();
	});
});
