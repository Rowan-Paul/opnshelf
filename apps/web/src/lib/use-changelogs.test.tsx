import { useChangelogAnnouncement } from "@opnshelf/api/changelogs-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChangelogs } from "./use-changelogs";

const mocks = vi.hoisted(() => ({
	user: { did: "reader" } as { did: string } | null,
	fetch: vi.fn(),
	read: vi.fn(),
	mark: vi.fn(),
}));
vi.mock("./auth-context", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("./changelogs-query", () => ({
	changelogsOptions: () => ({
		queryKey: ["changelogs"],
		queryFn: mocks.fetch,
		retry: false,
	}),
}));
vi.mock("../../../../packages/api/src/generated/sdk.gen", () => ({
	releaseNotesControllerGetReadState: mocks.read,
}));
vi.mock(
	"../../../../packages/api/src/generated/@tanstack/react-query.gen",
	() => ({
		releaseNotesControllerMarkReadMutation: () => ({ mutationFn: mocks.mark }),
	}),
);
const latest = "2026-10-01T12:00:00.000Z";
let client: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
beforeEach(() => {
	client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	mocks.user = { did: "reader" };
	mocks.fetch
		.mockReset()
		.mockResolvedValue([{ slug: "new", publishedAt: latest }]);
	mocks.read
		.mockReset()
		.mockResolvedValue({ data: { readThrough: "2026-09-01T00:00:00.000Z" } });
	mocks.mark.mockReset().mockResolvedValue({ readThrough: latest });
});
afterEach(() => {
	cleanup();
	client.clear();
});
describe("Changelogs read behavior", () => {
	it("leaves an older Changelog's reader unread", async () => {
		const { result } = renderHook(() => useChangelogs({ slug: "older" }), {
			wrapper,
		});
		await waitFor(() => expect(result.current.unread).toBe(true));
		expect(mocks.mark).not.toHaveBeenCalled();
	});
	it("marks the newest Changelog read when it is shown on its own", async () => {
		const { result } = renderHook(() => useChangelogs({ slug: "new" }), {
			wrapper,
		});
		await waitFor(() => expect(mocks.mark).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(result.current.unread).toBe(false));
	});
	it("marks only the newest displayed entry, and clears all observers", async () => {
		const { result } = renderHook(
			() => ({
				history: useChangelogs({ history: true }),
				badge: useChangelogs(),
			}),
			{ wrapper },
		);
		await waitFor(() => expect(mocks.mark).toHaveBeenCalledTimes(1));
		expect(mocks.mark.mock.calls[0][0]).toEqual({
			body: { readThrough: latest },
		});
		await waitFor(() => expect(result.current.badge.unread).toBe(false));
	});
	it("does not mark an unsuccessful history load", async () => {
		mocks.fetch.mockRejectedValue(new Error("offline"));
		const { result } = renderHook(() => useChangelogs({ history: true }), {
			wrapper,
		});
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(mocks.mark).not.toHaveBeenCalled();
	});
	it("keeps signed-out readers and caught-up accounts free of unread state", async () => {
		mocks.user = null;
		const { result } = renderHook(() => useChangelogs({ history: true }), {
			wrapper,
		});
		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(result.current.unread).toBe(false);
		expect(mocks.read).not.toHaveBeenCalled();
		expect(mocks.mark).not.toHaveBeenCalled();
	});
	it("retains the unread dot after a failed write and offers an explicit retry", async () => {
		mocks.mark.mockRejectedValueOnce(new Error("offline"));
		const { result } = renderHook(() => useChangelogs({ history: true }), {
			wrapper,
		});
		await waitFor(() => expect(result.current.markError).toBe(true));
		expect(result.current.unread).toBe(true);
		expect(mocks.mark).toHaveBeenCalledTimes(1);
		act(() => result.current.retryMark());
		await waitFor(() => expect(result.current.unread).toBe(false));
	});
	it("does not write an old account's delayed acknowledgement into the new account", async () => {
		let resolve!: (value: { readThrough: string }) => void;
		mocks.mark.mockImplementationOnce(
			() =>
				new Promise((done) => {
					resolve = done;
				}),
		);
		const { rerender } = renderHook(
			({ history }) => useChangelogs({ history }),
			{ wrapper, initialProps: { history: true } },
		);
		await waitFor(() => expect(mocks.mark).toHaveBeenCalledTimes(1));
		mocks.user = { did: "another-reader" };
		rerender({ history: false });
		await waitFor(() =>
			expect(
				client.getQueryData(["changelogs-read", "another-reader"]),
			).toBeDefined(),
		);
		act(() => resolve({ readThrough: latest }));
		await waitFor(() =>
			expect(client.getQueryData(["changelogs-read", "reader"])).toEqual({
				readThrough: latest,
			}),
		);
		expect(client.getQueryData(["changelogs-read", "another-reader"])).toEqual({
			readThrough: "2026-09-01T00:00:00.000Z",
		});
	});
	it("retries the acknowledgement that failed, not a newer Changelog", async () => {
		mocks.mark.mockRejectedValueOnce(new Error("offline"));
		const { result } = renderHook(() => useChangelogs({ slug: "new" }), {
			wrapper,
		});
		await waitFor(() => expect(result.current.markError).toBe(true));
		mocks.fetch.mockResolvedValue([
			{ slug: "newer", publishedAt: "2026-10-02T12:00:00.000Z" },
			{ slug: "new", publishedAt: latest },
		]);
		await act(async () => void (await result.current.refetch()));
		act(() => result.current.retryMark());
		await waitFor(() => expect(mocks.mark).toHaveBeenCalledTimes(2));
		expect(mocks.mark.mock.calls[1][0]).toEqual({
			body: { readThrough: latest },
		});
	});
});

describe("Changelog announcement", () => {
	const announce = (open: (slug: string) => void) =>
		renderHook(
			() =>
				useChangelogAnnouncement({
					userDid: mocks.user?.did,
					changelogs: useChangelogs(),
					tourSeen: true,
					open,
				}),
			{ wrapper },
		);
	// Vitest keeps this module for the whole file, like one app load. Its first
	// feed held "new", so that is the release this load can announce.
	it("waits out a failed read-state request", async () => {
		mocks.user = { did: "flaky-reader" };
		mocks.read.mockRejectedValueOnce(new Error("offline"));
		const open = vi.fn();
		announce(open);
		const key = ["changelogs-read", "flaky-reader"];
		await waitFor(() =>
			expect(client.getQueryState(key)?.status).toBe("error"),
		);
		expect(open).not.toHaveBeenCalled();
		await act(() => client.refetchQueries({ queryKey: key }));
		await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith("new"));
	});
	it("skips a Changelog that arrived after the app loaded", async () => {
		mocks.user = { did: "late-reader" };
		mocks.fetch.mockResolvedValue([
			{ slug: "newer", publishedAt: "2026-10-02T12:00:00.000Z" },
		]);
		const open = vi.fn();
		announce(open);
		const key = ["changelogs-read", "late-reader"];
		await waitFor(() =>
			expect(client.getQueryState(key)?.status).toBe("success"),
		);
		await waitFor(() =>
			expect(client.getQueryState(["changelogs"])?.status).toBe("success"),
		);
		expect(open).not.toHaveBeenCalled();
	});
});
