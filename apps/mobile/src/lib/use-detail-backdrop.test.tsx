import { expect, it, vi } from "vitest";
import { renderHook } from "@/test/render-hook";
import { useDetailBackdrop } from "./use-detail-backdrop";

const window = vi.hoisted(() => ({ width: 0, height: 0, fontScale: 1 }));
vi.mock("react-native", () => ({ useWindowDimensions: () => window }));

it.each([
	["phone", 402, 874, 1, "w780"],
	["phone on its side", 874, 402, 1, "w780"],
	["tablet", 820, 1180, 1, "w1280"],
	["tablet with larger text", 820, 1180, 1.2, "w1280"],
])("%s", (_, width, height, fontScale, size) => {
	Object.assign(window, { width, height, fontScale });
	const { result, unmount } = renderHook(useDetailBackdrop, "/a.jpg");
	expect(result.current).toBe(`https://image.tmdb.org/t/p/${size}/a.jpg`);
	unmount();
});
