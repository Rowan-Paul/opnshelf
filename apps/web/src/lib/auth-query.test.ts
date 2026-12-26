import { authControllerMe } from "@opnshelf/api";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
	currentUserQueryOptions,
	fetchCurrentUser,
	SESSION_CHECK_DEADLINE_MS,
} from "./auth-query";

vi.mock("@opnshelf/api", () => ({
	authControllerMe: vi.fn(),
	authControllerMeOptions: () => ({ queryKey: ["auth"] }),
	isUnauthorizedError: (e: { status?: number }) => e.status === 401,
}));
describe("current user query", () => {
	it("times out a guarded check after the auth provider disconnects", async () => {
		vi.useFakeTimers();
		const me = vi.mocked(authControllerMe);
		let signal: AbortSignal | undefined;
		me.mockImplementationOnce(
			(options) =>
				new Promise<never>((_, reject) => {
					signal = options?.signal ?? undefined;
					signal?.addEventListener("abort", () => reject(signal?.reason));
				}),
		);
		const client = new QueryClient();
		try {
			const options = currentUserQueryOptions();
			const provider = new QueryObserver(client, options);
			const unsubscribe = provider.subscribe(() => {});
			const outcome = fetchCurrentUser(client, options).catch(
				(error: unknown) => error,
			);
			unsubscribe();
			await vi.advanceTimersByTimeAsync(SESSION_CHECK_DEADLINE_MS - 1);
			expect(signal?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(signal?.aborted).toBe(true);
			expect(await outcome).toMatchObject({
				name: "TimeoutError",
				message: "Session check timed out",
			});
			expect(me).toHaveBeenCalledTimes(1);
			expect(client.getQueryData(options.queryKey)).toBeUndefined();
			expect(
				client
					.getQueryCache()
					.find({ queryKey: options.queryKey })
					?.getObserversCount(),
			).toBe(0);
		} finally {
			client.clear();
			me.mockReset();
			vi.useRealTimers();
		}
	});
	it("keeps a route's session check alive when the auth provider disconnects", async () => {
		const me = vi.mocked(authControllerMe);
		const user = { did: "benchmark" };
		let finish!: () => void;
		me.mockImplementationOnce(async () => {
			await new Promise<void>((resolve) => {
				finish = resolve;
			});
			return { data: user } as Awaited<
				ReturnType<typeof authControllerMe<true>>
			>;
		});
		const client = new QueryClient();
		const options = currentUserQueryOptions();
		const provider = new QueryObserver(client, options);
		const unsubscribe = provider.subscribe(() => {});
		const guarded = fetchCurrentUser(client, options);
		// React disconnects provider subscriptions while a route is suspended.
		unsubscribe();
		finish();
		await expect(guarded).resolves.toEqual(user);
		expect(
			client
				.getQueryCache()
				.find({ queryKey: options.queryKey })
				?.getObserversCount(),
		).toBe(0);
		client.clear();
		me.mockReset();
	});
	it.each([
		"cancel",
		"clear",
	])("still aborts a guarded check on explicit %s", async (action) => {
		const me = vi.mocked(authControllerMe);
		let signal: AbortSignal | undefined;
		me.mockImplementationOnce(
			(options) =>
				new Promise<never>((_, reject) => {
					signal = options?.signal ?? undefined;
					signal?.addEventListener("abort", () => reject(signal?.reason));
				}),
		);
		const client = new QueryClient();
		const options = currentUserQueryOptions();
		const guarded = fetchCurrentUser(client, options);
		const rejected = expect(guarded).rejects.toThrow("CancelledError");
		if (action === "clear") client.clear();
		else await client.cancelQueries({ queryKey: options.queryKey });
		await rejected;
		expect(signal?.aborted).toBe(true);
		expect(client.getQueryData(options.queryKey)).toBeUndefined();
		client.clear();
		me.mockReset();
	});
	it("reuses auth for navigation and refreshes after invalidation", async () => {
		const me = vi.mocked(authControllerMe);
		me.mockResolvedValue({ data: { did: "benchmark" } } as Awaited<
			ReturnType<typeof authControllerMe>
		>);
		const client = new QueryClient();
		for (let i = 0; i < 20; i++)
			await client.fetchQuery(currentUserQueryOptions());
		expect(me).toHaveBeenCalledTimes(1);
		await client.invalidateQueries({
			queryKey: currentUserQueryOptions().queryKey,
		});
		await client.fetchQuery(currentUserQueryOptions());
		expect(me).toHaveBeenCalledTimes(2);
		client.clear();
		me.mockReset();
	});
	it("caches signed-out state without swallowing server errors", async () => {
		const me = vi.mocked(authControllerMe);
		me.mockRejectedValue({ status: 401 });
		const client = new QueryClient();
		expect(await client.fetchQuery(currentUserQueryOptions())).toBeNull();
		expect(await client.fetchQuery(currentUserQueryOptions())).toBeNull();
		expect(me).toHaveBeenCalledTimes(1);
		me.mockRejectedValue(new Error("unavailable"));
		await client.invalidateQueries();
		await expect(client.fetchQuery(currentUserQueryOptions())).rejects.toThrow(
			"unavailable",
		);
		client.clear();
		me.mockReset();
	});
});

describe("a User change in another tab", () => {
	const answer = (did: string) =>
		vi
			.mocked(authControllerMe)
			.mockResolvedValueOnce({ data: { did } } as Awaited<
				ReturnType<typeof authControllerMe>
			>);
	/** A tab signed in as `one`, with one query on screen and one not. */
	async function openTab() {
		const reload = vi.fn();
		vi.stubGlobal("window", { location: { reload } });
		const client = new QueryClient();
		const options = currentUserQueryOptions();
		let reader = "one";
		const readLists = vi.fn(async () => `${reader}'s Lists`);
		const unsubscribe = new QueryObserver(client, {
			queryKey: ["lists"],
			queryFn: readLists,
		}).subscribe(() => {});
		client.setQueryData(["notes"], "one's notes");
		answer("one");
		await client.fetchQuery(options);
		await vi.waitFor(() =>
			expect(client.getQueryData(["lists"])).toBe("one's Lists"),
		);
		const shown: string[] = [];
		client.getQueryCache().subscribe(() => {
			const user = client.getQueryData<{ did: string } | null>(
				options.queryKey,
			);
			shown.push(`${user?.did}: ${client.getQueryData(["lists"])}`);
		});
		return {
			client,
			shown,
			readLists,
			reload,
			check: () => client.fetchQuery({ ...options, staleTime: 0 }),
			signInElsewhere: (did: string) => {
				reader = did;
				answer(did);
			},
			close: () => {
				unsubscribe();
				client.clear();
				vi.mocked(authControllerMe).mockReset();
				vi.unstubAllGlobals();
			},
		};
	}

	it("never shows the next User the previous one's data", async () => {
		const tab = await openTab();
		tab.signInElsewhere("two");
		await tab.check();
		await vi.waitFor(() =>
			expect(tab.client.getQueryData(["lists"])).toBe("two's Lists"),
		);
		expect(tab.client.getQueryData(["notes"])).toBeUndefined();
		expect(tab.shown).not.toContain("two: one's Lists");
		expect(tab.reload).toHaveBeenCalledOnce();
		tab.close();
	});

	it("drops the User's data once they are signed out", async () => {
		const tab = await openTab();
		tab.readLists.mockResolvedValue("nobody's Lists");
		vi.mocked(authControllerMe).mockRejectedValueOnce({ status: 401 });
		expect(await tab.check()).toBeNull();
		expect(tab.client.getQueryData(["notes"])).toBeUndefined();
		await vi.waitFor(() =>
			expect(tab.client.getQueryData(["lists"])).toBe("nobody's Lists"),
		);
		expect(tab.shown).not.toContain("null: one's Lists");
		expect(tab.reload).not.toHaveBeenCalled();
		tab.close();
	});

	it("starts over for the next User after a signed-out check in between", async () => {
		const tab = await openTab();
		vi.mocked(authControllerMe).mockRejectedValueOnce({ status: 401 });
		await tab.check();
		tab.signInElsewhere("two");
		await tab.check();
		expect(tab.reload).toHaveBeenCalledOnce();
		tab.close();
	});

	it("does not start over when the same User signs in again", async () => {
		const tab = await openTab();
		vi.mocked(authControllerMe).mockRejectedValueOnce({ status: 401 });
		await tab.check();
		tab.signInElsewhere("one");
		await tab.check();
		expect(tab.reload).not.toHaveBeenCalled();
		tab.close();
	});

	// Reloading on what the server rendered could go on forever.
	it("does not start over on the first check of a page", async () => {
		const reload = vi.fn();
		vi.stubGlobal("window", { location: { reload } });
		const client = new QueryClient();
		const options = currentUserQueryOptions();
		client.setQueryData<unknown>(options.queryKey, { did: "one" });
		client.setQueryData(["notes"], "one's notes");
		answer("two");
		await client.fetchQuery({ ...options, staleTime: 0 });
		expect(client.getQueryData(["notes"])).toBeUndefined();
		expect(reload).not.toHaveBeenCalled();
		client.clear();
		vi.mocked(authControllerMe).mockReset();
		vi.unstubAllGlobals();
	});

	it("drops data the server rendered when the first check says signed out", async () => {
		const client = new QueryClient();
		const options = currentUserQueryOptions();
		client.setQueryData<unknown>(options.queryKey, { did: "one" });
		client.setQueryData(["notes"], "one's notes");
		vi.mocked(authControllerMe).mockRejectedValueOnce({ status: 401 });
		await client.fetchQuery({ ...options, staleTime: 0 });
		expect(client.getQueryData(["notes"])).toBeUndefined();
		client.clear();
		vi.mocked(authControllerMe).mockReset();
	});

	it("keeps everything when the check fails", async () => {
		const tab = await openTab();
		vi.mocked(authControllerMe).mockRejectedValueOnce(new Error("offline"));
		await expect(tab.check()).rejects.toThrow("offline");
		expect(tab.client.getQueryData(["notes"])).toBe("one's notes");
		expect(tab.readLists).toHaveBeenCalledOnce();
		tab.close();
	});

	it("drops a write the previous User started", async () => {
		const tab = await openTab();
		const write = tab.client
			.getMutationCache()
			.build(tab.client, { mutationFn: () => new Promise(() => {}) });
		void write.execute(undefined);
		tab.signInElsewhere("two");
		await tab.check();
		expect(tab.client.getMutationCache().getAll()).toHaveLength(0);
		tab.close();
	});

	it("keeps everything when the same User is still signed in", async () => {
		const tab = await openTab();
		answer("one");
		await tab.check();
		expect(tab.client.getQueryData(["notes"])).toBe("one's notes");
		expect(tab.client.getQueryData(["lists"])).toBe("one's Lists");
		expect(tab.readLists).toHaveBeenCalledOnce();
		tab.close();
	});
});
