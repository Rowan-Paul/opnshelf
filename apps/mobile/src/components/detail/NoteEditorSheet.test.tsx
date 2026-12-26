import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { NoteEditorSheet } from "./NoteEditorSheet";

function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}
vi.mock("react-native", () => ({
	Pressable: host("Pressable"),
	View: host("View"),
}));
vi.mock("react-native-keyboard-controller", () => ({
	KeyboardAvoidingView: host("View"),
}));
vi.mock("lucide-react-native", () => ({ Trash2: () => null, X: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: host("Button") }));
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({
	KeyboardSheetModal: host("Sheet"),
}));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/components/ui/text-field", () => ({ TextField: host("Input") }));
vi.mock("@/lib/detail-layout-lock", () => ({ useDetailLayoutLock: () => {} }));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

function open() {
	let view!: ReactTestRenderer;
	const show = (initialContent: string, visible = true) =>
		act(() => {
			const ui = (
				<NoteEditorSheet
					visible={visible}
					initialContent={initialContent}
					onDismiss={() => {}}
					onSave={() => {}}
				/>
			);
			if (view) view.update(ui);
			else view = create(ui);
		});
	const input = () =>
		view.root.find((node) => (node.type as unknown) === "Input").props;
	return { show, input };
}

it("keeps what the User is typing when a newer note arrives", () => {
	const { show, input } = open();
	show("Old");
	act(() => input().onChangeText("My draft"));
	show("Newer");
	expect(input().value).toBe("My draft");

	show("Newer", false);
	show("Newer");
	expect(input().value).toBe("Newer");
});

it("follows a newer note while the User has typed nothing", () => {
	const { show, input } = open();
	show("Old");
	show("Newer");
	expect(input().value).toBe("Newer");
	show("Newest");
	expect(input().value).toBe("Newest");
});
