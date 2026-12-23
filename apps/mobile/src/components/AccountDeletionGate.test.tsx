import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountDeletionGate } from "./AccountDeletionGate";

const gate = vi.hoisted(() => ({ useGate: vi.fn(), refetch: vi.fn() }));

vi.mock("@/lib/use-account-deletion", () => ({
	useAccountDeletionGate: gate.useGate,
}));

vi.mock("@/theme/colors", () => ({
	useThemeColors: () => ({ accentText: "#92400e", destructive: "#dc2626" }),
}));

vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	return {
		Modal: (props: Record<string, unknown>) =>
			createElement("modal", props, props.children as never),
		View: (props: Record<string, unknown>) =>
			createElement("view", props, props.children as never),
		ActivityIndicator: (props: Record<string, unknown>) =>
			createElement("spinner", props),
	};
});

vi.mock("lucide-react-native", () => ({ AlertTriangle: () => null }));

vi.mock("@/components/ui/text", async () => {
	const { createElement } = await import("react");
	return {
		Text: (props: Record<string, unknown>) =>
			createElement("text", props, props.children as never),
	};
});

vi.mock("@/components/ui/button", async () => {
	const { createElement } = await import("react");
	return {
		Button: (props: Record<string, unknown>) => createElement("button", props),
	};
});

vi.mock("@/components/ui/toast-host", () => ({ ToastHost: () => null }));

let renderer: ReactTestRenderer | null = null;

function render(status: {
	job: { id: string; status: string } | null;
	checking: boolean;
	initialError: boolean;
}) {
	gate.useGate.mockReturnValue({ ...status, refetch: gate.refetch });
	act(() => {
		if (renderer) renderer.update(<AccountDeletionGate />);
		else renderer = create(<AccountDeletionGate />);
	});
	if (!renderer) throw new Error("Missing renderer");
	return renderer;
}

afterEach(() => {
	act(() => renderer?.unmount());
	renderer = null;
	vi.resetAllMocks();
});

describe("AccountDeletionGate", () => {
	it("blocks a normal startup with a neutral loader and no destructive dialog", () => {
		const view = render({ job: null, checking: true, initialError: false });
		const modal = view.root.find((node) => String(node.type) === "modal");
		expect(modal.props.visible).toBe(true);
		expect(modal.props.animationType).toBe("none");
		act(() => {
			modal.props.onRequestClose();
		});
		expect(
			view.root.find((node) => String(node.type) === "modal").props.visible,
		).toBe(true);
		expect(
			view.root.find((node) => String(node.type) === "spinner").props,
		).toMatchObject({ size: "large", accessibilityLabel: "Loading" });
		expect(JSON.stringify(view.toJSON())).not.toContain(
			"Checking account status",
		);
		render({ job: null, checking: false, initialError: false });
		expect(view.toJSON()).toBeNull();
	});

	it("shows a retry button that requests a new status after an initial error", () => {
		const view = render({ job: null, checking: true, initialError: true });
		expect(JSON.stringify(view.toJSON())).toContain(
			"Couldn’t check your account status",
		);
		const button = view.root.find((node) => String(node.type) === "button");
		act(() => button.props.onPress());
		expect(gate.refetch).toHaveBeenCalledOnce();
	});

	it("switches from a neutral loader to the blocking job dialog after status arrives", () => {
		const view = render({ job: null, checking: true, initialError: false });
		render({
			job: { id: "job-1", status: "running" },
			checking: false,
			initialError: false,
		});
		expect(JSON.stringify(view.toJSON())).toContain("Deleting your account");
		expect(
			view.root.find((node) => String(node.type) === "modal").props.visible,
		).toBe(true);
		render({
			job: { id: "job-1", status: "completed" },
			checking: false,
			initialError: false,
		});
		expect(JSON.stringify(view.toJSON())).toContain("Deleting your account");
	});
});
