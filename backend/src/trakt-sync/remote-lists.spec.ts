import { describe, expect, it, vi } from "vitest";
import { snapshotLists, writeList } from "./remote-lists";
import { encodeList, listValue, memberKey } from "../integrations/list-value";
import type { SyncRecord } from "../integrations/reconcile";

const metadata = {
	name: "Weekend",
	description: "Films",
	privacy: "private",
	ids: { trakt: 22 },
	item_count: 1,
	updated_at: "2026-10-15T12:00:00Z",
};
const movie = {
	id: 7,
	rank: 1,
	type: "movie",
	notes: "A note",
	movie: { ids: { trakt: 9, tmdb: 12 } },
};
const response = (data: unknown, count?: number) => ({
	data,
	headers: new Headers(
		count === undefined
			? {}
			: {
					"x-pagination-item-count": String(count),
					"x-pagination-page-count": "1",
				},
	),
});
const record: SyncRecord = {
	key: "list:local",
	kind: "list",
	mediaType: "list",
	mediaId: null,
	season: 0,
	episode: 0,
	title: "Weekend",
	visibility: "private",
	value: encodeList({
		name: "Weekend",
		description: "Films",
		items: [
			{
				mediaType: "movie",
				mediaId: "12",
				season: 0,
				episode: 0,
				notes: "A note",
			},
		],
	}),
};

describe("Trakt Lists transport", () => {
	it("reads private Lists, ordered memberships and notes without publishing them", async () => {
		const request = vi.fn(async (path: string, _token?: string) =>
			path === "/users/me/lists" ? response([metadata]) : response([movie], 1),
		);
		const result = await snapshotLists({ request }, "fixture", { lists: true });
		expect(result).toEqual([
			{ ...record, key: "list:22", remoteId: 22, problem: undefined },
		]);
		expect(
			request.mock.calls.every(([path]) => !path.includes("privacy=")),
		).toBe(true);
	});
	it("holds an incomplete List without blocking another List or watchlist", async () => {
		const request = vi.fn(async (path: string, _token?: string) =>
			path === "/users/me/lists"
				? response([
						metadata,
						{ ...metadata, name: "Healthy", ids: { trakt: 23 } },
					])
				: path === "/users/settings"
					? response({ user: { private: false } })
					: path.includes("/22/")
						? response([], 1)
						: response([movie], 1),
		);
		const result = await snapshotLists({ request }, "fixture", {
			lists: true,
			watchlist: true,
		});
		expect(result).toHaveLength(3);
		expect(result[0]).toMatchObject({
			key: "list:22",
			unreadable: true,
			problem: expect.stringContaining("incomplete"),
			missingItems: 1,
		});
		expect(result[1]).toMatchObject({ key: "list:23", problem: undefined });
		expect(result[2]).toMatchObject({ kind: "watchlist", problem: undefined });
	});
	it("keeps the returned items of a List that is one item short", async () => {
		const request = vi.fn(async (path: string, _token?: string) =>
			path === "/users/me/lists"
				? response([{ ...metadata, item_count: 2 }])
				: response([movie], 2),
		);
		const [result] = await snapshotLists({ request }, "fixture", {
			lists: true,
		});
		expect(result).toMatchObject({
			unreadable: true,
			missingItems: 1,
			problem: expect.stringContaining("(1 of 2 items)"),
			value: record.value,
		});
	});
	it("does not offer to accept a gap in a List with an unmatched title", async () => {
		const request = vi.fn(async (path: string, _token?: string) =>
			path === "/users/me/lists"
				? response([{ ...metadata, item_count: 2 }])
				: response([{ ...movie, movie: { ids: { trakt: 9 } } }], 2),
		);
		const [result] = await snapshotLists({ request }, "fixture", {
			lists: true,
		});
		expect(result.missingItems).toBeUndefined();
		expect(result).toMatchObject({
			unreadable: true,
			value: null,
			problem: expect.stringContaining("without a TMDB match"),
		});
	});
	it.each([
		[1, true],
		[undefined, false],
		[2, false],
	])(
		"writes to a List one item short after accepting %s",
		async (accepted, ok) => {
			let name = "Before";
			const request = vi.fn(
				async (
					path: string,
					_token?: string,
					body?: unknown,
					method?: string,
				) => {
					if (method === "PUT") {
						name = (body as { name: string }).name;
						return response(null);
					}
					if (path === "/users/me/lists")
						return response([{ ...metadata, name, item_count: 2 }]);
					if (path === "/users/me/lists/22")
						return response({ ...metadata, name, item_count: 2 });
					if (path.includes("?page=")) return response([movie], 2);
					throw new Error(`Unexpected request: ${path}`);
				},
			);
			const write = writeList(
				{ request },
				"fixture",
				{ ...record, remoteId: 22 },
				false,
				{
					...record,
					key: "list:22",
					remoteId: 22,
					missingItems: accepted,
					value: encodeList({ ...listValue(record), name: "Before" }),
				},
			);
			if (ok) await write;
			else await expect(write).rejects.toThrow("incomplete List");
			expect(name).toBe(ok ? "Weekend" : "Before");
		},
	);
	it("rejects a List that changes while reading", async () => {
		let reads = 0;
		const request = vi.fn(async (path: string, _token?: string) =>
			path === "/users/me/lists"
				? response([{ ...metadata, updated_at: String(reads++) }])
				: response([movie], 1),
		);
		const [result] = await snapshotLists({ request }, "fixture", {
			lists: true,
		});
		expect(result).toMatchObject({
			unreadable: true,
			problem: expect.stringContaining("changed"),
		});
	});
	it("puts a returned title without TMDB IDs in Needs attention", async () => {
		const request = vi.fn(async (path: string) =>
			path === "/users/me/lists"
				? response([metadata])
				: response([{ ...movie, movie: { ids: { trakt: 9, tmdb: null } } }], 1),
		);
		const [result] = await snapshotLists({ request }, "fixture", {
			lists: true,
		});
		expect(result.problem).toContain("without a TMDB match");
		expect(listValue(result).items[0].mediaId).toBeNull();
	});
	it.each([401, 429])(
		"propagates account-wide status %s instead of hiding it as a List issue",
		async (status) => {
			const failure = Object.assign(new Error("provider failure"), { status });
			const request = vi.fn(async (path: string) => {
				if (path === "/users/me/lists") return response([metadata]);
				throw failure;
			});
			await expect(
				snapshotLists({ request }, "fixture", { lists: true }),
			).rejects.toBe(failure);
		},
	);
	it("isolates a watchlist read failure from Favorites", async () => {
		const request = vi.fn(async (path: string) =>
			path === "/users/settings"
				? response({ user: { private: false } })
				: path.includes("watchlist")
					? response([], 1)
					: response([movie], 1),
		);
		const result = await snapshotLists({ request }, "fixture", {
			watchlist: true,
			favorites: true,
		});
		expect(result[0]).toMatchObject({
			key: "watchlist:trakt",
			unreadable: true,
			missingItems: 1,
		});
		expect(result[1]).toMatchObject({ kind: "favorites", problem: undefined });
	});
	it("keeps unsupported Trakt media visible as an unresolved List", async () => {
		const request = vi.fn(async (path: string, _token?: string) =>
			path === "/users/me/lists"
				? response([metadata])
				: response([{ id: 7, rank: 1, type: "person" }], 1),
		);
		expect(
			(await snapshotLists({ request }, "fixture", { lists: true }))[0].problem,
		).toContain("unsupported");
	});
	it("uses the separate watchlist endpoint, including an empty watchlist", async () => {
		const request = vi.fn(async (path: string) =>
			path === "/users/settings"
				? response({ user: { private: false } })
				: response([], 0),
		);
		const [watchlist] = await snapshotLists({ request }, "fixture", {
			watchlist: true,
		});
		expect(watchlist.kind).toBe("watchlist");
		expect(request).toHaveBeenCalledWith(
			"/sync/watchlist/all/rank/asc?page=1&limit=100",
			"fixture",
		);
	});
	it("rejects overlong notes before making any network writes", async () => {
		const request = vi.fn();
		const oversized = {
			...record,
			value: encodeList({
				name: "Weekend",
				description: "Films",
				items: [
					{
						mediaType: "movie",
						mediaId: "12",
						season: 0,
						episode: 0,
						notes: "x".repeat(501),
					},
				],
			}),
		};
		await expect(
			writeList({ request }, "fixture", oversized, false),
		).rejects.toThrow("500-character");
		expect(request).not.toHaveBeenCalled();
	});
	it("creates a private List and persists its remote identity before adding memberships", async () => {
		let created = false;
		let added = false;
		const onCreated = vi.fn(async () => {
			created = true;
		});
		const request = vi.fn(
			async (
				path: string,
				_token?: string,
				body?: unknown,
				method?: string,
			) => {
				if (path.startsWith("/search/"))
					return response([{ type: "movie", movie: movie.movie }]);
				if (path === "/users/me/lists" && body)
					return response({ ...metadata, item_count: 0 });
				if (path === "/users/me/lists") return response([metadata]);
				if (path.includes("?page="))
					return response(added ? [movie] : [], added ? 1 : 0);
				if (path.endsWith("/items") && body) {
					expect(created).toBe(true);
					added = true;
					return response({ added: { movies: 1 }, not_found: {} });
				}
				if (path.endsWith("/reorder"))
					return response({ updated: 1, skipped_ids: [] });
				if (method === "PUT") return response(null);
				throw new Error(`Unexpected fixture request: ${path}`);
			},
		);
		await writeList({ request }, "fixture", record, false, null, onCreated);
		expect(request).toHaveBeenCalledWith(
			"/users/me/lists",
			"fixture",
			expect.objectContaining({ privacy: "private" }),
		);
		expect(onCreated).toHaveBeenCalledWith(
			expect.objectContaining({ key: "list:22", remoteId: 22 }),
		);
		expect(request).toHaveBeenCalledWith(
			"/users/me/lists/22",
			"fixture",
			{ name: "Weekend", description: "Films" },
			"PUT",
		);
	});
	it("refuses to overwrite a destination changed since reconciliation", async () => {
		const request = vi.fn(async (path: string, _token?: string) => {
			if (path.startsWith("/search/"))
				return response([{ type: "movie", movie: movie.movie }]);
			if (path.includes("?page=")) return response([movie], 1);
			return response({ ...metadata, name: "Edited elsewhere" });
		});
		await expect(
			writeList({ request }, "fixture", { ...record, remoteId: 22 }, false, {
				...record,
				key: "list:22",
			}),
		).rejects.toThrow("changed before");
		expect(request.mock.calls.every((call) => call.length === 2)).toBe(true);
	});
});

it("preserves legacy scoped show identities when encoding Lists and pairing members", () => {
	const legacy = {
		mediaType: "show" as const,
		mediaId: "12:season:2:episode:3",
		season: 0,
		episode: 0,
		notes: "Preserve this note",
	};
	const value = JSON.parse(
		encodeList({ name: "Legacy", description: "", items: [legacy] }),
	);
	expect(value.items).toEqual([
		{ ...legacy, mediaType: "episode", mediaId: "12", season: 2, episode: 3 },
	]);
	expect(memberKey(legacy)).toBe("episode:12:2:3");
});

describe("Trakt Favorites transport", () => {
	const favorite = (items = listValue(record).items): SyncRecord => ({
		...record,
		kind: "favorites",
		key: "favorites:local",
		title: "Favorites",
		visibility: "public",
		value: encodeList({ name: "Favorites", description: "", items }),
	});
	it("reads Favorites separately from personal Lists and watchlist", async () => {
		const request = vi.fn(async (path: string, _token?: string) =>
			path === "/users/settings"
				? response({ user: { private: true } })
				: response([movie], 1),
		);
		const [result] = await snapshotLists({ request }, "fixture", {
			favorites: true,
		});
		expect(result).toMatchObject({
			kind: "favorites",
			key: "favorites:trakt",
			visibility: "private",
			value: favorite().value,
		});
		expect(request).toHaveBeenCalledWith(
			"/sync/favorites/all/rank/asc?page=1&limit=100",
			"fixture",
		);
		expect(request).not.toHaveBeenCalledWith("/users/me/lists", "fixture");
	});
	it("holds private outbound Favorites without publishing them", async () => {
		const request = vi.fn();
		await expect(
			writeList(
				{ request },
				"fixture",
				{ ...favorite(), visibility: "private" },
				false,
			),
		).rejects.toThrow("privacy behavior is verified");
		expect(request).not.toHaveBeenCalled();
	});
	it("preserves seasons and episodes rather than substituting parent shows", async () => {
		const request = vi.fn();
		await expect(
			writeList(
				{ request },
				"fixture",
				favorite([
					{
						mediaType: "episode",
						mediaId: "12",
						season: 1,
						episode: 2,
						notes: "",
					},
				]),
				false,
			),
		).rejects.toThrow("movies and shows only");
		expect(request).not.toHaveBeenCalled();
	});
	it("checks the account capacity before any writes or removals", async () => {
		const request = vi.fn(async (path: string, _token?: string) => {
			if (path.startsWith("/search/"))
				return response([{ type: "movie", movie: movie.movie }]);
			if (path === "/users/settings")
				return response({ limits: { favorites: { item_count: 0 } } });
			return response([], 0);
		});
		await expect(
			writeList({ request }, "fixture", favorite(), false),
		).rejects.toThrow("Favorites limit");
		expect(request.mock.calls.every((call) => call.length === 2)).toBe(true);
	});
	it.each([0, 1])(
		"allows removal-only sync when the existing count exceeds a limit of %s",
		async (limit) => {
			let rows = [
				movie,
				{ ...movie, id: 8, rank: 2, movie: { ids: { trakt: 10, tmdb: 13 } } },
			];
			const request = vi.fn(
				async (path: string, _token?: string, body?: unknown) => {
					if (path === "/users/settings")
						return response({
							user: { private: false },
							limits: { favorites: { item_count: limit } },
						});
					if (path.startsWith("/search/"))
						return response([{ type: "movie", movie: movie.movie }]);
					if (path.includes("?page=")) return response(rows, rows.length);
					if (path === "/sync/favorites/remove") {
						rows = rows.filter((row) => row.id !== 8);
						return response({ deleted: { movies: 1 }, not_found: {} });
					}
					if (path === "/sync/favorites/reorder")
						return response({ updated: 1, skipped_ids: [] });
					throw new Error(
						`Unexpected request ${path}: ${JSON.stringify(body)}`,
					);
				},
			);
			await writeList({ request }, "fixture", favorite(), false);
			expect(request).toHaveBeenCalledWith(
				"/sync/favorites/remove",
				"fixture",
				{ movies: [{ ids: { trakt: 10 } }] },
			);
			expect(rows).toEqual([movie]);
		},
	);
	it("adds, updates notes and reorders Favorites through their dedicated endpoints", async () => {
		let rows: (typeof movie)[] = [];
		const request = vi.fn(
			async (
				path: string,
				_token?: string,
				body?: unknown,
				method?: string,
			) => {
				if (path.startsWith("/search/"))
					return response([{ type: "movie", movie: movie.movie }]);
				if (path === "/users/settings")
					return response({
						user: { private: false },
						limits: { favorites: { item_count: 100 } },
					});
				if (path.includes("?page=")) return response(rows, rows.length);
				if (path === "/sync/favorites" && body) {
					expect(body).toEqual({ movies: [{ ids: { trakt: 9 } }] });
					rows = [{ ...movie, notes: "" }];
					return response({ added: { movies: 1 }, not_found: {} });
				}
				if (path === "/sync/favorites/7" && method === "PUT") {
					rows = [movie];
					return response(null);
				}
				if (path === "/sync/favorites/reorder")
					return response({ updated: 1, skipped_ids: [] });
				throw new Error(`Unexpected request ${path}`);
			},
		);
		await writeList({ request }, "fixture", favorite(), false);
		expect(request).toHaveBeenCalledWith(
			"/sync/favorites/7",
			"fixture",
			{ notes: "A note" },
			"PUT",
		);
		expect(request).not.toHaveBeenCalledWith(
			"/sync/favorites/reorder",
			"fixture",
			expect.anything(),
		);
	});
});

it("reads only the requested custom List memberships while confirming metadata", async () => {
	const request = vi.fn(async (path: string) => {
		if (path === "/users/me/lists")
			return response([metadata, { ...metadata, ids: { trakt: 23 } }]);
		if (path.includes("/22/items")) return response([movie], 1);
		throw new Error("Unrelated List must not be read");
	});
	expect(
		await snapshotLists({ request }, "fixture", { lists: true, listId: 22 }),
	).toHaveLength(1);
	expect(request).toHaveBeenCalledTimes(3);
});

it("updates metadata without resolving or rewriting existing memberships and order", async () => {
	const request = vi.fn(
		async (path: string, _token?: string, _body?: unknown, method?: string) => {
			if (path === "/users/me/lists") return response([metadata]);
			if (path.includes("?page=")) return response([movie], 1);
			if (path === "/users/me/lists/22" && method === "PUT")
				return response(null);
			throw new Error(`Unnecessary request: ${path}`);
		},
	);
	await writeList({ request }, "fixture", { ...record, remoteId: 22 }, false);
	expect(
		request.mock.calls.filter(([, , , method]) => method === "PUT"),
	).toHaveLength(1);
});

it("reads newly added Favorite IDs once for all their notes", async () => {
	const rows: (typeof movie)[] = [];
	let membershipReads = 0;
	const items = [12, 13, 14].map((id) => ({
		mediaType: "movie" as const,
		mediaId: String(id),
		season: 0,
		episode: 0,
		notes: `Note ${id}`,
	}));
	const request = vi.fn(
		async (path: string, _token?: string, body?: unknown, method?: string) => {
			if (path === "/users/settings")
				return response({
					user: { private: false },
					limits: { favorites: { item_count: 100 } },
				});
			if (path.startsWith("/search/")) {
				const id = Number(path.split("/").at(-1)?.split("?")[0]);
				return response([
					{ type: "movie", movie: { ids: { trakt: id, tmdb: id } } },
				]);
			}
			if (path.includes("?page=")) {
				membershipReads++;
				return response(rows, rows.length);
			}
			if (path === "/sync/favorites") {
				const id = (body as { movies: { ids: { trakt: number } }[] }).movies[0]
					.ids.trakt;
				rows.push({
					...movie,
					id,
					rank: rows.length + 1,
					notes: "",
					movie: { ids: { trakt: id, tmdb: id } },
				});
				return response({ not_found: {} });
			}
			if (method === "PUT") {
				const row = rows.find((r) => r.id === Number(path.split("/").at(-1)));
				if (!row) throw new Error("Missing added Favorite");
				row.notes = (body as { notes: string }).notes;
				return response(null);
			}
			throw new Error(`Unexpected request: ${path}`);
		},
	);
	await writeList(
		{ request },
		"fixture",
		{
			...record,
			kind: "favorites",
			visibility: "public",
			value: encodeList({ name: "Favorites", description: "", items }),
		},
		false,
	);
	expect(rows.map((r) => r.notes)).toEqual(items.map((i) => i.notes));
	// Initial destination, one ID lookup, order check, final authoritative read.
	expect(membershipReads).toBe(4);
});

it("writes manual order when the desired membership order differs", async () => {
	let rows = [
		movie,
		{ ...movie, id: 8, rank: 2, movie: { ids: { trakt: 10, tmdb: 13 } } },
	];
	const desired = {
		...record,
		remoteId: 22,
		value: encodeList({
			...listValue(record),
			items: [
				{ ...listValue(record).items[0], mediaId: "13" },
				listValue(record).items[0],
			],
		}),
	};
	const request = vi.fn(
		async (path: string, _token?: string, body?: unknown, method?: string) => {
			if (path === "/users/me/lists")
				return response([{ ...metadata, item_count: 2 }]);
			if (path.includes("?page=")) return response(rows, rows.length);
			if (path.endsWith("/reorder")) {
				expect(body).toEqual({ rank: [8, 7] });
				rows = rows
					.reverse()
					.map((row, index) => ({ ...row, rank: index + 1 }));
				return response({ skipped_ids: [], updated: 2 });
			}
			if (method === "PUT") return response(null);
			throw new Error(`Unexpected request: ${path}`);
		},
	);
	await writeList({ request }, "fixture", desired, false);
	expect(request).toHaveBeenCalledWith(
		"/users/me/lists/22/items/reorder",
		"fixture",
		{ rank: [8, 7] },
	);
});
