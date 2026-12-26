import { bringsIntegrationWatches, type UserDto } from "@opnshelf/api";
import { describe, expect, it, vi } from "vitest";
import {
	buildDisplayNameUpdate,
	markOnboardingCompleted,
	resolveOnboardingCountry,
} from "./onboarding-steps";

describe("resolveOnboardingCountry", () => {
	it("treats the US column default as unset and guesses instead", () => {
		const guess = vi.fn(() => "NL");
		expect(resolveOnboardingCountry("US", guess)).toBe("NL");
		expect(guess).toHaveBeenCalledOnce();
	});

	it("keeps any other saved country without guessing", () => {
		const guess = vi.fn(() => "NL");
		expect(resolveOnboardingCountry("DE", guess)).toBe("DE");
		expect(guess).not.toHaveBeenCalled();
	});
});

describe("buildDisplayNameUpdate", () => {
	it("clears the name with undefined rather than an empty string", () => {
		expect(buildDisplayNameUpdate("", "Rowan")).toEqual({
			displayName: undefined,
		});
	});
});

describe("markOnboardingCompleted", () => {
	const user: UserDto = {
		did: "did:plc:test",
		handle: "rowan.opnshelf.social",
		displayName: "Rowan",
		avatar: null,
		onboardingCompletedAt: null,
		needsOnboarding: true,
		emailVerifiedAt: "2026-09-01T00:00:00.000Z",
		needsEmailVerification: false,
		blueskyProfileUrl: null,
		tangledProfileUrl: null,
		showBlueskyOnProfile: false,
		showTangledOnProfile: false,
		showAtmochiOnProfile: false,
	};

	it("flips needsOnboarding and records the completion time without mutating", () => {
		const updated = markOnboardingCompleted(user, "2026-09-05T10:00:00.000Z");
		expect(updated).toEqual({
			...user,
			onboardingCompletedAt: "2026-09-05T10:00:00.000Z",
			needsOnboarding: false,
		});
		expect(user.needsOnboarding).toBe(true);
	});
});

describe("bringsIntegrationWatches", () => {
	const sync = {
		status: "active",
		direction: "both",
		watches: true,
	} as const;

	it("is true only when an Integration brings Watches in", () => {
		expect(bringsIntegrationWatches(sync)).toBe(true);
		expect(bringsIntegrationWatches({ ...sync, status: "preparing" })).toBe(
			true,
		);
		expect(bringsIntegrationWatches({ ...sync, direction: "inbound" })).toBe(
			true,
		);
		expect(bringsIntegrationWatches({ ...sync, direction: "outbound" })).toBe(
			false,
		);
		expect(bringsIntegrationWatches({ ...sync, watches: false })).toBe(false);
		expect(bringsIntegrationWatches({ ...sync, status: "paused" })).toBe(false);
		expect(bringsIntegrationWatches(undefined)).toBe(false);
	});
});
