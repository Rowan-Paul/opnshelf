import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
	ReleaseNotesProvider,
	useReleaseNotesLink,
} from "./ReleaseNotesDialog";

const state = vi.hoisted(() => ({ fail: false }));
vi.mock("./ReleaseNotes", () => ({
	ReleaseNotesPage: ({ slug }: { slug?: string }) => {
		if (state.fail) throw new Error("Load failed");
		return <p>{slug ?? "History"}</p>;
	},
}));

function Trigger() {
	const open = useReleaseNotesLink();
	return (
		<button type="button" onClick={(event) => open(event, "latest")}>
			Read announcement
		</button>
	);
}
afterEach(() => {
	state.fail = false;
	cleanup();
	vi.restoreAllMocks();
});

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

function Announcement() {
	const [visible, setVisible] = useState(true);
	const open = useReleaseNotesLink();
	return (
		<main tabIndex={-1}>
			{visible && (
				<button
					type="button"
					onClick={(event) => {
						setVisible(false);
						open(event);
					}}
				>
					Read
				</button>
			)}
		</main>
	);
}

it("returns focus to main when the announcement disappears", async () => {
	render(
		<ReleaseNotesProvider>
			<Announcement />
		</ReleaseNotesProvider>,
	);
	const trigger = screen.getByRole("button");
	trigger.focus();
	fireEvent.click(trigger);
	await screen.findByText("History");
	fireEvent.keyDown(document, { key: "Escape" });
	await waitFor(() =>
		expect(document.activeElement).toBe(screen.getByRole("main")),
	);
});

it("keeps a failed release view inside a dismissible dialog", async () => {
	state.fail = true;
	vi.spyOn(console, "error").mockImplementation(() => {});
	render(
		<ReleaseNotesProvider>
			<Trigger />
		</ReleaseNotesProvider>,
	);
	fireEvent.click(screen.getByRole("button"));
	expect(await screen.findByRole("alert")).toBeTruthy();
	expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	expect(
		screen.getByRole("button", { name: "Read announcement" }),
	).toBeTruthy();
});
