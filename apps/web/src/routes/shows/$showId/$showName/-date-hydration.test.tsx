import { cleanup, render } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "./index";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useParams: () => ({ showId: "1", showName: "fixture-show" }),
	}),
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: false }),
}));
vi.mock("#/lib/hooks", () => ({
	useShowDetails: () => ({
		data: { id: 1, name: "Fixture show", first_air_date: "2026-01-01" },
	}),
	useShowProgress: () => ({}),
	useShowRecommendations: () => ({}),
	useShowWatchProviders: () => ({}),
	useUserUpNext: () => ({}),
	useWatchActions: () => ({}),
}));
vi.mock("#/lib/hooks/useRatings", () => ({ useMediaRating: () => ({}) }));
vi.mock("#/lib/cache-control", () => ({ publicMediaPageHeaders: vi.fn() }));
vi.mock("../../../../components/CommunityReviews", () => ({
	default: () => null,
}));
vi.mock("../../../../components/FriendWatchers", () => ({
	FriendWatchers: () => null,
}));
vi.mock("../../../../components/MediaActionsBar", () => ({
	default: () => null,
}));
vi.mock("../../../../components/ProgressShelfButton", () => ({
	ProgressShelfButton: () => null,
}));
vi.mock("../../../../components/ReviewDialog", () => ({
	ReviewDialog: () => null,
}));
vi.mock("../../../../components/SimilarMediaGrid", () => ({
	default: () => null,
}));
vi.mock("../../../../components/WatchProviders", () => ({
	default: () => null,
}));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

it("hydrates the catalogue premiere day for a logged-out viewer west of UTC", () => {
	let platformTimezone = "UTC";
	const format = Date.prototype.toLocaleDateString;
	vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (
		this: Date,
		locales,
		options,
	) {
		return format.call(this, locales, {
			...options,
			timeZone: options?.timeZone ?? platformTimezone,
		});
	});

	const Page = Route.options.component as ComponentType;
	const container = document.createElement("div");
	container.innerHTML = renderToString(<Page />);
	expect(container.textContent).toContain("January 1, 2026");

	platformTimezone = "America/Los_Angeles";
	const onRecoverableError = vi.fn();
	const view = render(<Page />, {
		container,
		hydrate: true,
		onRecoverableError,
	});
	expect(onRecoverableError).not.toHaveBeenCalled();
	expect(view.getByText("January 1, 2026")).toBeTruthy();
});
