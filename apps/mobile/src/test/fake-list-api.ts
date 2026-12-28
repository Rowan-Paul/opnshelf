import {
	configureApiClient,
	type ListWithItemsDto,
	retryTransientFailures,
} from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react-test-renderer";
import { vi } from "vitest";
import { deferred } from "./async-races";

export const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/**
 * One List on a fake server, behind `fetch`. It answers paged reads, full
 * reads, removals and order saves like the API, so tests run the real hooks.
 */
export class FakeListApi {
	/** The server's current items, in order. */
	ids: string[];
	uri = "at://did:plc:alice/xyz.opnshelf.list/mine";
	/** Reads as "full" or "page N", writes as "remove" and "save". */
	requests: string[] = [];
	/** Return a Response or throw to break a request; undefined answers it. */
	intercept: (request: string) => Promise<Response | undefined> = async () =>
		undefined;

	constructor(count: number) {
		this.ids = Array.from({ length: count }, (_, i) => `item-${i}`);
		configureApiClient("http://api.test");
		vi.stubGlobal("fetch", (request: Request) => this.fetch(request));
	}

	/**
	 * Holds the next request with this name. `answer: "now"` reads the List at
	 * once and delays the response; "on release" reads it when released.
	 */
	hold(name: string, answer: "now" | "on release" = "on release") {
		const gate = deferred();
		const next = this.intercept;
		let used = false;
		this.intercept = async (request) => {
			if (request !== name || used) return next(request);
			used = true;
			const early = answer === "now" ? this.read(name) : undefined;
			await gate.promise;
			return early;
		};
		return () => gate.resolve();
	}

	private read(name: string) {
		const size = name === "full" ? Math.max(this.ids.length, 1) : 30;
		const page = name === "full" ? 1 : Number(name.slice(5));
		return json({
			name: "Mine",
			slug: "mine",
			uri: this.uri,
			orderVersion: name === "full" ? this.ids.join() : undefined,
			items: this.ids.slice((page - 1) * size, page * size).map((id) => ({
				id,
				mediaId: id.slice(5),
				mediaType: "movie",
				media: { title: `Movie ${id.slice(5)}` },
			})),
			total: this.ids.length,
			page,
			totalPages: Math.ceil(this.ids.length / size),
			hasNextPage: page * size < this.ids.length,
		} as unknown as ListWithItemsDto);
	}

	private async fetch(request: Request) {
		const url = new URL(request.url);
		const page = url.searchParams.get("page");
		const name =
			request.method === "DELETE"
				? "remove"
				: request.method === "PUT"
					? "save"
					: page
						? `page ${page}`
						: "full";
		this.requests.push(name);
		const answer =
			(await this.intercept(name)) ?? (await this.answer(request, name));
		request.signal.throwIfAborted();
		return answer;
	}

	private async answer(request: Request, name: string) {
		if (request.method === "DELETE") {
			const mediaId = new URL(request.url).pathname.split("/").at(-1);
			this.ids = this.ids.filter((id) => id !== `item-${mediaId}`);
			return json({ success: true });
		}
		if (request.method === "PUT") {
			const { ids, orderVersion } = (await request.json()) as {
				ids: string[];
				orderVersion?: string;
			};
			if (orderVersion !== undefined && orderVersion !== this.ids.join())
				return json({ statusCode: 409, code: "LIST_ORDER_CHANGED" }, 409);
			if ([...ids].sort().join() !== [...this.ids].sort().join())
				return json({ statusCode: 400, message: "ids must match" }, 400);
			this.ids = ids;
			return json({ success: true });
		}
		return this.read(name);
	}
}

/** Polls in short acts: React holds renders back until an act ends. */
export async function until(check: () => void) {
	for (let tries = 0; ; tries++) {
		await act(() => new Promise((done) => setTimeout(done, 5)));
		try {
			return check();
		} catch (error) {
			if (tries === 400) throw error;
		}
	}
}

export const testQueryClient = () =>
	new QueryClient({
		defaultOptions: {
			queries: {
				retry: retryTransientFailures,
				retryDelay: 1,
				staleTime: 60_000,
			},
		},
	});
