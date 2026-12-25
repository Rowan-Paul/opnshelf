// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
	scrollTourTarget,
	shouldRunTour,
	TOUR_STEPS,
	TOUR_VERSION,
} from "./WelcomeTour";

const base = {
	isAuthenticated: true,
	needsOnboarding: false,
	seenVersion: 0,
	pathname: "/",
};

describe("shouldRunTour", () => {
	it("runs for a user who has never taken it", () => {
		expect(shouldRunTour(base)).toBe(true);
	});

	it("does not run once the current version is stamped", () => {
		expect(shouldRunTour({ ...base, seenVersion: TOUR_VERSION })).toBe(false);
	});

	it("runs again when the version is bumped past what they took", () => {
		expect(shouldRunTour({ ...base, seenVersion: TOUR_VERSION - 1 })).toBe(
			true,
		);
	});

	it("waits for settings to load rather than assuming never-taken", () => {
		expect(shouldRunTour({ ...base, seenVersion: undefined })).toBe(false);
	});

	it("stays out of the way of guests and of onboarding", () => {
		expect(shouldRunTour({ ...base, isAuthenticated: false })).toBe(false);
		expect(shouldRunTour({ ...base, needsOnboarding: true })).toBe(false);
		expect(shouldRunTour({ ...base, pathname: "/onboarding" })).toBe(false);
		expect(shouldRunTour({ ...base, pathname: "/embed/review-editor" })).toBe(
			false,
		);
	});
});

describe("TOUR_STEPS", () => {
	it("is five steps, each with an anchor", () => {
		expect(TOUR_STEPS).toHaveLength(5);
		for (const step of TOUR_STEPS) expect(step.anchor).not.toBe("");
	});

	it("replaces Connections and Activity with Social without bumping the version", () => {
		expect(TOUR_VERSION).toBe(1);
		expect(TOUR_STEPS.filter((step) => step.anchor === "social")).toHaveLength(
			1,
		);
		expect(TOUR_STEPS.some((step) => step.anchor === "connections")).toBe(
			false,
		);
		expect(TOUR_STEPS.some((step) => step.anchor === "activity")).toBe(false);
	});
});

describe("tour section scrolling", () => {
	it.each([
		false,
		true,
	])("keeps section headings visible for oversized=%s", (oversized) => {
		const section = document.createElement("section");
		vi.spyOn(section, "getBoundingClientRect").mockReturnValue(
			new DOMRect(0, 0, 400, window.innerHeight + (oversized ? 200 : -200)),
		);
		section.scrollIntoView = vi.fn();
		scrollTourTarget(section);
		expect(section.scrollIntoView).toHaveBeenCalledWith({
			block: oversized ? "start" : "center",
			behavior: "smooth",
		});
	});
});
