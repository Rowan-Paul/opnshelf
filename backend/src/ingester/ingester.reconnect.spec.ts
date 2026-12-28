import { EventEmitter, once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { Logger } from "@nestjs/common";
import { type WebSocket, WebSocketServer } from "ws";
import { mockEnvironment } from "../../test/env";
import { IngesterService } from "./ingester.service";

const DID = "did:plc:abc123";

/**
 * A loopback stand-in for Tab. Like Tab, it keeps an event until its id is
 * acked, accepts an ack from any connection, and sends whatever is still
 * unacked to a new connection (Tab does that on a timer).
 */
class FakeTab extends EventEmitter {
	readonly outbox = new Map<number, string>();
	readonly acks: { id: number; connection: number }[] = [];
	connections = 0;
	deliverOnConnect = true;
	refuseUpgrades = 0;
	ignoreUpgrades = 0;
	socket: WebSocket | null = null;
	private readonly unanswered: Duplex[] = [];
	private readonly http: Server;
	private readonly wss = new WebSocketServer({ noServer: true });

	constructor() {
		super();
		this.http = createServer((_req, res) => res.end());
		this.http.on("upgrade", (req, socket, head) => {
			if (this.ignoreUpgrades > 0) {
				this.ignoreUpgrades--;
				this.unanswered.push(socket);
				return;
			}
			if (this.refuseUpgrades > 0) {
				this.refuseUpgrades--;
				socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
				return;
			}
			this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
		});
	}

	async listen(): Promise<string> {
		this.http.listen(0, "127.0.0.1");
		await once(this.http, "listening");
		return `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
	}

	async close(): Promise<void> {
		for (const ws of this.wss.clients) ws.terminate();
		for (const socket of this.unanswered) socket.destroy();
		this.http.closeAllConnections();
		this.http.close();
		await once(this.http, "close");
	}

	add(id: number, rkey: string): void {
		this.outbox.set(id, rkey);
	}

	deliver(): void {
		for (const [id, rkey] of this.outbox) {
			this.socket?.send(
				JSON.stringify({
					id,
					type: "record",
					record: {
						did: DID,
						rev: "3mebdinas5v2j",
						collection: "xyz.opnshelf.note",
						rkey,
						action: "delete",
						live: false,
					},
				}),
			);
		}
	}

	private accept(ws: WebSocket): void {
		const connection = ++this.connections;
		this.socket = ws;
		ws.on("message", (data) => {
			const { id } = JSON.parse(data.toString()) as { id: number };
			this.acks.push({ id, connection });
			this.outbox.delete(id);
		});
		if (this.deliverOnConnect) this.deliver();
		this.emit("connection");
	}
}

describe("IngesterService when the connection to Tab drops", () => {
	let tab: FakeTab;
	let service: IngesterService;
	/** Rkeys in the order the handler indexed them. */
	let indexed: string[];
	let onIndex: (rkey: string) => Promise<void>;

	const until = (check: () => void) =>
		vi.waitFor(check, { timeout: 8_000, interval: 10 });

	beforeEach(async () => {
		for (const level of ["log", "warn", "error", "debug"] as const) {
			vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
		}
		tab = new FakeTab();
		indexed = [];
		onIndex = async () => {};
		const unused = {} as never;
		const notes = {
			deleteNoteRecord: async (_did: string, rkey: string) => {
				await onIndex(rkey);
				indexed.push(rkey);
			},
		};
		service = new IngesterService(
			{ user: { findMany: async () => [] } } as never,
			mockEnvironment({ TAB_URL: await tab.listen() } as never),
			unused,
			unused,
			unused,
			unused,
			notes as never,
			unused,
			unused,
			unused,
			unused,
			unused,
		);
	});

	afterEach(async () => {
		// A deadlocked channel never finishes destroying; do not let it hide the
		// failure that caused it behind a hook timeout.
		await Promise.race([
			service.onModuleDestroy(),
			new Promise((resolve) => setTimeout(resolve, 1_000)),
		]);
		await tab.close();
		vi.restoreAllMocks();
	});

	it("reconnects and finishes the backfill when an ack was pending", async () => {
		for (let id = 1; id <= 5; id++) tab.add(id, `r${id}`);
		let dropped = false;
		onIndex = async (rkey) => {
			if (rkey !== "r3" || dropped) return;
			dropped = true;
			const closed = once(tab.socket as WebSocket, "close");
			tab.socket?.terminate();
			await closed;
			// Let the client side notice, so the ack finds no open socket.
			await new Promise((resolve) => setTimeout(resolve, 50));
		};

		service.onModuleInit();

		await until(() => expect(tab.outbox.size).toBe(0));
		expect(tab.connections).toBe(2);
		expect(new Set(indexed)).toEqual(new Set(["r1", "r2", "r3", "r4", "r5"]));
		// The event whose ack could not be sent was delivered and indexed again.
		expect(indexed.filter((rkey) => rkey === "r3").length).toBeGreaterThan(1);
	});

	// Tab restarts its id counter above the highest unacked event, so an id can
	// belong to a different record on the next connection.
	it("never sends an ack from an earlier connection", async () => {
		tab.add(1, "old");
		onIndex = async (rkey) => {
			if (rkey !== "old") return;
			tab.deliverOnConnect = false;
			tab.outbox.clear();
			tab.add(1, "new");
			tab.socket?.terminate();
			await new Promise((resolve) => setTimeout(resolve, 50));
		};

		service.onModuleInit();
		await until(() => expect(tab.connections).toBe(2));
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(tab.acks).toEqual([]);

		tab.deliver();
		await until(() => expect(tab.acks).toEqual([{ id: 1, connection: 2 }]));
		expect(indexed).toEqual(["old", "new"]);
	});

	it.each([1000, 1001, 1011])(
		"reconnects after Tab closes with code %i",
		async (code) => {
			service.onModuleInit();
			await until(() => expect(tab.connections).toBe(1));
			tab.add(1, "after-close");
			tab.socket?.close(code);

			await until(() => expect(tab.acks).toEqual([{ id: 1, connection: 2 }]));
		},
	);

	it("keeps trying when the proxy in front of Tab refuses the upgrade", async () => {
		tab.refuseUpgrades = 1;
		tab.add(1, "after-refusal");

		service.onModuleInit();

		await until(() => expect(tab.acks).toEqual([{ id: 1, connection: 1 }]));
	});

	it("gives up on an upgrade that is never answered", async () => {
		Object.assign(service, { handshakeTimeoutMs: 100 });
		tab.ignoreUpgrades = 1;
		tab.add(1, "after-silence");

		service.onModuleInit();

		await until(() => expect(tab.acks).toEqual([{ id: 1, connection: 1 }]));
		// The limit covers the handshake only, not the open connection.
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(tab.socket?.readyState).toBe(1);
	});

	it("does not reconnect after shutdown", async () => {
		service.onModuleInit();
		await until(() => expect(tab.connections).toBe(1));

		await service.onModuleDestroy();
		await new Promise((resolve) => setTimeout(resolve, 1_500));

		expect(tab.connections).toBe(1);
	});
});
