import { Logger } from "@nestjs/common";
import { Client } from "pg";
import { WatchAccountBusyError, WatchAccountLock } from "./watch-account-lock";
import { WatchLockPool } from "./watch-lock-pool";

const { url } = vi.hoisted(() => ({
	url: process.env.WATCH_PRIVACY_TEST_DATABASE_URL,
}));
vi.mock("../config/env", () => ({ env: { DATABASE_URL: url } }));
if (url && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname))
	throw new Error("Use disposable local PostgreSQL");

describe.skipIf(!url)("account lock connections on PostgreSQL", () => {
	let pool: WatchLockPool;
	let locks: WatchAccountLock;
	let admin: Client;
	beforeEach(async () => {
		vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
		pool = new WatchLockPool();
		locks = new WatchAccountLock(pool);
		admin = new Client({ connectionString: url });
		await admin.connect();
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await pool.end();
		await admin.end();
	});
	const addToList = <T>(owner: string, work: () => Promise<T>) =>
		locks.runForegroundWrite(owner, work, "fixture", undefined, "content");

	it("leaves no server connection behind when a blocked write gives up", async () => {
		const owner = `did:plc:${crypto.randomUUID()}`;
		const waiter = async () =>
			(
				await admin.query<{ pid: number }>(
					`SELECT pid FROM pg_locks
					 WHERE locktype = 'advisory' AND NOT granted
					 AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 254)`,
					[owner],
				)
			).rows[0]?.pid;
		const isConnected = async (pid: number | undefined) =>
			(
				await admin.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [
					pid,
				])
			).rowCount === 1;
		await admin.query("SELECT pg_advisory_lock(hashtextextended($1, 254))", [
			owner,
		]);
		const work = vi.fn(async () => {});
		const blocked = expect(addToList(owner, work)).rejects.toBeInstanceOf(
			WatchAccountBusyError,
		);
		const pid = await vi.waitFor(async () => {
			const found = await waiter();
			expect(found).toBeDefined();
			return found;
		});
		expect(await isConnected(pid)).toBe(true);
		await blocked;
		// The other session still holds the lock, so only the timeout can end this.
		await vi.waitFor(async () => expect(await isConnected(pid)).toBe(false));
		expect(work).not.toHaveBeenCalled();
	}, 15_000);

	it("survives losing its idle connections", async () => {
		const warn = vi
			.spyOn(Logger.prototype, "warn")
			.mockImplementation(() => {});
		const owner = `did:plc:${crypto.randomUUID()}`;
		const pid = async () => {
			const client = await pool.connect();
			try {
				return (await client.query("SELECT pg_backend_pid() AS pid")).rows[0]
					.pid;
			} finally {
				client.release();
			}
		};
		await admin.query("SELECT pg_terminate_backend($1)", [await pid()]);
		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		await expect(addToList(owner, async () => "saved")).resolves.toBe("saved");
	});
});
