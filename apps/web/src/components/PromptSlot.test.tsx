import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PromptSlot } from "./PromptSlot";

afterEach(() => {
	cleanup();
	localStorage.clear();
});

it("updates the slot when another tab changes the cooldown", () => {
	const view = render(
		<PromptSlot>
			<p>Optional prompt</p>
		</PromptSlot>,
	);
	expect(screen.getByText("Optional prompt")).toBeTruthy();
	act(() => {
		localStorage.setItem(
			"opnshelf.prompt-cooldown-until",
			String(Date.now() + 60_000),
		);
		window.dispatchEvent(new StorageEvent("storage"));
	});
	expect(view.container.childElementCount).toBe(0);
	act(() => {
		localStorage.removeItem("opnshelf.prompt-cooldown-until");
		window.dispatchEvent(new StorageEvent("storage"));
	});
	expect(screen.getByText("Optional prompt")).toBeTruthy();
});
