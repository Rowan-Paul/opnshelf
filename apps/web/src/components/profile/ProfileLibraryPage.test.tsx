import type { LibraryItemDto } from "@opnshelf/api";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ProfileLibraryPage } from "./ProfileLibraryPage";

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({
		data: [
			{
				id: "fixture-dvd",
				rkey: "fixture-dvd",
				mediaType: "movie",
				mediaId: "1",
				format: "dvd",
				createdAt: "2026-10-02",
				media: { title: "Fixture film" },
			},
		] satisfies LibraryItemDto[],
	}),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useRouter: () => ({
		latestLocation: { pathname: "/", href: "/", state: {} },
	}),
}));
vi.mock("../../components/ActionableMediaCard", () => ({
	default: () => null,
}));

vi.mock("#/lib/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("#/lib/hooks")>()),
	ShowProgressScope: ({ children }: { children: ReactNode }) => children,
}));

afterEach(cleanup);

it("exposes the active Library Format and updates it when another is selected", () => {
	render(<ProfileLibraryPage userDid="did:test" />);

	screen.getByRole("button", { name: "All", pressed: true });
	fireEvent.click(screen.getByRole("button", { name: "DVD", pressed: false }));

	screen.getByRole("button", { name: "All", pressed: false });
	expect(screen.getAllByRole("button", { pressed: true })).toEqual([
		screen.getByRole("button", { name: "DVD", pressed: true }),
	]);
});
