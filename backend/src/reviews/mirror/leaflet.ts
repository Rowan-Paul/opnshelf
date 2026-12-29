import type { DocumentBlock, InlineRun } from "./markdown-to-doc";
import { richText } from "./rich-text";

type LeafletFacet = {
	$type: "pub.leaflet.richtext.facet";
	index: { byteStart: number; byteEnd: number };
	features: Array<{ $type: string; uri?: string }>;
};

type LeafletTextBlock = {
	$type:
		| "pub.leaflet.blocks.text"
		| "pub.leaflet.blocks.header"
		| "pub.leaflet.blocks.blockquote";
	plaintext: string;
	facets?: LeafletFacet[];
	level?: number;
};

function textBlock(
	runs: InlineRun[],
	type: LeafletTextBlock["$type"] = "pub.leaflet.blocks.text",
	level?: number,
): LeafletTextBlock {
	return {
		$type: type,
		...richText(runs, "pub.leaflet.richtext.facet"),
		...(level && { level }),
	};
}

function leafBlock(block: DocumentBlock): Record<string, unknown> {
	switch (block.type) {
		case "heading":
			return textBlock(block.runs, "pub.leaflet.blocks.header", block.level);
		case "blockquote":
			return textBlock(block.runs, "pub.leaflet.blocks.blockquote");
		case "codeBlock":
			return {
				$type: "pub.leaflet.blocks.code",
				plaintext: block.code,
				...(block.language && { language: block.language }),
			};
		case "list":
			return {
				$type: block.ordered
					? "pub.leaflet.blocks.orderedList"
					: "pub.leaflet.blocks.unorderedList",
				children: block.items.map((runs) => ({ content: textBlock(runs) })),
			};
		case "paragraph":
			return textBlock(block.runs);
	}
}

/** Serialise the app-neutral document model to Leaflet's rich content union. */
export function documentToLeafletContent(
	blocks: DocumentBlock[],
): Record<string, unknown> {
	return {
		$type: "pub.leaflet.content",
		pages: [
			{
				$type: "pub.leaflet.pages.linearDocument",
				blocks: blocks.map((block) => ({
					$type: "pub.leaflet.pages.linearDocument#block",
					block: leafBlock(block),
				})),
			},
		],
	};
}
