import { createElement, type ReactNode, useState } from "react";
import { ScrollView } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { useDetailLayoutLock } from "@/lib/detail-layout-lock";
import { DetailColumns } from "./DetailColumns";

const layout = vi.hoisted(() => ({ wide: false }));
vi.mock("@/lib/use-wide-layout", () => ({
	useWideLayout: () => layout.wide,
	usePaneWidth: () => 463.5,
}));
vi.mock("react-native", () => {
	const host = (name: string) => (props: { children?: ReactNode }) =>
		createElement(name, props, props.children);
	return { View: host("view"), ScrollView: host("scroll-view") };
});
vi.mock("react-native-safe-area-context", () => ({
	SafeAreaView: (props: { children?: ReactNode }) =>
		createElement("safe-area", props, props.children),
}));
let renderer: ReactTestRenderer;
afterEach(() => {
	act(() => renderer.unmount());
	layout.wide = false;
});

function DraftEditor() {
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState("");
	useDetailLayoutLock(open);
	return createElement("draft-editor", {
		testID: "draft-editor",
		open,
		draft,
		onOpen: () => setOpen(true),
		onChange: setDraft,
		onClose: () => setOpen(false),
	});
}

it.each([
	false,
	true,
])("preserves an edited open sheet across a fold from wide=%s", (wide) => {
	layout.wide = wide;
	const page = () => (
		<DetailColumns primary={<DraftEditor />} secondary={null} />
	);
	act(() => {
		renderer = create(page());
	});
	const editor = () => renderer.root.findByProps({ testID: "draft-editor" });
	act(() => {
		editor().props.onOpen();
		editor().props.onChange("Unsaved review draft");
	});
	layout.wide = !wide;
	act(() => renderer.update(page()));
	expect(editor().props.open).toBe(true);
	expect(editor().props.draft).toBe("Unsaved review draft");
	expect(renderer.root.findAllByType(ScrollView)).toHaveLength(wide ? 2 : 1);
	act(() => editor().props.onClose());
	expect(renderer.root.findAllByType(ScrollView)).toHaveLength(wide ? 1 : 2);
});
