import { parseEnvironment } from "../config/env.schema";
import type { AuthService } from "../auth/auth.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { ContentPrivacyCoordinator } from "./content-privacy-coordinator";
import type { ContentPrivacyProjection } from "./content-privacy-projection";
import { ContentPrivacyService } from "./content-privacy.service";
import { privacyRepositoryConfig } from "./privacy-category";
import type { WatchAccountLock } from "./watch-account-lock";

const did = "did:plc:owner";
type Row = { collection: string; rkey: string; listRkey?: unknown };
const list = (rkey: string): Row => ({ collection: "xyz.opnshelf.list", rkey });
const item = (rkey: string, listRkey: unknown): Row => ({
	collection: "xyz.opnshelf.list.item",
	rkey,
	listRkey,
});

function setup(
	rows: Row[],
	{
		lists = ["a", "b", "c"],
		privateLists = [] as string[],
		repeatCursor = false,
		spaces = {} as Record<string, Row[]>,
	} = {},
) {
	const reads: string[] = [];
	const session = {
		did,
		getTokenInfo: async () => ({
			scope: privacyRepositoryConfig("lists", "a").scope,
		}),
		fetchHandler: async (path: string) => {
			const url = new URL(path, "http://pds.test");
			const query = url.searchParams;
			const respond = (body: unknown, status = 200) =>
				new Response(JSON.stringify(body), { status });
			const space = query.get("space")?.split("/").at(-1);
			if (url.pathname.endsWith("space.getSpace"))
				return space && spaces[space]
					? respond({ policy: { $type: "com.atproto.personalspace.policy" } })
					: respond({ error: "SpaceNotFound" }, 400);
			if (!url.pathname.endsWith(".listRecords"))
				throw new Error(`Unexpected request ${url.pathname}`);
			reads.push(path);
			const source = space ? (spaces[space] ?? []) : rows;
			// Two records a page, so every List spans pages.
			const start = Number(query.get("cursor") ?? 0);
			const found = source.filter(
				(row) => row.collection === query.get("collection"),
			);
			const more = start + 2 < found.length;
			return respond({
				records: found
					.slice(start, start + 2)
					.map(({ collection, rkey, listRkey }) => ({
						...(space
							? { collection, rkey }
							: { uri: `at://${did}/${collection}/${rkey}` }),
						cid: `cid-${rkey}`,
						value: { $type: collection, listRkey },
					})),
				...(more ? { cursor: repeatCursor ? "0" : String(start + 2) } : {}),
			});
		},
	};
	const startAllLists = vi.fn();
	const service = new ContentPrivacyService(
		{
			list: {
				findMany: async () => lists.map((rkey) => ({ rkey })),
				findUnique: async () => ({ id: "list" }),
			},
		} as unknown as PrismaService,
		{
			scope: async (_did: string, _category: string, rkey: string) =>
				privateLists.includes(rkey)
					? { visibility: "private", targetVisibility: null }
					: null,
			startAllLists,
		} as unknown as ContentPrivacyCoordinator,
		{} as WatchAccountLock,
		{} as ContentPrivacyProjection,
		{} as AuthService,
		parseEnvironment({}),
	);
	return {
		reads,
		startAllLists,
		change: (target: "public" | "private" = "private") =>
			service.startAllLists(did, session, target, target === "public"),
	};
}

describe("changing all Lists to Private", () => {
	const rows = [
		list("a"),
		list("b"),
		list("c"),
		item("1", "a"),
		item("2", "b"),
		item("3", "a"),
		item("4", "a"),
		item("5", "deleted-list"),
		item("6", undefined),
	];

	it("reads the public repository once for all Lists and counts each List", async () => {
		const { reads, startAllLists, change } = setup(rows);
		await change();
		// Two pages of Lists and three of List Items, however many Lists there are.
		expect(reads).toHaveLength(5);
		expect(new Set(reads).size).toBe(5);
		expect(startAllLists).toHaveBeenCalledExactlyOnceWith(
			did,
			["a", "b", "c"],
			"private",
			false,
			{ a: 4, b: 2, c: 1 },
		);
	});

	it("gives no total to a List that is already Private", async () => {
		const { startAllLists, change } = setup(rows, { privateLists: ["b"] });
		await change();
		expect(startAllLists.mock.calls[0]?.[4]).toEqual({ a: 4, c: 1 });
	});

	it("does not read the repository when every List is already Private", async () => {
		const { reads, change } = setup(rows, { privateLists: ["a", "b", "c"] });
		await change();
		expect(reads).toEqual([]);
	});

	it.each([
		["a record appears twice in a List", [...rows, item("1", "a")], {}],
		["the PDS repeats a cursor", rows, { repeatCursor: true }],
	])("queues nothing when %s", async (_name, records, options) => {
		const { startAllLists, change } = setup(records, options);
		await expect(change()).rejects.toThrow();
		expect(startAllLists).not.toHaveBeenCalled();
	});
});

describe("changing all Lists to Public", () => {
	it("counts each private List from its own Space", async () => {
		const { reads, startAllLists, change } = setup(
			[list("c"), item("9", "a")],
			{
				privateLists: ["a", "b"],
				spaces: {
					a: [list("a"), item("1", "a"), item("2", "a"), item("3", "a")],
					b: [list("b")],
				},
			},
		);
		await change("public");
		expect(reads.every((path) => path.includes("space.listRecords"))).toBe(
			true,
		);
		expect(startAllLists).toHaveBeenCalledExactlyOnceWith(
			did,
			["a", "b", "c"],
			"public",
			true,
			{ a: 4, b: 1 },
		);
	});
});
