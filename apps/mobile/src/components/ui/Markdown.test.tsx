import {
	act,
	create,
	type ReactTestInstance,
	type ReactTestRenderer,
} from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { Markdown } from "./Markdown";

const mocks = vi.hoisted(() => ({
	openExternalWebUrl: vi.fn(),
	openURL: vi.fn(),
}));

vi.mock("@/lib/safe-links", () => ({
	openExternalWebUrl: mocks.openExternalWebUrl,
}));

vi.mock("expo-image", async () => {
	const { createElement } = await import("react");
	return {
		Image: (props: Record<string, unknown>) =>
			createElement("image", props, props.children as never),
	};
});

vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	return {
		Linking: { openURL: mocks.openURL },
		View: (props: Record<string, unknown>) =>
			createElement("view", props, props.children as never),
	};
});

vi.mock("@/components/ui/text", async () => {
	const { createElement } = await import("react");
	return {
		Text: (props: Record<string, unknown>) =>
			createElement("text", props, props.children as never),
	};
});

function renderMarkdown(value: string): ReactTestRenderer {
	let tree: ReactTestRenderer | null = null;
	act(() => {
		tree = create(<Markdown value={value} />);
	});
	if (tree == null) {
		throw new Error("Renderer was not created");
	}
	return tree;
}

function flattenInstanceText(node: ReactTestInstance): string {
	return node.children
		.map((child) =>
			typeof child === "string" ? child : flattenInstanceText(child),
		)
		.join("");
}

describe("Markdown", () => {
	it("treats angle-bracket autolinks as tappable links", () => {
		const renderer = renderMarkdown("<https://a.b>");
		const link = renderer.root
			.findAllByType("text")
			.find(
				(node) =>
					typeof node.props.onPress === "function" &&
					flattenInstanceText(node).includes("https://a.b"),
			);

		expect(link).toBeDefined();
		act(() => {
			link?.props.onPress();
		});
		expect(mocks.openExternalWebUrl).toHaveBeenCalledWith(
			"https://a.b",
			mocks.openURL,
		);
	});
});
