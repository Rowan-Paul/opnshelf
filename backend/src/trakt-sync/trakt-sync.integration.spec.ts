import { cidForCbor } from "@atproto/common";
import { isSyncBusy } from "../integrations/integration-error";
import {
	LOCAL_CHANGED,
	TITLE_NOT_FOUND,
} from "../integrations/integration-sync.service";
import { LocalSyncLists } from "../integrations/local-lists.service";
import { syncPdsRequests } from "../integrations/sync-pds";
import { privacyRepositoryConfig } from "../privacy/privacy-category";
import { Logger } from "@nestjs/common";
import { encodeContent, isContentRecord } from "../integrations/content-value";
import { WatchAccountLock } from "../privacy/watch-account-lock";
import { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { parseEnvironment } from "../config/env.schema";
import { Prisma, PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { TmdbNotFoundError } from "../tmdb/tmdb-http";
import type { LocalSyncRecords } from "../integrations/local-records.service";
import {
	encodeList,
	listValue,
	type ListMember,
} from "../integrations/list-value";
import {
	equivalent,
	mediaKey,
	isListRecord,
	type SyncRecord,
} from "../integrations/reconcile";
import { TraktSyncClient, TraktSyncError } from "./trakt-sync.client";
import { TraktSyncService } from "./trakt-sync.service";
import {
	deleteFixtureOwner,
	fixtureOwner,
	ownedEntries,
} from "../../test/db-fixtures";

const url = process.env.TRAKT_SYNC_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error(
		"Trakt Sync integration tests require a disposable local database",
	);
describe.skipIf(!url)("Trakt Sync persisted reconciliation", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url, max: 5 }),
	});
	const lockPool = new Pool({
		connectionString: url,
		max: 2,
		query_timeout: 5000,
		connectionTimeoutMillis: 5000,
	});
	const locks = new WatchAccountLock(lockPool);
	const owner = fixtureOwner("trakt-sync");
	const userDid = owner.did;
	let localRecords: SyncRecord[] = [];
	let remoteRecords: SyncRecord[] = [];
	let serial = 100;
	const remoteApi = {
		configured: true,
		callbackUrl: "http://localhost/trakt-sync/callback",
		clientId: "fixture-client",
		exchange: vi.fn(async () => ({
			access_token: "fixture-access",
			refresh_token: "fixture-refresh",
			expires_in: 604800,
			created_at: Math.floor(Date.now() / 1000),
		})),
		profile: vi.fn(async () => ({
			username: "fixture",
			ids: { uuid: "fixture-account" },
		})),
		revoke: vi.fn(async () => undefined),
		snapshot: vi.fn(async () => structuredClone(remoteRecords)),
		readForRecord: vi.fn(async (_token: string, record: SyncRecord) =>
			structuredClone(
				remoteRecords.filter((r) =>
					record.kind === "rating"
						? r.kind === "rating" && r.mediaType === record.mediaType
						: mediaKey(r) === mediaKey(record),
				),
			),
		),
		write: vi.fn(
			async (
				_token: string,
				r: SyncRecord,
				remove = false,
				_previous?: SyncRecord | null,
				onCreated?: (record: SyncRecord) => Promise<void>,
			) => {
				if (remove) {
					remoteRecords = remoteRecords.filter((v) => v.key !== r.key);
					return;
				}
				const previous =
					(isListRecord(r) || isContentRecord(r)) && r.remoteId
						? remoteRecords.find(
								(v) => v.kind === r.kind && v.remoteId === r.remoteId,
							)
						: r.kind === "rating"
							? remoteRecords.find(
									(v) => v.kind === "rating" && v.mediaId === r.mediaId,
								)
							: undefined;
				if (previous) {
					previous.value = r.value;
					previous.title = r.title;
				} else
					remoteRecords.push({
						...r,
						key: `${r.kind}:${++serial}`,
						remoteId:
							isListRecord(r) || isContentRecord(r) ? serial : r.remoteId,
						rkey: undefined,
						cid: undefined,
						value:
							r.kind === "watch" && typeof r.value === "string"
								? new Date(
										Math.floor(Date.parse(r.value) / 60000) * 60000,
									).toISOString()
								: r.value,
					});
				const created = remoteRecords.at(-1);
				if ((isListRecord(r) || isContentRecord(r)) && !previous && created)
					await onCreated?.(created);
			},
		),
	};
	const localApi = {
		validateMatch: vi.fn(async () => undefined),
		titles: vi.fn(async (_keys: string[]) => new Map()),
		snapshot: vi.fn(
			async (
				_did?: string,
				_options?: unknown,
				_kinds?: ReadonlySet<SyncRecord["kind"]>,
			) => structuredClone(localRecords),
		),
		confirmDeleted: vi.fn(async () => undefined),
		write: vi.fn(
			async (
				_did: string,
				_connection: string,
				desired: SyncRecord | null,
				previous: SyncRecord | null,
				reservedRkey?: string,
			) => {
				if (!desired) {
					localRecords = localRecords.filter((r) => r.key !== previous?.key);
					return null;
				}
				const record = {
					...desired,
					key:
						previous?.key ??
						(isListRecord(desired) || isContentRecord(desired)
							? `${desired.kind}:${reservedRkey}`
							: `movie:local-${desired.key}`),
					rkey:
						previous?.rkey ??
						(isListRecord(desired) || isContentRecord(desired)
							? reservedRkey
							: `local-${desired.key}`),
				};
				localRecords = [
					...localRecords.filter((r) => r.key !== record.key),
					record,
				];
				return record;
			},
		),
	};
	const config = parseEnvironment({
		NODE_ENV: "test",
		TRAKT_API_KEY: "fixture-client",
		BACKEND_PUBLIC_URL: "http://localhost",
		FRONTEND_URL: "http://localhost:3000",
		PROVIDER_STATE_SECRET: "local-fixture-key-not-an-actual-credential-123456",
	});
	const service = new TraktSyncService(
		db as unknown as PrismaService,
		remoteApi as unknown as TraktSyncClient,
		localApi as unknown as LocalSyncRecords,
		config,
		locks,
	);
	// Trakt stores OAuth state encrypted, so remember the keys this suite issues.
	const issuedStates: string[] = [];
	const authorize = service.authorize.bind(service);
	service.authorize = async (...args: Parameters<typeof authorize>) => {
		const result = await authorize(...args);
		issuedStates.push(`trakt:${new URL(result.url).searchParams.get("state")}`);
		return result;
	};
	const deleteIssuedStates = () =>
		db.authState.deleteMany({ where: { key: { in: issuedStates.splice(0) } } });
	const watch = (
		key: string,
		value: string | null = "2020-01-01T12:00:25.000Z",
	): SyncRecord => ({
		key,
		kind: "watch",
		mediaType: "movie",
		mediaId: "12",
		title: "Fixture movie",
		season: 0,
		episode: 0,
		value,
		rkey: key,
	});
	async function connect() {
		const { url: authUrl } = await service.authorize(userDid, "web");
		return service.callback(
			new URL(authUrl).searchParams.get("state") ?? "missing-state",
			"fixture-code",
		);
	}
	async function configure(
		historyScope: "all" | "future" = "all",
		direction: "both" | "inbound" | "outbound" = "both",
	) {
		await service.configure(userDid, {
			direction,
			historyScope,
			watches: true,
			ratings: true,
			publicationConsent: true,
		});
		await tick();
	}
	async function tick() {
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { nextRunAt: new Date(0), remoteReadAt: null },
		});
		await service.tick();
	}
	// Sync retries a failed transfer automatically once its retry wait passes.
	async function afterRetryWait() {
		await db.integrationEntry.updateMany({
			where: ownedEntries(userDid),
			data: { updatedAt: new Date(Date.now() - 10 * 60_000) },
		});
	}
	beforeEach(async () => {
		await deleteFixtureOwner(db, userDid);
		await deleteIssuedStates();
		await db.user.create({ data: { did: userDid, handle: owner.handle } });
		localRecords = [];
		remoteRecords = [];
		vi.clearAllMocks();
		localApi.snapshot.mockImplementation(async () =>
			structuredClone(localRecords),
		);
		await connect();
	});
	afterAll(async () => {
		await deleteFixtureOwner(db, userDid);
		await deleteIssuedStates();
		await db.$disconnect();
		await lockPool.end();
	});
	const membership = (id: string): ListMember => ({
		mediaType: "movie",
		mediaId: id,
		season: 0,
		episode: 0,
		notes: "",
	});
	const curated = (
		key: string,
		members: string[],
		kind: "list" | "watchlist" | "favorites" = "list",
	): SyncRecord => ({
		key,
		rkey: key.split(":")[1],
		kind,
		mediaType: "list",
		mediaId: null,
		season: 0,
		episode: 0,
		title:
			kind === "watchlist"
				? "Watchlist"
				: kind === "favorites"
					? "Favorites"
					: "Weekend",
		visibility: "private",
		value: encodeList({
			name:
				kind === "watchlist"
					? "Watchlist"
					: kind === "favorites"
						? "Favorites"
						: "Weekend",
			description: "",
			items: members.map(membership),
		}),
	});
	async function configureLists(
		direction: "inbound" | "outbound" | "both",
		kind: "list" | "watchlist" | "favorites" = "list",
		historyScope: "all" | "future" = "all",
	) {
		await service.configure(userDid, {
			direction,
			watches: false,
			ratings: false,
			lists: kind === "list",
			watchlist: kind === "watchlist",
			favorites: kind === "favorites",
			listPublicationConsent: true,
			publicationConsent: false,
			historyScope,
		});
		await tick();
	}
	it("leaves private Lists older than a future-only connection out of sync until they change", async () => {
		await configureLists("both", "list", "future");
		await tick();
		const privateList = (key: string, title: string, createdAt: string) => ({
			...curated(key, []),
			title,
			value: encodeList({ name: title, description: "", items: [] }),
			createdAt,
		});
		localRecords = [
			privateList("list:old", "Old", "2020-01-01T00:00:00.000Z"),
			privateList("list:new", "New", "2999-01-01T00:00:00.000Z"),
		];
		await tick();
		await tick();
		expect(remoteRecords.map((r) => r.title)).toEqual(["New"]);
		localRecords[0] = privateList(
			"list:old",
			"Old, renamed",
			"2020-01-01T00:00:00.000Z",
		);
		await tick();
		await tick();
		expect(remoteRecords.map((r) => r.title).sort()).toEqual([
			"New",
			"Old, renamed",
		]);
	});
	it("keeps the Trakt List when its Opnshelf List becomes private", async () => {
		const rkey = "3m5esn73w2s2j";
		const uri = `at://${userDid}/xyz.opnshelf.list/${rkey}`;
		const createdAt = "2026-01-01T00:00:00.000Z";
		const cid = (await cidForCbor({ rkey })).toString();
		const stored = [
			{
				uri,
				cid,
				value: {
					$type: "xyz.opnshelf.list",
					name: "Weekend",
					slug: "weekend",
					isDefault: false,
					createdAt,
				},
			},
		];
		let visibility = "public";
		const session = {
			did: userDid,
			getTokenInfo: async () => ({
				scope: privacyRepositoryConfig("lists", rkey).scope,
			}),
			fetchHandler: async (path: string) => {
				const url = new URL(path, "http://fixture.test");
				const method = url.pathname.split("/").at(-1) ?? "";
				const reply = (value: unknown) => Response.json(value);
				if (method.endsWith("getSpace"))
					return reply({
						policy: { $type: "com.atproto.personalspace.policy" },
					});
				if (method.endsWith("listMembers")) return reply({ members: [] });
				if (!method.endsWith("listRecords"))
					throw new Error(`Unexpected fixture method: ${method}`);
				const here =
					method.includes(".space.") === (visibility === "private") &&
					url.searchParams.get("collection") === "xyz.opnshelf.list";
				return reply({
					records: here
						? stored.map((r) => ({
								...r,
								collection: "xyz.opnshelf.list",
								rkey,
							}))
						: [],
				});
			},
		};
		vi.spyOn(syncPdsRequests, "run").mockImplementation(async (_did, request) =>
			request(),
		);
		const lists = new LocalSyncLists(
			db as unknown as PrismaService,
			{} as never,
			{} as never,
			{ restore: async () => session } as never,
		);
		localApi.snapshot.mockImplementation(async (_did, options) =>
			lists.snapshot(userDid, options as { lists?: boolean }),
		);
		localApi.confirmDeleted.mockImplementation((async (
			_did: string,
			previous: SyncRecord,
		) => lists.confirmDeleted(userDid, previous)) as never);
		try {
			await db.list.create({
				data: { userDid, rkey, uri, cid, name: "Weekend", slug: "weekend" },
			});
			remoteRecords = [{ ...curated("list:22", []), remoteId: 22 }];
			await configureLists("both");
			await tick();
			expect(
				await db.integrationEntry.findFirstOrThrow({
					where: ownedEntries(userDid),
				}),
			).toMatchObject({ linked: true, localKey: `list:${rkey}` });
			visibility = "private";
			await db.privacyScope.create({
				data: {
					userDid,
					key: `lists:${rkey}`,
					category: "lists",
					listRkey: rkey,
					visibility,
				},
			});
			await tick();
			await tick();
			expect(remoteRecords).toHaveLength(1);
			expect((await service.status(userDid)).needsAttention).toBe(0);
		} finally {
			localApi.snapshot.mockImplementation(async () =>
				structuredClone(localRecords),
			);
			localApi.confirmDeleted.mockImplementation(async () => undefined);
		}
	});
	it.each(["inbound", "outbound", "both"] as const)(
		"preserves an unreadable linked List and syncs a healthy List (%s)",
		async (direction) => {
			const broken = curated("list:22", ["12"]);
			localRecords = [curated("list:local", ["12"])];
			remoteRecords = [broken];
			await configureLists(direction);
			const before = await db.integrationEntry.findFirstOrThrow({
				where: { connection: { userDid }, remoteKey: broken.key },
			});
			expect(before.linked).toBe(true);
			remoteRecords = [
				{
					...broken,
					value: null,
					unreadable: true,
					problem: "Trakt returned an incomplete List (12 of 13 items).",
				},
			];
			const healthy = {
				...curated("list:healthy", ["13"]),
				title: "Healthy",
				value: encodeList({
					name: "Healthy",
					description: "",
					items: [membership("13")],
				}),
			};
			if (direction === "inbound") remoteRecords.push(healthy);
			else localRecords.push(healthy);
			await tick();
			const issues = await service.listIssues(userDid, {});
			expect(
				issues.items.find((issue) => issue.id === before.id),
			).toMatchObject({
				recovery: "retry",
				issue: expect.stringContaining("incomplete"),
			});
			expect(localRecords.find((r) => r.key === "list:local")).toEqual(
				curated("list:local", ["12"]),
			);
			expect(
				await db.integrationEntry.findUniqueOrThrow({
					where: { id: before.id },
				}),
			).toMatchObject({
				localBase: before.localBase,
				remoteBase: before.remoteBase,
			});
			expect(
				(direction === "inbound" ? localRecords : remoteRecords).some(
					(r) => r.title === "Healthy",
				),
			).toBe(true);
			expect((await service.status(userDid)).needsAttention).toBe(1);
			await expect(
				service.resolveIssue(userDid, before.id, { action: "remote" }),
			).rejects.toThrow("could not read this List");
			remoteRecords = remoteRecords.map((r) =>
				r.key === broken.key ? broken : r,
			);
			await service.resolveIssue(userDid, before.id, { action: "retry" });
			await tick();
			expect((await service.status(userDid)).needsAttention).toBe(0);
		},
	);
	const short = (missingItems: number, members: string[]): SyncRecord => ({
		...curated("list:22", members),
		remoteId: 22,
		unreadable: true,
		missingItems,
		problem: "Trakt returned an incomplete List.",
	});
	const memberIds = (list: SyncRecord) =>
		listValue(list).items.map((i) => i.mediaId);
	const accept = (issue: {
		id: string;
		listVersion?: string;
		opnshelfVersion?: string;
	}) =>
		service.resolveIssue(userDid, issue.id, {
			action: "acceptMissing",
			listVersion: issue.listVersion,
			opnshelfVersion: issue.opnshelfVersion,
		});
	const issueWithGap = async () => {
		const issue = (await service.listIssues(userDid, {})).items.find(
			(i) => i.missingItems,
		);
		if (!issue) throw new Error("Missing issue");
		return issue;
	};
	async function linkThree() {
		const all = ["12", "13", "14"];
		localRecords = [curated("list:local", all)];
		remoteRecords = [{ ...curated("list:22", all), remoteId: 22 }];
		await configureLists("both");
		await tick();
	}
	it("asks again when the List changed between the review and the sync", async () => {
		await linkThree();
		remoteRecords = [short(1, ["12", "13"])];
		await tick();
		const reviewed = await issueWithGap();
		expect(reviewed.removals).toEqual([expect.stringContaining("14")]);
		await accept(reviewed);
		// The same gap, but now another title would go.
		remoteRecords = [short(1, ["12", "14"])];
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13", "14"]);
		const again = await issueWithGap();
		expect(again.removals).toEqual([expect.stringContaining("13")]);
		await accept(again);
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "14"]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	it("previews what an interrupted pull would still remove", async () => {
		await linkThree();
		const entry = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, remoteKey: "list:22" },
		});
		// Both sides changed, the User chose Trakt, and that pull was interrupted.
		localRecords = [curated("list:local", ["12", "13", "14", "15"])];
		const source = { ...curated("list:22", ["12", "13"]), remoteId: 22 };
		await db.integrationEntry.update({
			where: { id: entry.id },
			data: {
				pending: {
					direction: "pull",
					desired: source,
					previous: localRecords[0],
					source,
				},
			},
		});
		remoteRecords = [short(1, ["12", "13"])];
		await tick();
		const issue = await issueWithGap();
		expect(issue.removals).toEqual([
			expect.stringContaining("14"),
			expect.stringContaining("15"),
		]);
		await accept(issue);
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13"]);
	});
	/** Needs attention reads `shown`; Sync itself reads what is really there. */
	const showFromIndex = (shown: SyncRecord[]) =>
		localApi.snapshot.mockImplementation(async (_did, options) =>
			structuredClone(
				(options as { indexed?: unknown } | undefined)?.indexed
					? shown
					: localRecords,
			),
		);
	it("shows the version Sync read while the index lacks a title, without asking twice", async () => {
		localRecords = [curated("favorites:local", ["12", "328440"], "favorites")];
		remoteRecords = [curated("favorites:22", ["12", "14"], "favorites")];
		// TMDB removed 328440, so the index never holds it.
		showFromIndex([curated("favorites:local", ["12"], "favorites")]);
		await configureLists("both", "favorites");
		await tick();
		// The run after the one that found the conflict remembers what it read.
		await tick();
		localApi.snapshot.mockClear();
		const [issue] = (await service.listIssues(userDid, {})).items;
		expect(issue.listComparison?.onlyOpnshelf).toEqual(["Movie 328440"]);
		expect(localApi.snapshot).toHaveBeenCalledTimes(1);
		await service.resolveIssue(userDid, issue.id, {
			action: "remote",
			opnshelfVersion: issue.opnshelfVersion,
			remoteVersion: issue.remoteVersion,
		});
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "14"]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	it("shows an edit made while Sync was reading the repository", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		const edited = curated("list:local", ["12", "13"]);
		let index = localRecords;
		// The edit lands right after each repository read, and is indexed at once.
		localApi.snapshot.mockImplementation(async (_did, options) => {
			if ((options as { indexed?: unknown } | undefined)?.indexed)
				return structuredClone(index);
			const read = structuredClone(localRecords);
			index = localRecords = [edited];
			return read;
		});
		remoteApi.snapshot.mockClear();
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { nextRunAt: new Date(0), remoteReadAt: new Date() },
		});
		await service.tick();
		expect(remoteApi.snapshot).not.toHaveBeenCalled();
		const [issue] = (await service.listIssues(userDid, {})).items;
		expect(issue.listComparison?.onlyOpnshelf).toContain("Movie 13");
	});
	it("forgets what it read when the User disconnects", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		await tick();
		const { id } = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(service["lastRead"].has(id)).toBe(true);
		await service.action(userDid, "disconnect");
		expect(service["lastRead"].has(id)).toBe(false);
	});
	it("keeps the Trakt order of a title the index cannot place", async () => {
		remoteRecords = [
			{ ...curated("list:22", ["328440", "12", "13"]), remoteId: 22 },
		];
		await configureLists("both");
		await tick();
		const key = localRecords[0].key;
		const read = {
			...curated(key, ["12", "13", "328440"]),
			unplaced: ["movie:328440:0:0"],
		};
		localRecords = [read];
		await db.integrationEntry.updateMany({
			where: ownedEntries(userDid),
			data: { localBase: read as unknown as Prisma.InputJsonValue },
		});
		await tick();
		expect(memberIds(remoteRecords[0])).toEqual(["328440", "12", "13"]);
		localRecords = [
			{
				...read,
				value: encodeList({ ...listValue(read), description: "Edited" }),
			},
		];
		await tick();
		expect(listValue(remoteRecords[0]).description).toBe("Edited");
		expect(memberIds(remoteRecords[0])).toEqual(["328440", "12", "13"]);
		remoteApi.write.mockClear();
		await tick();
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	it("shows an Opnshelf edit made after Sync read the List", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		showFromIndex([curated("list:local", ["12", "13"])]);
		const [issue] = (await service.listIssues(userDid, {})).items;
		expect(issue.listComparison?.onlyOpnshelf).toContain("Movie 13");
	});
	it("reads the index again for a List whose transfer failed", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		const [issue] = (await service.listIssues(userDid, {})).items;
		await service.resolveIssue(userDid, issue.id, {
			action: "remote",
			opnshelfVersion: issue.opnshelfVersion,
		});
		localApi.write.mockRejectedValueOnce(new Error("Half written."));
		await tick();
		localRecords = [curated("list:local", ["12", "14"])];
		const [failed] = (await service.listIssues(userDid, {})).items;
		expect(failed.issue).toBe("Half written.");
		expect(failed.listComparison?.inBoth).toEqual(["Movie 14"]);
	});
	it("asks again when a choice was made on an outdated List", async () => {
		localRecords = [curated("list:local", ["12", "13"])];
		remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		showFromIndex([curated("list:local", ["12"])]);
		const shownTo = async () =>
			(await service.listIssues(userDid, {})).items[0].listComparison
				?.onlyOpnshelf;
		const [{ id, opnshelfVersion }] = (await service.listIssues(userDid, {}))
			.items;
		expect(await shownTo()).not.toContain("Movie 13");
		await service.resolveIssue(userDid, id, {
			action: "remote",
			opnshelfVersion,
		});
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13"]);
		expect((await service.listIssues(userDid, {})).items[0].issue).toBe(
			LOCAL_CHANGED,
		);
		expect(await shownTo()).toContain("Movie 13");
		// This choice is about the real List, so an index that stays behind is fine.
		const [reviewed] = (await service.listIssues(userDid, {})).items;
		await service.resolveIssue(userDid, id, {
			action: "remote",
			opnshelfVersion: reviewed.opnshelfVersion,
		});
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["14"]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	it.each([
		["the index stays behind", true, true],
		["the index catches up before the sync", true, false],
		["an older client sends no version", false, true],
	])(
		"does not delete the Trakt List when the kept Opnshelf List is already gone and %s",
		async (_when, versioned, behind) => {
			localRecords = [curated("list:local", ["12"])];
			remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
			await configureLists("both");
			await tick();
			showFromIndex(localRecords);
			localRecords = [];
			const [shown] = (await service.listIssues(userDid, {})).items;
			// The second time is another screen that still shows the old List.
			for (let screen = 0; screen < 2; screen++) {
				await service.resolveIssue(userDid, shown.id, {
					action: "opnshelf",
					opnshelfVersion: versioned ? shown.opnshelfVersion : undefined,
				});
				if (!behind) showFromIndex([]);
				await tick();
				expect(remoteRecords).toHaveLength(1);
				expect((await service.listIssues(userDid, {})).items[0]).toMatchObject({
					issue: LOCAL_CHANGED,
					opnshelf: undefined,
				});
			}
		},
	);
	it("does not resume an interrupted pull that removes more than was shown", async () => {
		await linkThree();
		const source = { ...curated("list:22", ["12"]), remoteId: 22 };
		await db.integrationEntry.updateMany({
			where: { connection: { userDid }, remoteKey: "list:22" },
			data: {
				pending: {
					direction: "pull",
					desired: source,
					previous: localRecords[0],
					source,
				} as unknown as Prisma.InputJsonValue,
			},
		});
		remoteRecords = [short(1, ["12"])];
		await tick();
		showFromIndex([curated("list:local", ["12", "13"])]);
		const outdated = await issueWithGap();
		expect(outdated.removals).toEqual([expect.stringContaining("13")]);
		await accept(outdated);
		await tick();
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13", "14"]);
		expect((await issueWithGap()).removals).toHaveLength(2);
	});
	it("names every removal before accepting a gap on an outdated List", async () => {
		await linkThree();
		remoteRecords = [short(1, ["12"])];
		await tick();
		showFromIndex([curated("list:local", ["12", "13"])]);
		const outdated = await issueWithGap();
		expect(outdated.removals).toEqual([]);
		await accept(outdated);
		await tick();
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13", "14"]);
		const real = await issueWithGap();
		expect(real.removals).toHaveLength(2);
		await accept(real);
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12"]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	it("keeps checking an accepted gap when another screen retries it", async () => {
		await linkThree();
		remoteRecords = [short(1, ["12"])];
		await tick();
		showFromIndex([curated("list:local", ["12", "13"])]);
		const outdated = await issueWithGap();
		await accept(outdated);
		await service.resolveIssue(userDid, outdated.id, { action: "retry" });
		await tick();
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13", "14"]);
		expect((await issueWithGap()).removals).toHaveLength(2);
	});
	it("checks a choice again when the run stopped before applying it", async () => {
		const other = (key: string, members: string[]) => ({
			...curated(key, members),
			title: "Other",
			value: encodeList({
				...listValue(curated(key, members)),
				name: "Other",
			}),
		});
		localRecords = [curated("list:local", ["12"]), other("list:two", ["12"])];
		remoteRecords = [
			{ ...curated("list:22", ["14"]), remoteId: 22 },
			{ ...other("list:23", ["14"]), remoteId: 23 },
		];
		await configureLists("both");
		await tick();
		const shown = (await service.listIssues(userDid, {})).items;
		expect(shown).toHaveLength(2);
		// Sending one List ends the batch, so the other choice waits.
		for (const [index, issue] of shown.entries())
			await service.resolveIssue(userDid, issue.id, {
				action: index ? "remote" : "opnshelf",
				opnshelfVersion: issue.opnshelfVersion,
			});
		const waiting = shown[1].opnshelf?.key;
		await tick();
		localRecords = localRecords.map((r) =>
			r.key === waiting
				? {
						...r,
						value: encodeList({
							...listValue(r),
							items: listValue(curated("list:any", ["12", "13"])).items,
						}),
					}
				: r,
		);
		await tick();
		const kept = localRecords.find((r) => r.key === waiting);
		expect(kept && memberIds(kept)).toEqual(["12", "13"]);
		expect((await service.listIssues(userDid, {})).items).toMatchObject([
			{ id: shown[1].id, issue: LOCAL_CHANGED },
		]);
	});
	it("still knows an unconfirmed creation after a choice on an outdated version", async () => {
		localRecords = [curated("list:local", ["12"])];
		await configureLists("outbound");
		remoteApi.write.mockRejectedValueOnce(new Error("Acknowledgement lost"));
		await tick();
		const [shown] = (await service.listIssues(userDid, {})).items;
		expect(shown.recovery).toBe("verify");
		localRecords = [curated("list:local", ["12", "13"])];
		await service.resolveIssue(userDid, shown.id, {
			action: "remote",
			confirmedRemoteMissing: true,
			opnshelfVersion: shown.opnshelfVersion,
		});
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13"]);
		expect((await service.listIssues(userDid, {})).items).toMatchObject([
			{ issue: LOCAL_CHANGED, recovery: "verify" },
		]);
		// The automatic retry fails too; the outdated version must not come back.
		await afterRetryWait();
		await tick();
		expect((await service.listIssues(userDid, {})).items).toMatchObject([
			{ issue: LOCAL_CHANGED, recovery: "verify" },
		]);
	});
	it.each([
		["disappears", []],
		["changes", ["15"]],
	])(
		"asks again when the chosen Trakt List %s before the sync",
		async (_how, members) => {
			localRecords = [curated("list:local", ["12"])];
			remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
			await configureLists("both");
			await tick();
			const [shown] = (await service.listIssues(userDid, {})).items;
			await service.resolveIssue(userDid, shown.id, {
				action: "remote",
				opnshelfVersion: shown.opnshelfVersion,
				remoteVersion: shown.remoteVersion,
			});
			remoteRecords = members.length
				? [{ ...curated("list:22", members), remoteId: 22 }]
				: [];
			await tick();
			expect(localRecords.map(memberIds)).toEqual([["12"]]);
			const [again] = (await service.listIssues(userDid, {})).items;
			expect(again.issue).toContain("changed on Trakt");
			if (!members.length) return;
			// The new choice is about the version that is there now.
			await service.resolveIssue(userDid, again.id, {
				action: "remote",
				opnshelfVersion: again.opnshelfVersion,
				remoteVersion: again.remoteVersion,
			});
			await tick();
			expect(localRecords.map(memberIds)).toEqual([members]);
			expect((await service.status(userDid)).needsAttention).toBe(0);
		},
	);
	it.each([
		["one Rating", false],
		["all Ratings", true],
	])(
		"keeps the Opnshelf Rating when %s chosen from Trakt is gone",
		async (_which, allRatings) => {
			localRecords = [{ ...watch("rating:one"), kind: "rating", value: 7 }];
			remoteRecords = [{ ...watch("rating:remote"), kind: "rating", value: 9 }];
			await configure();
			await tick();
			// An older client sends no versions.
			const [shown] = (await service.listIssues(userDid, {})).items;
			await service.resolveIssue(userDid, shown.id, {
				action: "remote",
				allRatings,
			});
			remoteRecords = [];
			await tick();
			expect(localRecords).toMatchObject([{ value: 7 }]);
			expect((await service.listIssues(userDid, {})).items[0].issue).toContain(
				"changed on Trakt",
			);
		},
	);
	it("asks again when the Rating in Opnshelf changed after it was shown", async () => {
		localRecords = [{ ...watch("rating:one"), kind: "rating", value: 7 }];
		remoteRecords = [{ ...watch("rating:remote"), kind: "rating", value: 9 }];
		await configure();
		await tick();
		const chooseTrakt = async (change?: () => void) => {
			const [shown] = (await service.listIssues(userDid, {})).items;
			change?.();
			await service.resolveIssue(userDid, shown.id, {
				action: "remote",
				opnshelfVersion: shown.opnshelfVersion,
				remoteVersion: shown.remoteVersion,
			});
			await tick();
		};
		await chooseTrakt(() => {
			localRecords[0].value = 3;
		});
		expect(localRecords).toMatchObject([{ value: 3 }]);
		expect((await service.listIssues(userDid, {})).items[0].issue).toBe(
			LOCAL_CHANGED,
		);
		await chooseTrakt();
		expect(localRecords).toMatchObject([{ value: 9 }]);
	});
	it("offers a choice for a first conflict that the index does not have yet", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["14"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		showFromIndex([]);
		expect((await service.listIssues(userDid, {})).items).toMatchObject([
			{ recovery: "choose", opnshelf: { key: "list:local" } },
		]);
	});
	it("still shows a rejected gap after the same run sent something else", async () => {
		await service.configure(userDid, {
			direction: "both",
			watches: false,
			ratings: false,
			lists: true,
			reviews: true,
			listPublicationConsent: true,
			contentPublicationConsent: true,
			publicationConsent: false,
			historyScope: "all",
		});
		localRecords = [curated("list:local", ["12", "13", "14"])];
		remoteRecords = [
			{ ...curated("list:22", ["12", "13", "14"]), remoteId: 22 },
		];
		await tick();
		await tick();
		remoteRecords = [short(1, ["12"])];
		await tick();
		showFromIndex([curated("list:local", ["12", "13"])]);
		await accept(await issueWithGap());
		localRecords = [...localRecords, content("review", "review:new")];
		await tick();
		expect(remoteRecords.some((r) => r.kind === "review")).toBe(true);
		expect((await issueWithGap()).removals).toHaveLength(2);
	});
	it.each([
		["the Opnshelf Review was revised", true],
		["the Trakt Review was edited", false],
	])(
		"does not overwrite either Review when linking and %s",
		async (_when, revised) => {
			const draft = [
				content("review", "review:one"),
				content("review", "review:two"),
			];
			const other = "revised ".repeat(200).trim();
			localRecords = structuredClone(draft);
			remoteRecords = [{ ...content("review", "review:42"), remoteId: 42 }];
			await configureContent("both", "review");
			await tick();
			const issue = (await service.listIssues(userDid, {})).items.find(
				(i) => i.remote?.key === "review:42",
			);
			const candidate = issue?.candidates.find((c) => c.key === "review:one");
			if (!issue || !candidate) throw new Error("Missing issue");
			if (revised) {
				// Sync has seen the revision; only the index still has the draft.
				localRecords[0] = content("review", "review:one", other);
				await db.integrationEntry.updateMany({
					where: ownedEntries(userDid, { localKey: "review:one" }),
					data: { localBase: localRecords[0] as never },
				});
				await db.integrationEntry.update({
					where: { id: issue.id },
					data: {
						remoteBase: { ...remoteRecords[0], value: localRecords[0].value },
					},
				});
			} else
				remoteRecords = [
					{ ...content("review", "review:42", other), remoteId: 42 },
				];
			const before = [
				localRecords[0].value,
				remoteRecords.find((r) => r.key === "review:42")?.value,
			];
			await service.resolveIssue(userDid, issue.id, {
				action: "link",
				candidateKey: candidate.key,
				opnshelfVersion: candidate.version,
			});
			await tick();
			await tick();
			expect([
				localRecords.find((r) => r.key === "review:one")?.value,
				remoteRecords.find((r) => r.key === "review:42")?.value,
			]).toEqual(before);
			expect(
				(await service.listIssues(userDid, {})).items.some(
					(i) => i.id === issue.id,
				),
			).toBe(true);
		},
	);
	it("shows a settled private List from the index as private", async () => {
		await db.list.create({
			data: {
				userDid,
				rkey: "fixture-private",
				uri: `at://${userDid}/xyz.opnshelf.list/fixture-private`,
				name: "Quiet",
				slug: "quiet",
			},
		});
		await db.privacyScope.create({
			data: {
				userDid,
				key: "lists:fixture-private",
				category: "lists",
				listRkey: "fixture-private",
				visibility: "private",
			},
		});
		const lists = new LocalSyncLists(
			db as unknown as PrismaService,
			{} as never,
			{} as never,
			{} as never,
		);
		expect(
			await lists.indexed(userDid, { lists: true }, ["fixture-private"]),
		).toMatchObject([{ title: "Quiet", visibility: "private" }]);
	});
	it("ends an acceptance on a complete read while the List is ignored", async () => {
		await linkThree();
		remoteRecords = [short(1, ["12", "13", "14"])];
		await tick();
		const issue = await issueWithGap();
		await accept(issue);
		await tick();
		await db.integrationEntry.update({
			where: { id: issue.id },
			data: { ignored: true },
		});
		remoteRecords = [
			{ ...curated("list:22", ["12", "13", "14"]), remoteId: 22 },
		];
		await tick();
		remoteRecords = [short(1, ["12", "13"])];
		await service.resolveIssue(userDid, issue.id, { action: "undo" });
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "13", "14"]);
		expect((await service.status(userDid)).needsAttention).toBe(1);
	});
	it("does not pair an Opnshelf List that matches two short Lists", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [
			short(1, ["12", "13"]),
			{ ...short(1, ["14"]), key: "list:23", remoteId: 23 },
		];
		await configureLists("inbound");
		await tick();
		await expect(accept(await issueWithGap())).rejects.toThrow("ambiguous");
		expect(memberIds(localRecords[0])).toEqual(["12"]);
	});
	it("syncs a List without the items Trakt never returns once the User accepts that gap", async () => {
		localRecords = [curated("list:local", ["12", "13"])];
		remoteRecords = [{ ...curated("list:22", ["12", "13"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		remoteRecords = [short(1, ["12"])];
		await tick();
		const [issue] = (await service.listIssues(userDid, {})).items;
		expect(issue).toMatchObject({
			missingItems: 1,
			removals: [expect.stringContaining("13")],
			recovery: "retry",
		});
		// Nothing is removed before the User accepts, or for another gap.
		expect(memberIds(localRecords[0])).toEqual(["12", "13"]);
		await expect(
			service.resolveIssue(userDid, issue.id, {
				action: "acceptMissing",
				listVersion: "another version",
			}),
		).rejects.toThrow("changed on Trakt");
		await accept(issue);
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12"]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
		// The same gap keeps syncing, in both directions.
		remoteRecords = [short(1, ["12", "14"])];
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12", "14"]);
		localRecords = [{ ...localRecords[0], ...curated("list:local", ["14"]) }];
		await tick();
		expect(memberIds(remoteRecords[0])).toEqual(["14"]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
		// Another gap may be a bad read, so it is held again.
		remoteRecords = [short(2, [])];
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["14"]);
		expect((await service.status(userDid)).needsAttention).toBe(1);
	});
	it("asks again after Trakt returned the whole List", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		remoteRecords = [short(1, ["12"])];
		await tick();
		const [issue] = (await service.listIssues(userDid, {})).items;
		expect(issue.removals).toEqual([]);
		await accept(issue);
		await tick();
		remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
		await tick();
		expect((await service.status(userDid)).needsAttention).toBe(0);
		remoteRecords = [short(1, [])];
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["12"]);
		expect((await service.status(userDid)).needsAttention).toBe(1);
	});
	it("pairs a List that was short from the start instead of copying it", async () => {
		localRecords = [curated("list:local", ["12", "13"])];
		remoteRecords = [short(1, ["12", "14"])];
		await configureLists("inbound");
		await tick();
		const issue = (await service.listIssues(userDid, {})).items.find(
			(i) => i.missingItems,
		);
		if (!issue) throw new Error("Missing issue");
		expect(issue.removals).toEqual([]);
		await accept(issue);
		await tick();
		expect(localRecords).toHaveLength(1);
		// The first one-way sync keeps what only Opnshelf had.
		expect(memberIds(localRecords[0])).toEqual(["12", "14", "13"]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	describe("Lists that need no choice", () => {
		const issues = async () => (await service.listIssues(userDid, {})).items;
		const entries = () =>
			db.integrationEntry.findMany({ where: { connection: { userDid } } });
		it.each(["watchlist", "favorites"] as const)(
			"fills an empty %s from the other side in two-way sync",
			async (kind) => {
				for (const filled of ["remote", "local"] as const) {
					await deleteFixtureOwner(db, userDid);
					await db.user.create({
						data: { did: userDid, handle: owner.handle },
					});
					await connect();
					localRecords = [
						curated(`${kind}:local`, filled === "local" ? ["12"] : [], kind),
					];
					remoteRecords = [
						{
							...curated(
								`${kind}:trakt`,
								filled === "remote" ? ["12"] : [],
								kind,
							),
							remoteId: 1,
						},
					];
					await configureLists("both", kind);
					await tick();
					expect(memberIds(localRecords[0])).toEqual(["12"]);
					expect(memberIds(remoteRecords[0])).toEqual(["12"]);
					expect(await issues()).toEqual([]);
				}
			},
		);
		it("still asks when both sides of a List have items or it is a custom List", async () => {
			localRecords = [curated("list:local", [])];
			remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
			await configureLists("both");
			await tick();
			expect(memberIds(localRecords[0])).toEqual([]);
			expect(await issues()).toHaveLength(1);
		});
		it("never treats a watchlist emptied after it synced as unfilled", async () => {
			localRecords = [curated("watchlist:local", ["12"], "watchlist")];
			remoteRecords = [
				{ ...curated("watchlist:trakt", ["12"], "watchlist"), remoteId: 1 },
			];
			await configureLists("both", "watchlist");
			await tick();
			localRecords = [curated("watchlist:local", [], "watchlist")];
			await tick();
			expect(memberIds(remoteRecords[0])).toEqual([]);
			expect(memberIds(localRecords[0])).toEqual([]);
		});
		it("settles a conflict saved before an empty watchlist could be filled", async () => {
			localRecords = [curated("watchlist:local", ["13"], "watchlist")];
			remoteRecords = [
				{ ...curated("watchlist:trakt", ["12"], "watchlist"), remoteId: 1 },
			];
			await configureLists("both", "watchlist");
			await tick();
			expect(await issues()).toHaveLength(1);
			localRecords = [curated("watchlist:local", [], "watchlist")];
			await tick();
			expect(memberIds(localRecords[0])).toEqual(["12"]);
			expect(await issues()).toEqual([]);
		});
		const unmatched = {
			...curated("watchlist:trakt", ["12"], "watchlist"),
			remoteId: 1,
			problem: "This List contains a title without a TMDB match.",
		};
		it("reports one problem for a watchlist Sync cannot represent", async () => {
			localRecords = [curated("watchlist:local", [], "watchlist")];
			remoteRecords = [unmatched];
			await configureLists("both", "watchlist");
			await tick();
			expect(await issues()).toMatchObject([{ issue: unmatched.problem }]);
			const { problem: _problem, ...matched } = unmatched;
			remoteRecords = [matched];
			await service.resolveIssue(userDid, (await issues())[0].id, {
				action: "retry",
			});
			await tick();
			expect(memberIds(localRecords[0])).toEqual(["12"]);
			expect(await issues()).toEqual([]);
		});
		it("joins the two problems an older sync saved for one watchlist", async () => {
			localRecords = [curated("watchlist:local", [], "watchlist")];
			remoteRecords = [unmatched];
			await configureLists("both", "watchlist");
			const [entry] = await entries();
			await db.integrationEntry.update({
				where: { id: entry.id },
				data: { localKey: null, localBase: Prisma.DbNull },
			});
			await db.integrationEntry.create({
				data: {
					connectionId: entry.connectionId,
					kind: "watchlist",
					localKey: "watchlist:local",
					localBase: localRecords[0] as never,
					eligible: true,
					issue:
						"List pairing is ambiguous. Rename the Lists to distinguish them, then retry.",
				},
			});
			expect(await issues()).toHaveLength(2);
			await tick();
			expect(await issues()).toMatchObject([
				{ id: entry.id, issue: unmatched.problem },
			]);
		});
		it("imports a short List Opnshelf lacks, and asks only before a removal", async () => {
			remoteRecords = [short(1, ["12", "13"])];
			await configureLists("both");
			await tick();
			await tick();
			expect(localRecords.map(memberIds)).toEqual([["12", "13"]]);
			expect(await issues()).toEqual([]);
			remoteRecords = [short(1, ["12", "13", "14"])];
			await tick();
			expect(memberIds(localRecords[0])).toEqual(["12", "13", "14"]);
			expect(await issues()).toEqual([]);
			remoteRecords = [short(1, ["12", "14"])];
			await tick();
			expect(memberIds(localRecords[0])).toEqual(["12", "13", "14"]);
			const issue = await issueWithGap();
			expect(issue.removals).toEqual([expect.stringContaining("13")]);
			await accept(issue);
			await tick();
			expect(memberIds(localRecords[0])).toEqual(["12", "14"]);
			expect(await issues()).toEqual([]);
		});
		it("copies the description of a short List that returns no items", async () => {
			const empty = short(1, []);
			localRecords = [curated("list:local", [])];
			remoteRecords = [
				{
					...empty,
					value: encodeList({
						name: "Weekend",
						description: "For Sunday",
						items: [],
					}),
				},
			];
			await configureLists("both");
			await tick();
			await tick();
			expect(await issues()).toEqual([]);
			expect(String(localRecords[0].value)).toContain("For Sunday");
		});
		it("sends an edit to a List imported short without asking", async () => {
			remoteRecords = [short(1, ["12", "13"])];
			await configureLists("both");
			await tick();
			localRecords = [
				{ ...localRecords[0], value: curated("list:22", ["12"]).value },
			];
			await tick();
			expect(memberIds(remoteRecords[0])).toEqual(["12"]);
			await tick();
			expect(await issues()).toEqual([]);
		});
		it("imports a List that an older sync held as short into an empty one", async () => {
			localRecords = [curated("list:local", [])];
			remoteRecords = [short(1, ["12"])];
			await configureLists("inbound");
			const [entry] = await entries();
			await db.integrationEntry.deleteMany({
				where: { connectionId: entry.connectionId },
			});
			const halves = {
				connectionId: entry.connectionId,
				kind: "list",
				eligible: true,
			};
			await db.integrationEntry.createMany({
				data: [
					{
						...halves,
						remoteKey: "list:22",
						remoteBase: remoteRecords[0] as never,
						issue: "Trakt returned an incomplete List (1 of 2 items).",
					},
					{
						...halves,
						localKey: "list:local",
						localBase: localRecords[0] as never,
						issue:
							"List pairing is ambiguous. Rename the Lists to distinguish them, then retry.",
					},
				],
			});
			await tick();
			expect(localRecords.map(memberIds)).toEqual([["12"]]);
			expect(localRecords[0].key).toBe("list:local");
			expect(await issues()).toEqual([]);
		});
		it("does not fill a Trakt watchlist that got items since it was read", async () => {
			localRecords = [curated("watchlist:local", ["12"], "watchlist")];
			const trakt = (members: string[]) => ({
				...curated("watchlist:trakt", members, "watchlist"),
				remoteId: 1,
			});
			remoteRecords = [trakt(["13"])];
			remoteApi.snapshot.mockImplementation(async () => [trakt([])]);
			await configureLists("both", "watchlist");
			await tick();
			remoteApi.snapshot.mockImplementation(async () =>
				structuredClone(remoteRecords),
			);
			await tick();
			expect(memberIds(remoteRecords[0])).toEqual(["13"]);
			expect(memberIds(localRecords[0])).toEqual(["12"]);
			expect(await issues()).toHaveLength(1);
		});
		it.each(["local", "remote"] as const)(
			"keeps a watchlist ignored when its %s half was ignored, and restores it",
			async (side) => {
				localRecords = [curated("watchlist:local", ["12"], "watchlist")];
				remoteRecords = [
					{ ...curated("watchlist:trakt", ["13"], "watchlist"), remoteId: 1 },
				];
				await configureLists("both", "watchlist");
				const [entry] = await entries();
				await db.integrationEntry.update({
					where: { id: entry.id },
					data: {
						localKey: null,
						localBase: Prisma.DbNull,
						linked: false,
						issue: "Unsupported",
						ignored: side === "remote",
					},
				});
				await db.integrationEntry.create({
					data: {
						connectionId: entry.connectionId,
						kind: "watchlist",
						localKey: "watchlist:local",
						localBase: localRecords[0] as never,
						eligible: true,
						issue: "Unsupported",
						ignored: side === "local",
					},
				});
				await tick();
				await tick();
				expect(memberIds(remoteRecords[0])).toEqual(["13"]);
				expect(memberIds(localRecords[0])).toEqual(["12"]);
				const ignored = await service.listIssues(userDid, { view: "ignored" });
				expect(ignored.items).toHaveLength(1);
				await service.resolveIssue(userDid, ignored.items[0].id, {
					action: "undo",
				});
				await tick();
				expect(await issues()).toHaveLength(1);
			},
		);
		it("asks before deleting a Trakt List that was imported short", async () => {
			remoteRecords = [short(1, ["12"])];
			await configureLists("both");
			await tick();
			expect(localRecords).toHaveLength(1);
			localRecords = [];
			await tick();
			await tick();
			expect(remoteRecords).toHaveLength(1);
			expect((await issueWithGap()).remote).toBeDefined();
		});
		it("asks before a short List removes items that only Opnshelf has", async () => {
			remoteRecords = [short(1, ["12"])];
			await configureLists("inbound");
			await tick();
			localRecords = [
				{ ...localRecords[0], value: curated("list:22", ["12", "13"]).value },
			];
			await tick();
			remoteRecords = [short(1, ["12", "14"])];
			await tick();
			await configureLists("both");
			await tick();
			remoteRecords = [short(1, ["12", "14", "15"])];
			await tick();
			expect(memberIds(localRecords[0])).toContain("13");
		});
		it("pairs a held short List with an empty List created later", async () => {
			localRecords = [curated("list:local", [])];
			remoteRecords = [short(1, ["12"])];
			await configureLists("inbound");
			const [entry] = await entries();
			await db.integrationEntry.update({
				where: { id: entry.id },
				data: {
					localKey: null,
					localBase: Prisma.DbNull,
					remoteBase: remoteRecords[0] as never,
					linked: false,
					pending: Prisma.DbNull,
					issue: "Trakt returned an incomplete List (1 of 2 items).",
				},
			});
			localRecords = [curated("list:local", [])];
			await tick();
			await tick();
			expect(localRecords.map((l) => [l.key, memberIds(l)])).toEqual([
				["list:local", ["12"]],
			]);
			expect(await issues()).toEqual([]);
		});
		it("does not bring back a List deleted while it needed a choice", async () => {
			localRecords = [curated("list:local", ["13"])];
			remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
			await configureLists("both");
			await tick();
			localRecords = [];
			await tick();
			await tick();
			expect(localRecords).toEqual([]);
			expect(remoteRecords).toHaveLength(1);
			expect(await issues()).toHaveLength(1);
		});
		it("does not overwrite an empty List renamed while it needed a choice", async () => {
			localRecords = [curated("list:local", [])];
			remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
			await configureLists("both");
			await tick();
			expect(await issues()).toHaveLength(1);
			localRecords = [
				{
					...curated("list:local", []),
					title: "Holiday",
					value: encodeList({ name: "Holiday", description: "", items: [] }),
				},
			];
			remoteRecords = [short(1, ["12"])];
			await tick();
			await tick();
			expect(listValue(localRecords[0]).name).toBe("Holiday");
			expect(await issues()).toHaveLength(1);
		});
		it.each([
			["deleted", []],
			["renamed", ["Holiday"]],
		])(
			"does not import a short List whose held Opnshelf List was %s",
			async (_how, names) => {
				localRecords = [curated("list:local", ["13"])];
				remoteRecords = [short(1, ["12"])];
				await configureLists("inbound");
				await tick();
				localRecords = names.map((name) => ({
					...curated("list:local", ["13"]),
					title: name,
					value: encodeList({
						...listValue(curated("list:local", ["13"])),
						name,
					}),
				}));
				await tick();
				await tick();
				expect(localRecords).toHaveLength(names.length);
				expect((await issues()).some((i) => i.missingItems)).toBe(true);
			},
		);
		it("ends the synced gap once Trakt returns the same items as complete", async () => {
			remoteRecords = [short(1, ["12"])];
			await configureLists("both");
			await tick();
			remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
			await tick();
			remoteRecords = [short(1, ["12", "14"])];
			await tick();
			expect(memberIds(localRecords[0])).toEqual(["12"]);
			expect((await issueWithGap()).missingItems).toBe(1);
		});
		it("keeps history out of future-only sync when it joins two halves", async () => {
			localRecords = [curated("watchlist:local", [], "watchlist")];
			remoteRecords = [
				{
					...curated("watchlist:trakt", ["12"], "watchlist"),
					remoteId: 1,
				},
			];
			await configureLists("inbound", "watchlist");
			const [entry] = await entries();
			await db.integrationConnection.updateMany({
				where: { userDid },
				data: { historyScope: "future" },
			});
			localRecords = [curated("watchlist:local", [], "watchlist")];
			await db.integrationEntry.deleteMany({
				where: { connectionId: entry.connectionId },
			});
			const half = {
				connectionId: entry.connectionId,
				kind: "watchlist",
				eligible: false,
				issue: "Unsupported",
			};
			await db.integrationEntry.createMany({
				data: [
					{
						...half,
						remoteKey: "watchlist:trakt",
						remoteBase: remoteRecords[0] as never,
					},
					{
						...half,
						localKey: "watchlist:local",
						localBase: localRecords[0] as never,
					},
				],
			});
			await tick();
			await tick();
			expect(await entries()).toHaveLength(1);
			expect(memberIds(localRecords[0])).toEqual([]);
		});
		it("holds a short List when the Opnshelf one has other items", async () => {
			localRecords = [curated("list:local", ["13"])];
			remoteRecords = [short(1, ["12"])];
			await configureLists("both");
			await tick();
			expect(memberIds(localRecords[0])).toEqual(["13"]);
			expect((await issues()).some((i) => i.missingItems)).toBe(true);
		});
	});
	it("retains a pending List transfer while its destination is unreadable", async () => {
		const previous = { ...curated("list:22", ["12"]), remoteId: 22 };
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [previous];
		await configureLists("outbound");
		const entry = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, remoteKey: previous.key },
		});
		localRecords = [curated("list:local", ["12", "13"])];
		const pending = {
			direction: "push",
			desired: localRecords[0],
			previous,
			source: localRecords[0],
		};
		await db.integrationEntry.update({
			where: { id: entry.id },
			data: { pending },
		});
		remoteRecords = [
			{
				...previous,
				value: null,
				unreadable: true,
				problem: "Trakt returned an incomplete List.",
			},
		];
		await tick();
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
		expect(
			(await db.integrationEntry.findUniqueOrThrow({ where: { id: entry.id } }))
				.pending,
		).toEqual(pending);
		remoteRecords = [previous];
		await afterRetryWait();
		await tick();
		expect(listValue(remoteRecords[0]).items.map((i) => i.mediaId)).toEqual([
			"12",
			"13",
		]);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	it("pairs default Favorites by role and keeps custom Lists separate", async () => {
		localRecords = [
			{
				...curated("favorites:local", ["12"], "favorites"),
				title: "Renamed locally",
			},
		];
		remoteRecords = [
			curated("favorites:trakt", ["12", "13"], "favorites"),
			curated("list:22", ["99"]),
		];
		await configureLists("inbound", "favorites");
		await tick();
		expect(localRecords).toHaveLength(1);
		expect(listValue(localRecords[0]).items.map((i) => i.mediaId)).toEqual([
			"12",
			"13",
		]);
		expect(localRecords[0].key).toBe("favorites:local");
		expect(
			await db.integrationEntry.count({
				where: { connection: { userDid }, kind: "list", eligible: true },
			}),
		).toBe(0);
	});
	it("requires a source choice for initial two-way Favorites differences", async () => {
		localRecords = [curated("favorites:local", ["12"], "favorites")];
		remoteRecords = [curated("favorites:trakt", ["13"], "favorites")];
		await configureLists("both", "favorites");
		await tick();
		expect(listValue(localRecords[0]).items.map((i) => i.mediaId)).toEqual([
			"12",
		]);
		expect((await service.status(userDid)).needsAttention).toBe(1);
	});
	const content = (
		kind: "note" | "library" | "review",
		key: string,
		text = "Source words",
	): SyncRecord => ({
		key,
		kind,
		mediaType: "movie",
		mediaId: "12",
		season: 0,
		episode: 0,
		title: "Fixture",
		visibility: kind === "note" ? "private" : "public",
		value: encodeContent(
			kind === "library"
				? { format: "dvd" }
				: {
						content:
							kind === "review" && text === "Source words"
								? "word ".repeat(200).trim()
								: text,
						spoiler: false,
					},
		),
		remoteId: 22,
	});
	async function configureContent(
		direction: "inbound" | "outbound" | "both",
		kind: "note" | "library" | "review",
		consent = true,
	) {
		await service.configure(userDid, {
			direction,
			watches: false,
			ratings: false,
			notes: kind === "note",
			library: kind === "library",
			reviews: kind === "review",
			contentPublicationConsent: consent,
			publicationConsent: false,
			historyScope: "all",
		});
		await tick();
	}
	it.each([
		["is still there", "same"],
		["was already deleted", "deleted"],
		["was edited", "edited"],
		["got another title", "renamed"],
	])(
		"keeps the Trakt Review when the linked Opnshelf Review %s",
		async (_when, now) => {
			localRecords = [
				content("review", "review:one"),
				content("review", "review:two"),
			];
			remoteRecords = [
				{ ...content("review", "review:42"), remoteId: 42 },
			] as SyncRecord[];
			await configureContent("both", "review");
			await tick();
			const issue = (await service.listIssues(userDid, {})).items.find(
				(i) => i.remote?.key === "review:42",
			);
			expect(issue?.candidates.map((c) => c.key)).toContain("review:one");
			if (!issue) throw new Error("Missing issue");
			const edited = content(
				"review",
				"review:one",
				"edited ".repeat(200).trim(),
			);
			localRecords = localRecords.flatMap((r) =>
				r.key !== "review:one" || now === "same"
					? [r]
					: now === "deleted"
						? []
						: [now === "edited" ? edited : { ...r, title: "My own title" }],
			);
			await service.resolveIssue(userDid, issue.id, {
				action: "link",
				candidateKey: "review:one",
			});
			await tick();
			await tick();
			expect(remoteRecords.find((r) => r.key === "review:42")?.value).toBe(
				content("review", "review:42").value,
			);
			expect(
				await db.integrationEntry.findUniqueOrThrow({
					where: { id: issue.id },
				}),
			).toMatchObject(
				now !== "same"
					? { linked: false, localKey: null, issue: LOCAL_CHANGED }
					: { linked: true, localKey: "review:one", issue: null },
			);
		},
	);
	it.each(["note", "library", "review"] as const)(
		"imports %s with a durable local identity and propagates linked deletions",
		async (kind) => {
			remoteRecords = [content(kind, `${kind}:22`)];
			await configureContent("inbound", kind);
			await tick();
			expect(localRecords).toHaveLength(1);
			expect(localRecords[0].key).toMatch(new RegExp(`^${kind}:`));
			remoteRecords = [];
			await tick();
			expect(localRecords).toEqual([]);
		},
	);
	it.each(["note", "library", "review"] as const)(
		"exports %s and propagates a linked local deletion",
		async (kind) => {
			localRecords = [content(kind, `${kind}:local`)];
			await configureContent("outbound", kind);
			await tick();
			expect(remoteRecords).toHaveLength(1);
			const linked = structuredClone(remoteRecords[0]);
			remoteApi.write.mockClear();
			localRecords = [];
			await tick();
			expect(remoteApi.write).toHaveBeenCalledWith(
				"fixture-access",
				linked,
				true,
			);
			expect(remoteRecords).toEqual([]);
			expect((await service.status(userDid)).needsAttention).toBe(0);
		},
	);
	it.each(["note", "review"] as const)(
		"names the %s when its outbound creation outcome is unknown",
		async (kind) => {
			localRecords = [content(kind, `${kind}:local`)];
			remoteApi.write.mockRejectedValueOnce(
				new Error("Connection interrupted"),
			);
			await configureContent("outbound", kind);
			await tick();
			const interrupted = await service.listIssues(userDid, {
				view: "attention",
			});
			await service.resolveIssue(userDid, interrupted.items[0].id, {
				action: "retry",
			});
			await tick();
			const issues = await service.listIssues(userDid, { view: "attention" });
			expect(JSON.stringify(issues.items)).toContain(
				`whether Trakt created this ${kind === "note" ? "Note" : "Review"}`,
			);
			expect(remoteRecords).toEqual([]);
		},
	);
	it("keeps short Reviews actionable without an uncertain creation intent", async () => {
		localRecords = [content("review", "review:short", "A short review")];
		await configureContent("outbound", "review");
		await tick();
		await tick();
		expect(remoteApi.write).not.toHaveBeenCalled();
		const issue = (await service.listIssues(userDid, { view: "attention" }))
			.items[0];
		expect(issue.issue).toContain("5 words");
		expect(issue.recovery).toBe("retry");
		expect(
			(await db.integrationEntry.findUniqueOrThrow({ where: { id: issue.id } }))
				.pending,
		).toBeNull();
	});
	const listComment = (): SyncRecord => ({
		...content("review", "review:22", "Loved it"),
		mediaType: "list",
		mediaId: null,
		noCounterpart: true,
		problem: "This attachment type has no Opnshelf equivalent.",
	});
	it.each(["inbound", "outbound", "both"] as const)(
		"does not ask about a Trakt comment on a List (%s)",
		async (direction) => {
			remoteRecords = [listComment()];
			await configureContent(direction, "review");
			await tick();
			await tick();
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(localRecords).toEqual([]);
			expect(remoteApi.write).not.toHaveBeenCalled();
		},
	);
	// What an older sync saved for a short comment.
	const heldComment =
		"This is a short Trakt comment, not a Review. It was preserved on Trakt; ignore it to keep it out of sync.";
	const holdComment = async (issue: string | null) => {
		const [remote] = remoteRecords;
		const { id } = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		await db.integrationEntry.create({
			data: {
				connectionId: id,
				kind: "review",
				remoteKey: remote.key,
				remoteBase: { ...remote, noCounterpart: true, problem: heldComment },
				eligible: true,
				issue,
			},
		});
	};
	it.each([
		["inbound", heldComment],
		["both", heldComment],
		["both", null],
	] as const)(
		"imports a short comment an older sync held (%s, issue: %s)",
		async (direction, issue) => {
			remoteRecords = [content("review", "review:22", "Loved it")];
			await configureContent(direction, "review");
			await db.integrationEntry.deleteMany({ where: ownedEntries(userDid) });
			await holdComment(issue);
			await tick();
			await tick();
			expect(localRecords).toHaveLength(1);
			expect(localRecords[0].value).toBe(remoteRecords[0].value);
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(remoteApi.write).not.toHaveBeenCalled();
		},
	);
	const heldReview =
		"Trakt classifies Reviews at 200 words. Shorter text stays in Opnshelf; no text was padded.";
	it("sends a short Review an older sync held", async () => {
		localRecords = [
			content("review", "review:mine", "Better than I had expected"),
		];
		await configureContent("outbound", "review");
		await db.integrationEntry.updateMany({
			where: ownedEntries(userDid),
			data: {
				issue: heldReview,
			},
		});
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});
	it.each([
		["outbound", false],
		["both", false],
		["both", true],
	] as const)(
		"links a held Review the User posted on Trakt themselves (%s, ignored: %s)",
		async (direction, ignored) => {
			const text = "Better than I had expected";
			localRecords = [content("review", "review:mine", text)];
			await configureContent(direction, "review");
			await db.integrationEntry.updateMany({
				where: ownedEntries(userDid),
				data: { issue: heldReview, ignored },
			});
			remoteRecords = [content("review", "review:22", text)];
			await tick();
			await tick();
			expect(remoteApi.write).not.toHaveBeenCalled();
			expect(localRecords).toHaveLength(1);
			expect(
				await db.integrationEntry.findMany({ where: ownedEntries(userDid) }),
			).toMatchObject([
				{
					localKey: "review:mine",
					remoteKey: "review:22",
					linked: true,
					ignored,
					issue: ignored ? heldReview : null,
				},
			]);
		},
	);
	it.each([null, "review:mine", "review:22"])(
		"pairs a held short comment with the same Opnshelf Review (ignored: %s)",
		async (ignoredKey) => {
			localRecords = [content("review", "review:mine")];
			remoteRecords = [];
			await configureContent("inbound", "review");
			await tick();
			remoteRecords = [content("review", "review:22")];
			await holdComment(null);
			if (ignoredKey)
				await db.integrationEntry.updateMany({
					where: ownedEntries(userDid, {
						OR: [{ localKey: ignoredKey }, { remoteKey: ignoredKey }],
					}),
					data: { ignored: true, issue: heldComment },
				});
			await tick();
			await tick();
			expect(localRecords).toHaveLength(1);
			const pair = {
				localKey: "review:mine",
				remoteKey: "review:22",
				linked: true,
			};
			expect(
				await db.integrationEntry.findMany({ where: ownedEntries(userDid) }),
			).toMatchObject([{ ...pair, ignored: Boolean(ignoredKey) }]);
			const { items } = await service.listIssues(userDid, { view: "ignored" });
			expect(items).toHaveLength(ignoredKey ? 1 : 0);
			if (!ignoredKey) return;
			// The User can still restore it, and nothing is left to choose.
			await service.resolveIssue(userDid, items[0].id, { action: "undo" });
			await service.resolveIssue(userDid, items[0].id, { action: "retry" });
			await tick();
			expect(
				await db.integrationEntry.findMany({ where: ownedEntries(userDid) }),
			).toMatchObject([{ ...pair, ignored: false, issue: null }]);
			expect(localRecords).toHaveLength(1);
		},
	);
	it("repairs legacy short-Review intents instead of asking for a missing version", async () => {
		localRecords = [content("review", "review:short", "A short review")];
		await configureContent("outbound", "review");
		const entry = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, kind: "review" },
		});
		await db.integrationEntry.update({
			where: { id: entry.id },
			data: {
				pending: {
					direction: "push",
					desired: localRecords[0],
					previous: null,
					source: localRecords[0],
				},
			},
		});
		await tick();
		expect(
			(await service.listIssues(userDid, { view: "attention" })).items[0],
		).toMatchObject({ recovery: "retry", remoteState: "missing" });
		expect(
			(await db.integrationEntry.findUniqueOrThrow({ where: { id: entry.id } }))
				.pending,
		).toBeNull();
		expect(remoteApi.write).not.toHaveBeenCalled();
	});
	it.each(["note", "review"] as const)(
		"adopts a uniquely confirmed %s after losing the creation acknowledgement",
		async (kind) => {
			localRecords = [content(kind, `${kind}:local`)];
			remoteApi.write.mockImplementationOnce(async (_token, desired) => {
				remoteRecords = [{ ...desired, key: `${kind}:77`, remoteId: 77 }];
				throw new Error("Acknowledgement lost");
			});
			await configureContent("outbound", kind);
			await tick();
			await tick();
			expect(remoteApi.write).toHaveBeenCalledTimes(1);
			expect(remoteRecords).toHaveLength(1);
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(
				await db.integrationEntry.findFirstOrThrow({
					where: { connection: { userDid }, kind },
				}),
			).toMatchObject({ remoteKey: `${kind}:77`, linked: true, pending: null });
		},
	);
	it("matches only same-kind content peers with the same parent and media family", async () => {
		remoteRecords = [
			{
				...content("note", "note:7"),
				remoteId: 7,
				remoteParentId: 42,
				mediaId: null,
			},
			{
				...content("note", "note:8"),
				remoteId: 8,
				remoteParentId: 42,
				mediaId: null,
			},
			{
				...content("note", "note:show"),
				remoteId: 9,
				remoteParentId: 42,
				mediaType: "show",
				mediaId: null,
			},
			{
				...content("note", "note:other"),
				remoteId: 10,
				remoteParentId: 99,
				mediaId: null,
			},
			{ ...watch("watch:7"), remoteId: 7, remoteParentId: 7, mediaId: null },
			{
				...watch("rating:7"),
				kind: "rating",
				value: 7,
				remoteId: 7,
				remoteParentId: 7,
				mediaId: null,
			},
			{
				...content("library", "library:7"),
				remoteId: 7,
				remoteParentId: 7,
				mediaId: null,
			},
			{
				...content("review", "review:42"),
				remoteId: 42,
				remoteParentId: 42,
				mediaId: null,
			},
		];
		await service.configure(userDid, {
			direction: "inbound",
			historyScope: "all",
			watches: true,
			ratings: true,
			notes: true,
			library: true,
			reviews: true,
			publicationConsent: true,
			contentPublicationConsent: true,
		});
		await tick();
		const entries = await db.integrationEntry.findMany({
			where: { connection: { userDid } },
		});
		const selected = entries.find((e) => e.remoteKey === "note:7");
		if (!selected) throw new Error("Missing Note issue");
		await service.resolveIssue(userDid, selected.id, {
			action: "match",
			mediaId: "99",
		});
		for (const entry of entries) {
			const actual = await db.integrationEntry.findUniqueOrThrow({
				where: { id: entry.id },
			});
			if (["note:7", "note:8"].includes(entry.remoteKey ?? ""))
				expect(actual).toMatchObject({
					remoteBase: { mediaId: "99" },
					eligible: true,
					issue: null,
				});
			else
				expect(actual).toMatchObject({
					remoteBase: entry.remoteBase,
					eligible: entry.eligible,
					issue: entry.issue,
				});
		}
	});
	it("requires new content consent even when Watch and List consent exist", async () => {
		await configureLists("inbound");
		await expect(configureContent("inbound", "note", false)).rejects.toThrow(
			"Notes, Library Items and Reviews may become public",
		);
	});
	it("keeps initial conflicting Notes for an explicit source choice", async () => {
		localRecords = [content("note", "note:local", "Local words")];
		remoteRecords = [content("note", "note:22", "Remote words")];
		await configureContent("both", "note");
		await tick();
		expect(localApi.write).not.toHaveBeenCalled();
		expect((await service.status(userDid)).needsAttention).toBe(1);
		const issues = await service.listIssues(userDid, { view: "attention" });
		expect(issues.items[0].opnshelf?.displayValue).toBe("Local words");
		expect(issues.items[0].remote?.displayValue).toBe("Remote words");
	});
	it("does not reuse a show's Note mapping for a movie with the same Trakt numeric ID", async () => {
		remoteRecords = [
			{
				...content("note", "note:22"),
				mediaType: "show",
				mediaId: "34",
				remoteParentId: 22,
			},
		];
		await configureContent("inbound", "note");
		await tick();
		remoteRecords.push({
			...content("note", "note:23"),
			mediaId: null,
			remoteId: 23,
			remoteParentId: 22,
		});
		await tick();
		expect(localRecords).toHaveLength(1);
		expect((await service.status(userDid)).needsAttention).toBe(1);
	});
	it("keeps ownership with a missing format visible without inventing a Library Item", async () => {
		remoteRecords = [
			{
				...content("library", "library:movie:22"),
				value: encodeContent({}),
				problem: "Trakt did not supply a supported ownership format.",
			},
		];
		await configureContent("inbound", "library");
		await tick();
		expect(localRecords).toEqual([]);
		expect((await service.status(userDid)).needsAttention).toBe(1);
	});
	it("requires fresh List publication consent even after Watch consent", async () => {
		await configure();
		await expect(
			service.configure(userDid, {
				direction: "both",
				watches: true,
				ratings: true,
				lists: true,
				publicationConsent: true,
				historyScope: "all",
			}),
		).rejects.toThrow("List contents may become public");
	});
	it("imports private custom Lists and follows their stable link through renames", async () => {
		remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
		await configureLists("inbound");
		await tick();
		expect(localRecords).toHaveLength(1);
		const identity = localRecords[0].key;
		remoteRecords[0] = {
			...remoteRecords[0],
			title: "Renamed",
			value: encodeList({
				...listValue(remoteRecords[0]),
				name: "Renamed",
				items: [membership("13"), membership("12")],
			}),
		};
		await tick();
		expect(localRecords).toHaveLength(1);
		expect(localRecords[0].key).toBe(identity);
		expect(listValue(localRecords[0]).name).toBe("Renamed");
		expect(listValue(localRecords[0]).items.map((i) => i.mediaId)).toEqual([
			"13",
			"12",
		]);
	});
	it("preserves unrelated memberships through one-way source edits and removals", async () => {
		localRecords = [curated("list:local", ["99"])];
		remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
		await configureLists("inbound");
		await tick();
		expect(listValue(localRecords[0]).items.map((i) => i.mediaId)).toEqual([
			"12",
			"99",
		]);
		localApi.write.mockClear();
		await tick();
		expect(localApi.write).not.toHaveBeenCalled();
		remoteRecords[0] = {
			...remoteRecords[0],
			value: encodeList({ ...listValue(remoteRecords[0]), items: [] }),
		};
		await tick();
		expect(listValue(localRecords[0]).items.map((i) => i.mediaId)).toEqual([
			"99",
		]);
	});
	it("requires a choice for initial two-way List differences, then updates the paired List", async () => {
		localRecords = [curated("list:local", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["13"]), remoteId: 22 }];
		await configureLists("both");
		await tick();
		expect(remoteApi.write).not.toHaveBeenCalled();
		const issues = await service.listIssues(userDid, {});
		expect(issues.items).toHaveLength(1);
		expect(issues.items[0].issue).toContain("List");
		expect(issues.items[0].candidates).toEqual([]);
		await service.resolveIssue(userDid, issues.items[0].id, {
			action: "opnshelf",
		});
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect(remoteRecords[0].key).toBe("list:22");
		expect(equivalent(remoteRecords[0], localRecords[0])).toBe(true);
	});
	it("propagates Trakt automatic watchlist removals as membership changes", async () => {
		localRecords = [curated("watchlist:local", ["12"], "watchlist")];
		remoteRecords = [curated("watchlist:trakt", ["12"], "watchlist")];
		await configureLists("inbound", "watchlist");
		await tick();
		remoteRecords = [curated("watchlist:trakt", [], "watchlist")];
		await tick();
		expect(localRecords).toHaveLength(1);
		expect(listValue(localRecords[0]).items).toEqual([]);
	});
	it("propagates a linked custom List deletion without deleting unrelated Lists", async () => {
		localRecords = [
			curated("list:local", ["12"]),
			{
				...curated("list:unrelated", ["99"]),
				title: "Other",
				value: encodeList({
					name: "Other",
					description: "",
					items: [membership("99")],
				}),
			},
		];
		remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
		await configureLists("inbound");
		await tick();
		remoteRecords = [];
		await tick();
		expect(localRecords.map((r) => r.key)).toEqual(["list:unrelated"]);
	});
	it("holds Watch sync when the Shelf is private", async () => {
		remoteRecords = [watch("remote-private")];
		await db.user.update({
			where: { did: userDid },
			data: { watchVisibility: "private" },
		});
		await configure();
		expect(remoteApi.snapshot).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
	});

	it("holds Watch sync while a privacy migration is pending", async () => {
		const job = await db.backgroundJob.create({
			data: { userDid, type: "watch_privacy" },
		});
		await db.watchPrivacyMigration.create({
			data: {
				jobId: job.id,
				userDid,
				sourceVisibility: "public",
				targetVisibility: "private",
			},
		});
		await configure();
		expect(remoteApi.snapshot).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
	});

	it("continues Ratings on a private Shelf when Watches are disabled", async () => {
		await db.user.update({
			where: { did: userDid },
			data: { watchVisibility: "private" },
		});
		localRecords = [watch("private-watch")];
		remoteRecords = [{ ...watch("rating:12"), kind: "rating", value: 8 }];
		await service.configure(userDid, {
			direction: "both",
			historyScope: "all",
			watches: false,
			ratings: true,
			publicationConsent: true,
		});
		await tick();
		await tick();
		expect(localApi.write).toHaveBeenCalledTimes(1);
		expect(remoteApi.write).not.toHaveBeenCalled();
	});
	it("waits for an account operation before reading or transferring history", async () => {
		await service.configure(userDid, {
			direction: "both",
			historyScope: "all",
			watches: true,
			ratings: true,
			publicationConsent: true,
		});
		await locks.run(userDid, async () => {
			await tick();
			expect(remoteApi.snapshot).not.toHaveBeenCalled();
		});
		await tick();
		expect(remoteApi.snapshot).toHaveBeenCalledTimes(1);
	});

	it("allows an interactive Watch while Trakt history is being fetched", async () => {
		await service.configure(userDid, {
			direction: "both",
			historyScope: "all",
			watches: true,
			ratings: true,
			publicationConsent: true,
		});
		let fetched!: () => void;
		let resume!: () => void;
		const fetching = new Promise<void>((resolve) => {
			fetched = resolve;
		});
		const held = new Promise<void>((resolve) => {
			resume = resolve;
		});
		remoteApi.snapshot.mockImplementationOnce(async () => {
			fetched();
			await held;
			return [];
		});
		const running = tick();
		await fetching;
		try {
			const coordinator = new WatchPrivacyCoordinator(
				db as unknown as PrismaService,
				locks,
			);
			await expect(
				coordinator.write(userDid, async () => "Watch saved"),
			).resolves.toBe("Watch saved");
		} finally {
			resume();
			await running;
		}
	});

	it("allows manual Watches during a stalled outbound transfer while blocking privacy and deletion", async () => {
		localRecords = [watch("local")];
		await configure("all", "outbound");
		const interactivePool = new Pool({
			connectionString: url,
			max: 1,
			query_timeout: 200,
			connectionTimeoutMillis: 1000,
		});
		const interactiveLocks = new WatchAccountLock(interactivePool);
		const coordinator = new WatchPrivacyCoordinator(
			db as unknown as PrismaService,
			interactiveLocks,
		);
		let started!: () => void;
		let resume!: () => void;
		const transferring = new Promise<void>((resolve) => {
			started = resolve;
		});
		const held = new Promise<void>((resolve) => {
			resume = resolve;
		});
		const write = remoteApi.write.getMockImplementation();
		if (!write) throw new Error("Missing fixture writer");
		remoteApi.write.mockImplementationOnce(async (...args) => {
			started();
			await held;
			return write(...args);
		});
		const running = tick();
		await transferring;
		try {
			await expect(
				coordinator.write(userDid, async () => {
					localRecords.push({
						...watch("manual-episode"),
						mediaType: "episode",
						mediaId: "110492",
						season: 1,
						episode: 1,
					});
					return "Watch saved";
				}),
			).resolves.toBe("Watch saved");
			await expect(
				coordinator.start(userDid, "private", false),
			).rejects.toThrow("Another Watch operation");
			const deleting = vi.fn(async () => undefined);
			await expect(interactiveLocks.run(userDid, deleting)).rejects.toThrow(
				"Another Watch operation",
			);
			expect(deleting).not.toHaveBeenCalled();
		} finally {
			resume();
			await running;
			await interactivePool.end();
		}
		await tick();
		expect(localRecords.map((r) => r.key)).toEqual(["local", "manual-episode"]);
		expect(remoteRecords).toHaveLength(2);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});

	it("serializes manual Watches on the local write mutex", async () => {
		const interactivePool = new Pool({
			connectionString: url,
			max: 1,
			query_timeout: 200,
			connectionTimeoutMillis: 1000,
		});
		const coordinator = new WatchPrivacyCoordinator(
			db as unknown as PrismaService,
			new WatchAccountLock(interactivePool, 200),
		);
		const write = vi.fn(async () => "second Watch");
		try {
			await locks.run(
				userDid,
				async () => {
					await expect(coordinator.write(userDid, write)).rejects.toThrow(
						"Another Watch operation",
					);
					expect(write).not.toHaveBeenCalled();
				},
				{ mode: "write" },
			);
			await expect(coordinator.write(userDid, write)).resolves.toBe(
				"second Watch",
			);
		} finally {
			await interactivePool.end();
		}
	});

	it("exports a manual edit on the next tick when it lands during outbound confirmation", async () => {
		localRecords = [watch("local")];
		await configure("all", "outbound");
		const coordinator = new WatchPrivacyCoordinator(
			db as unknown as PrismaService,
			locks,
		);
		const read = remoteApi.readForRecord.getMockImplementation();
		if (!read) throw new Error("Missing fixture reader");
		const edited = "2021-02-03T12:30:00.000Z";
		remoteApi.readForRecord.mockImplementationOnce(async (...args) => {
			await coordinator.write(userDid, async () => {
				localRecords = [{ ...localRecords[0], value: edited }];
			});
			return read(...args);
		});
		await tick();
		expect(localRecords[0].value).toBe(edited);
		expect(remoteRecords[0].value).not.toBe(edited);
		await tick();
		expect(localRecords[0].value).toBe(edited);
		expect(remoteRecords).toHaveLength(1);
		expect(remoteRecords[0].value).toBe(edited);
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});

	it("queues a manual Watch behind one transfer and replans without duplicating it", async () => {
		remoteRecords = [
			watch("watch:1"),
			{
				...watch("watch:2"),
				mediaType: "episode",
				mediaId: "110492",
				season: 1,
				episode: 1,
			},
		];
		await configure("all", "inbound");
		const coordinator = new WatchPrivacyCoordinator(
			db as unknown as PrismaService,
			locks,
		);
		const write = localApi.write.getMockImplementation();
		if (!write) throw new Error("Missing fixture writer");
		let manual: Promise<unknown> | undefined;
		localApi.write.mockImplementationOnce(async (...args) => {
			const result = await write(...args);
			const refusedConnectionReturned = new Promise<void>((resolve) => {
				lockPool.once("release", () => resolve());
			});
			manual = coordinator.write(userDid, async () => {
				localRecords.push({
					...remoteRecords[1],
					key: "manual-episode",
					rkey: "manual-episode",
				});
				return "Watch saved";
			});
			await refusedConnectionReturned;
			expect(lockPool.idleCount).toBe(1);
			expect(localRecords).toHaveLength(1);
			return result;
		});
		await tick();
		await expect(manual).resolves.toBe("Watch saved");
		expect(localApi.write).toHaveBeenCalledTimes(1);
		expect(localRecords).toHaveLength(2);
		expect((await service.status(userDid)).needsAttention).toBe(0);
		await tick();
		expect(localApi.write).toHaveBeenCalledTimes(1);
		expect(localRecords).toHaveLength(2);
	});

	it("replans when a manual Watch lands after the local snapshot", async () => {
		remoteRecords = [watch("watch:1")];
		await configure("all", "inbound");
		const coordinator = new WatchPrivacyCoordinator(
			db as unknown as PrismaService,
			locks,
		);
		const run = locks.run.bind(locks);
		let snapshots = 0;
		let added = false;
		localApi.snapshot.mockImplementation(async () => {
			snapshots++;
			return structuredClone(localRecords);
		});
		const spy = vi
			.spyOn(locks, "run")
			.mockImplementation(async (did, operation, options) => {
				const result = await run(did, operation, options);
				if (snapshots === 2 && !added) {
					added = true;
					await coordinator.write(userDid, async () => {
						localRecords.push({
							...remoteRecords[0],
							key: "manual-watch",
							rkey: "manual-watch",
						});
					});
				}
				return result;
			});
		try {
			await tick();
		} finally {
			spy.mockRestore();
			localApi.snapshot.mockImplementation(async () =>
				structuredClone(localRecords),
			);
		}
		expect(added).toBe(true);
		expect(localApi.write).not.toHaveBeenCalled();
		expect(remoteApi.write).not.toHaveBeenCalled();
		await tick();
		expect(localRecords).toHaveLength(1);
		expect(localApi.write).not.toHaveBeenCalled();
		expect((await service.status(userDid)).needsAttention).toBe(0);
	});

	it.each(["privacy", "deletion"])(
		"rechecks %s between transfers",
		async (change) => {
			remoteRecords = [
				watch("watch:1"),
				watch("watch:2", "2020-01-02T12:00:25.000Z"),
			];
			await configure("all", "inbound");
			const coordinator = new WatchPrivacyCoordinator(
				db as unknown as PrismaService,
				locks,
			);
			const run = locks.run.bind(locks);
			let transferred = false;
			const write = localApi.write.getMockImplementation();
			if (!write) throw new Error("Missing fixture writer");
			localApi.write.mockImplementationOnce(async (...args) => {
				const result = await write(...args);
				transferred = true;
				return result;
			});
			const spy = vi
				.spyOn(locks, "run")
				.mockImplementation(async (did, operation, options) => {
					const result = await run(did, operation, options);
					if (transferred) {
						transferred = false;
						if (change === "privacy")
							await coordinator.start(userDid, "private", false);
						else
							await run(userDid, async () =>
								db.backgroundJob.create({
									data: { userDid, type: "account_deletion", status: "queued" },
								}),
							);
					}
					return result;
				});
			try {
				await tick();
			} finally {
				spy.mockRestore();
			}
			expect(localApi.write).toHaveBeenCalledTimes(1);
			expect((await service.status(userDid)).needsAttention).toBe(0);
			const c = await db.integrationConnection.findFirstOrThrow({
				where: { userDid },
			});
			expect(c.lastError).toMatch(
				change === "privacy" ? /privacy change/ : /deletion/,
			);
		},
	);

	it("encrypts credentials, consumes authorization state once, and starts paused", async () => {
		const c = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(c.accessToken).not.toBe("fixture-access");
		expect(c.status).toBe("paused");
		const { url: authUrl } = await service.authorize(userDid, "web");
		const state = new URL(authUrl).searchParams.get("state") ?? "missing-state";
		await service.callback(state, "code");
		await expect(service.callback(state, "code")).resolves.toBe(
			"http://localhost:3000/integrations/trakt?provider=trakt&connection=failed",
		);
	});
	it("redirects callback errors to the trusted platform and consumes failed state", async () => {
		const { url } = await service.authorize(userDid, "mobile");
		const state = new URL(url).searchParams.get("state") ?? "";
		remoteApi.exchange.mockRejectedValueOnce(
			new Error("private provider failure"),
		);
		await expect(service.callback(state, "code")).resolves.toBe(
			"opnshelf://integrations/trakt?provider=trakt&connection=failed",
		);
		await expect(service.callback(state, "code")).resolves.toBe(
			"http://localhost:3000/integrations/trakt?provider=trakt&connection=failed",
		);
		const { url: expiredUrl } = await service.authorize(userDid, "mobile");
		const expired = new URL(expiredUrl).searchParams.get("state") ?? "";
		await db.authState.update({
			where: { key: `trakt:${expired}` },
			data: { expiresAt: new Date(0) },
		});
		await expect(service.callback(expired, "code")).resolves.toBe(
			"opnshelf://integrations/trakt?provider=trakt&connection=failed",
		);
	});
	it("returns to Onboarding when authorization starts there", async () => {
		const web = await service.authorize(userDid, "web", "onboarding");
		await expect(
			service.callback(
				new URL(web.url).searchParams.get("state") ?? "",
				undefined,
			),
		).resolves.toBe(
			"http://localhost:3000/onboarding?provider=trakt&connection=cancelled",
		);
		const mobile = await service.authorize(userDid, "mobile", "onboarding");
		await expect(
			service.callback(
				new URL(mobile.url).searchParams.get("state") ?? "",
				undefined,
			),
		).resolves.toBe(
			"opnshelf://onboarding?provider=trakt&connection=cancelled",
		);
	});
	it("disconnects for account deletion even when remote revocation fails", async () => {
		remoteApi.revoke.mockRejectedValueOnce(new Error("Trakt unavailable"));
		await service.disconnectForDeletion(userDid);
		const c = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(c).toMatchObject({
			status: "disconnected",
			accessToken: null,
			refreshToken: null,
			expiresAt: null,
		});
	});
	it("lets the User match a title whose Trakt TMDB ID does not exist", async () => {
		const dead = {
			...watch("watch:1"),
			mediaId: "404",
			remoteId: 42,
			remoteParentId: 42,
		};
		remoteRecords = [
			dead,
			{ ...dead, key: "watch:2", value: "2021-01-01T12:00:00.000Z" },
			{ ...watch("watch:healthy"), remoteId: 7, remoteParentId: 7 },
		];
		const write = localApi.write.getMockImplementation();
		if (!write) throw new Error("Missing local write fixture");
		localApi.write.mockImplementation(async (...args) => {
			if (args[2]?.mediaId === "404")
				throw new TmdbNotFoundError("Movie not found", 404);
			return write(...args);
		});
		try {
			await configure("all", "inbound");
			await tick();
			const issues = await service.listIssues(userDid, {});
			expect(issues.total).toBe(2);
			// Clients offer "Find the matching title" for a null ID.
			for (const item of issues.items)
				expect(item).toMatchObject({
					issue: expect.stringContaining("Find the matching title"),
					recovery: "retry",
					remote: { mediaId: null },
				});
			await service.resolveIssue(userDid, issues.items[0].id, {
				action: "match",
				mediaId: "99",
			});
			await tick();
			await tick();
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(localRecords.map((r) => r.mediaId).sort()).toEqual([
				"12",
				"99",
				"99",
			]);
			// Trakt keeps returning the rejected ID; the match must hold, also for
			// a later Watch of the same title.
			remoteRecords.push({
				...dead,
				key: "watch:3",
				value: "2022-01-01T12:00:00.000Z",
			});
			await tick();
			await tick();
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(localRecords.filter((r) => r.mediaId === "99")).toHaveLength(3);
			// An ID Trakt corrects itself is newer than the match.
			remoteRecords = remoteRecords.map((r) =>
				r.mediaId === "404" ? { ...r, mediaId: "55" } : r,
			);
			await tick();
			expect(localRecords.filter((r) => r.mediaId === "55")).toHaveLength(3);
			expect(remoteApi.write).not.toHaveBeenCalled();
		} finally {
			localApi.write.mockImplementation(write);
		}
	});
	describe("matching a TMDB ID that does not exist", () => {
		const dead: SyncRecord = {
			...watch("watch:1"),
			mediaId: "404",
			remoteId: 42,
			remoteParentId: 42,
		};
		const rejected = new Set<string>();
		let write: ReturnType<typeof localApi.write.getMockImplementation>;
		beforeEach(() => {
			rejected.clear();
			rejected.add("404");
			write = localApi.write.getMockImplementation();
			const original = write;
			if (!original) throw new Error("Missing local write fixture");
			localApi.write.mockImplementation(async (...args) => {
				if (rejected.has(args[2]?.mediaId ?? ""))
					throw new TmdbNotFoundError("Movie not found", 404);
				return original(...args);
			});
		});
		afterEach(() => {
			if (write) localApi.write.mockImplementation(write);
		});
		const issueFor = async (remoteKey: string) =>
			db.integrationEntry.findFirstOrThrow({
				where: { ...ownedEntries(userDid), remoteKey },
			});
		const match = async (remoteKey: string, mediaId: string) =>
			service.resolveIssue(userDid, (await issueFor(remoteKey)).id, {
				action: "match",
				mediaId,
			});

		it.each(["watch:1", "watch:2"])(
			"keeps each Watch's own match for a shared rejected ID (%s first)",
			async (first) => {
				const second = first === "watch:1" ? "watch:2" : "watch:1";
				remoteRecords = [{ ...dead, key: first }];
				await configure("all", "inbound");
				await tick();
				await match(first, "99");
				await tick();
				rejected.add("99");
				remoteRecords.push({
					...dead,
					key: second,
					value: "2021-01-01T12:00:00.000Z",
				});
				await tick();
				await tick();
				await match(second, "88");
				await tick();
				await tick();
				expect((await service.status(userDid)).needsAttention).toBe(0);
				expect(localRecords.map((r) => r.mediaId).sort()).toEqual(["88", "99"]);
			},
		);
		it("reuses the match for the rejected ID a later Watch carries", async () => {
			rejected.add("405");
			remoteRecords = [dead];
			await configure("all", "inbound");
			await tick();
			await match("watch:1", "99");
			await tick();
			remoteRecords.push({
				...dead,
				key: "watch:2",
				mediaId: "405",
				value: "2021-01-01T12:00:00.000Z",
			});
			await tick();
			await tick();
			await match("watch:2", "88");
			await tick();
			remoteRecords.push({
				...dead,
				key: "watch:3",
				mediaId: "405",
				value: "2022-01-01T12:00:00.000Z",
			});
			await tick();
			await tick();
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(localRecords.map((r) => r.mediaId).sort()).toEqual([
				"88",
				"88",
				"99",
			]);
		});
		it("leaves an unlinked Rating of the title on the provider's ID", async () => {
			remoteRecords = [dead];
			await configure("all", "inbound");
			await tick();
			const rating: SyncRecord = {
				...dead,
				key: "rating:1",
				kind: "rating",
				value: 8,
			};
			const { connectionId } = await issueFor("watch:1");
			await db.integrationEntry.create({
				data: {
					connectionId,
					kind: "rating",
					remoteKey: rating.key,
					remoteBase: rating as never,
					eligible: true,
				},
			});
			await match("watch:1", "99");
			expect((await issueFor("rating:1")).remoteBase).toEqual(rating);
		});
		it("keeps ownership of a Watch left behind under the rejected ID", async () => {
			remoteRecords = [dead];
			await configure("all", "both");
			await tick();
			localRecords = [
				{ ...dead, key: "movie:local-watch:1", rkey: "local-watch:1" },
			];
			await match("watch:1", "99");
			await tick();
			await tick();
			expect(localRecords.map((r) => r.mediaId)).toEqual(["99"]);
			expect(
				await db.integrationEntry.count({ where: ownedEntries(userDid) }),
			).toBe(1);
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(remoteApi.write).not.toHaveBeenCalled();
		});
		it("corrects a linked Watch whose Trakt ID changes to a rejected one", async () => {
			remoteRecords = [{ ...dead, mediaId: "12" }];
			await configure("all", "both");
			await tick();
			expect(localRecords.map((r) => r.mediaId)).toEqual(["12"]);
			remoteRecords = [dead];
			await tick();
			const issues = await service.listIssues(userDid, {});
			expect(issues.items).toMatchObject([
				{
					issue: expect.stringContaining("Find the matching title"),
					remote: { mediaId: null },
				},
			]);
			await match("watch:1", "99");
			await tick();
			await tick();
			expect(localRecords.map((r) => r.mediaId)).toEqual(["99"]);
			expect((await service.status(userDid)).needsAttention).toBe(0);
			expect(remoteApi.write).not.toHaveBeenCalled();
		});
		it("rejects a second choice from a screen opened before the first", async () => {
			remoteRecords = [
				dead,
				{ ...dead, key: "watch:2", value: "2021-01-01T12:00:00.000Z" },
			];
			await configure("all", "inbound");
			await tick();
			await match("watch:1", "99");
			await expect(match("watch:1", "88")).rejects.toThrow("already matched");
			await expect(match("watch:2", "88")).rejects.toThrow("already matched");
			await tick();
			expect(localRecords.map((r) => r.mediaId)).toEqual(["99", "99"]);
		});
	});
	it("does not remap a movie when a show has the same Trakt parent ID", async () => {
		remoteRecords = [
			{
				...watch("watch:movie"),
				mediaId: null,
				remoteId: 42,
				remoteParentId: 42,
			},
			{
				...watch("watch:episode"),
				mediaType: "episode",
				mediaId: null,
				season: 1,
				episode: 1,
				remoteId: 77,
				remoteParentId: 42,
			},
		];
		await configure("all");
		const movie = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, remoteKey: "watch:movie" },
		});
		const episode = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, remoteKey: "watch:episode" },
		});
		await service.resolveIssue(userDid, episode.id, {
			action: "match",
			mediaId: "99",
		});
		expect(
			await db.integrationEntry.findUniqueOrThrow({ where: { id: movie.id } }),
		).toMatchObject({
			remoteBase: movie.remoteBase,
			eligible: true,
			issue: movie.issue,
		});
		expect(
			await db.integrationEntry.findUniqueOrThrow({
				where: { id: episode.id },
			}),
		).toMatchObject({ remoteBase: { mediaId: "99" }, eligible: true });
	});
	it("confirms outbound writes with a scoped read and retains unrelated snapshot records", async () => {
		localRecords = [watch("local:1")];
		remoteRecords = [{ ...watch("watch:unrelated"), mediaId: "999" }];
		await configure("all", "outbound");
		remoteApi.snapshot.mockClear();
		await tick();
		expect(remoteApi.snapshot).toHaveBeenCalledTimes(1);
		expect(remoteApi.readForRecord).toHaveBeenCalledTimes(1);
		const c = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(c.remoteSnapshot).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ key: "watch:unrelated" }),
				expect.objectContaining({ mediaId: "12" }),
			]),
		);
	});

	it("exports ten Watches per full read and retains the confirmed cache between transfers", async () => {
		localRecords = Array.from({ length: 25 }, (_, i) =>
			watch(`local:${i}`, new Date(Date.UTC(2020, 0, i + 1)).toISOString()),
		);
		await configure("all", "outbound");
		remoteApi.snapshot.mockClear();
		await tick();
		expect(remoteApi.snapshot).toHaveBeenCalledTimes(1);
		expect(remoteRecords).toHaveLength(10);
		expect(await service.status(userDid)).toMatchObject({
			remaining: 15,
			progress: 40,
		});
		const connection = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(connection.remoteSnapshot).toHaveLength(10);
		expect(
			localApi.snapshot.mock.calls
				.slice(2)
				.every((args) => args[2]?.has("watch")),
		).toBe(true);
		await tick();
		expect(remoteRecords).toHaveLength(20);
		await tick();
		expect(remoteRecords).toHaveLength(25);
		expect(await service.status(userDid)).toMatchObject({ remaining: 0 });
		expect(
			await db.integrationEntry.count({
				where: { connectionId: connection.id, linked: true },
			}),
		).toBe(25);
	});

	it("preserves same-minute duplicates when batching outbound Watches", async () => {
		localRecords = [watch("local:first"), watch("local:duplicate")];
		await configure("all", "outbound");
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect(localRecords).toHaveLength(2);
		expect(
			await db.integrationEntry.count({
				where: ownedEntries(userDid, {
					issue: { contains: "cannot represent another Watch" },
				}),
			}),
		).toBe(1);
	});

	it("replans without overwriting a destination changed between outbound transfers", async () => {
		localRecords = [
			watch("local:first"),
			{ ...watch("local:second"), mediaId: "13" },
		];
		remoteRecords = localRecords.map((r, i) => ({ ...r, key: `watch:${i}` }));
		await configure("all", "both");
		localRecords = localRecords.map((r) => ({
			...r,
			value: "2022-01-01T00:00:00Z",
		}));
		const write = remoteApi.write.getMockImplementation();
		if (!write) throw new Error("Missing fixture write");
		remoteApi.write.mockImplementationOnce(async (...args) => {
			await write(...args);
			const second = remoteRecords.find((r) => r.mediaId === "13");
			if (second) second.value = "2023-01-01T00:00:00Z";
		});
		await tick();
		expect(remoteRecords.find((r) => r.mediaId === "13")?.value).toBe(
			"2023-01-01T00:00:00Z",
		);
		const c = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(c.lastError).toContain("changed during transfer");
		expect(c.remoteReadAt).toBeNull();
		await tick();
		expect(
			await db.integrationEntry.count({
				where: ownedEntries(userDid, {
					issue: { contains: "Both services changed" },
				}),
			}),
		).toBe(1);
	});

	it("paginates persisted conflicts without loading the entire issue queue", async () => {
		localRecords = Array.from({ length: 25 }, (_, i) => ({
			...watch(`local:${i}`),
			kind: "rating" as const,
			mediaId: String(i + 1),
			value: 8,
		}));
		remoteRecords = localRecords.map((r, i) => ({
			...r,
			key: `rating:${i}`,
			value: 9,
		}));
		await configure("all", "both");
		await tick();
		const page = await service.listIssues(userDid, { page: 2, pageSize: 10 });
		expect(page).toMatchObject({
			page: 2,
			total: 25,
			totalPages: 3,
			hasNextPage: true,
		});
		expect(page.items).toHaveLength(10);
		const last = await service.listIssues(userDid, { page: 99, pageSize: 10 });
		expect(last).toMatchObject({ page: 3, total: 25, hasNextPage: false });
		expect(last.items).toHaveLength(5);
	});

	it("counts and filters groups, and keeps the open item when others leave", async () => {
		await configure();
		const { id: connectionId } =
			await db.integrationConnection.findFirstOrThrow({ where: { userDid } });
		const linked = { linked: true, issue: "Choose which watch date to keep." };
		const rows = [
			{ kind: "watch", localKey: "l1", remoteKey: "r1", ...linked },
			// Only one side is left, so a choice for all Watch dates skips it.
			{ kind: "watch", localKey: "l2", ...linked },
			{
				kind: "rating",
				issue: "Both services have different Ratings. Choose which to use.",
			},
			{ kind: "rating", issue: "This item could not sync. Retry when ready." },
			{ kind: "favorites", issue: "Choose which version to keep." },
		];
		const ids: string[] = [];
		for (const [i, row] of rows.entries())
			ids.push(
				(
					await db.integrationEntry.create({
						data: { connectionId, createdAt: new Date(i + 1), ...row },
					})
				).id,
			);
		const one = { pageSize: 1 };
		expect(await service.listIssues(userDid, one)).toMatchObject({
			total: 5,
			groups: { watchDates: 1, ratings: 1, lists: 1, other: 2 },
		});
		const other = await service.listIssues(userDid, { group: "other" });
		expect(other.items.map((item) => item.id)).toEqual([ids[1], ids[3]]);
		expect(other).toMatchObject({ total: 2, groups: { ratings: 1 } });
		await service.resolveIssue(userDid, ids[0], { action: "ignore" });
		const open = { ...one, page: 3, itemId: ids[2] };
		expect(await service.listIssues(userDid, open)).toMatchObject({
			page: 2,
			items: [{ id: ids[2] }],
		});
		await service.resolveIssue(userDid, ids[2], { action: "ignore" });
		// The open item left, so the requested page answers.
		expect(await service.listIssues(userDid, open)).toMatchObject({
			page: 3,
			items: [{ id: ids[4] }],
		});
		await expect(
			service.resolveIssue(userDid, ids[0], {
				action: "undo",
				applyToAll: true,
				expectedCount: 3,
			}),
		).rejects.toThrow("covers 2 items instead of 3");
		await service.resolveIssue(userDid, ids[0], {
			action: "undo",
			applyToAll: true,
			expectedCount: 2,
		});
		expect(await service.status(userDid)).toMatchObject({
			needsAttention: 5,
			ignored: 0,
		});
		// It would settle the other Rating and leave the one on screen.
		await expect(
			service.resolveIssue(userDid, ids[3], {
				action: "remote",
				allRatings: true,
			}),
		).rejects.toThrow("only available for Rating conflicts");
	});

	it("refuses a choice for all Ratings when another conflict took the place of one", async () => {
		await configure();
		const { id: connectionId } =
			await db.integrationConnection.findFirstOrThrow({ where: { userDid } });
		const conflict = (key: string) =>
			db.integrationEntry.create({
				data: {
					connectionId,
					kind: "rating",
					localKey: `local:${key}`,
					remoteKey: `remote:${key}`,
					linked: true,
					eligible: true,
					issue: "Both services have different Ratings. Choose which to use.",
				},
			});
		const [kept, settled] = [await conflict("1"), await conflict("2")];
		const ratings = { group: "ratings" as const };
		const { selection } = await service.listIssues(userDid, ratings);
		await db.integrationEntry.delete({ where: { id: settled.id } });
		await conflict("3");
		const all = {
			action: "remote" as const,
			allRatings: true,
			expectedCount: 2,
		};
		await expect(
			service.resolveIssue(userDid, kept.id, { ...all, selection }),
		).rejects.toThrow("changed after they were shown");
		const now = await service.listIssues(userDid, ratings);
		await service.resolveIssue(userDid, kept.id, {
			...all,
			selection: now.selection,
		});
		expect((await service.listIssues(userDid, ratings)).total).toBe(0);
	});

	it("shows the description, notes and order that differ between Lists", async () => {
		const list = (key: string, description: string, ids: string[]) => {
			const record = curated(key, ids);
			const value = JSON.parse(String(record.value));
			return {
				...record,
				value: JSON.stringify({
					...value,
					description,
					items: value.items.map((item: { mediaId: string }) => ({
						...item,
						notes: item.mediaId === "990012" ? description : "",
					})),
				}),
			};
		};
		localRecords = [list("list:local", "Mine", ["990012", "990013"])];
		remoteRecords = [
			{ ...list("list:22", "", ["990013", "990012"]), remoteId: 22 },
		];
		await configureLists("both");
		await tick();
		const [shown] = (await service.listIssues(userDid, {})).items;
		expect(shown.listComparison).toMatchObject({
			onlyOpnshelf: [],
			onlyRemote: [],
			changes: ["description", "notes", "order"],
			opnshelf: {
				description: "Mine",
				notes: [{ title: "Movie 990012", note: "Mine" }],
				order: ["Movie 990012", "Movie 990013"],
			},
			remote: {
				description: "",
				notes: [{ title: "Movie 990012", note: "" }],
				order: ["Movie 990013", "Movie 990012"],
			},
		});
		// Clients from before the comparison show only this line.
		expect(shown.opnshelf?.displayValue).toContain("movie 990012 (Mine)");
		expect(shown.opnshelf?.summary).not.toContain("990012");
	});

	it("names what differs between Lists and what either choice removes", async () => {
		await db.movie.upsert({
			where: { movieId: "990012" },
			create: { movieId: "990012", title: "Stored", releaseYear: 1995 },
			update: {},
		});
		localApi.titles.mockResolvedValue(
			new Map([["movie:990014", { title: "Looked up", year: null }]]),
		);
		localRecords = [curated("list:local", ["990012", "990013"])];
		remoteRecords = [
			{ ...curated("list:22", ["990014", "990013"]), remoteId: 22 },
		];
		await configureLists("both");
		await tick();
		const [shown] = (await service.listIssues(userDid, {})).items;
		expect(shown.listComparison).toEqual({
			onlyOpnshelf: ["Stored (1995)"],
			onlyRemote: ["Looked up"],
			inBoth: ["Movie 990013"],
			changes: [],
			opnshelf: { notes: [], order: [] },
			remote: { notes: [], order: [] },
			removedFromOpnshelf: ["Stored (1995)"],
			removedFromRemote: ["Looked up"],
		});
		await service.resolveIssue(userDid, shown.id, {
			action: "remote",
			opnshelfVersion: shown.opnshelfVersion,
			remoteVersion: shown.remoteVersion,
		});
		await tick();
		expect(memberIds(localRecords[0])).toEqual(["990014", "990013"]);
		await db.movie.delete({ where: { movieId: "990012" } });
	});

	it("imports a Watch once and follows a linked remote deletion without echo writes", async () => {
		remoteRecords = [watch("watch:1")];
		await configure();
		await tick();
		expect(localRecords).toHaveLength(1);
		await tick();
		expect(localApi.write).toHaveBeenCalledTimes(1);
		expect(remoteApi.write).not.toHaveBeenCalled();
		remoteRecords = [];
		await tick();
		expect(localRecords).toHaveLength(0);
	});
	it("reports catch-up progress while a large inbound history transfers", async () => {
		remoteRecords = Array.from({ length: 25 }, (_, i) =>
			watch(`watch:${i}`, new Date(Date.UTC(2020, 0, i + 1)).toISOString()),
		);
		await configure("all", "inbound");
		await tick();
		const first = await service.status(userDid);
		expect(first).toMatchObject({
			remaining: 15,
			catchUpTotal: 25,
			progress: 40,
			catchUpStartedAt: expect.any(String),
		});
		await tick();
		expect(await service.status(userDid)).toMatchObject({
			remaining: 5,
			catchUpTotal: 25,
			progress: 80,
			catchUpStartedAt: first.catchUpStartedAt,
		});
		await tick();
		const done = await service.status(userDid);
		expect(localRecords).toHaveLength(25);
		expect(done.remaining).toBe(0);
		expect(done.progress).toBeUndefined();
		expect(done.catchUpTotal).toBeUndefined();
		expect(done.catchUpStartedAt).toBeUndefined();
	});
	it("does not reuse a backlog clock after a legacy worker catches up", async () => {
		remoteRecords = Array.from({ length: 25 }, (_, i) =>
			watch(`watch:${i}`, new Date(Date.UTC(2020, 0, i + 1)).toISOString()),
		);
		await configure("all", "inbound");
		await tick();
		expect((await service.status(userDid)).catchUpStartedAt).toEqual(
			expect.any(String),
		);

		// A pre-migration worker writes progress without knowing about the clock.
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { remaining: 0, remainingTotal: 0 },
		});
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { remaining: 15, remainingTotal: 25 },
		});
		const second = await service.status(userDid);
		expect(second.remaining).toBe(15);
		expect(second.catchUpStartedAt).toBeUndefined();
	});
	it("does not restore a drained backlog clock from a pre-lease connection snapshot", async () => {
		remoteRecords = Array.from({ length: 25 }, (_, i) =>
			watch(`watch:${i}`, new Date(Date.UTC(2020, 0, i + 1)).toISOString()),
		);
		await configure("all", "inbound");
		await tick();
		const oldClock = new Date("2020-01-01T00:00:00Z");
		const stale = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(stale.remaining).toBe(15);
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { remaining: 0, remainingTotal: 0 },
		});

		const selection = vi
			.spyOn(db.integrationConnection, "findFirst")
			.mockResolvedValueOnce({
				...stale,
				catchUpStartedAt: oldClock,
				remoteReadAt: null,
			});
		try {
			await tick();
		} finally {
			selection.mockRestore();
		}
		const status = await service.status(userDid);
		expect(status.remaining).toBe(5);
		expect(status.catchUpStartedAt).toEqual(expect.any(String));
		expect(status.catchUpStartedAt).not.toBe(oldClock.toISOString());
	});
	it("leaves historical pairing issues outside future-only sync until a record changes", async () => {
		localRecords = [
			{
				...watch("episode:old", "2026-10-17T21:36:00Z"),
				mediaType: "episode",
				season: 2,
				episode: 2,
			},
		];
		remoteRecords = [
			{ ...localRecords[0], key: "watch:old", value: "2026-10-17T21:37:00Z" },
		];
		await configure("future");
		await tick();
		expect((await service.listIssues(userDid, {})).total).toBe(0);
		expect((await service.status(userDid)).needsAttention).toBe(0);
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
		const excluded = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, localKey: "episode:old" },
		});
		await expect(
			service.resolveIssue(userDid, excluded.id, {
				action: "link",
				candidateKey: "watch:old",
			}),
		).rejects.toThrow("outside your sync scope");
		localRecords[0].value = "2026-10-17T21:38:00Z";
		await tick();
		expect((await service.listIssues(userDid, {})).total).toBe(1);
		expect((await service.status(userDid)).needsAttention).toBe(1);
		expect(remoteApi.write).not.toHaveBeenCalled();
	});
	it.each([
		["local", "inbound"],
		["local", "both"],
		["remote", "outbound"],
		["remote", "both"],
	] as const)(
		"keeps excluded paired history inert after a %s deletion in %s sync",
		async (side, direction) => {
			localRecords = [watch("local:excluded")];
			remoteRecords = [watch("watch:excluded")];
			await configure("future", direction);
			const entry = await db.integrationEntry.findFirstOrThrow({
				where: { connection: { userDid } },
			});
			expect(entry).toMatchObject({
				eligible: false,
				linked: false,
				localKey: "local:excluded",
				remoteKey: "watch:excluded",
			});
			if (side === "local") localRecords = [];
			else remoteRecords = [];
			await tick();
			await tick();
			expect(localRecords).toHaveLength(side === "local" ? 0 : 1);
			expect(remoteRecords).toHaveLength(side === "remote" ? 0 : 1);
			expect(localApi.write).not.toHaveBeenCalled();
			expect(remoteApi.write).not.toHaveBeenCalled();
			expect(
				await db.integrationEntry.findUniqueOrThrow({
					where: { id: entry.id },
				}),
			).toMatchObject({ eligible: false, linked: false });
		},
	);
	it("maps an excluded title peer without importing its historical Watch", async () => {
		remoteRecords = [
			{
				...watch("watch:old"),
				mediaId: null,
				remoteId: 42,
				remoteParentId: 42,
			},
		];
		await configure("future");
		const old = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid } },
		});
		remoteRecords.push({
			...remoteRecords[0],
			key: "watch:new",
			value: "2026-10-20T00:00:00Z",
		});
		await tick();
		const issues = await service.listIssues(userDid, {});
		expect(issues.total).toBe(1);
		await service.resolveIssue(userDid, issues.items[0].id, {
			action: "match",
			mediaId: "12",
		});
		expect(
			await db.integrationEntry.findUniqueOrThrow({ where: { id: old.id } }),
		).toMatchObject({
			remoteBase: { mediaId: "12" },
			eligible: false,
			issue: old.issue,
		});
		await tick();
		await tick();
		expect(localRecords).toHaveLength(1);
		expect(localRecords[0].value).toBe("2026-10-20T00:00:00Z");
		expect(remoteApi.write).not.toHaveBeenCalled();
	});
	it("preserves both dates for a legacy manually linked future-only Watch", async () => {
		localRecords = [watch("local:old", "2026-10-17T21:36:00Z")];
		remoteRecords = [watch("watch:old", "2026-10-17T21:37:00Z")];
		await configure("future");
		await db.integrationEntry.deleteMany({
			where: { connection: { userDid } },
		});
		const connection = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		const entry = await db.integrationEntry.create({
			data: {
				connectionId: connection.id,
				kind: "watch",
				localKey: localRecords[0].key,
				remoteKey: remoteRecords[0].key,
				localBase: localRecords[0],
				remoteBase: remoteRecords[0],
				linked: true,
				eligible: true,
				issue: "Choose which watch date to keep.",
			},
		});
		await expect(
			service.resolveIssue(userDid, entry.id, { action: "opnshelf" }),
		).rejects.toThrow("outside your sync scope");
		await tick();
		expect((await service.listIssues(userDid, {})).total).toBe(0);
		expect(localRecords[0].value).toBe("2026-10-17T21:36:00Z");
		expect(remoteRecords[0].value).toBe("2026-10-17T21:37:00Z");
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
		localRecords[0].value = "2026-10-17T21:39:00Z";
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect(equivalent(remoteRecords[0], localRecords[0])).toBe(true);
	});
	it("persists new history baselines once on the initial comparison", async () => {
		localRecords = Array.from({ length: 500 }, (_, i) => ({
			...watch(`movie:${i}`),
			mediaId: String(i),
		}));
		const updates = vi.spyOn(db.integrationEntry, "update");
		try {
			await configure("future");
			expect(updates).not.toHaveBeenCalled();
			expect(
				await db.integrationEntry.count({
					where: { ...ownedEntries(userDid), eligible: false },
				}),
			).toBe(localRecords.length);
			const saved = await db.integrationEntry.findFirstOrThrow({
				where: { ...ownedEntries(userDid), localKey: localRecords[0].key },
			});
			expect(saved.localBase).toEqual(localRecords[0]);
		} finally {
			updates.mockRestore();
		}
	});
	it("exports historical future additions and leaves the initial history excluded", async () => {
		localRecords = [watch("movie:old")];
		await configure("future");
		await tick();
		expect(remoteRecords).toHaveLength(0);
		localRecords.push(watch("movie:new", "1990-01-01T00:00:00Z"));
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect(equivalent(remoteRecords[0], localRecords[1])).toBe(true);
	});
	it("keeps a not-yet-synced future addition in scope when settings are saved again", async () => {
		localRecords = [watch("movie:old")];
		await configure("future");
		await tick();
		localRecords.push(watch("movie:new", "1990-01-01T00:00:00Z"));
		// Discover the addition without transferring it, then save settings.
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { status: "paused" },
		});
		await service["discover"](
			await db.integrationConnection.findFirstOrThrow({ where: { userDid } }),
			localRecords,
			[],
		);
		await configure("future");
		await tick();
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect(equivalent(remoteRecords[0], localRecords[1])).toBe(true);
	});
	it("keeps initial Rating conflicts pending until the user chooses", async () => {
		localRecords = [{ ...watch("rating:one"), kind: "rating", value: 7 }];
		remoteRecords = [{ ...watch("rating:remote"), kind: "rating", value: 9 }];
		await configure();
		await tick();
		const issues = await service.listIssues(userDid, {});
		expect(issues.total).toBe(1);
		expect(remoteApi.write).not.toHaveBeenCalled();
		await service.resolveIssue(userDid, issues.items[0].id, {
			action: "opnshelf",
		});
		await tick();
		expect(remoteRecords[0].value).toBe(7);
	});
	it("does not interpret an incomplete remote read as deletion", async () => {
		remoteRecords = [watch("watch:1")];
		await configure();
		await tick();
		remoteApi.snapshot.mockRejectedValueOnce(
			new TraktSyncError("incomplete page"),
		);
		await tick();
		expect(localRecords).toHaveLength(1);
		expect((await service.status(userDid)).lastError).toContain("incomplete");
	});
	it("keeps a failure episode across retries and starts a new one after recovery", async () => {
		await configure();
		await tick();
		const failingSince = async () =>
			(
				await db.integrationConnection.findFirstOrThrow({
					where: { userDid },
				})
			).failingSince;
		const fail = async () => {
			remoteApi.snapshot.mockRejectedValueOnce(
				new TraktSyncError("Trakt is unavailable."),
			);
			await tick();
		};
		await fail();
		const first = await failingSince();
		expect(first).toBeInstanceOf(Date);
		await fail();
		expect(await failingSince()).toEqual(first);
		await tick();
		await fail();
		expect((await failingSince())?.getTime()).toBeGreaterThan(
			first?.getTime() ?? Infinity,
		);
	});
	it("logs why a Sync run failed, without internal exception messages", async () => {
		const warn = vi
			.spyOn(Logger.prototype, "warn")
			.mockImplementation(() => {});
		await configure();
		await tick();
		const response = {
			responseFormat: "json" as const,
			cloudflare: false,
			challenge: true,
			cloudflareRay: "0123456789abcdef-XYZ",
		};
		remoteApi.snapshot.mockRejectedValueOnce(
			new TraktSyncError("Trakt pagination was incomplete.", 0, 30, response),
		);
		await tick();
		remoteApi.snapshot.mockRejectedValueOnce(
			new TypeError("private-token in a stack"),
		);
		await tick();
		const logged = warn.mock.calls
			.map(([message]) => String(message))
			.filter((message) => message.includes("Sync run failed"))
			.map((message) => JSON.parse(message));
		const connection = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		expect(logged).toEqual([
			{
				message: "Trakt Sync run failed",
				connectionId: connection.id,
				category: "provider",
				error: "Trakt pagination was incomplete.",
				status: 0,
				retrySeconds: 30,
				response,
			},
			expect.objectContaining({
				connectionId: connection.id,
				category: "internal",
				error: "TypeError",
				retrySeconds: 60,
			}),
		]);
		expect(JSON.stringify(logged)).not.toContain("private-token");
		warn.mockRestore();
	});
	it("recovers an uncertain outbound write without a duplicate Watch", async () => {
		localRecords = [watch("movie:one")];
		await configure();
		remoteApi.write.mockImplementationOnce(async (_token, record) => {
			remoteRecords.push({ ...record, key: "watch:lost-ack" });
			throw new Error("Lost acknowledgement");
		});
		await tick();
		await afterRetryWait();
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect(remoteApi.write).toHaveBeenCalledTimes(1);
		expect((await service.listIssues(userDid, {})).total).toBe(0);
	});
	it("waits before retrying a failed transfer automatically", async () => {
		localRecords = [watch("movie:one")];
		await configure();
		remoteApi.write.mockRejectedValueOnce(new Error("Request interrupted"));
		await tick();
		expect(remoteApi.write).toHaveBeenCalledTimes(1);
		expect((await service.listIssues(userDid, {})).total).toBe(1);
		await tick();
		expect(remoteApi.write).toHaveBeenCalledTimes(1);
		expect((await service.listIssues(userDid, {})).total).toBe(1);
		await afterRetryWait();
		await tick();
		expect(remoteApi.write).toHaveBeenCalledTimes(2);
		expect(remoteRecords).toHaveLength(1);
		expect((await service.listIssues(userDid, {})).total).toBe(0);
	});
	it("checks an idle connection less often than one with work", async () => {
		localRecords = [watch("movie:one")];
		await configure();
		await tick();
		const nextRun = async () =>
			(
				await db.integrationConnection.findFirstOrThrow({ where: { userDid } })
			).nextRunAt.getTime() - Date.now();
		expect(remoteRecords).toHaveLength(1);
		expect(await nextRun()).toBeLessThanOrEqual(5_000);
		await tick();
		expect(await nextRun()).toBeGreaterThan(60_000);
		localRecords.push({ ...watch("movie:two"), mediaId: "13" });
		await tick();
		expect(remoteRecords).toHaveLength(2);
		expect(await nextRun()).toBeLessThanOrEqual(5_000);
	});
	it("waits for a running sync before disconnecting for account deletion", async () => {
		await configure();
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { leaseId: "worker", leaseUntil: new Date(Date.now() + 60_000) },
		});
		const release = setTimeout(
			() =>
				// Prisma queries run only once awaited or then-ed.
				void db.integrationConnection
					.updateMany({
						where: { userDid },
						data: { leaseId: null, leaseUntil: null },
					})
					.then(),
			700,
		);
		try {
			await service.disconnectForDeletion(userDid);
		} finally {
			clearTimeout(release);
		}
		expect(remoteApi.revoke).toHaveBeenCalled();
		expect(
			(await db.integrationConnection.findFirstOrThrow({ where: { userDid } }))
				.status,
		).toBe("disconnected");
	});
	it("reports a busy sync when it outlasts the account deletion wait", async () => {
		await configure();
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { leaseId: "worker", leaseUntil: new Date(Date.now() + 60_000) },
		});
		const waiting = service as unknown as { deletionLeaseWaitMs: number };
		const wait = waiting.deletionLeaseWaitMs;
		waiting.deletionLeaseWaitMs = 600;
		const error = await service
			.disconnectForDeletion(userDid)
			.catch((e: unknown) => e)
			.finally(() => {
				waiting.deletionLeaseWaitMs = wait;
			});
		expect(isSyncBusy(error)).toBe(true);
		expect(remoteApi.revoke).not.toHaveBeenCalled();
		expect(
			(await db.integrationConnection.findFirstOrThrow({ where: { userDid } }))
				.status,
		).not.toBe("disconnected");
	});
	it("retains links across disconnect and catches up on reconnect", async () => {
		localRecords = [watch("movie:one")];
		await configure();
		await tick();
		const count = await db.integrationEntry.count({
			where: { connection: { userDid } },
		});
		await service.action(userDid, "disconnect");
		expect(remoteApi.revoke).toHaveBeenCalled();
		expect(
			await db.integrationEntry.count({ where: { connection: { userDid } } }),
		).toBe(count);
		localRecords[0].value = "2021-01-01T00:00:00Z";
		await connect();
		await configure("future");
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect(remoteRecords[0].value).toBe("2021-01-01T00:00:00.000Z");
	});
	it("requires explicit publication consent", async () => {
		await expect(
			service.configure(userDid, {
				direction: "inbound",
				historyScope: "all",
				watches: true,
				ratings: true,
				publicationConsent: false,
			}),
		).rejects.toThrow("public");
	});
	it.each([408, 499])(
		"keeps creation uncertain after HTTP %s interrupts the request",
		async (status) => {
			localRecords = [curated("list:local", ["12"])];
			await configureLists("outbound");
			remoteApi.write.mockRejectedValueOnce(
				new TraktSyncError("Request interrupted", status),
			);
			await tick();
			expect((await service.listIssues(userDid, {})).items[0]).toMatchObject({
				recovery: "verify",
				remoteState: "unknown",
			});
		},
	);
	it("retries a rejected List creation without turning it into an uncertain write", async () => {
		localRecords = [curated("list:local", ["12"])];
		await configureLists("outbound");
		remoteApi.write.mockRejectedValueOnce(
			new TraktSyncError("Trakt rejected this List.", 422),
		);
		await tick();
		const issue = (await service.listIssues(userDid, {})).items[0];
		expect(issue.recovery).toBe("retry");
		await service.resolveIssue(userDid, issue.id, { action: "retry" });
		await tick();
		expect(remoteRecords).toHaveLength(1);
		expect((await service.listIssues(userDid, {})).total).toBe(0);
	});
	it("does not allow choosing a missing remote version while creation is unconfirmed", async () => {
		localRecords = [curated("list:local", ["12"])];
		await configureLists("outbound");
		const entry = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid } },
		});
		await db.integrationEntry.update({
			where: { id: entry.id },
			data: {
				pending: {
					direction: "push",
					desired: localRecords[0],
					previous: null,
				},
				issue: "Unconfirmed creation",
			},
		});
		expect((await service.listIssues(userDid, {})).items[0]).toMatchObject({
			recovery: "verify",
			remoteState: "unknown",
		});
		await expect(
			service.resolveIssue(userDid, entry.id, { action: "remote" }),
		).rejects.toThrow("unconfirmed transfer");
		expect(localRecords).toHaveLength(1);
	});
	it.each(["list", "note", "review"] as const)(
		"resends a missing %s only after an explicit Trakt check, including after edits and a direction change",
		async (kind) => {
			localRecords = [
				kind === "list"
					? curated("list:local", ["12"])
					: content(kind, `${kind}:local`),
			];
			if (kind === "list") await configureLists("outbound");
			else await configureContent("outbound", kind);
			remoteApi.write.mockRejectedValueOnce(
				new Error("Request never reached Trakt"),
			);
			await tick();
			const entry = await db.integrationEntry.findFirstOrThrow({
				where: { connection: { userDid }, kind },
			});
			for (let attempt = 0; attempt < 3; attempt++) {
				await service.resolveIssue(userDid, entry.id, { action: "retry" });
				await tick();
			}
			expect(remoteApi.write).toHaveBeenCalledTimes(1);
			localRecords[0] = { ...localRecords[0], title: "Edited locally" };
			await tick();
			expect((await service.listIssues(userDid, {})).items[0].recovery).toBe(
				"verify",
			);
			expect(
				(
					await db.integrationEntry.findUniqueOrThrow({
						where: { id: entry.id },
					})
				).pending,
			).not.toBeNull();
			await db.integrationConnection.updateMany({
				where: { userDid },
				data: { direction: "inbound" },
			});
			await tick();
			await expect(
				service.resolveIssue(userDid, entry.id, { action: "opnshelf" }),
			).rejects.toThrow("unconfirmed transfer");
			await service.resolveIssue(userDid, entry.id, {
				action: "opnshelf",
				confirmedRemoteMissing: true,
			});
			await tick();
			expect(remoteRecords).toHaveLength(1);
			expect(remoteRecords[0].title).toBe("Edited locally");
			expect(localRecords).toHaveLength(1);
			expect((await service.listIssues(userDid, {})).total).toBe(0);
		},
	);
	it.each(["note", "review"] as const)(
		"adopts the original %s before sending a local edit after an acknowledgement was lost",
		async (kind) => {
			localRecords = [content(kind, `${kind}:local`)];
			await configureContent("outbound", kind);
			remoteApi.write.mockImplementationOnce(async (_token, desired) => {
				remoteRecords = [{ ...desired, key: `${kind}:77`, remoteId: 77 }];
				throw new Error("Acknowledgement lost");
			});
			await tick();
			localRecords[0] = {
				...localRecords[0],
				value: encodeContent({
					content: "edited ".repeat(200).trim(),
					spoiler: false,
				}),
			};
			await tick();
			expect(remoteRecords).toHaveLength(1);
			expect(remoteRecords[0].value).toBe(localRecords[0].value);
			expect(remoteApi.write).toHaveBeenCalledTimes(2);
			expect((await service.listIssues(userDid, {})).total).toBe(0);
		},
	);
	it.each(["remote", "opnshelf"] as const)(
		"keeps an uncertain intent when a remote copy appears before confirming %s",
		async (action) => {
			localRecords = [content("review", "review:local")];
			await configureContent("outbound", "review");
			remoteApi.write.mockRejectedValueOnce(new Error("Acknowledgement lost"));
			await tick();
			const entry = await db.integrationEntry.findFirstOrThrow({
				where: { connection: { userDid }, kind: "review" },
			});
			remoteRecords = [{ ...localRecords[0], key: "review:77", remoteId: 77 }];
			await expect(
				service.resolveIssue(userDid, entry.id, {
					action,
					confirmedRemoteMissing: true,
				}),
			).rejects.toThrow("possible copy");
			expect(
				(
					await db.integrationEntry.findUniqueOrThrow({
						where: { id: entry.id },
					})
				).pending,
			).not.toBeNull();
			expect(localRecords).toHaveLength(1);
			await tick();
			expect(remoteRecords).toHaveLength(1);
			expect(remoteApi.write).toHaveBeenCalledTimes(1);
			expect((await service.listIssues(userDid, {})).total).toBe(0);
		},
	);
	it("removes a local unconfirmed creation only after explicitly confirming the Trakt version is missing", async () => {
		localRecords = [curated("list:local", ["12"])];
		await configureLists("outbound");
		remoteApi.write.mockRejectedValueOnce(
			new Error("Request never reached Trakt"),
		);
		await tick();
		const entry = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, kind: "list" },
		});
		await service.resolveIssue(userDid, entry.id, {
			action: "remote",
			confirmedRemoteMissing: true,
		});
		await tick();
		expect(localRecords).toEqual([]);
		expect(remoteRecords).toEqual([]);
	});
	it("recovers an uncertain List without treating an already-linked same-name List as its copy", async () => {
		localRecords = [curated("list:first", ["12"])];
		remoteRecords = [{ ...curated("list:22", ["12"]), remoteId: 22 }];
		await configureLists("outbound");
		await tick();
		localRecords.push(curated("list:second", ["13"]));
		remoteApi.write.mockRejectedValueOnce(
			new Error("Request never reached Trakt"),
		);
		await tick();
		let entry = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, localKey: "list:second" },
		});
		// Initial same-name pairing needs an explicit source choice before export.
		await service.resolveIssue(userDid, entry.id, { action: "opnshelf" });
		await tick();
		entry = await db.integrationEntry.findUniqueOrThrow({
			where: { id: entry.id },
		});
		expect(entry.pending).not.toBeNull();
		await service.resolveIssue(userDid, entry.id, { action: "retry" });
		await tick();
		await service.resolveIssue(userDid, entry.id, {
			action: "opnshelf",
			confirmedRemoteMissing: true,
		});
		await tick();
		expect(remoteRecords).toHaveLength(2);
		expect(listValue(remoteRecords[0]).items.map((r) => r.mediaId)).toEqual([
			"12",
		]);
		expect((await service.listIssues(userDid, {})).total).toBe(0);
	});
	it.each(["watchlist", "rating"] as const)(
		"retries an interrupted %s after a local edit without a missing-copy acknowledgement",
		async (kind) => {
			localRecords = [
				kind === "watchlist"
					? curated("watchlist:local", ["12"], "watchlist")
					: { ...watch("rating:local"), kind: "rating", value: 7 },
			];
			if (kind === "watchlist") await configureLists("outbound", "watchlist");
			else await configure("all", "outbound");
			remoteApi.write.mockRejectedValueOnce(new Error("Request interrupted"));
			await tick();
			const entry = await db.integrationEntry.findFirstOrThrow({
				where: { connection: { userDid }, kind },
			});
			expect(entry.pending).not.toBeNull();
			localRecords[0] =
				kind === "watchlist"
					? curated("watchlist:local", ["13"], "watchlist")
					: { ...localRecords[0], value: 9 };
			await afterRetryWait();
			await tick();
			expect((await service.listIssues(userDid, {})).items[0].recovery).toBe(
				"choose",
			);
			expect(
				(
					await db.integrationEntry.findUniqueOrThrow({
						where: { id: entry.id },
					})
				).pending,
			).toBeNull();
			await service.resolveIssue(userDid, entry.id, { action: "retry" });
			await tick();
			expect(remoteRecords).toHaveLength(1);
			expect(remoteRecords[0].value).toBe(localRecords[0].value);
			expect((await service.listIssues(userDid, {})).total).toBe(0);
		},
	);
	it("reports an overdue provider retry as queued instead of waiting", async () => {
		await configure();
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { nextRunAt: new Date(0), lastError: "Trakt rate limit" },
		});
		expect(await service.status(userDid)).toMatchObject({
			syncState: "queued",
		});
	});
	it("keeps the scheduled retry when Sync now is pressed during a provider delay", async () => {
		await configure();
		const nextRunAt = new Date(Date.now() + 60_000);
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: {
				nextRunAt,
				lastError: "Trakt rate limit reached. Sync will retry.",
			},
		});
		await expect(service.action(userDid, "sync")).resolves.toMatchObject({
			syncState: "waiting",
			nextCheckAt: nextRunAt.toISOString(),
		});
	});
	it("returns the running sync when Sync now is pressed repeatedly", async () => {
		await configure();
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: {
				leaseId: "worker",
				leaseUntil: new Date(Date.now() + 60_000),
			},
		});
		await expect(service.action(userDid, "sync")).resolves.toMatchObject({
			syncState: "running",
		});
		await expect(service.action(userDid, "sync")).resolves.toMatchObject({
			syncState: "running",
		});
	});
	it.each([false, true])(
		"automatically adopts a fully confirmed interrupted List creation (initially unreadable: %s)",
		async (initiallyUnreadable) => {
			localRecords = [curated("list:local", ["12"])];
			await configureLists("outbound");
			const connection = await db.integrationConnection.findFirstOrThrow({
				where: { userDid },
			});
			const entry = await db.integrationEntry.findFirstOrThrow({
				where: { connectionId: connection.id },
			});
			await db.integrationEntry.update({
				where: { id: entry.id },
				data: {
					pending: {
						direction: "push",
						desired: localRecords[0],
						previous: null,
					},
				},
			});
			const created = { ...localRecords[0], key: "list:22", remoteId: 22 };
			if (initiallyUnreadable) {
				remoteRecords = [
					{
						...created,
						value: null,
						unreadable: true,
						problem: "Trakt returned an incomplete List.",
					},
				];
				await tick();
				await tick();
				expect(
					await db.integrationEntry.count({
						where: { connectionId: connection.id },
					}),
				).toBe(1);
				expect(
					await db.integrationEntry.findUniqueOrThrow({
						where: { id: entry.id },
					}),
				).toMatchObject({
					remoteKey: null,
					pending: {
						direction: "push",
						desired: localRecords[0],
						previous: null,
					},
				});
				expect(remoteApi.write).not.toHaveBeenCalled();
			}
			remoteRecords = [created];
			await tick();
			expect((await service.listIssues(userDid, {})).total).toBe(0);
			expect(remoteApi.write).not.toHaveBeenCalled();
			expect(
				await db.integrationEntry.findUniqueOrThrow({
					where: { id: entry.id },
				}),
			).toMatchObject({ remoteKey: "list:22", linked: true, pending: null });
			expect(
				await db.integrationEntry.count({
					where: { connectionId: connection.id },
				}),
			).toBe(1);
		},
	);
	it("serializes controls against a worker lease and does not erase history on disconnect", async () => {
		await configure();
		const c = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		await db.integrationConnection.update({
			where: { id: c.id },
			data: {
				leaseId: "another-worker",
				leaseUntil: new Date(Date.now() + 60_000),
			},
		});
		await expect(service.action(userDid, "disconnect")).rejects.toThrow(
			"finishing",
		);
		expect(remoteApi.revoke).not.toHaveBeenCalled();
	});
	it("queues the first comparison instead of reading history in the settings request", async () => {
		await service.configure(userDid, {
			direction: "both",
			historyScope: "future",
			watches: true,
			ratings: true,
			publicationConsent: true,
		});
		expect(remoteApi.snapshot).not.toHaveBeenCalled();
		expect((await service.status(userDid)).status).toBe("preparing");
		await tick();
		expect((await service.status(userDid)).status).toBe("active");
	});
	it("refreshes stale Trakt data before pushing a concurrent Rating edit", async () => {
		localRecords = [{ ...watch("rating:one"), kind: "rating", value: 7 }];
		remoteRecords = [{ ...watch("rating:remote"), kind: "rating", value: 7 }];
		await configure();
		localRecords[0].value = 8;
		remoteRecords[0].value = 9;
		await db.integrationConnection.updateMany({
			where: { userDid },
			data: { nextRunAt: new Date(0) },
		});
		await service.tick();
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect((await service.listIssues(userDid, {})).items[0].issue).toContain(
			"different Ratings",
		);
	});
	it("ignores the whole review queue while preserving excluded history", async () => {
		await configure("future");
		const connection = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		const entries = await db.integrationEntry.createManyAndReturn({
			data: [true, true, false].map((eligible) => ({
				connectionId: connection.id,
				kind: "watch",
				issue: "Confirm whether these Watches are the same viewing.",
				eligible,
			})),
		});
		await service.resolveIssue(userDid, entries[0].id, {
			action: "ignore",
			applyToAll: true,
		});
		expect(
			await db.integrationEntry.count({
				where: ownedEntries(userDid, { ignored: true, eligible: true }),
			}),
		).toBe(2);
		expect(
			await db.integrationEntry.count({
				where: ownedEntries(userDid, { ignored: false, eligible: false }),
			}),
		).toBe(1);
	});

	it("restores a bulk-ignored Watch date conflict in future-only history", async () => {
		await configure("future");
		const connection = await db.integrationConnection.findFirstOrThrow({
			where: { userDid },
		});
		const entry = await db.integrationEntry.create({
			data: {
				connectionId: connection.id,
				kind: "watch",
				linked: true,
				issue: "Choose which watch date to keep.",
			},
		});
		await service.resolveIssue(userDid, entry.id, {
			action: "ignore",
			applyToAll: true,
		});
		await expect(
			service.resolveIssue(userDid, entry.id, { action: "remote" }),
		).rejects.toThrow("outside your sync scope");
		await service.resolveIssue(userDid, entry.id, { action: "undo" });
		expect(
			await db.integrationEntry.findUnique({ where: { id: entry.id } }),
		).toMatchObject({ ignored: false, resolution: null });
	});

	it("applies a bulk Watch date choice without treating a vanished Watch as a deletion", async () => {
		localRecords = [watch("local:1"), { ...watch("local:2"), mediaId: "13" }];
		remoteRecords = [watch("watch:1"), { ...watch("watch:2"), mediaId: "13" }];
		await configure();
		await db.integrationEntry.updateMany({
			where: ownedEntries(userDid),
			data: { issue: "Choose which watch date to keep." },
		});
		const entry = await db.integrationEntry.findFirstOrThrow({
			where: ownedEntries(userDid),
		});
		await service.resolveIssue(userDid, entry.id, {
			action: "remote",
			applyToAll: true,
		});
		expect(
			await db.integrationEntry.count({
				where: ownedEntries(userDid, { resolution: "bulk-remote" }),
			}),
		).toBe(2);
		remoteRecords = [
			{ ...remoteRecords[0], value: "2020-01-03T12:00:25.000Z" },
		];
		await tick();
		expect(localRecords).toHaveLength(2);
		expect(localRecords.find((record) => record.key === "local:1")?.value).toBe(
			remoteRecords[0].value,
		);
		expect((await service.listIssues(userDid, {})).items).toHaveLength(1);
	});

	it.each([
		{ scope: "all", hasLocal: true },
		{ scope: "future", hasLocal: true },
		{ scope: "future", hasLocal: false },
	] as const)(
		"recovers an exact Trakt ID replacement with $scope history (local: $hasLocal)",
		async ({ scope, hasLocal }) => {
			const local = watch("local:original", "2020-01-01T12:00:00.000Z");
			const original = watch("watch:1");
			const replacement = watch("watch:2");
			localRecords = hasLocal ? [local] : [];
			remoteRecords = [original];
			await configure(scope, "outbound");
			const saved = await db.integrationEntry.findFirstOrThrow({
				where: ownedEntries(userDid, { remoteKey: original.key }),
			});
			expect(saved).toMatchObject({
				remoteKey: original.key,
				linked: scope === "all",
				eligible: scope === "all",
			});
			if (scope === "future") {
				await db.integrationEntry.create({
					data: {
						connectionId: saved.connectionId,
						kind: "watch",
						remoteKey: replacement.key,
						remoteBase: { ...replacement },
						issue: "Confirm whether these Watches are the same viewing.",
					},
				});
			}
			remoteRecords = [replacement];
			await tick();
			await tick();
			const entries = await db.integrationEntry.findMany({
				where: ownedEntries(userDid),
			});
			expect(entries).toMatchObject([
				{
					id: saved.id,
					localKey: hasLocal ? local.key : null,
					localBase: saved.localBase,
					remoteKey: replacement.key,
					linked: saved.linked,
					eligible: saved.eligible,
					issue: null,
				},
			]);
			expect(remoteApi.write).not.toHaveBeenCalled();
			expect(localApi.write).not.toHaveBeenCalled();
		},
	);
	async function heldPair() {
		localRecords = [watch("local:1", "2020-01-01T12:00:25.000Z")];
		remoteRecords = [watch("watch:1", "2020-01-01T12:03:25.000Z")];
		await configure();
		const { items } = await service.listIssues(userDid, {});
		expect(items.map((item) => item.issue)).toEqual([
			"Confirm whether these Watches are the same viewing.",
			"Confirm whether these Watches are the same viewing.",
		]);
	}
	it("drops the question about a Watch that is gone from both services", async () => {
		await heldPair();
		localRecords = [];
		remoteRecords = [];
		await tick();
		expect((await service.listIssues(userDid, {})).items).toEqual([]);
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
	});
	it("asks again when a vanished Watch returns next to a similar one", async () => {
		await heldPair();
		const [returning] = remoteRecords;
		remoteRecords = [];
		await tick();
		remoteRecords = [returning];
		await tick();
		await tick();
		expect(
			(await service.listIssues(userDid, {})).items.map((item) => item.issue),
		).toEqual([
			"Confirm whether these Watches are the same viewing.",
			"Confirm whether these Watches are the same viewing.",
		]);
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
	});
	it("asks before importing a Watch that returns after its Opnshelf counterpart", async () => {
		localRecords = [watch("local:1", "2020-01-01T12:00:25.000Z")];
		remoteRecords = [watch("watch:1", "2020-01-01T12:03:25.000Z")];
		await configure("all", "inbound");
		const [local, remote] = [localRecords, remoteRecords];
		localRecords = [];
		remoteRecords = [];
		await tick();
		localRecords = local;
		await tick();
		remoteRecords = remote;
		await tick();
		await tick();
		const { items } = await service.listIssues(userDid, {});
		expect(items).toHaveLength(1);
		expect(items[0].candidates).toHaveLength(1);
		expect(localApi.write).not.toHaveBeenCalled();
	});
	it("does not link a returning Watch while a similar one waits for a choice", async () => {
		await heldPair();
		const [returning] = remoteRecords;
		remoteRecords = [];
		await tick();
		localRecords.push(watch("local:2", "2020-01-01T12:03:25.000Z"));
		remoteRecords = [returning];
		await tick();
		expect(
			await db.integrationEntry.count({
				where: ownedEntries(userDid, { linked: true }),
			}),
		).toBe(0);
		expect((await service.listIssues(userDid, {})).items).toHaveLength(3);
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
	});
	it("holds an exact Trakt ID replacement with multiple candidates for review", async () => {
		localRecords = [watch("local:original")];
		remoteRecords = [watch("watch:1")];
		await configure("all", "outbound");
		remoteRecords = [watch("watch:2"), watch("watch:3")];
		await tick();
		const saved = await db.integrationEntry.findFirstOrThrow({
			where: ownedEntries(userDid, { localKey: "local:original" }),
		});
		expect(saved.remoteKey).toBe("watch:1");
		expect(saved.issue).toContain("replaced or added a Watch");
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(localApi.write).not.toHaveBeenCalled();
	});
	it("holds a replaced remote Watch for confirmation and preserves the local identity", async () => {
		remoteRecords = [watch("watch:1")];
		await configure();
		await tick();
		const original = localRecords[0].key;
		remoteRecords = [watch("watch:2", "2022-01-01T00:00:00Z")];
		await tick();
		expect(localRecords[0].key).toBe(original);
		const issues = await service.listIssues(userDid, {});
		const linked = issues.items.find((i) => i.opnshelf?.key === original);
		if (!linked) throw new Error("Expected a linked Watch conflict");
		expect(linked.candidates.map((r) => r.key)).toContain("watch:2");
		await service.resolveIssue(userDid, linked.id, {
			action: "link",
			candidateKey: "watch:2",
		});
		await service.resolveIssue(userDid, linked.id, { action: "remote" });
		await tick();
		expect(localRecords).toHaveLength(1);
		expect(localRecords[0].key).toBe(original);
		expect(localRecords[0].value).toBe("2022-01-01T00:00:00Z");
	});
	it("requires confirmation for undated pairs and keeps ignored items recoverable", async () => {
		localRecords = [watch("movie:one", null)];
		remoteRecords = [watch("watch:1", null)];
		await configure();
		await tick();
		expect(localApi.write).not.toHaveBeenCalled();
		expect(remoteApi.write).not.toHaveBeenCalled();
		const item = (await service.listIssues(userDid, {})).items[0];
		await service.resolveIssue(userDid, item.id, { action: "ignore" });
		expect((await service.status(userDid)).ignored).toBe(1);
		await service.resolveIssue(userDid, item.id, { action: "undo" });
		expect((await service.status(userDid)).ignored).toBe(0);
		await service.resolveIssue(userDid, item.id, {
			action: "link",
			candidateKey: item.candidates[0].key,
		});
		await tick();
		expect((await service.listIssues(userDid, {})).total).toBe(0);
	});
	it("clears an interrupted intent when the user explicitly selects another source", async () => {
		localRecords = [{ ...watch("rating:one"), kind: "rating", value: 7 }];
		remoteRecords = [{ ...watch("rating:remote"), kind: "rating", value: 9 }];
		await configure();
		await tick();
		const e = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid } },
		});
		await db.integrationEntry.update({
			where: { id: e.id },
			data: {
				pending: {
					direction: "push",
					desired: localRecords[0],
					previous: remoteRecords[0],
				},
			},
		});
		await service.resolveIssue(userDid, e.id, { action: "remote" });
		await tick();
		expect(localRecords[0].value).toBe(9);
		expect(remoteApi.write).not.toHaveBeenCalled();
	});
	it("enforces a single connected account in the database", async () => {
		await expect(
			db.integrationConnection.create({
				data: {
					userDid,
					provider: "trakt",
					accountId: "another",
					username: "another",
				},
			}),
		).rejects.toThrow();
		await service.action(userDid, "disconnect");
		await expect(
			db.integrationConnection.create({
				data: {
					userDid,
					provider: "trakt",
					accountId: "another",
					username: "another",
				},
			}),
		).resolves.toBeDefined();
	});
	it("allows another Integration provider alongside a connected Trakt account", async () => {
		await expect(
			db.integrationConnection.create({
				data: {
					userDid,
					provider: "popfeed",
					accountId: userDid,
					username: "popfeed",
				},
			}),
		).resolves.toBeDefined();
		// The newer Popfeed row must not shadow the Trakt connection.
		expect((await service.status(userDid)).username).toBe("fixture");
	});
	it("adopts a legacy recovery that reached the PDS before its link was saved", async () => {
		remoteRecords = [watch("watch:1")];
		await configure();
		localRecords = [watch("movie:legacy-recovery")];
		await tick();
		expect(localApi.write).not.toHaveBeenCalled();
		expect(remoteApi.write).not.toHaveBeenCalled();
		expect(
			await db.integrationEntry.count({
				where: {
					connection: { userDid },
					linked: true,
					localKey: "movie:legacy-recovery",
					remoteKey: "watch:1",
				},
			}),
		).toBe(1);
	});
	it("revokes on account deletion and cascades sync state without removing exports", async () => {
		localRecords = [watch("movie:one")];
		await configure();
		await tick();
		const entries = await db.integrationEntry.findMany({
			where: { connection: { userDid } },
			select: { id: true },
		});
		expect(entries).toHaveLength(1);
		const otherUser = await db.user.create({
			data: {
				did: `${userDid}-unrelated`,
				handle: `unrelated-${owner.handle}`,
				integrationConnections: {
					create: {
						provider: "popfeed",
						accountId: "unrelated",
						username: "unrelated",
						entries: { create: { kind: "watch" } },
					},
				},
			},
		});
		try {
			await service.disconnectForDeletion(userDid);
			await db.user.delete({ where: { did: userDid } });
			expect(remoteApi.revoke).toHaveBeenCalled();
			expect(
				await db.integrationEntry.count({
					where: { id: { in: entries.map((entry) => entry.id) } },
				}),
			).toBe(0);
			expect(
				await db.integrationEntry.count({
					where: { connection: { userDid: otherUser.did } },
				}),
			).toBe(1);
			expect(remoteRecords).toHaveLength(1);
		} finally {
			await db.user.delete({ where: { did: otherUser.did } });
		}
	});
});

// In this file, not its own: every suite's tick() runs any due Trakt connection
// in the shared database, and separate files run in parallel.
const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);
/** History pages in a run that keeps the saved Watches: the newest and one older. */
const REUSED = 2;
type Row = {
	id: number;
	type: "movie";
	watched_at: string;
	movie: { title: string; ids: { trakt: number; tmdb: number } };
};
const row = (id: number, minute = id): Row => ({
	id,
	type: "movie",
	watched_at: new Date(Date.UTC(2020, 0, 1, 0, minute)).toISOString(),
	movie: { title: `Movie ${id}`, ids: { trakt: id, tmdb: id } },
});

/** Trakt at the HTTP boundary, so paging, pacing and errors use the real client. */
class FakeTrakt {
	history: Row[] = [];
	ratings: { type: "movie"; rating: number; movie: Row["movie"] }[] = [];
	watchedAt = "2020-06-01T00:00:00.000Z";
	requests: string[] = [];
	writes: { path: string; body: Record<string, unknown> }[] = [];
	/** Runs before a request is answered; may change data, throw or answer it. */
	intercept?: (path: string) => Response | undefined;
	get historyPages() {
		return this.requests.filter((path) => path.startsWith("/sync/history?"))
			.length;
	}
	readonly fetch = async (
		input: string | URL | Request,
		init?: RequestInit,
	) => {
		const target = new URL(String(input));
		const path = target.pathname + target.search;
		if (target.hostname !== "api.trakt.tv")
			throw new Error(`Unexpected request to ${target.hostname}`);
		this.requests.push(path);
		const answered = this.intercept?.(path);
		if (answered) return answered;
		if (init?.method === "POST") return this.write(path, String(init.body));
		if (path === "/sync/last_activities")
			return Response.json({
				all: this.watchedAt,
				movies: { watched_at: this.watchedAt },
				episodes: { watched_at: "2020-06-01T00:00:00.000Z" },
			});
		const search = /^\/search\/tmdb\/(\d+)/.exec(path);
		if (search)
			return Response.json([{ type: "movie", movie: row(+search[1]).movie }]);
		const title = /^\/sync\/history\/movies\/(\d+)/.exec(path);
		const rows = title
			? this.history.filter((r) => r.movie.ids.trakt === +title[1])
			: path.startsWith("/sync/history?")
				? this.history
				: path.startsWith("/sync/ratings/movies")
					? this.ratings
					: [];
		const page = Number(target.searchParams.get("page"));
		return Response.json(rows.slice((page - 1) * 100, page * 100), {
			headers: {
				"x-pagination-item-count": String(rows.length),
				"x-pagination-page-count": String(Math.ceil(rows.length / 100)),
			},
		});
	};
	private write(path: string, text: string) {
		const body = JSON.parse(text);
		this.writes.push({ path, body });
		this.watchedAt = new Date().toISOString();
		if (path === "/sync/history/remove")
			this.history = this.history.filter((r) => !body.ids.includes(r.id));
		else if (path === "/sync/history") {
			const item = body.movies[0];
			this.history.unshift({
				...row(item.ids.trakt ?? item.ids.tmdb),
				id: 9000 + this.writes.length,
				watched_at: item.watched_at,
			});
		}
		return Response.json({});
	}
}

describe.skipIf(!url)("Trakt history reuse", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url, max: 5 }),
	});
	const lockPool = new Pool({
		connectionString: url,
		max: 2,
		query_timeout: 5000,
		connectionTimeoutMillis: 5000,
	});
	const owner = fixtureOwner("trakt-history");
	const userDid = owner.did;
	const config = parseEnvironment({
		NODE_ENV: "test",
		TRAKT_API_KEY: "fixture-client",
		BACKEND_PUBLIC_URL: "http://localhost",
		FRONTEND_URL: "http://localhost:3000",
		PROVIDER_STATE_SECRET: "local-fixture-key-not-an-actual-credential-123456",
	});
	let trakt: FakeTrakt;
	let service: TraktSyncService;
	let local: SyncRecord[];
	let onLocalRead: (() => void | Promise<void>) | undefined;
	let localReads = 0;
	const localApi = {
		snapshot: async (
			_did: string,
			_options: unknown,
			kinds?: ReadonlySet<string>,
		) => {
			localReads++;
			await onLocalRead?.();
			return structuredClone(local.filter((r) => !kinds || kinds.has(r.kind)));
		},
		confirmDeleted: async () => undefined,
		write: async (
			_did: string,
			_connection: string,
			desired: SyncRecord | null,
			previous: SyncRecord | null,
		) => {
			local = local.filter((r) => r.key !== previous?.key);
			if (!desired) return null;
			const record = {
				...desired,
				key: previous?.key ?? `movie:local-${desired.key}`,
			};
			local.push(record);
			return record;
		},
	};
	const watches = () => local.filter((r) => r.kind === "watch");
	const connection = () =>
		db.integrationConnection.findFirstOrThrow({ where: { userDid } });
	const update = (data: Record<string, unknown>) =>
		db.integrationConnection.updateMany({ where: { userDid }, data });
	const settings = {
		direction: "both" as const,
		historyScope: "all" as const,
		watches: true,
		ratings: true,
		publicationConsent: true,
	};
	/** Run once, with the requests of only that run left in `trakt.requests`. */
	async function run() {
		trakt.requests = [];
		await update({ nextRunAt: new Date(0) });
		await service.tick();
	}
	/** Pretend the last complete history read, and the check after it, are older. */
	async function age(ms: number, checked = 16 * 60_000) {
		const c = await connection();
		await update({
			remoteFeed: {
				...(c.remoteFeed as object),
				readAt: ago(ms).toISOString(),
			},
			remoteReadAt: ago(checked),
		});
	}
	function client() {
		const api = new TraktSyncClient(config);
		// Pacing has its own tests; without it these take seconds instead of minutes.
		const { policy } = (
			api as unknown as {
				requests: { policy: { intervalMs: number; budgets: unknown[] } };
			}
		).requests;
		policy.intervalMs = 0;
		policy.budgets = [];
		return api;
	}
	/** A new process: nothing in memory survives, including rate-limit cooldowns. */
	function restart() {
		service = new TraktSyncService(
			db as unknown as PrismaService,
			client(),
			localApi as unknown as LocalSyncRecords,
			config,
			new WatchAccountLock(lockPool),
		);
		Object.assign(service, { credential: async () => "fixture-token" });
	}

	beforeEach(async () => {
		await deleteFixtureOwner(db, userDid);
		await db.user.create({ data: { did: userDid, handle: owner.handle } });
		await db.integrationConnection.create({
			data: {
				userDid,
				provider: "trakt",
				accountId: `${owner.prefix}-account`,
				username: "fixture",
				accessToken: "fixture",
				refreshToken: "fixture",
			},
		});
		trakt = new FakeTrakt();
		vi.stubGlobal("fetch", trakt.fetch);
		onLocalRead = undefined;
		// 250 linked Watches: three pages, so one page is visibly not a full read.
		trakt.history = Array.from({ length: 250 }, (_, i) => row(250 - i));
		local = trakt.history.map((r) => ({
			key: `movie:${r.id}`,
			kind: "watch",
			mediaType: "movie",
			mediaId: String(r.movie.ids.tmdb),
			season: 0,
			episode: 0,
			title: r.movie.title,
			value: r.watched_at,
		}));
		restart();
		await service.configure(userDid, settings);
		await run();
		await run();
		expect(trakt.writes).toEqual([]);
		await age(HOUR);
	});
	afterEach(() => vi.unstubAllGlobals());
	afterAll(async () => {
		await deleteFixtureOwner(db, userDid);
		await db.$disconnect();
		await lockPool.end();
	});

	it("keeps unchanged Watches and still reads Ratings", async () => {
		// A Rating change that no activity date reports.
		trakt.ratings = [{ type: "movie", rating: 8, movie: row(7).movie }];
		await run();
		expect(trakt.requests.map((path) => path.split("?")[0])).toEqual([
			"/sync/last_activities",
			"/sync/history",
			"/sync/history",
			"/sync/ratings/movies",
			"/sync/ratings/shows",
			"/sync/ratings/seasons",
			"/sync/ratings/episodes",
			"/sync/last_activities",
		]);
		expect(local.filter((r) => r.kind === "rating")).toMatchObject([
			{ mediaId: "7", value: 8 },
		]);
		expect(watches()).toHaveLength(250);
		// The reuse does not make the last complete read look newer.
		await update({ remoteReadAt: ago(16 * 60_000) });
		await run();
		expect(trakt.historyPages).toBe(REUSED);
		await age(24 * HOUR);
		await run();
		expect(trakt.historyPages).toBe(3);
	});

	it.each<[string, () => Promise<unknown>]>([
		["a day", () => age(24 * HOUR)],
		["saved settings", () => service.configure(userDid, settings)],
		["Sync now", () => service.action(userDid, "sync")],
		[
			"a reconnect",
			async () => {
				// The OAuth callback leaves the connection paused; the User resumes it.
				await update({ status: "paused" });
				await service.action(userDid, "resume");
			},
		],
		[
			"a run whose process died",
			() => update({ leaseId: "gone", leaseUntil: ago(60_000) }),
		],
		[
			"a history change just before the last read",
			async () => {
				trakt.watchedAt = ago(60_000).toISOString();
				await run();
				await age(HOUR);
			},
		],
		[
			"missing activity dates",
			async () => {
				trakt.intercept = (path) =>
					path === "/sync/last_activities"
						? Response.json({ all: "2020-06-01T00:00:00.000Z" })
						: undefined;
			},
		],
	])("reads the whole history after %s", async (_name, prepare) => {
		await prepare();
		await run();
		expect(trakt.historyPages).toBe(3);
		expect((await connection()).lastError).toBeNull();
	});

	it.each([
		["reports", true],
		["does not report", false],
	])(
		"removes a Watch removed on Trakt when its activity date %s it",
		async (_name, reported) => {
			trakt.history = trakt.history.filter((r) => r.id !== 3);
			if (reported) trakt.watchedAt = "2020-07-01T00:00:00.000Z";
			await run();
			await run();
			expect(watches().map((r) => r.mediaId)).not.toContain("3");
			expect(watches()).toHaveLength(249);
			expect(trakt.writes).toEqual([]);
		},
	);

	it.each<[string, (old: Row[]) => Row[]]>([
		[
			"gets another date",
			(old) => old.map((r) => (r.id === 3 ? row(3, 4) : r)),
		],
		[
			"is replaced by another one",
			(old) => old.map((r) => (r.id === 3 ? row(700, 3) : r)),
		],
	])(
		"finds an old Watch that %s without any sign of it, also after a restart",
		async (_name, change) => {
			trakt.history = change(trakt.history);
			const pages = () =>
				trakt.requests
					.map((path) => /^\/sync\/history\?page=(\d+)/.exec(path)?.[1])
					.filter(Boolean);
			await run();
			expect(pages()).toEqual(["1", "2"]);
			restart();
			await update({ remoteReadAt: ago(16 * 60_000) });
			await run();
			// Page 3 differs, so the same run reads everything.
			expect(pages()).toEqual(["1", "3", "1", "2", "3"]);
			const c = await connection();
			expect(
				(c.remoteSnapshot as SyncRecord[]).map((r) => [r.key, r.value]).sort(),
			).toEqual(
				trakt.history.map((r) => [`watch:${r.id}`, r.watched_at]).sort(),
			);
			expect(trakt.writes).toEqual([]);
		},
	);

	it("keeps the saved Watches when an older page reports a stale total", async () => {
		trakt.intercept = (path) =>
			path.startsWith("/sync/history?page=2")
				? Response.json(trakt.history.slice(100, 200), {
						headers: {
							"x-pagination-item-count": "249",
							"x-pagination-page-count": "3",
						},
					})
				: undefined;
		await run();
		expect(trakt.historyPages).toBe(REUSED);
	});

	it("starts over with the second page after the last one", async () => {
		const compared = [];
		for (let i = 0; i < 3; i++) {
			await update({ remoteReadAt: ago(16 * 60_000) });
			await run();
			expect(trakt.historyPages).toBe(REUSED);
			compared.push(trakt.requests[2]);
		}
		expect(compared).toEqual(
			[2, 3, 2].map((page) => `/sync/history?page=${page}&limit=100`),
		);
	});

	it("never writes a Watch to Trakt from a reused history", async () => {
		// Trakt changed an old Watch without any sign of it, and the User edits the
		// same Watch in Opnshelf while the saved history is being reused.
		const old = trakt.history.find((r) => r.id === 3);
		if (!old) throw new Error("Missing fixture");
		old.watched_at = "2019-03-03T03:03:00.000Z";
		let reads = 0;
		onLocalRead = () => {
			if (++reads === 2)
				local = local.map((r) =>
					r.mediaId === "3" ? { ...r, value: "2018-08-08T08:08:00.000Z" } : r,
				);
		};
		await run();
		expect(trakt.historyPages).toBe(REUSED);
		expect(trakt.writes).toEqual([]);
		await run();
		expect(trakt.historyPages).toBe(3);
		expect(trakt.writes).toEqual([]);
		expect(old.watched_at).toBe("2019-03-03T03:03:00.000Z");
		const entry = await db.integrationEntry.findFirstOrThrow({
			where: { connection: { userDid }, remoteKey: "watch:3" },
		});
		expect(entry.issue).toContain("Both services changed this Watch");
	});

	it.each([
		["an hour", HOUR],
		["five minutes", HOUR / 12],
	])(
		"sends a Watch added while reusing a history read %s ago once, after a complete read",
		async (_n, readAgo) => {
			await age(readAgo);
			let reads = 0;
			onLocalRead = () => {
				if (++reads === 2)
					local.push({
						...local[0],
						key: "movie:new",
						mediaId: "777",
						value: "2021-01-01T10:00:00.000Z",
					});
			};
			await run();
			expect(trakt.historyPages).toBe(REUSED);
			expect(trakt.writes).toEqual([]);
			await run();
			expect(trakt.historyPages).toBe(3);
			expect(trakt.writes.map((w) => w.path)).toEqual(["/sync/history"]);
			await run();
			expect(trakt.writes).toHaveLength(1);
			expect(watches()).toHaveLength(251);
			expect(trakt.history).toHaveLength(251);
		},
	);

	it.each([
		["before", 1, 0],
		["during", 2, 16 * 60_000],
	])(
		"never links a Watch added %s a run to one Trakt silently removed",
		async (_when, addedAt, checked) => {
			await service.configure(userDid, { ...settings, direction: "inbound" });
			await run();
			await run();
			// An eligible Trakt Watch without an Opnshelf copy yet, as in a backlog.
			const added = local.find((r) => r.mediaId === "3");
			if (!added) throw new Error("Missing fixture");
			local = local.filter((r) => r !== added);
			await db.integrationEntry.deleteMany({
				where: { connection: { userDid }, remoteKey: "watch:3" },
			});
			// Trakt swaps it for an equally old Watch; dates, total and newest page agree.
			trakt.history = trakt.history.map((r) => (r.id === 3 ? row(903, 3) : r));
			// "before" uses the cached snapshot without asking Trakt anything.
			await age(HOUR, checked);
			let reads = 0;
			onLocalRead = () => {
				if (++reads === addedAt)
					local.push({ ...added, key: "movie:own", value: added.value });
			};
			await run();
			for (let i = 0; i < 3; i++) {
				await age(24 * HOUR);
				await run();
			}
			expect(watches().map((r) => r.key)).toContain("movie:own");
			expect(watches().map((r) => r.mediaId)).toContain("903");
		},
	);

	describe("when the User deletes a Watch in Opnshelf", () => {
		/** Trakt swaps Watch 3 for an equally old one; dates, total and newest page agree. */
		const swapOnTrakt = () => {
			trakt.history = trakt.history.map((r) => (r.id === 3 ? row(903, 3) : r));
		};
		const deleteLocally = () => {
			local = local.filter((r) => r.mediaId !== "3");
		};
		const entry = { connection: { userDid }, remoteKey: "watch:3" };
		const titles = () => watches().map((r) => r.mediaId);

		it.each([
			["inbound", "before a refresh", HOUR, 16 * 60_000, 1],
			["inbound", "during a refresh", HOUR, 16 * 60_000, 2],
			["inbound", "before a run that asks Trakt nothing", HOUR, 0, 1],
			["both", "before a refresh", HOUR, 16 * 60_000, 1],
			["both", "during a refresh", HOUR, 16 * 60_000, 2],
			["both", "before a run that asks Trakt nothing", HOUR, 0, 1],
			["outbound", "before a refresh", HOUR, 16 * 60_000, 1],
			["outbound", "during a refresh", HOUR, 16 * 60_000, 2],
		] as const)(
			"never restores it from a reused history (%s, %s)",
			async (direction, _when, readAgo, checked, deletedAt) => {
				await service.configure(userDid, { ...settings, direction });
				await run();
				await run();
				swapOnTrakt();
				await age(readAgo, checked);
				let reads = 0;
				onLocalRead = () => {
					if (++reads === deletedAt) deleteLocally();
				};
				for (let i = 0; i < 4; i++) {
					await run();
					expect(titles()).not.toContain("3");
				}
				// What Trakt added instead still arrives, except when only sending.
				expect(titles().includes("903")).toBe(direction !== "outbound");
				expect(trakt.history.map((r) => r.id)).toContain(903);
				expect(trakt.writes).toEqual([]);
			},
		);

		it.each<[string, object]>([
			["was matched but never linked", { linked: false }],
			["was linked without a saved local key", { localKey: null }],
			[
				"was being imported when the run died",
				{
					linked: false,
					localKey: null,
					localBase: Prisma.DbNull,
					pending: true,
				},
			],
			[
				"was being imported and then failed on a title TMDB did not have",
				{
					linked: false,
					localKey: null,
					localBase: Prisma.DbNull,
					pending: true,
					issue: TITLE_NOT_FOUND,
					updatedAt: ago(HOUR),
				},
			],
		])("never restores one that %s", async (_name, data) => {
			await service.configure(userDid, { ...settings, direction: "inbound" });
			await run();
			await run();
			const { id, remoteBase } = await db.integrationEntry.findFirstOrThrow({
				where: entry,
			});
			await db.integrationEntry.update({
				where: { id },
				data: {
					...data,
					...("pending" in data
						? {
								pending: {
									direction: "pull",
									desired: remoteBase,
									previous: null,
									source: remoteBase,
								},
							}
						: {}),
				},
			});
			swapOnTrakt();
			deleteLocally();
			await age(HOUR);
			await run();
			expect(trakt.historyPages).toBe(REUSED);
			await run();
			expect(trakt.historyPages).toBe(3);
			await run();
			expect(titles()).not.toContain("3");
		});

		it("reads everything once when Trakt still has it, then settles", async () => {
			await service.configure(userDid, { ...settings, direction: "inbound" });
			await run();
			await run();
			deleteLocally();
			await age(HOUR);
			await run();
			expect(trakt.historyPages).toBe(REUSED);
			expect(titles()).not.toContain("3");
			// Trakt is the source here, so its complete history restores the Watch.
			await run();
			expect(trakt.historyPages).toBe(3);
			expect(titles()).toContain("3");
			for (let i = 0; i < 3; i++) {
				await age(HOUR);
				await run();
				expect(trakt.historyPages).toBe(REUSED);
			}
			expect((await connection()).remaining).toBe(0);
		});

		it("reads everything once when Trakt lost it too, then settles", async () => {
			await service.configure(userDid, { ...settings, direction: "inbound" });
			await run();
			await run();
			swapOnTrakt();
			deleteLocally();
			await age(HOUR);
			await run();
			await run();
			expect(trakt.historyPages).toBe(3);
			await run();
			for (let i = 0; i < 3; i++) {
				await age(HOUR);
				await run();
				expect(trakt.historyPages).toBe(REUSED);
			}
			expect((await connection()).remaining).toBe(0);
		});
	});

	it("still imports a new Trakt Watch from a reused history", async () => {
		await service.configure(userDid, { ...settings, direction: "inbound" });
		await run();
		await run();
		local = local.filter((r) => r.mediaId !== "3");
		await db.integrationEntry.updateMany({
			where: { connection: { userDid }, remoteKey: "watch:3" },
			data: { linked: false, localKey: null, localBase: Prisma.DbNull },
		});
		await age(HOUR);
		await run();
		expect(trakt.historyPages).toBe(REUSED);
		expect(watches().map((r) => r.mediaId)).toContain("3");
	});

	it("moves a link to a replaced Trakt ID only after a complete read", async () => {
		const where = { connection: { userDid }, localKey: "movie:3" };
		const linked = await db.integrationEntry.findFirstOrThrow({ where });
		await db.integrationEntry.update({
			where: { id: linked.id },
			data: {
				remoteKey: "watch:old",
				remoteBase: { ...(linked.remoteBase as object), key: "watch:old" },
			},
		});
		const link = async () =>
			(await db.integrationEntry.findFirstOrThrow({ where })).remoteKey;
		await run();
		expect(trakt.historyPages).toBe(REUSED);
		expect(await link()).toBe("watch:old");
		await age(24 * HOUR);
		await run();
		expect(await link()).toBe("watch:3");
		expect(watches()).toHaveLength(250);
		expect(trakt.writes).toEqual([]);
	});

	it("does not save a snapshot after another run took over the lease", async () => {
		const saved = (await connection()).remoteSnapshot;
		trakt.history.pop();
		trakt.watchedAt = "2020-07-01T00:00:00.000Z";
		const { saveSnapshot } = service as unknown as {
			saveSnapshot: (...args: unknown[]) => Promise<void>;
		};
		Object.assign(service, {
			saveSnapshot: async (...args: unknown[]) => {
				await update({ leaseId: "newer-run" });
				await saveSnapshot.apply(service, args);
			},
		});
		await run();
		const after = await connection();
		expect(after.remoteSnapshot).toEqual(saved);
		expect(after.leaseId).toBe("newer-run");
		expect(watches()).toHaveLength(250);
	});

	it("reads everything after a run that yielded while reusing the history", async () => {
		let reads = 0;
		onLocalRead = () => {
			// A User action asks for the lease just before the snapshot is saved.
			if (++reads === 2)
				(
					service as unknown as { activeRun: { yieldRequested: boolean } }
				).activeRun.yieldRequested = true;
		};
		await run();
		expect(trakt.historyPages).toBe(REUSED);
		onLocalRead = undefined;
		await run();
		expect(trakt.historyPages).toBe(3);
	});

	it("never deletes a Watch because an old saved history lacks it", async () => {
		const c = await connection();
		await update({
			remoteSnapshot: (c.remoteSnapshot as SyncRecord[]).filter(
				(r) => r.key !== "watch:3",
			),
			remoteReadAt: new Date(),
		});
		await run();
		expect(trakt.requests).toEqual([]);
		expect(watches()).toHaveLength(250);
		await run();
		expect(trakt.historyPages).toBe(3);
		expect(watches()).toHaveLength(250);
		expect(trakt.writes).toEqual([]);
	});

	it.each<[string, (path: string) => Response | undefined]>([
		[
			"Trakt activity changes during it",
			(path) => {
				if (path.startsWith("/sync/ratings/shows"))
					trakt.watchedAt = "2020-08-01T00:00:00.000Z";
				return undefined;
			},
		],
		[
			"the connection drops",
			(path) => {
				if (path.startsWith("/sync/ratings/shows"))
					throw new TypeError("fetch failed");
				return undefined;
			},
		],
		[
			"the connection drops while comparing the newest page",
			(path) => {
				if (path.startsWith("/sync/history")) throw new TypeError("failed");
				return undefined;
			},
		],
		[
			"Trakt answers 429",
			(path) =>
				path.startsWith("/sync/ratings/shows")
					? new Response(null, {
							status: 429,
							headers: { "retry-after": "60" },
						})
					: undefined,
		],
	])("changes nothing and reads everything again when %s", async (_n, fail) => {
		// This removal must wait for a read that completes.
		trakt.history = trakt.history.filter((r) => r.id !== 3);
		trakt.history.push(row(900, 1));
		trakt.intercept = fail;
		const saved = (await connection()).remoteSnapshot;
		await run();
		const failed = await connection();
		expect(failed.lastError).not.toBeNull();
		expect(failed.remoteSnapshot).toEqual(saved);
		expect(failed.remoteFeed).toMatchObject({ settled: false });
		expect(watches()).toHaveLength(250);
		trakt.intercept = undefined;
		restart();
		await run();
		expect(trakt.historyPages).toBe(3);
		await run();
		expect((await connection()).lastError).toBeNull();
		expect(watches().map((r) => r.mediaId)).not.toContain("3");
		expect(trakt.writes).toEqual([]);
	});

	it("does not reuse a history whose run failed after reading it", async () => {
		await service.configure(userDid, settings);
		let reads = 0;
		onLocalRead = () => {
			if (++reads === 2) throw new Error("database went away");
		};
		await run();
		onLocalRead = undefined;
		// Even if the error handler's own request for a complete read was lost.
		await update({ remoteReadAt: ago(16 * 60_000) });
		await run();
		expect(trakt.historyPages).toBe(3);
	});

	describe("when nothing changed since the last run", () => {
		const watchRow = (rkey: string) => ({
			rkey,
			uri: `at://${userDid}/xyz.opnshelf.movie/${rkey}`,
			cid: "fixture",
			userDid,
			movieId: `${owner.prefix}-movie`,
		});
		const editRating = (tx: Pick<PrismaClient, "$executeRaw"> = db) =>
			tx.$executeRaw`UPDATE "Rating" SET rating = rating + 1 WHERE "userDid" = ${userDid}`;
		/** Run once more; true when it read the User's records instead of skipping. */
		async function runReads() {
			localReads = 0;
			await run();
			return localReads > 0;
		}

		beforeEach(async () => {
			await db.movie.create({
				data: { movieId: `${owner.prefix}-movie`, title: "Fixture" },
			});
			await db.trackedMovie.createMany({
				data: [watchRow("one"), watchRow("two")],
			});
			await db.rating.create({
				data: {
					rkey: "rating",
					uri: `at://${userDid}/xyz.opnshelf.rating/rating`,
					cid: "fixture",
					userDid,
					mediaType: "movie",
					mediaId: "7",
					rating: 5,
				},
			});
			await run();
			await run();
			expect(await runReads()).toBe(false);
		});
		afterEach(() =>
			db.movie.deleteMany({ where: { movieId: `${owner.prefix}-movie` } }),
		);

		it("finishes the run without reading anything, exactly as a run that found nothing", async () => {
			await update({ lastSuccessAt: ago(HOUR) });
			expect(await runReads()).toBe(false);
			expect(trakt.requests).toEqual([]);
			const c = await connection();
			expect(c).toMatchObject({
				status: "active",
				lastError: null,
				remaining: 0,
				leaseId: null,
				leaseUntil: null,
			});
			expect(c.lastSuccessAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
			const wait = c.nextRunAt.getTime() - Date.now();
			expect(wait).toBeGreaterThan(60_000);
			expect(wait).toBeLessThanOrEqual(2 * 60_000);
		});

		it.each<[string, () => Promise<unknown>]>([
			[
				"a new Watch",
				() => db.trackedMovie.create({ data: watchRow("three") }),
			],
			[
				"a deleted Watch",
				() => db.trackedMovie.deleteMany({ where: { userDid, rkey: "one" } }),
			],
			[
				"a Watch replaced by one with an older timestamp",
				async () => {
					await db.trackedMovie.deleteMany({ where: { userDid, rkey: "one" } });
					await db.trackedMovie.create({
						data: { ...watchRow("three"), updatedAt: ago(24 * HOUR) },
					});
				},
			],
			["an edit that leaves updatedAt alone", () => editRating()],
			["another direction", () => update({ direction: "inbound" })],
			["another username", () => update({ username: "renamed" })],
			["new credentials", () => update({ accessToken: "reconnected" })],
			["an earlier error", () => update({ lastError: "Trakt was down." })],
			["Sync now", () => service.action(userDid, "sync")],
			[
				"a run whose process died",
				() => update({ leaseId: "gone", leaseUntil: ago(60_000) }),
			],
			["a restart", async () => restart()],
		])("reads everything after %s", async (_name, change) => {
			await change();
			expect(await runReads()).toBe(true);
		});

		it.each<[string, () => Promise<unknown>]>([
			[
				"the Shelf became private",
				() =>
					db.user.update({
						where: { did: userDid },
						data: { watchVisibility: "private" },
					}),
			],
			[
				"account deletion started",
				() =>
					db.backgroundJob.create({
						data: { userDid, type: "account_deletion" },
					}),
			],
		])("still stops when %s", async (_name, change) => {
			await change();
			await run();
			expect((await connection()).lastError).not.toBeNull();
		});

		it.each([
			["exactly 15 minutes ago", 15 * 60_000, true],
			["in the future", -60_000, false],
		])(
			"reads everything when the last remote read is %s",
			async (_when, ms, asksTrakt) => {
				const readAt = (await connection()).remoteReadAt?.getTime();
				if (!readAt) throw new Error("Missing remote read");
				// Move the clock, not the saved time, which would differ by itself.
				const clock = vi
					.spyOn(Temporal.Now, "instant")
					.mockReturnValue(Temporal.Instant.fromEpochMilliseconds(readAt + ms));
				try {
					expect(await runReads()).toBe(true);
					expect(trakt.requests.length > 0).toBe(asksTrakt);
				} finally {
					clock.mockRestore();
				}
			},
		);

		it.each([
			["needs attention", { issue: "Choose which watch date to keep." }],
			["is ignored", { ignored: true }],
		])("keeps reading while an item %s", async (_state, data) => {
			await db.integrationEntry.updateMany({
				where: ownedEntries(userDid, { remoteKey: "watch:1" }),
				data,
			});
			// The first run sees the edit itself; the others only the item's state.
			for (let i = 0; i < 3; i++) expect(await runReads()).toBe(true);
		});

		/** Run once, with a User action that needs the lease arriving during the check for changes. */
		async function runInterrupted() {
			const query = db.$queryRaw.bind(db) as (...args: unknown[]) => unknown;
			let busy = false;
			const check = vi.spyOn(db, "$queryRaw").mockImplementationOnce((async (
				...args: unknown[]
			) => {
				await service.action(userDid, "pause").catch((error) => {
					busy = isSyncBusy(error);
				});
				return query(...args);
			}) as never);
			try {
				const reads = await runReads();
				expect(busy).toBe(true);
				return reads;
			} finally {
				check.mockRestore();
			}
		}

		it("yields to a User action that arrives while it checks for changes", async () => {
			await editRating();
			expect(await runInterrupted()).toBe(false);
			const c = await connection();
			expect(c).toMatchObject({ leaseId: null, lastError: null });
			const wait = c.nextRunAt.getTime() - Date.now();
			expect(wait).toBeGreaterThan(0);
			expect(wait).toBeLessThanOrEqual(5_000);
			// The yield was for that action only: the next run is complete again.
			expect(await runReads()).toBe(true);
			await service.action(userDid, "pause");
			expect((await connection()).status).toBe("paused");
		});

		it("keeps a yield from hiding that the previous run died", async () => {
			await update({ leaseId: "gone", leaseUntil: ago(60_000) });
			await runInterrupted();
			expect((await connection()).remoteFeed).toMatchObject({ settled: false });
			expect(await runReads()).toBe(true);
		});

		it("tells other processes when a run that recovered from a crash yields", async () => {
			// A recent complete read, which a yield alone does not invalidate, reused once.
			await service.action(userDid, "sync");
			await run();
			await update({ remoteReadAt: ago(16 * 60_000) });
			await run();
			expect((await connection()).remoteFeed).toMatchObject({ nextPage: 3 });
			expect(await runReads()).toBe(false);
			const remembering = service;
			await update({ leaseId: "gone", leaseUntil: ago(60_000) });
			restart();
			await runInterrupted();
			service = remembering;
			expect(await runReads()).toBe(true);
			// Everything is read, so comparing older pages starts over.
			expect(trakt.historyPages).toBe(3);
			const c = await connection();
			expect(c.remoteReadAt).not.toBeNull();
			expect(c.remoteFeed).toMatchObject({ settled: true });
			expect(c.remoteFeed).not.toHaveProperty("nextPage");
		});

		it("neither loses nor advances the next history page to compare", async () => {
			const refreshed: string[] = [];
			for (let i = 0; i < 3; i++) {
				await update({ remoteReadAt: ago(16 * 60_000) });
				expect(await runReads()).toBe(true);
				expect(trakt.historyPages).toBe(REUSED);
				refreshed.push(trakt.requests[2]);
				const { remoteFeed } = await connection();
				expect(remoteFeed).toHaveProperty("nextPage");
				for (let skipped = 0; skipped < 3; skipped++) {
					expect(await runReads()).toBe(false);
					expect(trakt.requests).toEqual([]);
				}
				expect((await connection()).remoteFeed).toEqual(remoteFeed);
			}
			// Each refresh continues where the one before the skipped runs stopped.
			const pages = refreshed.map((path) => /page=(\d+)/.exec(path)?.[1]);
			expect(["2,3,2", "3,2,3"]).toContain(pages.join());
		});

		it("keeps reading while Lists, which are not in the database, are synced", async () => {
			await service.configure(userDid, {
				...settings,
				lists: true,
				listPublicationConsent: true,
			});
			for (let i = 0; i < 3; i++) await run();
			expect((await connection()).lastError).toBeNull();
			expect(await runReads()).toBe(true);
			expect(await runReads()).toBe(true);
		});

		it("notices an edit that was still uncommitted during the last run", async () => {
			let reads: boolean[] = [];
			await db.$transaction(async (tx) => {
				await editRating(tx);
				reads = [await runReads(), await runReads()];
			});
			expect(reads).toEqual([false, false]);
			expect(await runReads()).toBe(true);
		});

		it("notices an edit made while a complete run was reading", async () => {
			await update({ remoteReadAt: null });
			onLocalRead = async () => {
				onLocalRead = undefined;
				await editRating();
			};
			expect(await runReads()).toBe(true);
			expect(await runReads()).toBe(true);
			expect(await runReads()).toBe(false);
		});

		it("reads everything when the check for changes fails", async () => {
			const query = vi
				.spyOn(db, "$queryRaw")
				.mockRejectedValueOnce(new Error("unsupported") as never);
			expect(await runReads()).toBe(true);
			expect((await connection()).lastError).toBeNull();
			query.mockRestore();
		});
	});
});
