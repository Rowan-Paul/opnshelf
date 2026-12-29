import {
	client,
	retryTransientFailures,
	type WatchPickerItemDto,
} from "@opnshelf/api";
import {
	onlineManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import PickerScreen from "@/components/watch-picker/PickerScreen";

const host = vi.hoisted(
	() =>
		(name: string) =>
		({ children, ...props }: PropsWithChildren) =>
			createElement(name, props, children),
);
vi.mock("react-native-keyboard-controller", () => ({}));
vi.mock("react-native-safe-area-context", () => ({}));
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({}));
vi.mock("@/lib/use-wide-layout", () => ({
	useWideLayout: () => false,
	usePaneWidth: () => 447.5,
}));
vi.mock("react-native", () => ({
	AccessibilityInfo: { announceForAccessibility: vi.fn() },
	View: host("View"),
	ScrollView: host("ScrollView"),
	Keyboard: { dismiss: vi.fn() },
	Pressable: host("Pressable"),
	TextInput: host("TextInput"),
	Image: host("Image"),
	Modal: () => null,
	Linking: { openURL: vi.fn() },
}));
vi.mock("@/lib/posthog", () => ({ posthog: { capture: vi.fn() } }));
vi.mock("expo-router", () => ({
	useLocalSearchParams: () => ({ minutes: "150" }),
	useRouter: () => ({ replace: vi.fn() }),
	Redirect: host("Redirect"),
	Link: host("Link"),
	Stack: { Screen: host("StackScreen") },
}));
vi.mock("expo-secure-store", () => ({
	getItemAsync: () => Promise.resolve(null),
	setItemAsync: () => Promise.resolve(),
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:plc:test" }, isLoading: false }),
}));
vi.mock("@/components/ui/button", () => ({ Button: host("Button") }));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/components/ui/screen", () => ({ Screen: host("Screen") }));
vi.mock("@/components/up-next/UpNextServiceFilter", () => ({
	UpNextServiceFilter: host("ServiceFilter"),
}));

const movie = (title: string): WatchPickerItemDto => ({
	id: `movie:${title}`,
	mediaType: "movie",
	mediaId: "1",
	title,
	minutes: 120,
	estimated: false,
	episodes: [],
	services: [],
});
const pick = vi.fn<() => Promise<Response>>();
const answer = (...titles: string[]) =>
	pick.mockImplementation(async () =>
		Response.json({ genres: [], items: titles.map(movie) }),
	);
const request = async (input: RequestInfo | URL) => {
	const url = input instanceof Request ? input.url : String(input);
	if (url.includes("/watch-picker")) return pick();
	return Response.json(
		url.includes("/streaming-services")
			? { services: [] }
			: { watchCountry: "NL", streamingServiceIds: [] },
	);
};

let view: ReactTestRenderer;
const text = () => JSON.stringify(view.toJSON());
const until = (expected: string) =>
	vi.waitFor(async () => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		expect(text()).toContain(expected);
	});
const press = (label: string) =>
	act(async () =>
		view.root
			.findAll((node) => node.type === Button && node.props.label === label)[0]
			.props.onPress(),
	);

async function renderResult() {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: retryTransientFailures, retryDelay: 1 },
		},
	});
	await act(async () => {
		view = create(
			<QueryClientProvider client={queryClient}>
				<PickerScreen result />
			</QueryClientProvider>,
		);
	});
	return queryClient;
}

describe("Mobile picker without a connection", () => {
	beforeEach(async () => {
		pick.mockReset();
		client.setConfig({ baseUrl: "http://fixture.test", fetch: request });
		vi.spyOn(Math, "random").mockReturnValue(0);
	});
	afterEach(async () => {
		await act(async () => view.unmount());
		onlineManager.setOnline(true);
		vi.restoreAllMocks();
	});

	it.each([
		["a title that was not skipped", ["First", "Second", "New"], "New"],
		["the skipped titles when nothing changed", ["First", "Second"], "First"],
	])("keeps the skips when Look again loses its connection, then offers %s", async (_case, titles, expected) => {
		answer("First", "Second");
		await renderResult();
		await until("First");
		await press("Pick again");
		await press("Pick again");
		expect(text()).toContain("You’ve skipped these picks");

		pick.mockImplementation(async () => {
			onlineManager.setOnline(false);
			throw new TypeError("Network request failed");
		});
		await press("Look again");
		await until("Waiting for your connection");
		expect(text()).not.toContain("First");

		answer(...titles);
		await act(async () => onlineManager.setOnline(true));
		await until(`"${expected}"`);
		expect(text()).not.toContain("Waiting for your connection");
	});

	it("keeps the pick on screen while a refetch waits for the connection", async () => {
		answer("First");
		const queryClient = await renderResult();
		await until("First");
		onlineManager.setOnline(false);
		await act(async () => {
			void queryClient.invalidateQueries();
			// The query cache tells the screen on a timer.
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		// Settings, services and the picker.
		expect(
			queryClient.getQueryCache().findAll({ fetchStatus: "paused" }),
		).toHaveLength(3);
		expect(text()).toContain("First");
		expect(text()).not.toContain("Waiting for your connection");
	});
});
