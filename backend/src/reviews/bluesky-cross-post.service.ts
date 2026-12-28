import type { Agent } from "@atproto/api";
import { Injectable, NotFoundException } from "@nestjs/common";
import {
	BLUESKY_POST_MAX_BYTES,
	BLUESKY_POST_MAX_GRAPHEMES,
	type BlueskyCrossPostResult,
	blueskyPostUrl,
	graphemes,
	prepareBlueskyPost,
	publishBlueskyPost,
	truncateGraphemes,
} from "../common/bluesky-post";
import { PrismaService } from "../prisma/prisma.service";
import { ReviewMediaService } from "./review-media.service";
import { type MediaType, mediaPageUrl } from "./review-presentation";

const BLUESKY_CTA = "Read my review";

export type { BlueskyCrossPostResult } from "../common/bluesky-post";

/** The Review columns a Bluesky Cross-post reads and updates. */
export type CrossPostableReview = {
	id: string;
	rkey: string;
	title: string;
	mediaType: string;
	mediaId: string;
	seasonNumber: number;
	episodeNumber: number;
	createdAt: Date;
	blueskyPostUri: string | null;
	blueskyPostCid: string | null;
};

function crossPostText(mediaTitle: string, reviewTitle: string): string {
	return `I reviewed ${mediaTitle} on Opnshelf: “${reviewTitle}”\n\n${BLUESKY_CTA}`;
}

/** Compose within Bluesky's 300-grapheme limit, trimming review title first. */
export function composeBlueskyPostText(
	mediaTitle: string,
	reviewTitle: string,
): string {
	let resolvedReviewTitle = reviewTitle;
	let resolvedMediaTitle = mediaTitle;
	let text = crossPostText(resolvedMediaTitle, resolvedReviewTitle);

	if (graphemes(text).length > BLUESKY_POST_MAX_GRAPHEMES) {
		const withoutReview = crossPostText(resolvedMediaTitle, "");
		const reviewBudget = Math.max(
			0,
			BLUESKY_POST_MAX_GRAPHEMES - graphemes(withoutReview).length,
		);
		resolvedReviewTitle = truncateGraphemes(reviewTitle, reviewBudget);
		text = crossPostText(resolvedMediaTitle, resolvedReviewTitle);
	}

	while (
		Buffer.byteLength(text, "utf8") > BLUESKY_POST_MAX_BYTES &&
		resolvedReviewTitle.length > 0
	) {
		resolvedReviewTitle = truncateGraphemes(
			reviewTitle,
			graphemes(resolvedReviewTitle).length - 1,
		);
		text = crossPostText(resolvedMediaTitle, resolvedReviewTitle);
	}
	while (
		Buffer.byteLength(text, "utf8") > BLUESKY_POST_MAX_BYTES &&
		resolvedMediaTitle.length > 0
	) {
		resolvedMediaTitle = truncateGraphemes(
			mediaTitle,
			graphemes(resolvedMediaTitle).length - 1,
		);
		text = crossPostText(resolvedMediaTitle, resolvedReviewTitle);
	}

	if (graphemes(text).length > BLUESKY_POST_MAX_GRAPHEMES) {
		const withoutMedia = crossPostText("", resolvedReviewTitle);
		const mediaBudget = Math.max(
			0,
			BLUESKY_POST_MAX_GRAPHEMES - graphemes(withoutMedia).length,
		);
		resolvedMediaTitle = truncateGraphemes(mediaTitle, mediaBudget);
		text = crossPostText(resolvedMediaTitle, resolvedReviewTitle);
	}

	return text;
}

/**
 * Writes the optional Bluesky Cross-post for a Review (an app.bsky.feed.post in
 * the author's own repo) and records the resulting pointer on the Review row.
 * The caller owns the "what if it fails" policy; this service throws.
 */
@Injectable()
export class BlueskyCrossPostService {
	constructor(
		private prisma: PrismaService,
		private reviewMedia: ReviewMediaService,
	) {}

	async write(
		userDid: string,
		agent: Agent,
		review: CrossPostableReview,
	): Promise<BlueskyCrossPostResult> {
		if (review.blueskyPostUri) {
			return {
				status: "posted",
				uri: review.blueskyPostUri,
				url: blueskyPostUrl(userDid, review.rkey),
			};
		}

		const [user, mediaByReviewId] = await Promise.all([
			this.prisma.user.findUnique({
				where: { did: userDid },
				select: { handle: true, blueskyCrossPostEnabled: true },
			}),
			this.reviewMedia.enrichMediaForReviews([review]),
		]);
		const media = mediaByReviewId.get(review.id);
		if (!user || !media) {
			throw new NotFoundException("Review media or author not found");
		}
		if (user.blueskyCrossPostEnabled === false) {
			return { status: "not_requested" };
		}

		// Land readers on the media page with the review reader already open, so a
		// first-time visitor sees the title it is about instead of a bare review.
		// The post is permanent, so the link names the author by DID (ADR 0067).
		const shareUrl = `${mediaPageUrl(
			review.mediaType as MediaType,
			review.mediaId,
			review.seasonNumber || undefined,
			review.episodeNumber || undefined,
			media.mediaTitle,
		)}?review=${encodeURIComponent(`/reviews/${userDid}/${review.rkey}`)}`;
		const text = composeBlueskyPostText(media.label, review.title);
		const prepared = await prepareBlueskyPost(agent, {
			rkey: review.rkey,
			text,
			linkText: BLUESKY_CTA,
			url: shareUrl,
			cardTitle: `${review.title} — ${media.label}`,
			cardDescription: `A review by @${user.handle} on Opnshelf.`,
			posterPath: media.posterPath,
			createdAt: review.createdAt,
		});
		const post = await publishBlueskyPost(agent, userDid, prepared);

		await this.prisma.review.update({
			where: { id: review.id },
			data: {
				blueskyPostUri: post.uri,
				blueskyPostCid: post.cid,
			},
		});

		return {
			status: "posted",
			uri: post.uri,
			url: blueskyPostUrl(userDid, review.rkey),
		};
	}
}
