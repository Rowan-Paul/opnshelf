import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
	cleanup();
	vi.resetModules();
	vi.doUnmock("#/env");
});

async function load(siteUrl: string | undefined) {
	vi.doMock("#/env", () => ({
		env: { VITE_SITE_URL: siteUrl, VITE_PDS_HANDLE_DOMAIN: "opnshelf.social" },
	}));
	return import("./StagingNotice");
}

it.each([
	["https://staging.opnshelf.xyz", true],
	["https://opnshelf.xyz", false],
	[undefined, false],
])("treats %s as Staging: %s", async (siteUrl, expected) => {
	expect((await load(siteUrl)).isStaging).toBe(expected);
});

it("names the accounts that work and says writes are public", async () => {
	const { StagingNotice } = await load("https://staging.opnshelf.xyz");
	render(<StagingNotice />);
	const notice = screen.getByRole("region", { name: /This is Staging/ });
	expect(notice.textContent).toContain("Use an opnshelf.social account");
	expect(notice.textContent).toContain("real and public");
});
