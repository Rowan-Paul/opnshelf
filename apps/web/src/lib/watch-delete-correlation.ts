import { client } from "@opnshelf/api";

const correlationHeader = "X-Opnshelf-Client-Request-ID";
const showDelete = "/shows/watched/{showId}";
const requestIds = new WeakMap<Request, string>();
const failureIds = new WeakMap<object, string>();

/** Correlate Web show removals even when the API response never comes back. */
export function installWatchDeleteCorrelation() {
	const request = client.interceptors.request.use((request, options) => {
		if (request.method === "DELETE" && options.url === showDelete) {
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

export function watchDeleteFailureId(error: unknown) {
	return error && typeof error === "object" ? failureIds.get(error) : undefined;
}
