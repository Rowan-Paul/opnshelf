import type { DocumentBlock, InlineRun } from "./markdown-to-doc";
import { richText } from "./rich-text";

function textItem(runs: InlineRun[]): Record<string, unknown> {
	return {
		$type: "blog.pckt.block.text",
		...richText(runs, "blog.pckt.richtext.facet"),
	};
}

/** Pckt's supported portable subset is a sequence of rich text blocks. */
export function documentToPcktContent(
	blocks: DocumentBlock[],
): Record<string, unknown> {
	const items = blocks.flatMap((block) => {
		switch (block.type) {
			case "heading":
				return [
					textItem([
						{ type: "bold", text: `${"#".repeat(block.level)} ` },
						...block.runs,
					]),
				];
			case "blockquote":
				return [textItem([{ type: "text", text: "> " }, ...block.runs])];
			case "codeBlock":
				return [textItem([{ type: "code", text: block.code }])];
			case "list":
				return block.items.map((runs, index) =>
					textItem([
						{ type: "text", text: block.ordered ? `${index + 1}. ` : "• " },
						...runs,
					]),
				);
			case "paragraph":
				return [textItem(block.runs)];
		}
		return [];
	});
	return { $type: "blog.pckt.content", items };
}
