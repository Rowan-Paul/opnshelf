import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChangelogAnnouncement } from "./ChangelogAnnouncement";

const state = vi.hoisted(() => ({
	user: { did: "reader", needsOnboarding: false } as {
		did: string;
		needsOnboarding: boolean;
	} | null,
	changelogs: {
		unread: true,
		readPending: false,
		data: [{ slug: "latest" }] as { slug: string }[] | undefined,
	},
	settings: { welcomeTourWebVersion: 1 } as
		| { welcomeTourWebVersion: number }
		| undefined,
	dialog: { isOpen: false, open: vi.fn() },
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ user: state.user }),
}));
vi.mock("#/lib/use-changelogs", () => ({
	useChangelogs: () => state.changelogs,
}));
vi.mock("#/components/tour/WelcomeTour", () => ({ TOUR_VERSION: 1 }));
vi.mock("./ChangelogsDialog", () => ({
	useChangelogsDialog: () => state.dialog,
}));
vi.mock("@tanstack/react-query", async (original) => ({
	...(await original<object>()),
	useQuery: () => ({ data: state.settings }),
}));

let account = 0;
beforeEach(() => {
	// The decision is kept per account for the whole page load.
	state.user = { did: `reader-${account++}`, needsOnboarding: false };
	state.changelogs = {
		unread: true,
		readPending: false,
		data: [{ slug: "latest" }],
	};
	state.settings = { welcomeTourWebVersion: 1 };
	state.dialog = { isOpen: false, open: vi.fn() };
});
afterEach(cleanup);

it("opens the newest unread Changelog once per page load", () => {
	const view = render(<ChangelogAnnouncement />);
	expect(state.dialog.open).toHaveBeenCalledExactlyOnceWith("latest");
	view.unmount();
	render(<ChangelogAnnouncement />);
	expect(state.dialog.open).toHaveBeenCalledOnce();
});

it("waits for the feed, read state and settings", () => {
	state.changelogs.data = undefined;
	const view = render(<ChangelogAnnouncement />);
	state.changelogs.data = [{ slug: "latest" }];
	state.changelogs.readPending = true;
	view.rerender(<ChangelogAnnouncement />);
	state.changelogs.readPending = false;
	state.settings = undefined;
	view.rerender(<ChangelogAnnouncement />);
	expect(state.dialog.open).not.toHaveBeenCalled();
	state.settings = { welcomeTourWebVersion: 1 };
	view.rerender(<ChangelogAnnouncement />);
	expect(state.dialog.open).toHaveBeenCalledOnce();
});

it("does not interrupt a visit with a Changelog published during it", () => {
	state.changelogs.unread = false;
	const view = render(<ChangelogAnnouncement />);
	state.changelogs.unread = true;
	state.changelogs.data = [{ slug: "newer" }, { slug: "latest" }];
	view.rerender(<ChangelogAnnouncement />);
	expect(state.dialog.open).not.toHaveBeenCalled();
});

it.each([
	[
		"signed out",
		() => {
			state.user = null;
		},
	],
	[
		"onboarding",
		() => {
			state.user = { did: "onboarding", needsOnboarding: true };
		},
	],
	[
		"due the Welcome Tour",
		() => {
			state.settings = { welcomeTourWebVersion: 0 };
		},
	],
	[
		"reading a shared Changelog",
		() => {
			state.dialog.isOpen = true;
		},
	],
])("stays closed for someone who is %s", (_label, arrange) => {
	arrange();
	render(<ChangelogAnnouncement />);
	expect(state.dialog.open).not.toHaveBeenCalled();
});
