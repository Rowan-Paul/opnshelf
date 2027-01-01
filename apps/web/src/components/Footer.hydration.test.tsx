import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { Temporal } from "temporal-polyfill";
import { afterEach, expect, it, vi } from "vitest";
import Footer from "./Footer";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("#/components/changelogs/ChangelogsDialog", () => ({
	useChangelogsLink: () => vi.fn(),
}));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

it("hydrates the footer across timezones at New Year", () => {
	const instant = Temporal.Instant.from("2027-01-01T01:27:08Z");
	const serverDay = instant.toZonedDateTimeISO("UTC").toPlainDate();
	const browserDay = instant
		.toZonedDateTimeISO("America/Los_Angeles")
		.toPlainDate();
	expect(serverDay.year).toBe(2027);
	expect(browserDay.year).toBe(2026);
	const clock = vi.spyOn(Temporal.Now, "plainDateISO");
	clock.mockReturnValue(serverDay);
	const container = document.createElement("div");
	container.innerHTML = renderToString(<Footer year={serverDay.year} />);
	clock.mockReturnValue(browserDay);
	const onRecoverableError = vi.fn();
	const view = render(<Footer year={serverDay.year} />, {
		container,
		hydrate: true,
		onRecoverableError,
	});
	expect(onRecoverableError).not.toHaveBeenCalled();
	expect(view.getByText("© 2027 Opnshelf. All rights reserved.")).toBeTruthy();
});

// Cached SSR HTML can also have the previous year's snapshot at midnight.
it("hydrates HTML rendered before the UTC year changed", () => {
	const clock = vi.spyOn(Temporal.Now, "plainDateISO");
	clock.mockReturnValue(Temporal.PlainDate.from("2026-12-31"));
	const container = document.createElement("div");
	container.innerHTML = renderToString(<Footer year={2026} />);
	clock.mockReturnValue(Temporal.PlainDate.from("2027-01-01"));
	const onRecoverableError = vi.fn();
	const view = render(<Footer year={2026} />, {
		container,
		hydrate: true,
		onRecoverableError,
	});
	expect(onRecoverableError).not.toHaveBeenCalled();
	expect(view.getByText("© 2026 Opnshelf. All rights reserved.")).toBeTruthy();
	view.rerender(<Footer year={2027} />);
	expect(view.getByText("© 2027 Opnshelf. All rights reserved.")).toBeTruthy();
});
