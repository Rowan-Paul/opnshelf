import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, memo, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invalidateWatchActivityQueries } from "../../../../packages/api/src/watch-activity-queries";
import {
	ShowProgressScope,
	useShowProgress,
	useShowProgressForShow,
} from "./use-show-progress";

const api = vi.hoisted(() => ({ getProgress: vi.fn() }));

// Stands in for the generated `queryOptions`: an id-keyed key plus a queryFn
// that calls the GET. The hook must supply both from the batch it asked for.
vi.mock("@opnshelf/api", () => ({
	showsControllerGetShowProgressOptions: (options: {
		query: { showIds: string[] };
	}) => ({
		queryKey: [{ _id: "showsControllerGetShowProgress", query: options.query }],
		queryFn: async () => {
			const { data } = await api.getProgress({
				...options,
				throwOnError: true,
			});
			return data;
		},
	}),
}));

vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:viewer" } }),
}));

function ShowCard({ showId }: { showId: string }) {
	const progress = useShowProgressForShow(showId);
	return createElement(
		"progress-card" as never,
		{ showId },
		progress.data?.items.find((item) => item.showId === showId)
			?.episodesWatched ?? "loading",
	);
}

function ShowGrid(): ReactNode {
	return (
		<ShowProgressScope showIds={["one", "two"]}>
			<ShowCard showId="one" />
			<ShowCard showId="two" />
		</ShowProgressScope>
	);
}

function ProgressErrorProbe() {
	const progress = useShowProgress(["broken"]);
	return createElement(
		"progress-error" as never,
		null,
		progress.isError ? "error" : progress.data ? "data" : "no-data",
	);
}

describe("show progress scopes", () => {
	afterEach(() => api.getProgress.mockReset());

	it("makes one grid batch request and gives each child its own server progress", async () => {
		api.getProgress.mockResolvedValue({
			data: {
				items: [
					{ showId: "one", episodesWatched: 1, episodesTotal: 3, seasons: [] },
					{ showId: "two", episodesWatched: 2, episodesTotal: 4, seasons: [] },
				],
			},
		});
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false, gcTime: Infinity } },
		});
		let renderer: ReactTestRenderer | undefined;

		act(() => {
			renderer = create(
				<QueryClientProvider client={client}>
					<ShowGrid />
				</QueryClientProvider>,
			);
		});
		if (!renderer) throw new Error("The progress grid did not render");
		const root = renderer.root;
		await act(async () => {
			await vi.waitFor(() => expect(api.getProgress).toHaveBeenCalledTimes(1));
			await vi.waitFor(() =>
				expect(
					root
						.findAllByType("progress-card" as never)
						.map((card) => card.children.join("")),
				).toEqual(["1", "2"]),
			);
		});

		expect(api.getProgress).toHaveBeenCalledWith({
			query: { showIds: ["one", "two"] },
			throwOnError: true,
		});
		client.clear();
	});

	it("leaves its cards alone when the scope's screen re-renders", async () => {
		api.getProgress.mockResolvedValue({
			data: {
				items: [
					{ showId: "one", episodesWatched: 1, episodesTotal: 3, seasons: [] },
				],
			},
		});
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false, gcTime: Infinity } },
		});
		const rendered = vi.fn();
		const Card = memo(() => {
			rendered(useShowProgressForShow("one").data?.items[0]?.episodesWatched);
			return null;
		});
		const screen = () => (
			<QueryClientProvider client={client}>
				<ShowProgressScope showIds={["one"]}>
					<Card />
				</ShowProgressScope>
			</QueryClientProvider>
		);
		let renderer: ReactTestRenderer | undefined;
		await act(async () => {
			renderer = create(screen());
		});
		await vi.waitFor(() => expect(rendered).toHaveBeenLastCalledWith(1));
		rendered.mockClear();

		await act(async () => renderer?.update(screen()));

		expect(rendered).not.toHaveBeenCalled();
		act(() => renderer?.unmount());
		client.clear();
	});

	it("refreshes the displayed episode count after a Shelf Watch changes", async () => {
		let episodesWatched = 1;
		api.getProgress.mockImplementation(async () => ({
			data: {
				items: [
					{ showId: "one", episodesWatched, episodesTotal: 3, seasons: [] },
				],
			},
		}));
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false, gcTime: Infinity } },
		});
		let renderer: ReactTestRenderer | undefined;
		await act(async () => {
			renderer = create(
				<QueryClientProvider client={client}>
					<ShowCard showId="one" />
				</QueryClientProvider>,
			);
		});
		if (!renderer) throw new Error("The progress card did not render");
		const root = renderer.root;
		const count = () =>
			root.findByType("progress-card" as never).children.join("");
		await act(async () => {
			await vi.waitFor(() => expect(count()).toBe("1"));
		});
		// The shared onSuccess/onSettled callback used by Watch mutations.
		episodesWatched = 2;
		await act(async () => {
			await invalidateWatchActivityQueries(client);
			await vi.waitFor(() => expect(count()).toBe("2"));
		});
		act(() => renderer?.unmount());
		client.clear();
	});

	it("keeps a failed request as an error instead of empty progress", async () => {
		api.getProgress.mockRejectedValue(new Error("Service unavailable"));
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false, gcTime: Infinity } },
		});
		let renderer: ReactTestRenderer | undefined;

		act(() => {
			renderer = create(
				<QueryClientProvider client={client}>
					<ProgressErrorProbe />
				</QueryClientProvider>,
			);
		});
		if (!renderer) throw new Error("The error probe did not render");
		const root = renderer.root;

		await act(async () => {
			await vi.waitFor(() =>
				expect(
					root.findByType("progress-error" as never).children.join(""),
				).toBe("error"),
			);
		});
		expect(api.getProgress).toHaveBeenCalledWith({
			query: { showIds: ["broken"] },
			throwOnError: true,
		});
		client.clear();
	});
});
