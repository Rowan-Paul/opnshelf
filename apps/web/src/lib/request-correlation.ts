import { client } from "@opnshelf/api";

const correlationHeader = "X-Opnshelf-Client-Request-ID";
const showDelete = "/shows/watched/{showId}";
const requestIds = new WeakMap<Request, string>();
const failureIds = new WeakMap<object, string>();

/** Correlate selected Web mutations when the API response never comes back. */
export function installRequestCorrelation() {
	const request = client.interceptors.request.use((request, options) => {
		const showRemoval =
			request.method === "DELETE" && options.url === showDelete;
		const traktConnect =
			request.method === "POST" &&
			options.url === "/integrations/{provider}/connect" &&
			options.path?.provider === "trakt";
		if (showRemoval || traktConnect) {
			const id = globalThis.crypto?.randomUUID?.();
			if (id) {
				request.headers.set(correlationHeader, id);
				requestIds.set(request, id);
			}
		}
		return request;
	});
	const error = client.interceptors.error.use((error, response, request) => {
		if (!response && request && error && typeof error === "object") {
			const id = requestIds.get(request);
			if (id) failureIds.set(error, id);
		}
		return error;
	});
	return () => {
		client.interceptors.request.eject(request);
		client.interceptors.error.eject(error);
	};
}

export function correlatedFailureId(error: unknown) {
	return error && typeof error === "object" ? failureIds.get(error) : undefined;
}
