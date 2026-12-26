import type { Agent } from "@atproto/api";
import { Logger } from "@nestjs/common";
import { TMDB_IMAGE_BASE } from "../reviews/review-presentation";
import { safeFetch } from "./safe-fetch";

/**
 * Writes an app.bsky.feed.post to the User's own repo. Shared by the Bluesky
 * Cross-posts for Reviews (ADR 0029) and Watching Check-ins (ADR 0060).
 */

const BLUESKY_APP_ORIGIN = "https://bsky.app";
const BLUESKY_POST_COLLECTION = "app.bsky.feed.post";
export const BLUESKY_POST_MAX_GRAPHEMES = 300;
export const BLUESKY_POST_MAX_BYTES = 3_000;
const BLUESKY_THUMB_MAX_BYTES = 1_000_000;

const logger = new Logger("BlueskyPost");

export type BlueskyCrossPostResult =
	| { status: "not_requested" }
	| { status: "posted"; uri: string; url: string }
	| { status: "failed" };

export function blueskyPostUrl(userDid: string, rkey: string): string {
	return `${BLUESKY_APP_ORIGIN}/profile/${userDid}/post/${rkey}`;
}

export function graphemes(value: string): string[] {
	const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
	return Array.from(segmenter.segment(value), (part) => part.segment);
}

export function truncateGraphemes(value: string, max: number): string {
	const parts = graphemes(value);
	if (parts.length <= max) return value;
	if (max <= 0) return "";
	if (max === 1) return "…";
	return `${parts.slice(0, max - 1).join("")}…`;
}

/** Rich-text facet offsets are UTF-8 bytes, not JS UTF-16 indices. */
export function blueskyLinkFacet(text: string, linkText: string, uri: string) {
	const start = text.lastIndexOf(linkText);
	if (start < 0) {
		throw new Error("Bluesky call to action missing from post text");
	}
	return {
		index: {
			byteStart: Buffer.byteLength(text.slice(0, start), "utf8"),
			byteEnd: Buffer.byteLength(
				text.slice(0, start + linkText.length),
				"utf8",
			),
		},
		features: [{ $type: "app.bsky.richtext.facet#link", uri }],
	};
}

async function uploadThumbnail(
	agent: Agent,
	posterPath: string | null,
): Promise<unknown | undefined> {
	if (!posterPath) return undefined;
	try {
		const response = await safeFetch(`${TMDB_IMAGE_BASE}${posterPath}`, {
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) return undefined;
		const contentType = response.headers.get("content-type") ?? "";
		if (!contentType.startsWith("image/")) return undefined;
		const declaredLength = Number(response.headers.get("content-length"));
		if (declaredLength > BLUESKY_THUMB_MAX_BYTES) return undefined;
		if (!response.body) return undefined;
		const chunks: Uint8Array[] = [];
		let total = 0;
		for await (const chunk of response.body) {
			total += chunk.byteLength;
			if (total > BLUESKY_THUMB_MAX_BYTES) return undefined;
			chunks.push(chunk);
		}
		const bytes = Buffer.concat(chunks);
		const uploaded = await agent.uploadBlob(bytes, { encoding: contentType });
		return uploaded.data.blob;
	} catch (error) {
		logger.warn(
			"Bluesky card thumbnail upload failed; posting without it",
			error instanceof Error ? error.stack : undefined,
		);
		return undefined;
	}
}

export type BlueskyPostDraft = {
	/** A stable key, so a retry rewrites the same post. */
	rkey: string;
	text: string;
	/** The part of `text` that links to `url`. */
	linkText: string;
	url: string;
	cardTitle: string;
	cardDescription: string;
	posterPath: string | null;
	createdAt: Date;
};

/** The slow half: fetches and uploads the thumbnail. Publishes nothing. */
export async function prepareBlueskyPost(agent: Agent, post: BlueskyPostDraft) {
	const thumb = await uploadThumbnail(agent, post.posterPath);
	const external: Record<string, unknown> = {
		uri: post.url,
		title: post.cardTitle,
		description: post.cardDescription,
	};
	if (thumb) external.thumb = thumb;
	return {
		collection: BLUESKY_POST_COLLECTION,
		rkey: post.rkey,
		record: {
			$type: BLUESKY_POST_COLLECTION,
			text: post.text,
			facets: [blueskyLinkFacet(post.text, post.linkText, post.url)],
			embed: { $type: "app.bsky.embed.external", external },
			createdAt: post.createdAt.toISOString(),
		},
	};
}

export async function publishBlueskyPost(
	agent: Agent,
	userDid: string,
	prepared: Awaited<ReturnType<typeof prepareBlueskyPost>>,
	signal?: AbortSignal,
): Promise<{ uri: string; cid: string }> {
	const { data } = await agent.com.atproto.repo.putRecord(
		{ repo: userDid, ...prepared },
		...(signal ? [{ signal }] : []),
	);
	return { uri: data.uri, cid: data.cid };
}
