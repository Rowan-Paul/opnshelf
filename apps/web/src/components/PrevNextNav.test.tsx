import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrevNextNav } from "./PrevNextNav";

const navigate = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	Link: ({
		to,
		children,
		...props
	}: { to: string; children: React.ReactNode } & Record<string, unknown>) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

describe("PrevNextNav", () => {
	afterEach(() => {
		cleanup();
		navigate.mockClear();
	});

	it("steps with the arrow keys, once per press", () => {
		render(
			<PrevNextNav
				previous={{ label: "Previous season", code: "S1", href: "/s/1" }}
				next={{ label: "Next season", code: "S3", href: "/s/3" }}
			/>,
		);
		fireEvent.keyDown(document.body, { key: "ArrowRight" });
		fireEvent.keyDown(document.body, { key: "ArrowRight", repeat: true });
		expect(navigate.mock.calls).toEqual([[{ to: "/s/3" }]]);
		fireEvent.keyUp(document.body, { key: "ArrowRight" });
		fireEvent.keyDown(document.body, { key: "ArrowLeft" });
		expect(navigate).toHaveBeenLastCalledWith({ to: "/s/1" });
	});

	it("leaves the arrow keys to the browser without a neighbour", () => {
		render(
			<PrevNextNav next={{ label: "Next season", code: "S3", href: "/s/3" }} />,
		);
		// fireEvent returns false when the default was prevented.
		expect(fireEvent.keyDown(document.body, { key: "ArrowLeft" })).toBe(true);
		expect(navigate).not.toHaveBeenCalled();
	});

	it.each([
		["a text field", <input key="i" data-testid="focus" />],
		[
			"a sideways scroller",
			<div key="s" className="overflow-x-auto">
				<button type="button" data-testid="focus" />
			</div>,
		],
		[
			"an open dialog",
			<div key="d" role="dialog">
				<button type="button" data-testid="focus" />
			</div>,
		],
	])("ignores the arrow keys in %s", (_name, element) => {
		render(
			<>
				<PrevNextNav
					next={{ label: "Next season", code: "S3", href: "/s/3" }}
				/>
				{element}
			</>,
		);
		screen.getByTestId("focus").focus();
		fireEvent.keyDown(screen.getByTestId("focus"), { key: "ArrowRight" });
		expect(navigate).not.toHaveBeenCalled();
	});
});
