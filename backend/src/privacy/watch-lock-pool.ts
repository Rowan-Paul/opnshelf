import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";
import { env } from "../config/env";

/** Every account lock keeps its connection for the whole PDS request, so this
 * is how many lock operations can run at once in one backend process. One
 * account can hold two: a Watch and a List, Library or Note write.
 * It comes on top of Prisma's pool and doubles while a deploy overlaps; see the
 * connection budget in ADR 0047 before changing it. */
const LOCK_CONNECTIONS = 5;

@Injectable()
export class WatchLockPool extends Pool implements OnModuleDestroy {
	private readonly logger = new Logger(WatchLockPool.name);

	constructor() {
		super({
			connectionString: env.DATABASE_URL,
			max: LOCK_CONNECTIONS,
			idleTimeoutMillis: 10000,
			connectionTimeoutMillis: 5000,
			query_timeout: 5000,
			// PostgreSQL does not notice that a client gave up on a blocked lock:
			// its connection stays open until the lock is granted, beyond this
			// pool's maximum. End the wait on the server just before the client does.
			// Not a connection option: PgBouncer refuses unknown startup parameters.
			onConnect: async (client) => {
				await client.query("SET lock_timeout = 4500");
			},
		});
		// An idle connection holds no lock and the pool replaces it. Without this
		// listener a database restart would end the whole backend process.
		this.on("error", (error) =>
			this.logger.warn(`Idle lock connection lost: ${error.message}`),
		);
	}
	async onModuleDestroy() {
		await this.end();
	}
}
