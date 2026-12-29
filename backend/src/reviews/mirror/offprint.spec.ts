import { expect, it } from "vitest";
import { markdownToDocument } from "./markdown-to-doc";
import { documentToOffprintContent } from "./offprint";

it("emits Offprint link facets in UTF-8 bytes and omits empty facet lists", () => {
	const blocks = markdownToDocument("🌍 [café](https://example.com)\n\nPlain");

	expect(documentToOffprintContent(blocks)).toStrictEqual({
		$type: "app.offprint.content",
		items: [
			{
				$type: "app.offprint.block.text",
				plaintext: "🌍 café",
				facets: [
					{
						$type: "app.offprint.richtext.facet",
						index: { byteStart: 5, byteEnd: 10 },
						features: [
							{
								$type: "app.offprint.richtext.facet#link",
								uri: "https://example.com",
							},
						],
					},
				],
			},
			{ $type: "app.offprint.block.text", plaintext: "Plain" },
		],
	});
});
