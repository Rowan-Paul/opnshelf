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
	ScrollView: host("ScrollView"),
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
					onSave={async () => false}
				/>
			);
			if (view) view.update(ui);
			else view = create(ui);
		});
	const input = () =>
		view.root.find((node) => (node.type as unknown) === "Input").props;
	const has = (text: string) =>
		view.root.findAll((node) => node.children.includes(text)).length > 0;
	const saveLabel = () =>
		view.root.find((node) => (node.type as unknown) === "Button").props.label;
	const useSaved = () =>
		act(() =>
			view.root
				.findAll((node) => (node.type as unknown) === "Pressable")
				.at(-1)
				?.props.onPress(),
		);
	return { show, input, has, saveLabel, useSaved };
}

it("keeps what the User is typing when a newer note arrives", () => {
	const { show, input, has, saveLabel } = open();
	show("Old");
	act(() => input().onChangeText("My draft"));
	show("Newer");
	expect(input().value).toBe("My draft");
	// Saving now would replace a note they have not seen, so it is shown first.
	expect(has("Newer")).toBe(true);
	expect(saveLabel()).toBe("Replace saved note");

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

it("shows a note that turns up after a cached read said there was none", () => {
	const { show, input, has, saveLabel, useSaved } = open();
	show("");
	act(() => input().onChangeText("My draft"));
	expect(saveLabel()).toBe("Save");
	show("Written on Web");
	expect(input().value).toBe("My draft");
	expect(has("Written on Web")).toBe(true);
	useSaved();
	expect(input().value).toBe("Written on Web");
	expect(saveLabel()).toBe("Save");
});

it("leaves a cleared draft empty when a newer note has arrived", () => {
	const { show, input, has } = open();
	show("");
	act(() => input().onChangeText("My draft"));
	show("Written on Web");
	act(() => input().onChangeText(""));
	expect(input().value).toBe("");
	expect(has("Written on Web")).toBe(true);
});

it("says the saved note was deleted while the User was editing it", () => {
	const { show, input, has } = open();
	show("Old");
	act(() => input().onChangeText("My draft"));
	show("");
	expect(input().value).toBe("My draft");
	expect(has("Your saved note was deleted. Saving adds it again.")).toBe(true);
});

it.each([
	"isSaving",
	"isDeleting",
])("allows no second write while %s", (busy) => {
	let view!: ReactTestRenderer;
	act(() => {
		view = create(
			<NoteEditorSheet
				visible
				isEditing
				initialContent="Mine"
				onDismiss={() => {}}
				onSave={async () => false}
				onDelete={() => {}}
				{...{ [busy]: true }}
			/>,
		);
	});
	const buttons = view.root.findAll(
		(node) => (node.type as unknown) === "Button",
	);
	expect(buttons).toHaveLength(2);
	for (const { props } of buttons)
		expect(props.disabled || props.loading).toBe(true);
});

// The sheet closes itself once its save works, so text typed after the press
// would go with it.
it("locks the text while its own save runs, and takes one press", async () => {
	let finish!: (saved: boolean) => void;
	const onSave = vi.fn(
		() => new Promise<boolean>((resolve) => (finish = resolve)),
	);
	const onDismiss = vi.fn();
	const sheet = (isSaving: boolean, visible = true) => (
		<NoteEditorSheet
			visible={visible}
			initialContent="Mine"
			onDismiss={onDismiss}
			onSave={onSave}
			isSaving={isSaving}
		/>
	);
	let view!: ReactTestRenderer;
	act(() => {
		view = create(sheet(false));
	});
	const find = (type: string) =>
		view.root.find((node) => (node.type as unknown) === type).props;
	const press = () => act(() => find("Button").onPress());

	act(() => {
		find("Button").onPress();
		find("Button").onPress();
	});
	expect(onSave).toHaveBeenCalledOnce();
	// At once, before the caller reports that it is saving.
	expect(find("Input").editable).toBe(false);
	act(() => view.update(sheet(true)));
	expect(find("Input").editable).toBe(false);

	await act(async () => finish(false));
	act(() => view.update(sheet(false)));
	expect(onDismiss).not.toHaveBeenCalled();
	expect(find("Input").editable).toBe(true);

	// A save from an earlier opening leaves the reopened sheet free to type in.
	press();
	act(() => view.update(sheet(true, false)));
	act(() => view.update(sheet(true)));
	expect(find("Input").editable).toBe(true);
	await act(async () => finish(true));
	expect(onDismiss).not.toHaveBeenCalled();
});

// A closed sheet stays on screen until the keyboard has hidden.
it("takes no text or save while it is closing, and works when reopened", async () => {
	const onSave = vi.fn(async () => true);
	const sheet = (visible: boolean) => (
		<NoteEditorSheet
			visible={visible}
			initialContent="Mine"
			onDismiss={() => {}}
			onSave={onSave}
		/>
	);
	let view!: ReactTestRenderer;
	act(() => {
		view = create(sheet(true));
	});
	const find = (type: string) =>
		view.root.find((node) => (node.type as unknown) === type).props;
	await act(async () => find("Button").onPress());
	act(() => view.update(sheet(false)));
	expect(find("Input").editable).toBe(false);
	expect(find("Button").disabled).toBe(true);
	await act(async () => find("Button").onPress());
	expect(onSave).toHaveBeenCalledOnce();

	act(() => view.update(sheet(true)));
	expect(find("Input").editable).toBe(true);
	expect(find("Button").disabled).toBe(false);
});
