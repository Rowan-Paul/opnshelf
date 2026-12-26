import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { ListInfoCard } from "./ListInfoCard";

vi.mock("@/components/settings/privacy-section", () => ({
	PrivacySection: () => null,
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	return {
		View: ({ children, ...props }: React.PropsWithChildren) =>
			React.createElement("View", props, children),
		Text: ({ children, ...props }: React.PropsWithChildren) =>
			React.createElement("Text", props, children),
	};
});

/** Flatten every string the card rendered so assertions read as page copy. */
function renderText(element: React.ReactElement): string {
	let renderer: ReactTestRenderer | undefined;
	act(() => {
		renderer = create(element);
	});
	if (!renderer) throw new Error("Card did not render");
	const collect = (node: unknown): string => {
		if (typeof node === "string") return node;
		if (Array.isArray(node)) return node.map(collect).join("");
		if (node && typeof node === "object" && "children" in node) {
			return collect((node as { children: unknown }).children);
		}
		return "";
	};
	return collect(renderer.toJSON());
}

const base = {
	description: "Items you want to watch",
	total: 4,
	updatedAt: new Date().toISOString(),
	watchedCount: 1,
};

describe("ListInfoCard", () => {
	it.each([
		["at://did:test/xyz.opnshelf.list/favorites", "Public"],
		["at:space/did:test/xyz.opnshelf.lists/favorites", "Private"],
	])("shows a visitor the visibility of %s", (uri, visibility) => {
		expect(
			renderText(<ListInfoCard {...base} uri={uri} showProgress={false} />),
		).toContain(visibility);
	});
});
