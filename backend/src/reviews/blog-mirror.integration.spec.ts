import { cidForCbor } from "@atproto/common";
import { PrismaPg } from "@prisma/adapter-pg";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { parseEnvironment } from "../config/env.schema";
import { PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { UsersService } from "../users/users.service";
import { BlogMirrorService } from "./blog-mirror.service";
import type { BlueskyCrossPostService } from "./bluesky-cross-post.service";
import type { ReviewLikesService } from "./review-likes.service";
import { ReviewMediaService } from "./review-media.service";
import { type ATSession, ReviewsService } from "./reviews.service";

const url = process.env.SOCIAL_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Blog Mirror tests require a disposable local database");

const DOCUMENT = "site.standard.document";
const ARTICLE = "app.offprint.document.article";
const PUBLICATION = "site.standard.publication";

type StubWrite = { method: string; collection: string; rkey: string };

/** An in-memory PDS behind the session, so the real Agent does the calls. */
class StubPds {
	readonly records = new Map<string, { cid: string; value: unknown }>();
	writes: StubWrite[] = [];
	/** Runs before a write is applied. Throwing refuses it. */
	before: (write: StubWrite) => Promise<void> | void = () => {};
	/** Runs after a write is applied. Throwing loses the answer. */
	after: (write: StubWrite) => Promise<void> | void = () => {};

	constructor(readonly did: string) {}

	get session(): ATSession {
		return {
			did: this.did,
			fetchHandler: (path: string, init?: RequestInit) =>
				this.handle(path, init),
		} as ATSession;
	}

	reset() {
		this.writes = [];
		this.before = () => {};
		this.after = () => {};
	}

	uri(collection: string, rkey: string) {
		return `at://${this.did}/${collection}/${rkey}`;
	}

	list(collection: string) {
		return [...this.records]
			.filter(([key]) => key.startsWith(`${collection}/`))
			.map(([key, { cid, value }]) => ({
				uri: `at://${this.did}/${key}`,
				cid,
				value: value as Record<string, unknown>,
			}));
	}

	async save(key: string, value: unknown) {
		const cid = (await cidForCbor(value)).toString();
		this.records.set(key, { cid, value });
		return cid;
	}

	mirrorWrites() {
		return this.writes.filter(({ collection }) =>
			[DOCUMENT, ARTICLE].includes(collection),
		);
	}

	private async handle(path: string, init?: RequestInit): Promise<Response> {
		const target = new URL(path, "http://pds.invalid");
		const method = target.pathname.split(".").at(-1) ?? "";
		const query = target.searchParams;
		if (method === "listRecords")
			return Response.json({
				records: this.list(query.get("collection") ?? ""),
			});
		if (method === "getRecord") {
			const key = `${query.get("collection")}/${query.get("rkey")}`;
			const found = this.records.get(key);
			return found
				? Response.json({ uri: `at://${this.did}/${key}`, ...found })
				: Response.json(
						{ error: "RecordNotFound", message: "Could not locate record" },
						{ status: 400 },
					);
		}
		const body = JSON.parse(await new Response(init?.body).text());
		const write = { method, collection: body.collection, rkey: body.rkey };
		const key = `${body.collection}/${body.rkey}`;
		await this.before(write);
		this.writes.push(write);
		const cid =
			method === "putRecord" ? await this.save(key, body.record) : undefined;
		if (method === "deleteRecord") this.records.delete(key);
		else if (!cid) throw new Error(`The stub PDS has no ${method}`);
		await this.after(write);
		return Response.json(cid ? { uri: `at://${this.did}/${key}`, cid } : {});
	}
}

describe.skipIf(!url)("Blog Mirror and its Publication", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
	});
	const prisma = db as unknown as PrismaService;
	/** Runs once, just before an edit claims a document of its own. */
	let beforeClaim: (() => Promise<unknown>) | undefined;
	const mirrorDb = new Proxy(prisma, {
		get(target, key, receiver) {
			if (key !== "$transaction") return Reflect.get(target, key, receiver);
			return async (run: Parameters<PrismaService["$transaction"]>[0]) => {
				const hook = beforeClaim;
				beforeClaim = undefined;
				await hook?.();
				return target.$transaction(run);
			};
		},
	});
	const reviews = new ReviewsService(
		prisma,
		new ReviewMediaService(prisma),
		new BlogMirrorService(
			mirrorDb,
			new ReviewMediaService(prisma),
			parseEnvironment({}),
		),
		{} as BlueskyCrossPostService,
		{} as ReviewLikesService,
	);
	const unused = {} as never;
	const users = new UsersService(
		prisma,
		unused,
		unused,
		unused,
		reviews,
		unused,
		unused,
		unused,
		unused,
	);

	let owner = fixtureOwner("blog-mirror");
	let pds = new StubPds(owner.did);
	let oldBlog = "";
	let newBlog = "";

	beforeAll(() => {
		vi.spyOn(
			(reviews as unknown as { blogMirror: { logger: { warn: () => void } } })
				.blogMirror.logger,
			"warn",
		).mockImplementation(() => {});
	});

	beforeEach(async () => {
		await deleteFixtureOwner(db, owner.did);
		owner = fixtureOwner("blog-mirror");
		pds = new StubPds(owner.did);
		oldBlog = pds.uri(PUBLICATION, "old");
		newBlog = pds.uri(PUBLICATION, "new");
		for (const rkey of ["old", "new"])
			await pds.save(`${PUBLICATION}/${rkey}`, {
				name: rkey,
				url: `https://${rkey}.example`,
			});
		await db.user.create({
			data: {
				did: owner.did,
				handle: owner.handle,
				blogIntegrationEnabled: true,
				reviewsPublicationUri: oldBlog,
				reviewsPublicationName: "old",
				reviewsMirrorFormat: "offprint",
			},
		});
	});

	afterAll(async () => {
		await deleteFixtureOwner(db, owner.did);
		await db.$disconnect();
	});

	const write = (mirrorToBlog = true) =>
		reviews.createReview(owner.did, pds.session, {
			mediaType: "movie",
			mediaId: `${owner.prefix}-movie`,
			title: "First take",
			markdown: "Loved it.",
			mirrorToBlog,
		} as Parameters<ReviewsService["createReview"]>[2]);
	const edit = (id: string, title: string, rest: object = {}) =>
		reviews.updateReview(owner.did, pds.session, id, { title, ...rest });
	const settings = (dto: object) =>
		users.updateUserSettings(owner.did, dto, pds.session);
	const stored = (id: string) => db.review.findUniqueOrThrow({ where: { id } });
	const documents = () => pds.list(DOCUMENT);
	const documentsIn = (publication: string) =>
		documents().filter(({ value }) => value.site === publication);
	const snapshot = () =>
		structuredClone([...documents(), ...pds.list(ARTICLE)]);

	describe("another Publication", () => {
		it("writes nothing, forgets the old documents and leaves them as they are", async () => {
			const review = await write();
			const before = snapshot();
			const { updatedAt } = await stored(review.id);
			pds.reset();

			await settings({
				reviewsPublicationUri: newBlog,
				reviewsMirrorFormat: "leaflet",
			});

			expect(pds.writes).toEqual([]);
			expect(snapshot()).toEqual(before);
			expect(await stored(review.id)).toMatchObject({
				blogDocumentUri: null,
				blogDocumentCid: null,
				// Readers see this date as "updated".
				updatedAt,
			});
		});

		it("puts the next edit in a new document and keeps to that one", async () => {
			const review = await write();
			const before = snapshot();
			await settings({
				reviewsPublicationUri: newBlog,
				reviewsMirrorFormat: "leaflet",
			});

			await edit(review.id, "Second take");
			await edit(review.id, "Third take");

			expect(snapshot()).toEqual(expect.arrayContaining(before));
			const [mirror, ...others] = documentsIn(newBlog);
			expect(others).toEqual([]);
			expect(mirror.value.title).toBe("Third take");
			expect(await stored(review.id)).toMatchObject({
				blogDocumentUri: mirror.uri,
				blogDocumentCid: mirror.cid,
			});
		});

		it("does not take an abandoned document back when the User returns to its Publication", async () => {
			const review = await write();
			const before = snapshot();
			await settings({ reviewsPublicationUri: newBlog });
			await settings({ reviewsPublicationUri: oldBlog });

			await edit(review.id, "Second take");

			expect(snapshot()).toEqual(expect.arrayContaining(before));
			expect(documentsIn(oldBlog)).toHaveLength(2);
		});

		it.each(["edited with mirroring off", "deleted"])(
			"keeps the abandoned document when the Review is %s",
			async (action) => {
				const review = await write();
				const before = snapshot();
				await settings({ reviewsPublicationUri: newBlog });

				if (action === "deleted")
					await reviews.deleteReview(owner.did, pds.session, review.id);
				else await edit(review.id, "Second take", { mirrorToBlog: false });

				expect(snapshot()).toEqual(before);
			},
		);

		// Users who changed Publication before this rule was built can still have
		// a pointer to a document in the old one.
		describe("with a pointer left from before", () => {
			const leftover = async () => {
				const review = await write();
				await db.user.update({
					where: { did: owner.did },
					data: { reviewsPublicationUri: newBlog },
				});
				return { review, before: snapshot() };
			};

			it("edits into a new document", async () => {
				const { review, before } = await leftover();
				await edit(review.id, "Second take");
				expect(snapshot()).toEqual(expect.arrayContaining(before));
				expect(documentsIn(newBlog)).toHaveLength(1);
			});

			it("opts out without deleting the old document", async () => {
				const { review, before } = await leftover();
				await edit(review.id, "Second take", { mirrorToBlog: false });
				expect(snapshot()).toEqual(before);
				expect((await stored(review.id)).blogDocumentUri).toBeNull();
			});

			it("is only forgotten when the User saves the Publication again", async () => {
				const { review, before } = await leftover();
				await settings({ reviewsPublicationUri: newBlog });
				expect(snapshot()).toEqual(before);
				expect((await stored(review.id)).blogDocumentUri).toBeNull();
			});

			it.each(["edited", "opted out", "deleted"])(
				"keeps the old document when no Publication is selected and the Review is %s",
				async (action) => {
					const { review, before } = await leftover();
					await settings({ reviewsPublicationUri: null });
					if (action === "deleted")
						await reviews.deleteReview(owner.did, pds.session, review.id);
					else
						await edit(review.id, "Second take", {
							mirrorToBlog: action === "edited",
						});
					expect(snapshot()).toEqual(before);
				},
			);

			it("deletes the Review without the old document", async () => {
				const { review, before } = await leftover();
				await reviews.deleteReview(owner.did, pds.session, review.id);
				expect(snapshot()).toEqual(before);
			});
		});
	});

	describe("the same Publication", () => {
		it("rewrites the managed document in place on a format change", async () => {
			const review = await write();
			const [{ uri }] = documents();
			expect(pds.list(ARTICLE)).toHaveLength(1);

			await settings({
				reviewsPublicationUri: oldBlog,
				reviewsMirrorFormat: "leaflet",
			});

			expect(documents()).toMatchObject([
				{ uri, value: { content: { $type: "pub.leaflet.content" } } },
			]);
			expect(pds.list(ARTICLE)).toEqual([]);
			expect((await stored(review.id)).blogDocumentUri).toBe(uri);
		});

		it("does not publish Reviews that have no mirror", async () => {
			await write();
			await settings({ reviewsPublicationUri: newBlog });
			pds.reset();

			await settings({ reviewsPublicationUri: newBlog });
			await settings({ reviewsMirrorFormat: "pckt" });

			expect(pds.writes).toEqual([]);
		});

		it("resumes the same document after disconnecting and reconnecting", async () => {
			const review = await write();
			const [{ uri }] = documents();
			const connected = (blogIntegrationEnabled: boolean) =>
				db.user.update({
					where: { did: owner.did },
					data: { blogIntegrationEnabled },
				});
			await connected(false);
			pds.reset();
			await edit(review.id, "While paused");
			expect(pds.mirrorWrites()).toEqual([]);

			await connected(true);
			await edit(review.id, "Back again");

			expect(documents()).toMatchObject([
				{ uri, value: { title: "Back again" } },
			]);
		});

		it("removes the managed document and article by their own key", async () => {
			const review = await write();
			await settings({ reviewsPublicationUri: newBlog });
			await edit(review.id, "Second take");
			expect(documents()).toHaveLength(2);
			expect(pds.list(ARTICLE)).toHaveLength(2);

			await reviews.deleteReview(owner.did, pds.session, review.id);

			expect(documentsIn(newBlog)).toEqual([]);
			expect(documentsIn(oldBlog)).toHaveLength(1);
			expect(pds.list(ARTICLE)).toHaveLength(1);
		});
	});

	describe("failures and races", () => {
		it("does not publish into a Publication chosen while mirrors are rewritten", async () => {
			await write();
			await write();
			pds.after = async (write) => {
				if (write.collection !== DOCUMENT) return;
				pds.after = () => {};
				await settings({ reviewsPublicationUri: newBlog });
			};

			await settings({ reviewsMirrorFormat: "leaflet" });

			expect(documentsIn(newBlog)).toEqual([]);
			expect(documentsIn(oldBlog)).toHaveLength(2);
		});

		it.each([
			["before the edit writes the document", "before", "putRecord", false],
			["before the edit writes the article", "after", "putRecord", false],
			[
				"and has deleted but not yet forgotten it",
				"after",
				"deleteRecord",
				true,
			],
		] as const)(
			"leaves no untracked document when an opt-out crosses an edit %s",
			async (_, when, method, optOutFirst) => {
				const review = await write();
				const optOut = () => edit(review.id, "Out", { mirrorToBlog: false });
				const stay = () => edit(review.id, "In", { mirrorToBlog: true });
				pds[when] = async (write) => {
					if (write.collection !== DOCUMENT || write.method !== method) return;
					pds[when] = () => {};
					await (optOutFirst ? stay() : optOut());
				};

				await (optOutFirst ? optOut() : stay());

				expect(snapshot()).toEqual([]);
				expect((await stored(review.id)).blogDocumentUri).toBeNull();
			},
		);

		it("does not answer with a document that was abandoned meanwhile", async () => {
			pds.after = async (write) => {
				if (write.collection !== DOCUMENT) return;
				pds.after = () => {};
				await settings({ reviewsPublicationUri: newBlog });
			};

			const review = await write();

			expect(review.blogDocumentUri).toBeNull();
			expect((await stored(review.id)).blogDocumentUri).toBeNull();
		});

		it("still removes the Offprint article when its document is already gone", async () => {
			const review = await write();
			const [{ uri }] = documents();
			pds.records.delete(uri.replace(`at://${owner.did}/`, ""));
			// Some servers refuse to delete a record that is not there.
			pds.before = ({ method, collection }) => {
				if (method === "deleteRecord" && collection === DOCUMENT)
					throw new Error("Delete target record does not exist");
			};

			await edit(review.id, "Second take", { mirrorToBlog: false });

			expect(pds.list(ARTICLE)).toEqual([]);
			expect((await stored(review.id)).blogDocumentUri).toBeNull();
		});

		const failOnce = (when: "before" | "after", collection: string) => {
			pds[when] = (write) => {
				if (write.method !== "putRecord" || write.collection !== collection)
					return;
				pds[when] = () => {};
				throw new Error("The PDS connection was lost");
			};
		};

		it.each([
			["the PDS refuses the document", "before", DOCUMENT],
			["the answer to the document write is lost", "after", DOCUMENT],
			["the Offprint article fails", "before", ARTICLE],
		] as const)("ends with one document when %s", async (_, when, target) => {
			const review = await write();
			await settings({ reviewsPublicationUri: newBlog });
			failOnce(when, target);

			await edit(review.id, "Second take");
			await edit(review.id, "Third take");

			const [mirror, ...others] = documentsIn(newBlog);
			expect(others).toEqual([]);
			expect(mirror.value.title).toBe("Third take");
			expect((await stored(review.id)).blogDocumentUri).toBe(mirror.uri);
			expect(documentsIn(oldBlog)).toHaveLength(1);
		});

		it("knows the document's key before it exists, so a crash cannot lose it", async () => {
			const review = await write();
			await settings({ reviewsPublicationUri: newBlog });
			let pointer: string | null = null;
			let written = "";
			pds.before = async (write) => {
				if (write.collection !== DOCUMENT) return;
				written = pds.uri(DOCUMENT, write.rkey);
				pointer = (await stored(review.id)).blogDocumentUri;
			};

			await edit(review.id, "Second take");

			expect(written).not.toBe("");
			expect(pointer).toBe(written);
		});

		it("gives two edits at once one document", async () => {
			const review = await write();
			await settings({ reviewsPublicationUri: newBlog });

			await Promise.all([edit(review.id, "Left"), edit(review.id, "Right")]);

			const [mirror, ...others] = documentsIn(newBlog);
			expect(others).toEqual([]);
			expect((await stored(review.id)).blogDocumentUri).toBe(mirror.uri);
		});

		it("shares the document that another edit claimed first", async () => {
			const review = await write();
			await settings({ reviewsPublicationUri: newBlog });
			beforeClaim = () => edit(review.id, "First to claim");

			await edit(review.id, "Second to claim");

			const [mirror, ...others] = documentsIn(newBlog);
			expect(others).toEqual([]);
			expect((await stored(review.id)).blogDocumentUri).toBe(mirror.uri);
		});

		it("claims nothing for a Publication that was just replaced", async () => {
			const review = await write(false);
			pds.reset();
			beforeClaim = () => settings({ reviewsPublicationUri: newBlog });

			await edit(review.id, "Second take", { mirrorToBlog: true });

			expect(pds.mirrorWrites()).toEqual([]);
			expect((await stored(review.id)).blogDocumentUri).toBeNull();
		});

		it("does not restore the old pointer when the Publication changes during an edit", async () => {
			const review = await write();
			pds.after = async (write) => {
				if (write.collection !== DOCUMENT) return;
				pds.after = () => {};
				await settings({ reviewsPublicationUri: newBlog });
			};

			await edit(review.id, "Second take");
			expect((await stored(review.id)).blogDocumentUri).toBeNull();

			const abandoned = snapshot();
			await edit(review.id, "Third take");
			expect(snapshot()).toEqual(expect.arrayContaining(abandoned));
			expect(documentsIn(newBlog)).toHaveLength(1);
		});
	});
});
