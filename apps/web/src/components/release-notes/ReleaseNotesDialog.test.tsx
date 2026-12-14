import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
	ReleaseNotesProvider,
	useReleaseNotesLink,
} from "./ReleaseNotesDialog";

vi.mock("./ReleaseNotes", () => ({
	ReleaseNotesPage: ({ slug }: { slug?: string }) => <p>{slug ?? "History"}</p>,
}));

function Trigger() {
	const open = useReleaseNotesLink();
	return (
		<button type="button" onClick={(event) => open(event, "latest")}>
			Read announcement
		</button>
	);
}
afterEach(cleanup);

it("opens a specific announcement over the current screen and dismisses it with Escape", async () => {
	render(
		<ReleaseNotesProvider>
			<Trigger />
		</ReleaseNotesProvider>,
	);
	const trigger = screen.getByRole("button");
	trigger.focus();
	fireEvent.click(trigger);
	expect(screen.getByRole("dialog", { name: "What’s new" })).toBeTruthy();
	expect(await screen.findByText("latest")).toBeTruthy();
	fireEvent.keyDown(document, { key: "Escape" });
	expect(screen.queryByRole("dialog")).toBeNull();
	await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("leaves modified clicks to the browser", () => {
	render(
		<ReleaseNotesProvider>
			<Trigger />
		</ReleaseNotesProvider>,
	);
	expect(fireEvent.click(screen.getByRole("button"), { metaKey: true })).toBe(
		true,
	);
	expect(screen.queryByRole("dialog")).toBeNull();
});
