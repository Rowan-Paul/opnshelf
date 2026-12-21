import { cleanup, render, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import MarkdownEditor, { type MarkdownEditorHandle } from "./MarkdownEditor";

afterEach(cleanup);

it("hands over text that onChange has not reported yet", async () => {
	const ref = createRef<MarkdownEditorHandle>();
	const onChange = vi.fn();
	const { container } = render(
		<MarkdownEditor ref={ref} value="First words" onChange={onChange} />,
	);
	await waitFor(() =>
		expect(ref.current?.getMarkdown()?.trim()).toBe("First words"),
	);
	// Typing reaches ProseMirror as a DOM change inside its contenteditable.
	const paragraph = container.querySelector(".ProseMirror p");
	if (!paragraph?.firstChild) throw new Error("Editor has no paragraph");
	paragraph.firstChild.nodeValue = "First words and the last";
	await waitFor(
		() =>
			expect(ref.current?.getMarkdown()?.trim()).toBe(
				"First words and the last",
			),
		{ interval: 5 },
	);
	expect(onChange).not.toHaveBeenCalled();
});
