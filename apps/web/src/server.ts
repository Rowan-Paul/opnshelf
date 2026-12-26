import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { applyCatalogEdgeCache } from "./lib/catalog-edge-cache";
import { applyOutageStatus } from "./lib/ssr-outage";

export default createServerEntry({
	async fetch(request, options) {
		const response = await handler.fetch(request, options);
		return applyCatalogEdgeCache(request, applyOutageStatus(request, response));
	},
});
