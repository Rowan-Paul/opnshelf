import { parseEnvironment } from "../config/env.schema";
vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

import type { Agent } from "@atproto/api";
import type { PrismaService } from "../prisma/prisma.service";
import type { ReviewMediaService } from "./review-media.service";
import {
	BlogMirrorService,
	buildLeafletMirrorContent,
	buildMirrorContentMarkdown,
	detectPublicationService,
	slugify,
} from "./blog-mirror.service";

describe("detectPublicationService", () => {
	it("recognises readers from their theme before their URL", () => {
		expect(
			detectPublicationService({
				url: "https://custom.example",
				theme: { $type: "app.offprint.theme" },
			}),
		).toBe("offprint");
		expect(
			detectPublicationService({
				url: "https://custom.example",
				theme: { $type: "blog.pckt.theme" },
			}),
		).toBe("pckt");
	});

	it("recognises readers from their hostnames, including subdomains", () => {
		expect(detectPublicationService({ url: "https://leaflet.pub/alice" })).toBe(
			"leaflet",
		);
		expect(
			detectPublicationService({ url: "https://alice.leaflet.pub/" }),
		).toBe("leaflet");
		expect(detectPublicationService({ url: "https://offprint.app/a" })).toBe(
			"offprint",
		);
		expect(detectPublicationService({ url: "https://me.pckt.blog" })).toBe(
			"pckt",
		);
	});

	it("falls back to the portable format for unknown or invalid URLs", () => {
		expect(
			detectPublicationService({ url: "https://my-own-blog.example" }),
		).toBe("unknown");
		expect(detectPublicationService({ url: "not a url" })).toBe("unknown");
		expect(detectPublicationService({})).toBe("unknown");
	});
});

describe("slugify (blog-mirror document path)", () => {
	it("lowercases and hyphenates", () => {
		expect(slugify("My Take: Dune (2021)!")).toBe("my-take-dune-2021");
	});

	it("falls back to 'review' when nothing survives", () => {
		expect(slugify("🎬🍿")).toBe("review");
	});

	it("caps the slug without leaving a trailing hyphen", () => {
		const slug = slugify(`${"a".repeat(79)} b`);
		expect(slug.length).toBeLessThanOrEqual(80);
		expect(slug.endsWith("-")).toBe(false);
	});
});

describe("buildMirrorContentMarkdown", () => {
	it("frames the body with a linked poster header and an opnshelf promo", () => {
		const rendered = buildMirrorContentMarkdown({
			body: "Loved it.",
			mediaTitle: "Dune",
			posterPath: "/dune.jpg",
			mediaUrl: "https://opnshelf.xyz/movies/123/dune",
			typeLabel: "Movie",
		});
		const blocks = rendered.split("\n\n");
		expect(blocks[0]).toBe(
			"[![Dune](https://image.tmdb.org/t/p/w342/dune.jpg)](https://opnshelf.xyz/movies/123/dune)",
		);
		expect(blocks[1]).toBe(
			"**[Dune](https://opnshelf.xyz/movies/123/dune)** · Movie",
		);
		expect(blocks[2]).toBe("Loved it.");
		expect(blocks[3]).toBe("---");
		expect(blocks[4]).toBe(
			"*[Posted with opnshelf — track what you're watching and share your reviews on the open social web.](https://opnshelf.xyz/movies/123/dune)*",
		);
	});

	it("omits the media header when the media is unknown", () => {
		const rendered = buildMirrorContentMarkdown({
			body: "Loved it.",
			mediaTitle: null,
			posterPath: "/ignored.jpg",
			mediaUrl: "https://opnshelf.xyz",
			typeLabel: "Movie",
		});
		expect(rendered.startsWith("Loved it.")).toBe(true);
		expect(rendered).not.toContain("image.tmdb.org");
	});
});

describe("buildLeafletMirrorContent", () => {
	it("leads with a linked media title and closes with the promo link", () => {
		const content = buildLeafletMirrorContent({
			body: "Loved it.",
			mediaTitle: "Dune",
			mediaUrl: "https://opnshelf.xyz/movies/123/dune",
			typeLabel: "Movie",
		}) as { $type: string; pages: Array<{ blocks: unknown[] }> };
		expect(content.$type).toBe("pub.leaflet.content");
		// header paragraph + body paragraph + promo paragraph
		expect(content.pages[0].blocks).toHaveLength(3);
	});
});

describe("BlogMirrorService", () => {
	const mockPrisma = {
		user: { findUnique: vi.fn() },
		review: { findUnique: vi.fn(), updateMany: vi.fn() },
	};
	const mockGetRecord = vi.fn();
	const mockReviewMedia = { enrichMediaForReviews: vi.fn() };
	const mockPutRecord = vi.fn();
	const mockDeleteRecord = vi.fn();
	const agent = {
		com: {
			atproto: {
				repo: {
					getRecord: mockGetRecord,
					putRecord: mockPutRecord,
					deleteRecord: mockDeleteRecord,
				},
			},
		},
	} as unknown as Agent;

	const review = {
		id: "review-1",
		rkey: "rkey-1",
		title: "My take",
		markdown: "Loved it.",
		spoiler: false,
		mediaType: "movie",
		mediaId: "123",
		seasonNumber: 0,
		episodeNumber: 0,
		createdAt: new Date("2024-01-01"),
		mirrorToBlog: true,
	};
	const pointer = {
		blogDocumentUri: "at://did:plc:abc123/site.standard.document/mirror-1",
		blogDocumentCid: "cid-doc",
	};
	const publicationUri =
		"at://did:plc:abc123/site.standard.publication/leaflet";

	let service: BlogMirrorService;

	beforeEach(() => {
		vi.clearAllMocks();
		service = new BlogMirrorService(
			mockPrisma as unknown as PrismaService,
			mockReviewMedia as unknown as ReviewMediaService,
			parseEnvironment({}),
		);
		mockPrisma.review.findUnique.mockResolvedValue(pointer);
		mockPrisma.user.findUnique.mockResolvedValue({
			reviewsPublicationUri: publicationUri,
		});
		mockGetRecord.mockResolvedValue({
			data: { value: { site: publicationUri } },
		});
	});

	it("removes the managed document and its Offprint article on opt-out", async () => {
		mockDeleteRecord.mockResolvedValue({});

		const result = await service.sync("did:plc:abc123", agent, {
			...review,
			mirrorToBlog: false,
		});

		for (const collection of [
			"site.standard.document",
			"app.offprint.document.article",
		])
			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection,
				rkey: "mirror-1",
			});
		expect(result).toEqual({ blogDocumentUri: null, blogDocumentCid: null });
	});

	it("pauses when no Publication is selected any more", async () => {
		mockPrisma.user.findUnique.mockResolvedValue({
			reviewsPublicationUri: null,
		});

		expect(await service.sync("did:plc:abc123", agent, review)).toEqual(
			pointer,
		);
		expect(mockPutRecord).not.toHaveBeenCalled();
		expect(mockDeleteRecord).not.toHaveBeenCalled();
	});

	it("keeps the stored pointer when a PDS write fails", async () => {
		mockReviewMedia.enrichMediaForReviews.mockResolvedValue(new Map());
		mockPutRecord.mockRejectedValue(new Error("PDS down"));

		expect(await service.sync("did:plc:abc123", agent, review)).toEqual(
			pointer,
		);
	});

	it("does not write or delete when it cannot tell whose document it is", async () => {
		mockGetRecord.mockRejectedValue(new Error("PDS down"));

		await service.sync("did:plc:abc123", agent, review);
		await service.sync("did:plc:abc123", agent, {
			...review,
			mirrorToBlog: false,
		});
		await service.delete("did:plc:abc123", agent, review);

		expect(mockGetRecord).toHaveBeenCalledTimes(3);
		expect(mockPutRecord).not.toHaveBeenCalled();
		expect(mockDeleteRecord).not.toHaveBeenCalled();
		expect(mockPrisma.review.updateMany).not.toHaveBeenCalled();
	});

	it("delete leaves the PDS alone when no mirror is stored", async () => {
		mockPrisma.review.findUnique.mockResolvedValue({
			blogDocumentUri: null,
			blogDocumentCid: null,
		});
		await service.delete("did:plc:abc123", agent, review);
		expect(mockDeleteRecord).not.toHaveBeenCalled();
	});

	it("delete swallows PDS failures", async () => {
		mockDeleteRecord.mockRejectedValue(new Error("gone"));
		await expect(
			service.delete("did:plc:abc123", agent, review),
		).resolves.toBeUndefined();
		expect(mockDeleteRecord).toHaveBeenCalledWith({
			repo: "did:plc:abc123",
			collection: "site.standard.document",
			rkey: "mirror-1",
		});
	});
});
