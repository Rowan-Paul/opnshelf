import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
	KeyboardShortcutsProvider,
	useOpenKeyboardShortcuts,
} from "./KeyboardShortcuts";

function OpenButton() {
	return (
		<button type="button" onClick={useOpenKeyboardShortcuts()}>
			Open overview
		</button>
	);
}
const renderProvider = (enabled = true) =>
	render(
		<KeyboardShortcutsProvider enabled={enabled}>
			<input aria-label="Field" />
			<OpenButton />
		</KeyboardShortcutsProvider>,
	);
const pressHelp = (target: HTMLElement = document.body) => {
	fireEvent.keyDown(target, { key: "?", shiftKey: true });
	fireEvent.keyUp(target, { key: "?", shiftKey: true });
};
const isOpen = () => screen.queryByRole("dialog") !== null;

afterEach(() => {
	// The library keeps the setting on its page-wide manager.
	if (localStorage.getItem("single-key-shortcuts") === "off") {
		if (!isOpen()) fireEvent.click(screen.getByText("Open overview"));
		fireEvent.click(screen.getByRole("checkbox"));
	}
	cleanup();
	localStorage.clear();
});

it("opens with ?, but not while typing", () => {
	renderProvider();
	const field = screen.getByLabelText("Field");
	field.focus();
	pressHelp(field);
	expect(isOpen()).toBe(false);
	field.blur();
	pressHelp();
	expect(isOpen()).toBe(true);
	expect(screen.getByText("Search")).toBeTruthy();
});

it("does nothing where it is disabled", () => {
	renderProvider(false);
	pressHelp();
	expect(isOpen()).toBe(false);
});

it("can turn ? off, remembers it, and still opens another way", () => {
	renderProvider();
	pressHelp();
	fireEvent.click(screen.getByRole("checkbox"));
	fireEvent.keyDown(document.activeElement ?? document.body, {
		key: "Escape",
	});
	expect(isOpen()).toBe(false);
	pressHelp();
	expect(isOpen()).toBe(false);

	cleanup();
	renderProvider();
	pressHelp();
	expect(isOpen()).toBe(false);
	fireEvent.click(screen.getByText("Open overview"));
	expect(isOpen()).toBe(true);
	expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
		false,
	);
});

it("returns focus to the opener, or to the page when the opener is gone", async () => {
	const { rerender } = render(
		<KeyboardShortcutsProvider enabled>
			<main tabIndex={-1} />
			<OpenButton />
		</KeyboardShortcutsProvider>,
	);
	const close = () =>
		fireEvent.keyDown(document.activeElement ?? document.body, {
			key: "Escape",
		});
	const opener = screen.getByText("Open overview");
	opener.focus();
	fireEvent.click(opener);
	close();
	await waitFor(() => expect(document.activeElement).toBe(opener));

	fireEvent.click(opener);
	rerender(
		<KeyboardShortcutsProvider enabled>
			<main tabIndex={-1} />
		</KeyboardShortcutsProvider>,
	);
	close();
	await waitFor(() => expect(document.activeElement?.localName).toBe("main"));
});
