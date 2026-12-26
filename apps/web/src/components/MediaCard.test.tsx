import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import MediaCard from "./MediaCard";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));

vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));

it("keeps shelf and list actions visible when progress is unavailable and follows the card instead of writing Watches", () => {
	const markWatched = vi.fn();
	const manageLists = vi.fn();
	render(
		<MediaCard
			id="1"
			title="Unavailable Show"
			posterUrl="/poster.jpg"
			type="show"
			isProgressUnavailable
			onMarkWatched={markWatched}
			onManageLists={manageLists}
		/>,
	);
	const shelf = screen.getByRole("button", { name: "Add to shelf" });
	const click = new MouseEvent("click", { bubbles: true, cancelable: true });
	fireEvent(shelf, click);
	expect(click.defaultPrevented).toBe(false);
	expect(markWatched).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Add to list" }));
	expect(manageLists).toHaveBeenCalledOnce();
});
