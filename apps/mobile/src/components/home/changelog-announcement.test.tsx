import type { Changelog } from "@opnshelf/api";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangelogAnnouncement } from "./changelog-announcement";

const state = vi.hoisted(() => ({
	did: "",
	focused: true,
	data: [] as Changelog[],
	push: vi.fn(),
}));

vi.mock("expo-router", () => ({
	router: { push: state.push },
	useIsFocused: () => state.focused,
}));
vi.mock("@tanstack/react-query", async (original) => ({
	...(await original<object>()),
	useQuery: () => ({ data: { welcomeTourMobileVersion: 1 } }),
}));
vi.mock("@/lib/welcome-tour", () => ({ TOUR_VERSION: 1 }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: state.did, needsOnboarding: false } }),
}));
vi.mock("@/lib/use-changelogs", () => ({
	useChangelogs: () => ({ data: state.data, unread: true, readLoaded: true }),
}));

function note(slug: string, publishedAt: string): Changelog {
	return {
		slug,
		title: `Release ${slug}`,
		summary: "Synthetic release summary",
		markdown: "Synthetic release body",
		publishedAt,
		platforms: {
			web: { status: "available" },
			ios: { status: "available" },
			android: { status: "available" },
		},
	};
}

// This is the announcement shipped with this bundle, not the newest server note.
const installed = note(
	"faster-discover-and-smoother-list-syncing",
	"2026-12-14T18:30:45.714Z",
);
let renderer: ReactTestRenderer;
let account = 0;
beforeEach(() => {
	// The decision is kept per account for the whole app launch.
	state.did = `did:plc:synthetic-${account++}`;
	state.focused = true;
	state.push.mockClear();
});
afterEach(async () => {
	await act(async () => renderer?.unmount());
});

describe("installed Mobile release announcement", () => {
	it.each([
		{ label: "installed release", entries: [installed], visible: true },
		{
			label: "newer server release even when the installed note is in the feed",
			entries: [
				note("future-mobile-update", "2026-12-15T20:00:00.000Z"),
				installed,
			],
			visible: false,
		},
		{
			label: "older server release",
			entries: [note("older-mobile-update", "2026-10-25T20:00:00.000Z")],
			visible: false,
		},
	])("only announces the installed bundle: $label", async ({
		entries,
		visible,
	}) => {
		state.data = entries;
		await act(async () => {
			renderer = create(<ChangelogAnnouncement />);
		});
		expect(state.push.mock.calls).toEqual(
			visible
				? [
						[
							{
								pathname: "/changelogs/[slug]",
								params: { slug: installed.slug },
							},
						],
					]
				: [],
		);
	});

	it("waits until Home is on screen", async () => {
		state.data = [installed];
		state.focused = false;
		await act(async () => {
			renderer = create(<ChangelogAnnouncement />);
		});
		expect(state.push).not.toHaveBeenCalled();
		state.focused = true;
		await act(async () => renderer.update(<ChangelogAnnouncement />));
		expect(state.push).toHaveBeenCalledOnce();
	});
});
