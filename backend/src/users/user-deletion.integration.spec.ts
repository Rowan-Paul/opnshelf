import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { DeletionPds, pdsError, rateLimited } from "../../test/deletion-pds";
import type { AuthService } from "../auth/auth.service";
import type { BackendEnv } from "../config/env.schema";
import { PrismaClient } from "../generated/client";
import { PrivateSettingsService } from "../pds/private-settings.service";
import { dbDateFromNow, nowMs } from "../common/time";
import type { PrismaService } from "../prisma/prisma.service";
import {
	AccountDeletingError,
	AccountWriteGate,
} from "../privacy/account-write-gate";
import { ContentPrivacyThrottle } from "../privacy/content-privacy-throttle";
import { privacyRepositoryConfig } from "../privacy/privacy-category";
import { WatchAccountLock } from "../privacy/watch-account-lock";
import { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import { UserDeletionService } from "./user-deletion.service";

vi.mock("@atproto/tap", () => ({
	Tap: class {
		removeRepos = async () => {};
	},
}));

const url = process.env.WATCH_PRIVACY_TEST_DATABASE_URL;
if (url && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname))
	throw new Error("Use disposable local PostgreSQL");

const MOVIES = "xyz.opnshelf.movie";
const LISTS = "xyz.opnshelf.list";
const REVIEWS = "xyz.opnshelf.review";
const DOCUMENTS = "site.standard.document";
const PROFILE = "xyz.opnshelf.profile";
const ARTICLES = "app.offprint.document.article";
const WATCHES = "xyz.opnshelf.watches";
const SPACE_SCOPES = `atproto ${privacyRepositoryConfig("watches").scope}`;

describe.skipIf(!url)("account deletion", () => {
	let db: PrismaClient;
	let pool: Pool;
	let pds: DeletionPds;
	let service: UserDeletionService;
	let did: string;
	let publication: string;
	let gate: AccountWriteGate;
	let scope: string;
	let signedIn: boolean;

	beforeAll(() => {
		db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
		pool = new Pool({
			connectionString: url,
			max: 2,
			query_timeout: 1000,
			connectionTimeoutMillis: 1000,
		});
	});
	afterAll(async () => {
		await db.$disconnect();
		await pool.end();
	});

	beforeEach(async () => {
		const owner = fixtureOwner("deletion");
		did = owner.did;
		publication = `at://${did}/site.standard.publication/blog`;
		await db.user.create({
			data: { did, handle: owner.handle, reviewsPublicationUri: publication },
		});
		pds = new DeletionPds();
		scope = "atproto";
		signedIn = true;
		gate = new AccountWriteGate(db as PrismaService);
		pds.seed(did, PROFILE, "self");
		service = new UserDeletionService(
			db as PrismaService,
			{
				restore: async (user: string) =>
					signedIn ? pds.session(user, scope) : undefined,
				revoke: async () => 0,
			} as unknown as AuthService,
			{ TAB_URL: "http://tab.test" } as BackendEnv,
			new PrivateSettingsService(),
			new WatchPrivacyCoordinator(
				db as PrismaService,
				new WatchAccountLock(pool),
			),
			gate,
		);
	});
	afterEach(() => deleteFixtureOwner(db, did));

	const latestJob = () =>
		db.backgroundJob.findFirstOrThrow({
			where: { userDid: did, type: "account_deletion" },
			orderBy: { createdAt: "desc" },
		});
	const accountExists = async () =>
		(await db.user.count({ where: { did } })) === 1;

	/** Runs this account's job only; other suites share the database. */
	async function tick() {
		const { id } = await latestJob();
		await (
			service as unknown as { processDeletionJob(id: string): Promise<void> }
		).processDeletionJob(id);
		return latestJob();
	}
	async function runToEnd(maxTicks = 30) {
		let job = await latestJob();
		for (let i = 0; i < maxTicks; i++) {
			if (["completed", "failed"].includes(job.status)) return job;
			job = await tick();
		}
		throw new Error(`Still ${job.status} after ${maxTicks} ticks`);
	}

	async function mirroredReviews(rkeys: string[], site = publication) {
		for (const rkey of rkeys) {
			pds.seed(did, REVIEWS, rkey);
			pds.seed(did, DOCUMENTS, rkey, { site });
		}
		await db.review.createMany({
			data: rkeys.map((rkey) => ({
				userDid: did,
				rkey,
				uri: `at://${did}/${REVIEWS}/${rkey}`,
				cid: "c",
				mediaType: "movie",
				mediaId: "1",
				title: "t",
				markdown: "m",
				blogDocumentUri: `at://${did}/${DOCUMENTS}/${rkey}`,
				blogDocumentCid: "c",
			})),
		});
	}
	const mirroredReview = (rkey: string, site?: string) =>
		mirroredReviews([rkey], site);
	/** Ingestion drops the local Review as soon as its record is gone. */
	function ingestImmediately() {
		pds.afterDelete = async (call) => {
			if (call.collection === REVIEWS)
				await db.review.deleteMany({
					where: { userDid: call.did, rkey: call.rkey },
				});
		};
	}

	it("deletes blog documents when ingestion removes the local Reviews first", async () => {
		await mirroredReview("r1");
		await mirroredReview("r2");
		pds.seed(did, DOCUMENTS, "someone-elses-article");
		ingestImmediately();
		await service.createDeletionJob(did, true);

		expect((await runToEnd()).status).toBe("completed");
		expect(pds.left(did)).toEqual([`${DOCUMENTS}/someone-elses-article`]);
	});

	it("deletes a record another app adds after its step finished", async () => {
		pds.afterDelete = ({ collection }) => {
			if (collection !== PROFILE) return;
			pds.afterDelete = undefined;
			pds.seed(did, MOVIES, "late");
		};
		await service.createDeletionJob(did, true);

		expect((await runToEnd()).status).toBe("completed");
		expect(pds.left(did)).toEqual([]);
	});

	it("deletes everything around a refused record, then fails and names it", async () => {
		pds.seed(did, MOVIES, "a");
		pds.seed(did, MOVIES, "refused");
		pds.seed(did, MOVIES, "z");
		pds.seed(did, LISTS, "l");
		pds.refused.add(`${MOVIES}/refused`);
		await service.createDeletionJob(did, true);
		const job = await runToEnd();

		expect(pds.left(did)).toEqual([`${MOVIES}/refused`]);
		expect(job.status).toBe("failed");
		expect(job.lastError).toContain("refused");
		expect(await accountExists()).toBe(true);
	});

	const pointer = async (rkey: string) =>
		(
			await db.review.findUnique({
				where: { userDid_rkey: { userDid: did, rkey } },
				select: { blogDocumentUri: true },
			})
		)?.blogDocumentUri;
	const jobData = async () =>
		(await latestJob()).data as {
			refused?: string[];
			stoppedSteps?: string[];
			deletedRecords: number;
			totalRecords: number;
			extraPasses?: number;
		};

	describe("blog documents", () => {
		it("leaves a document in a Publication the User no longer selects", async () => {
			await mirroredReview("old", `at://${did}/site.standard.publication/old`);
			await mirroredReview("current");
			ingestImmediately();
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([`${DOCUMENTS}/old`]);
		});

		// After a Publication change the mirror has a key of its own, and the
		// abandoned document can still have the Review's (ADR 0013).
		describe("with another key than the Review", () => {
			beforeEach(async () => {
				await mirroredReview("r1", `at://${did}/site.standard.publication/old`);
				const uri = `at://${did}/${DOCUMENTS}/fresh`;
				await db.review.updateMany({
					where: { userDid: did, rkey: "r1" },
					data: { blogDocumentUri: uri },
				});
				pds.seed(did, DOCUMENTS, "fresh", { site: publication });
				pds.seed(did, ARTICLES, "fresh", { document: { uri } });
				pds.seed(did, ARTICLES, "r1", {
					document: { uri: `at://${did}/${DOCUMENTS}/r1` },
				});
			});

			it("deletes the managed document and leaves the abandoned one", async () => {
				ingestImmediately();
				await service.createDeletionJob(did, true);

				expect((await runToEnd()).status).toBe("completed");
				expect(pds.left(did).sort()).toEqual([
					`${ARTICLES}/r1`,
					`${DOCUMENTS}/r1`,
				]);
			});

			it("names the document when it is refused, and keeps its Review", async () => {
				pds.refused.add(`${DOCUMENTS}/fresh`);
				ingestImmediately();
				await service.createDeletionJob(did, true);

				expect((await runToEnd()).status).toBe("failed");
				expect((await jobData()).refused).toEqual([`${DOCUMENTS}/fresh`]);
				expect(await pointer("r1")).toBe(`at://${did}/${DOCUMENTS}/fresh`);
				expect(pds.left(did)).toContain(`${REVIEWS}/r1`);
			});
		});

		it("leaves a document abandoned between a failed job and its retry", async () => {
			await mirroredReview("r1");
			pds.refused.add(`${DOCUMENTS}/r1`);
			await service.createDeletionJob(did, true);
			expect((await runToEnd()).status).toBe("failed");
			expect(await pointer("r1")).toBeTruthy();
			expect(pds.left(did)).toEqual([`${DOCUMENTS}/r1`, `${REVIEWS}/r1`]);

			pds.refused.clear();
			await db.user.update({
				where: { did },
				data: {
					reviewsPublicationUri: `at://${did}/site.standard.publication/new`,
				},
			});
			await service.createDeletionJob(did, true);
			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([`${DOCUMENTS}/r1`]);
		});

		it("deletes a refused document on a later attempt, though ingestion ran", async () => {
			await mirroredReview("r1");
			await mirroredReview("r2");
			ingestImmediately();
			pds.refused.add(`${DOCUMENTS}/r1`);
			await service.createDeletionJob(did, true);
			const failed = await runToEnd();
			expect(failed.lastError).toContain(`${DOCUMENTS}/r1`);
			expect(pds.left(did)).toEqual([`${DOCUMENTS}/r1`, `${REVIEWS}/r1`]);

			pds.refused.clear();
			// A privacy move of this account was waiting for a request limit.
			await new ContentPrivacyThrottle(db as PrismaService).refused(
				did,
				600,
				false,
			);
			await service.createDeletionJob(did, true);
			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
			// The failed job named a record of the account.
			expect(await db.backgroundJob.count({ where: { userDid: did } })).toBe(1);
		});

		it("deletes the mirror of a Review that appears while the job runs", async () => {
			pds.afterDelete = async ({ collection }) => {
				if (collection !== PROFILE) return;
				pds.afterDelete = undefined;
				await mirroredReview("late");
				ingestImmediately();
			};
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
		});

		it("removes the Offprint article of a mirror, not one about something else", async () => {
			await mirroredReview("r1");
			await mirroredReview("r2");
			pds.seed(did, ARTICLES, "r1", {
				document: { uri: `at://${did}/${DOCUMENTS}/r1` },
			});
			pds.seed(did, ARTICLES, "r2", {
				document: { uri: `at://${did}/${DOCUMENTS}/unrelated` },
			});
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([`${ARTICLES}/r2`]);
		});

		it("restarts a job left by a worker that put mirrors last", async () => {
			await mirroredReview("r1");
			ingestImmediately();
			await service.createDeletionJob(did, true);
			const { id } = await latestJob();
			await db.backgroundJob.update({
				where: { id },
				data: {
					status: "waiting_retry",
					data: {
						deletePdsData: true,
						totalRecords: 2,
						deletedRecords: 0,
						currentStep: "blog_mirrors",
						stepCursor: "a",
					},
				},
			});

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
		});
	});

	describe("refusals", () => {
		it("does not count a refused record as deleted and tries it once", async () => {
			pds.seed(did, MOVIES, "a");
			pds.seed(did, MOVIES, "refused");
			pds.refused.add(`${MOVIES}/refused`);
			await service.createDeletionJob(did, true);
			await runToEnd();

			// The other movie and the profile.
			expect((await jobData()).deletedRecords).toBe(2);
			expect(
				pds.calls.filter(
					(c) => c.method === "deleteRecord" && c.rkey === "refused",
				),
			).toHaveLength(1);
		});

		it("gives up on a step that is refused as a whole, and does the others", async () => {
			for (let i = 10; i < 40; i++) {
				pds.seed(did, MOVIES, `m${i}`);
				pds.refused.add(`${MOVIES}/m${i}`);
			}
			pds.seed(did, LISTS, "l");
			await service.createDeletionJob(did, true);
			const job = await runToEnd();

			expect(job.status).toBe("failed");
			expect(job.lastError).toContain("at least 20 records");
			expect(pds.left(did, LISTS)).toEqual([]);
			expect(pds.left(did, MOVIES)).toHaveLength(30);
			expect(
				pds.calls.filter(
					(c) => c.method === "deleteRecord" && c.collection === MOVIES,
				),
			).toHaveLength(20);
		});

		it("keeps refusals across a rate limit", async () => {
			pds.seed(did, MOVIES, "a-refused");
			pds.seed(did, MOVIES, "b");
			pds.refused.add(`${MOVIES}/a-refused`);
			let limited = false;
			pds.before = async ({ method, rkey }) => {
				if (limited || method !== "deleteRecord" || rkey !== "b") return;
				limited = true;
				return rateLimited(120);
			};
			await service.createDeletionJob(did, true);
			const waiting = await tick();
			expect(waiting.status).toBe("waiting_retry");
			expect(waiting.nextRunAt.getTime()).toBeGreaterThan(nowMs() + 60_000);
			expect((await jobData()).refused).toEqual([`${MOVIES}/a-refused`]);

			expect((await runToEnd()).status).toBe("failed");
			expect(pds.left(did)).toEqual([`${MOVIES}/a-refused`]);
		});

		it.each([
			["no answer", () => Promise.reject(new TypeError("fetch failed"))],
			["an unavailable PDS", async () => pdsError(503)],
			["an expired session", async () => pdsError(401, "ExpiredToken")],
			[
				"a session error sent as 400",
				async () => pdsError(400, "ExpiredToken"),
			],
		])("stops at %s without blaming the record", async (_, answer) => {
			await mirroredReview("r1");
			pds.seed(did, MOVIES, "a");
			pds.before = ({ method, collection }) =>
				method === "deleteRecord" && collection === MOVIES
					? answer()
					: undefined;
			await service.createDeletionJob(did, true);
			const job = await runToEnd();

			expect(job.status).toBe("failed");
			expect((await jobData()).refused).toBeUndefined();
			expect(await accountExists()).toBe(true);

			pds.before = undefined;
			await service.createDeletionJob(did, true);
			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
		});

		it("takes a server error on one record for a refusal", async () => {
			pds.seed(did, MOVIES, "broken");
			pds.seed(did, MOVIES, "z");
			pds.before = ({ method, rkey }) =>
				// The batch holding it fails too.
				method === "applyWrites" ||
				(method === "deleteRecord" && rkey === "broken")
					? Promise.resolve(pdsError(500))
					: undefined;
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).lastError).toContain(`${MOVIES}/broken`);
			expect(pds.left(did)).toEqual([`${MOVIES}/broken`]);
		});

		it("names the Offprint article when that is what was refused", async () => {
			await mirroredReview("r1");
			pds.seed(did, ARTICLES, "r1", {
				document: { uri: `at://${did}/${DOCUMENTS}/r1` },
			});
			pds.refused.add(`${ARTICLES}/r1`);
			await service.createDeletionJob(did, true);
			const job = await runToEnd();

			expect(job.status).toBe("failed");
			expect((await jobData()).refused).toEqual([`${ARTICLES}/r1`]);
			expect(job.lastError).toContain("Blog Mirror");
			expect(pds.left(did)).toEqual([
				`${ARTICLES}/r1`,
				`${DOCUMENTS}/r1`,
				`${REVIEWS}/r1`,
			]);

			pds.refused.clear();
			await service.createDeletionJob(did, true);
			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
		});

		it("counts only records when a whole private Space is refused", async () => {
			scope = SPACE_SCOPES;
			await db.user.update({
				where: { did },
				data: { watchPrivacyManaged: true },
			});
			for (let i = 10; i < 30; i++) {
				pds.seedPrivate(did, WATCHES, MOVIES, `p${i}`);
				pds.refused.add(`${MOVIES}/p${i}`);
			}
			await service.createDeletionJob(did, true);

			const { lastError } = await runToEnd();
			expect(lastError).toContain("at least 20 records");
			expect(lastError).toContain("20 private");
		});

		it("does everything around a refused private record, without naming it", async () => {
			scope = SPACE_SCOPES;
			await db.user.update({
				where: { did },
				data: { watchPrivacyManaged: true },
			});
			for (const rkey of ["a", "secret", "z"])
				pds.seedPrivate(did, WATCHES, MOVIES, rkey);
			pds.seed(did, LISTS, "l");
			pds.refused.add(`${MOVIES}/secret`);
			await service.createDeletionJob(did, true);
			const job = await runToEnd();

			expect(job.status).toBe("failed");
			expect(job.lastError).toContain("1 private");
			expect(job.lastError).not.toContain("secret");
			expect(pds.leftPrivate(did)).toEqual([`${MOVIES}/secret`]);
			expect(pds.left(did)).toEqual([]);

			pds.refused.clear();
			await service.createDeletionJob(did, true);
			expect((await runToEnd()).status).toBe("completed");
			expect(pds.leftPrivate(did)).toEqual([]);
		});
	});

	describe("after a crash just before the local account is removed", () => {
		beforeEach(async () => {
			await db.authSession.create({
				data: {
					userDid: did,
					sessionData: "{}",
					deviceId: "device",
					expiresAt: dbDateFromNow(60_000),
				},
			});
			await service.createDeletionJob(did, true);
			const { id } = await latestJob();
			await db.backgroundJob.update({
				where: { id },
				data: {
					status: "waiting_retry",
					data: {
						deletePdsData: true,
						totalRecords: 1,
						deletedRecords: 1,
						currentStep: "db_cleanup",
					},
				},
			});
		});
		afterEach(() => db.authSession.deleteMany({ where: { userDid: did } }));

		it("looks for records added while the worker was down", async () => {
			pds.seed(did, MOVIES, "late");
			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
		});

		it("finishes when the crash came after the sessions were revoked", async () => {
			await db.authSession.deleteMany({ where: { userDid: did } });
			signedIn = false;
			expect((await runToEnd()).status).toBe("completed");
			expect(await accountExists()).toBe(false);
		});

		it("keeps the account when a session exists but does not work", async () => {
			signedIn = false;
			expect((await runToEnd()).status).toBe("failed");
			expect(await accountExists()).toBe(true);
		});
	});

	describe("records that appear while it runs", () => {
		it("gives up when an app keeps adding them", async () => {
			let next = 0;
			pds.afterDelete = () => pds.seed(did, MOVIES, `again${next++}`);
			await service.createDeletionJob(did, true);
			const job = await runToEnd();

			expect(job.status).toBe("failed");
			expect(job.lastError).toContain("kept appearing");
			expect(await accountExists()).toBe(true);
		});

		it.each([
			["one at a time", 1],
			["a page at a time", 20],
		])(
			"gives up when an app keeps adding private records, %s",
			async (_, size) => {
				scope = SPACE_SCOPES;
				await db.user.update({
					where: { did },
					data: { watchPrivacyManaged: true },
				});
				let next = 0;
				const add = () => {
					for (let i = 0; i < size; i++)
						pds.seedPrivate(did, WATCHES, MOVIES, `again${next++}`);
				};
				add();
				// Whenever the Space is empty, there is something new a moment later.
				pds.before = ({ isPrivate }) => {
					if (!isPrivate && pds.leftPrivate(did).length === 0) add();
					return undefined;
				};
				await service.createDeletionJob(did, true);
				const job = await runToEnd(60);

				expect(job.status).toBe("failed");
				expect(job.lastError).toContain("kept appearing");
				expect(await accountExists()).toBe(true);
				const { deletedRecords } = await jobData();
				expect(deletedRecords).toBe(1);
			},
		);

		it("deletes many private records added at once in one extra pass", async () => {
			scope = SPACE_SCOPES;
			await db.user.update({
				where: { did },
				data: { watchPrivacyManaged: true },
			});
			pds.seedPrivate(did, WATCHES, MOVIES, "a");
			pds.afterDelete = ({ collection }) => {
				if (collection !== PROFILE) return;
				pds.afterDelete = undefined;
				for (let i = 100; i < 350; i++)
					pds.seedPrivate(did, WATCHES, MOVIES, `late${i}`);
			};
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.leftPrivate(did)).toEqual([]);
			expect((await jobData()).extraPasses).toBe(1);
		});

		it("deletes private records added behind it", async () => {
			scope = SPACE_SCOPES;
			await db.user.update({
				where: { did },
				data: { watchPrivacyManaged: true },
			});
			pds.seedPrivate(did, WATCHES, MOVIES, "a");
			pds.afterDelete = ({ collection }) => {
				if (collection !== PROFILE) return;
				pds.afterDelete = undefined;
				pds.seedPrivate(did, WATCHES, MOVIES, "late");
			};
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.leftPrivate(did)).toEqual([]);
		});

		it("survives ingestion between the batches of a large account", async () => {
			await mirroredReviews(
				Array.from({ length: 210 }, (_, i) => `r${100 + i}`),
			);
			ingestImmediately();
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
			const { deletedRecords, totalRecords } = await jobData();
			expect(deletedRecords).toBe(totalRecords);
		}, 30_000);

		it("waits for a write that was already running and refuses new ones", async () => {
			let finish!: () => void;
			const writing = gate.run(did, async () => {
				await new Promise<void>((resolve) => {
					finish = resolve;
				});
				pds.seed(did, MOVIES, "in-flight");
			});
			await vi.waitFor(() => expect(finish).toBeDefined());
			await service.createDeletionJob(did, true);

			expect((await tick()).status).toBe("queued");
			expect(pds.calls).toEqual([]);
			await expect(gate.run(did, async () => {})).rejects.toBeInstanceOf(
				AccountDeletingError,
			);
			finish();
			await writing;
			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
		});

		it("allows writes again after the job failed", async () => {
			pds.seed(did, MOVIES, "refused");
			pds.refused.add(`${MOVIES}/refused`);
			await service.createDeletionJob(did, true);
			await runToEnd();
			await expect(gate.run(did, async () => "saved")).resolves.toBe("saved");
		});
	});

	it("never touches another account", async () => {
		const other = fixtureOwner("bystander");
		await db.user.create({ data: { did: other.did, handle: other.handle } });
		try {
			for (const owner of [did, other.did]) {
				pds.seed(owner, MOVIES, "same-key");
				pds.seed(owner, DOCUMENTS, "r1", { site: publication });
			}
			await mirroredReview("r1");
			const before = pds.left(other.did);
			await service.createDeletionJob(did, true);

			expect((await runToEnd()).status).toBe("completed");
			expect(pds.left(did)).toEqual([]);
			expect(pds.left(other.did)).toEqual(before);
			expect(pds.calls.every((call) => call.did === did)).toBe(true);
			expect(await db.user.count({ where: { did: other.did } })).toBe(1);
		} finally {
			await deleteFixtureOwner(db, other.did);
		}
	});
});
