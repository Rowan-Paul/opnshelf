import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MediaHero from "./MediaHero";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		children,
		...props
	}: { to: string; children: React.ReactNode } & Record<string, unknown>) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

const hero = { title: "Pilot", backdropUrl: "", posterUrl: "/poster.jpg" };

describe("MediaHero poster", () => {
	afterEach(cleanup);

	it("links both responsive posters to the parent page", () => {
		render(
			<MediaHero
				{...hero}
				posterLink={{ label: "Season 1", to: "/shows/1/show/seasons/1" }}
			/>,
		);
		const links = screen
			.getAllByAltText("Pilot")
			.map((poster) => poster.closest("a"));
		expect(links).toHaveLength(2);
		for (const link of links) {
			expect(link?.getAttribute("href")).toBe("/shows/1/show/seasons/1");
			expect(link?.getAttribute("aria-label")).toBe("Season 1");
		}
	});

	it("leaves the poster unlinked without a parent page", () => {
		render(<MediaHero {...hero} />);
		for (const poster of screen.getAllByAltText("Pilot")) {
			expect(poster.closest("a")).toBeNull();
		}
	});
});
