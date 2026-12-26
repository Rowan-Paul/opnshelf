import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Picker, Route } from "./pick-for-me";

const mocks = vi.hoisted(() => ({
	navigate: vi.fn(),
	result: false,
	search: {} as {
		minutes?: number;
		filters?: string;
		type?: "both" | "movie" | "show";
	},
	data: undefined as unknown,
	fetching: false,
	updatedAt: 1,
	error: false,
	refetch: vi.fn(),
	request: undefined as unknown,
}));
const found = (...titles: string[]) => ({
	genres: [],
	items: titles.map((title) => ({
		id: `movie:${title}`,
		mediaType: "movie",
		mediaId: "1",
		title,
		minutes: 120,
		estimated: false,
		episodes: [],
		services: [],
	})),
});
vi.mock("@tanstack/react-router", async () => ({
	...(await vi.importActual<typeof import("@tanstack/react-router")>(
		"@tanstack/react-router",
	)),
	useNavigate: () => mocks.navigate,
	useLocation: () => mocks.result,
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/pick-for-me">{children}</a>
	),
}));
vi.mock("@tanstack/react-query", async () => ({
	...(await vi.importActual<typeof import("@tanstack/react-query")>(
		"@tanstack/react-query",
	)),
	useQuery: (options: { enabled: boolean; queryKey: unknown }) => {
		mocks.request = options.queryKey;
		return {
			data: options.enabled ? mocks.data : undefined,
			isFetching: mocks.fetching,
			fetchStatus: mocks.fetching ? "fetching" : "idle",
			dataUpdatedAt: mocks.updatedAt,
			isError: mocks.error,
			refetch: mocks.refetch,
		};
	},
}));
vi.mock("#/components/UpNextServiceFilter", () => ({
	UpNextServiceFilter: () => null,
}));
beforeEach(() => {
	localStorage.clear();
	mocks.result = false;
	mocks.search = {};
	mocks.data = found("Tonight’s movie");
	mocks.fetching = false;
	mocks.error = false;
	mocks.refetch.mockReset();
	mocks.navigate.mockReset();
	vi.spyOn(Route, "useSearch").mockImplementation(() => mocks.search);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

it("navigates to a result screen with the submitted time and filters", async () => {
	render(<Picker userDid="did:plc:test" country="NL" savedIds={[8]} />);
	const submit = screen.getByRole("button", { name: "Pick for me" });
	await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
	fireEvent.change(screen.getByLabelText(/How much time do you have/), {
		target: { value: "150" },
	});
	fireEvent.change(screen.getByLabelText("Type"), {
		target: { value: "movie" },
	});
	fireEvent.click(submit);
	await waitFor(() =>
		expect(mocks.navigate).toHaveBeenLastCalledWith({
			to: "/pick-for-me/result",
			search: {
				minutes: 150,
				filters: JSON.stringify({
					type: "movie",
					progress: "both",
					genre: "",
					services: "8",
				}),
			},
		}),
	);
	expect(screen.queryByText("Tonight’s movie")).toBeNull();
});

it("keeps the time field name stable when it exposes a validation error", () => {
	render(<Picker userDid="did:plc:test" country="NL" savedIds={[]} />);
	const name = "How much time do you have? minutes";
	const time = screen.getByRole("spinbutton", { name });
	time.focus();
	fireEvent.change(time, { target: { value: "0" } });

	const error = "Enter a whole number between 1 and 1440 minutes.";
	expect(screen.getByRole("spinbutton", { name, description: error })).toBe(
		time,
	);
	expect(time.getAttribute("aria-invalid")).toBe("true");
	expect(screen.getByRole("alert").textContent).toBe(error);
	expect(document.activeElement).toBe(time);

	fireEvent.change(time, { target: { value: "180" } });
	expect(screen.getByRole("spinbutton", { name, description: "" })).toBe(time);
	expect(time.getAttribute("aria-invalid")).toBe("false");
	expect(screen.queryByRole("alert")).toBeNull();
});

it("moves focus to the result heading after submitting the picker", async () => {
	const picker = <Picker userDid="did:plc:test" country="NL" savedIds={[]} />;
	const { rerender } = render(picker);
	const submit = screen.getByRole("button", { name: "Pick for me" });
	submit.focus();
	fireEvent.click(submit);
	await waitFor(() =>
		expect(mocks.navigate).toHaveBeenLastCalledWith(
			expect.objectContaining({ to: "/pick-for-me/result" }),
		),
	);

	mocks.result = true;
	mocks.search = { minutes: 180 };
	rerender(<Picker userDid="did:plc:test" country="NL" savedIds={[]} />);

	const heading = screen.getByRole("heading", { level: 1, name: "Your pick" });
	expect(document.activeElement).toBe(heading);
	await screen.findByText("Tonight’s movie");
	expect(document.activeElement).toBe(heading);
});

it("restores a direct result request and supports skipping every title", async () => {
	mocks.result = true;
	mocks.search = {
		minutes: 150,
		filters: JSON.stringify({
			type: "movie",
			progress: "both",
			genre: "Drama",
		}),
	};
	render(<Picker userDid="did:plc:test" country="NL" savedIds={[8]} />);
	await screen.findByText("Tonight’s movie");
	expect(screen.queryByLabelText(/How much time do you have/)).toBeNull();
	expect(screen.getByText("30 minutes left", { exact: false })).toBeTruthy();
	expect(JSON.stringify(mocks.request)).toContain('"genre":"Drama"');
	const status = screen.getByRole("status");
	const pickAgain = screen.getByRole("button", { name: "Pick again" });
	expect(document.activeElement).toBe(document.body);
	pickAgain.focus();
	fireEvent.click(pickAgain);
	expect(screen.getByText("You’ve skipped these picks")).toBeTruthy();
	expect(screen.queryByText(/every match/)).toBeNull();
	expect(document.activeElement).toBe(
		screen.getByRole("button", { name: "Look again" }),
	);
	expect(screen.getByRole("status")).toBe(status);
	expect(screen.getByRole("status").textContent).toContain(
		"You’ve skipped these picks",
	);
	expect(screen.getByRole("link", { name: "Change filters" })).toBeTruthy();
});

it.each([
	[
		"a title that was not skipped",
		["Tonight’s movie", "Another movie"],
		"Another movie",
	],
	["the same titles", ["Tonight’s movie"], "Tonight’s movie"],
])("looks again and offers %s", async (_case, titles, expected) => {
	mocks.result = true;
	mocks.search = { minutes: 150 };
	const savedIds: number[] = [];
	const picker = () => (
		<Picker userDid="did:plc:test" country="NL" savedIds={savedIds} />
	);
	const { rerender } = render(picker());
	fireEvent.click(await screen.findByRole("button", { name: "Pick again" }));
	fireEvent.click(screen.getByRole("button", { name: "Look again" }));
	expect(mocks.refetch).toHaveBeenCalledExactlyOnceWith({
		cancelRefetch: false,
	});
	const heading = screen.getByRole("heading", { level: 1, name: "Your pick" });
	expect(document.activeElement).toBe(heading);

	mocks.fetching = true;
	rerender(picker());
	expect(screen.queryByRole("button", { name: "Look again" })).toBeNull();
	expect(screen.getByText("Looking for more titles.")).toBeTruthy();

	// A failed look keeps the skips, so trying again still avoids them.
	mocks.fetching = false;
	mocks.error = true;
	rerender(picker());
	expect(screen.getByRole("alert").textContent).toContain(
		"Couldn't find suggestions",
	);
	expect(screen.queryByText(/You’ve skipped/)).toBeNull();

	mocks.fetching = true;
	rerender(picker());
	mocks.fetching = false;
	mocks.error = false;
	mocks.data = found(...titles);
	mocks.updatedAt++;
	vi.spyOn(Math, "random").mockReturnValue(0);
	rerender(picker());
	expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(expected);
	expect(screen.getByRole("status").textContent).toContain(
		`Your pick: ${expected}.`,
	);
	expect(document.activeElement).toBe(heading);
});

it("prefills a variable budget and media type from the same picker URL", async () => {
	mocks.search = { minutes: 45, type: "show" };
	render(<Picker userDid="did:plc:picker-test" country="NL" savedIds={[8]} />);
	await waitFor(() =>
		expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(
			"45",
		),
	);
	await waitFor(() =>
		expect(
			screen
				.getByRole("button", { name: "Pick for me" })
				.hasAttribute("disabled"),
		).toBe(false),
	);
	fireEvent.click(screen.getByRole("button", { name: "Pick for me" }));
	await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
	expect(
		JSON.parse(mocks.navigate.mock.calls.at(-1)?.[0].search.filters),
	).toMatchObject({ type: "show", services: "8" });
});
