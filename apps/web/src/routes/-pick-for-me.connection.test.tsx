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
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Picker, Route } from "./pick-for-me";

vi.mock("@tanstack/react-router", async () => ({
	...(await vi.importActual<typeof import("@tanstack/react-router")>(
		"@tanstack/react-router",
	)),
	useNavigate: () => vi.fn(),
	useLocation: () => true,
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/pick-for-me">{children}</a>
	),
}));
vi.mock("#/components/UpNextServiceFilter", () => ({
	UpNextServiceFilter: () => null,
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
const request = vi.fn<() => Promise<Response>>();
const answer = (...titles: string[]) =>
	request.mockImplementation(async () =>
		Response.json({ genres: [], items: titles.map(movie) }),
	);
const title = () => screen.queryByRole("heading", { level: 2 })?.textContent;
const press = (name: string) =>
	fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
	localStorage.clear();
	request.mockReset();
	client.setConfig({ baseUrl: "http://fixture.test", fetch: request });
	vi.spyOn(Route, "useSearch").mockReturnValue({ minutes: 150 });
	vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
	cleanup();
	onlineManager.setOnline(true);
	vi.restoreAllMocks();
});

function renderResult() {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: retryTransientFailures, retryDelay: 1 },
		},
	});
	const savedIds: number[] = [];
	render(
		<QueryClientProvider client={queryClient}>
			<Picker userDid="did:plc:test" country="NL" savedIds={savedIds} />
		</QueryClientProvider>,
	);
	return queryClient;
}

it.each([
	["a title that was not skipped", ["First", "Second", "New"], "New"],
	["the skipped titles when nothing changed", ["First", "Second"], "First"],
])("keeps the skips when Look again loses its connection, then offers %s", async (_case, titles, expected) => {
	answer("First", "Second");
	renderResult();
	await waitFor(() => expect(title()).toBe("First"));
	press("Pick again");
	press("Pick again");
	expect(title()).toBe("You’ve skipped these picks");

	request.mockImplementation(async () => {
		onlineManager.setOnline(false);
		throw new TypeError("Failed to fetch");
	});
	press("Look again");
	await waitFor(() => expect(title()).toBe("Waiting for your connection"));
	expect(screen.getByRole("status").textContent).toContain(
		"Waiting for your connection",
	);

	answer(...titles);
	act(() => onlineManager.setOnline(true));
	await waitFor(() => expect(title()).toBe(expected));
	expect(screen.queryByText("Waiting for your connection")).toBeNull();
});

it("keeps the pick on screen while a refetch waits for the connection", async () => {
	answer("First");
	const queryClient = renderResult();
	await waitFor(() => expect(title()).toBe("First"));
	onlineManager.setOnline(false);
	act(() => void queryClient.invalidateQueries());
	await waitFor(() =>
		expect(
			queryClient.getQueryCache().findAll({ fetchStatus: "paused" }),
		).toHaveLength(1),
	);
	expect(title()).toBe("First");
	expect(screen.getByRole("status").textContent).toContain("Your pick: First.");
	expect(screen.queryByText(/Waiting for your connection/)).toBeNull();
});

it("waits for the connection when a pick starts offline", async () => {
	onlineManager.setOnline(false);
	answer("First");
	renderResult();
	await waitFor(() => expect(title()).toBe("Waiting for your connection"));
	act(() => onlineManager.setOnline(true));
	await waitFor(() => expect(title()).toBe("First"));
});
