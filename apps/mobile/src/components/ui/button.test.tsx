import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./button";

vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	return {
		ActivityIndicator: (props: Record<string, unknown>) =>
			createElement("activity-indicator", props),
		Pressable: (props: Record<string, unknown>) =>
			createElement("pressable", props, props.children as never),
		View: (props: Record<string, unknown>) =>
			createElement("view", props, props.children as never),
		useColorScheme: () => "light",
	};
});

vi.mock("@/components/ui/text", async () => {
	const { createElement } = await import("react");
	return {
		Text: (props: Record<string, unknown>) =>
			createElement("text", props, props.children as never),
	};
});

function hostType(node: { type: unknown }): string {
	return typeof node.type === "string" ? node.type : "";
}

function render(element: React.ReactElement) {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(element);
	});
	return renderer;
}

const button = (renderer: ReactTestRenderer) =>
	renderer.root.find((node) => hostType(node) === "pressable");

describe("Button", () => {
	it("presses", () => {
		const onPress = vi.fn();
		const renderer = render(<Button label="Save" onPress={onPress} />);
		act(() => button(renderer).props.onPress());
		expect(onPress).toHaveBeenCalledOnce();
	});

	it("blocks presses and dims while loading", () => {
		const renderer = render(<Button label="Save" loading />);
		expect(button(renderer).props.disabled).toBe(true);
		expect(button(renderer).props.style.opacity).toBe(0.6);
		expect(button(renderer).props.accessibilityState).toEqual({
			disabled: true,
			busy: true,
		});
	});
});
