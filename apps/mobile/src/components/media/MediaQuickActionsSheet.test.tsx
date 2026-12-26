import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { MediaQuickActionsSheet } from "./MediaQuickActionsSheet";

vi.mock("react-native", () => ({ Pressable: "pressable", View: "view" }));
vi.mock("lucide-react-native", () => {
	const icon = () => null;
	return Object.fromEntries(
		[
			"Check",
			"ListPlus",
			"Pencil",
			"Play",
			"Plus",
			"Star",
			"StickyNote",
			"X",
		].map((name) => [name, icon]),
	);
});
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/components/ui/bottom-sheet-modal", () => ({
	BottomSheetModal: (props: PropsWithChildren) => createElement("sheet", props),
}));
vi.mock("@/lib/use-watching-check-in", () => ({
	confirmWatchingCheckIn: vi.fn(),
	useWatchingCheckIn: () => ({ active: null, pending: false }),
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

// iOS dismisses a sheet that is presented on top of a closing one, and the
// screen then believes a sheet is open that nobody can see or close.
it.each([
	["Rate", "onRate"],
	["Add to list", "onAddToList"],
	["Add note", "onEditNote"],
] as const)("opens the sheet behind %s once the menu is gone", async (label, handler) => {
	const onDismiss = vi.fn();
	const open = vi.fn();
	let view!: ReactTestRenderer;
	await act(async () => {
		view = create(
			<MediaQuickActionsSheet
				visible
				onDismiss={onDismiss}
				title="Dune"
				watched={false}
				onToggleWatched={vi.fn()}
				onRate={vi.fn()}
				onAddToList={vi.fn()}
				onEditNote={vi.fn()}
				hasNote={false}
				{...{ [handler]: open }}
			/>,
		);
	});
	const row = view.root.find(
		(node) =>
			(node.type as unknown) === "pressable" &&
			node.findAll(
				(child) =>
					(child.type as unknown) === "text" && child.props.children === label,
			).length > 0,
	);
	await act(async () => row.props.onPress());
	expect(onDismiss).toHaveBeenCalledOnce();
	expect(open).not.toHaveBeenCalled();
	await act(async () =>
		view.root.findByType("sheet" as never).props.onClosed(),
	);
	expect(open).toHaveBeenCalledOnce();
	act(() => view.unmount());
});
