import { yearInReviewControllerGetYearInReviewQueryKey } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const did = "did:plc:owner";
const mocks = vi.hoisted(() => ({
	auth: { user: null as { did: string } | null, isLoading: false },
	profile: { watchesPublic: false },
	getReview: vi.fn(),
}));

vi.mock("@opnshelf/api", async (importOriginal) => {
	const api = await importOriginal<typeof import("@opnshelf/api")>();
	return {
		...api,
		usersControllerGetPublicProfileOptions: () => ({
			queryKey: ["profile"],
			queryFn: async () => ({ did, handle: "owner.test", ...mocks.profile }),
		}),
		yearInReviewControllerGetYearInReviewOptions: (
			options: Parameters<
				typeof api.yearInReviewControllerGetYearInReviewQueryKey
			>[0],
		) => ({
			queryKey: api.yearInReviewControllerGetYearInReviewQueryKey(options),
			queryFn: mocks.getReview,
		}),
		yearOnOpnshelfControllerGetYearOnOpnshelfOptions: () => ({
			queryKey: ["everyone"],
			queryFn: async () => ({ watchers: 0 }),
		}),
	};
});
vi.mock("#/lib/auth-context", () => ({ useAuth: () => mocks.auth }));
vi.mock("#/components/profile/YearInReview", () => ({
	YearInReview: () => <p>The review</p>,
	YearInReviewSkeleton: () => <p>Loading</p>,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	Link: ({ children }: { children: React.ReactNode }) => (
		<span>{children}</span>
	),
}));

import { Route } from "./profile.$handle_.year.$year";

function renderPage() {
	const queryClient = new QueryClient();
	queryClient.setQueryData(["profile"], {
		did,
		handle: "owner.test",
		...mocks.profile,
	});
	vi.spyOn(Route, "useParams").mockReturnValue({
		handle: "owner.test",
		year: "2026",
	});
	const Page = Route.options.component;
	if (!Page) throw new Error("Expected the year page");
	const page = () => (
		<QueryClientProvider client={queryClient}>
			<Page />
		</QueryClientProvider>
	);
	return { queryClient, page, view: render(page()) };
}

afterEach(() => {
	cleanup();
	mocks.auth = { user: null, isLoading: false };
	mocks.profile = { watchesPublic: false };
	mocks.getReview.mockReset();
});

it("waits for the session check before calling a year private", async () => {
	mocks.auth = { user: null, isLoading: true };
	mocks.getReview.mockResolvedValue({});
	const { page, view } = renderPage();
	expect(screen.getByText("Loading")).toBeTruthy();

	mocks.auth = { user: { did }, isLoading: false };
	view.rerender(page());
	expect(await screen.findByText("The review")).toBeTruthy();
});

it("tells a visitor that a private year is private, without asking for it", () => {
	renderPage();
	expect(screen.getByText("Watches are private.")).toBeTruthy();
	expect(mocks.getReview).not.toHaveBeenCalled();
});

it("drops the cached year once the API refuses it", async () => {
	mocks.profile = { watchesPublic: true };
	mocks.getReview.mockResolvedValueOnce({});
	const { queryClient } = renderPage();
	expect(await screen.findByText("The review")).toBeTruthy();

	mocks.getReview.mockRejectedValue({ statusCode: 403 });
	await queryClient.invalidateQueries({
		queryKey: yearInReviewControllerGetYearInReviewQueryKey({
			path: { userDid: did, year: 2026 },
		}),
	});
	expect(await screen.findByText("Watches are private.")).toBeTruthy();
	expect(screen.queryByText("The review")).toBeNull();
});
