import type { InlineRun } from "./markdown-to-doc";

type FacetType =
	| "pub.leaflet.richtext.facet"
	| "app.offprint.richtext.facet"
	| "blog.pckt.richtext.facet";

export function richText<T extends FacetType>(runs: InlineRun[], facetType: T) {
	let plaintext = "";
	let byteEnd = 0;
	const facets = [];
	for (const run of runs) {
		const byteStart = byteEnd;
		plaintext += run.text;
		byteEnd = Buffer.byteLength(plaintext);
		if (run.type === "text" || byteStart === byteEnd) continue;

		const feature = {
			$type: `${facetType}#${run.type}`,
			...(run.type === "link" && { uri: run.href }),
		};
		facets.push({
			$type: facetType,
			index: { byteStart, byteEnd },
			features: [feature],
		});
	}
	return { plaintext, ...(facets.length && { facets }) };
}
