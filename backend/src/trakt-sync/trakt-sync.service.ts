import { Injectable } from "@nestjs/common";
import { OAuthIntegrationSyncService } from "../integrations/oauth-integration-sync.service";
import { BackendEnv } from "../config/env.schema";
import type { IntegrationConnection, Prisma } from "../generated/client";
import { isContentRecord } from "../integrations/content-value";
import type { ListValue } from "../integrations/list-value";
import { records } from "../integrations/integration-sync.service";
import { LocalSyncRecords } from "../integrations/local-records.service";
import {
	isListRecord,
	mediaKey,
	type SyncRecord,
} from "../integrations/reconcile";
import { PrismaService } from "../prisma/prisma.service";
import { WatchAccountLock } from "../privacy/watch-account-lock";
import { TraktSyncClient, type TraktToken } from "./trakt-sync.client";
import { validateOutboundContent } from "./remote-content";
import {
	FRESH_HISTORY_MS,
	FULL_HISTORY_READ_MS,
	historyAge,
	savedHistory,
	type SavedHistory,
	unsettled,
} from "./saved-history";
import { dbDateFromMs } from "../common/time";

// The readback endpoints cover a Watch title, a Rating category, or an entire
// List/content kind. Use the same scope for pre-write checks and cache updates.
const inRemoteScope = (
	record: SyncRecord,
	target: SyncRecord,
	previous?: SyncRecord | null,
) =>
	target.kind === "list" && target.remoteId
		? record.kind === "list" &&
			(record.remoteId === target.remoteId || record.key === previous?.key)
		: isListRecord(target) || isContentRecord(target)
			? record.kind === target.kind
			: target.kind === "rating"
				? record.kind === "rating" && record.mediaType === target.mediaType
				: record.key === previous?.key || mediaKey(record) === mediaKey(target);
const sameTraktTitle = (record: SyncRecord, peer: SyncRecord): boolean => {
	if (isContentRecord(record) || isContentRecord(peer))
		return Boolean(
			record.kind === peer.kind &&
				record.remoteParentId &&
				peer.remoteParentId === record.remoteParentId &&
				(record.mediaType === "movie") === (peer.mediaType === "movie"),
		);
	return record.mediaType === "movie"
		? peer.mediaType === "movie" && peer.remoteId === record.remoteId
		: Boolean(
				peer.mediaType !== "movie" &&
					record.remoteParentId &&
					peer.remoteParentId === record.remoteParentId,
			);
};
// Content IDs identify individual records; their parent identifies the title.
const traktMappingKey = (record: SyncRecord): string | null => {
	const parent = isContentRecord(record) || record.mediaType !== "movie";
	const id = parent ? record.remoteParentId : record.remoteId;
	if (parent && !id) return null;
	return `${record.kind}:${record.mediaType === "movie"}:${typeof id}:${id}`;
};

/** Trakt as an Integration provider: OAuth, encrypted tokens and Trakt identity rules. */
@Injectable()
export class TraktSyncService extends OAuthIntegrationSyncService<
	string,
	TraktToken
> {
	protected readonly provider = "trakt" as const;
	protected readonly capabilities = {
		records: [
			"watches",
			"ratings",
			"lists",
			"watchlist",
			"favorites",
			"notes",
			"library",
			"reviews",
		],
		directions: ["inbound", "outbound", "both"],
	} as const;
	protected readonly remote: TraktSyncClient;
	constructor(
		prisma: PrismaService,
		private readonly api: TraktSyncClient,
		local: LocalSyncRecords,
		config: BackendEnv,
		watchLocks: WatchAccountLock,
	) {
		super(prisma, local, config, watchLocks);
		this.remote = api;
	}
	protected readonly authorizationEndpoint = "https://trakt.tv/oauth/authorize";
	protected get oauth() {
		return this.api;
	}
	protected tokenExpiry(token: TraktToken) {
		return dbDateFromMs((token.created_at + token.expires_in) * 1000);
	}
	protected async oauthProfile(token: TraktToken) {
		const profile = await this.api.profile(token.access_token);
		return { accountId: profile.ids.uuid, username: profile.username };
	}
	protected credential(c: IntegrationConnection) {
		return this.accessToken(c);
	}
	/** Runs that kept the saved Watches instead of reading them. */
	private readonly reusedHistory = new WeakSet<IntegrationConnection>();
	/**
	 * Trakt's Watch history can be hundreds of pages. Keep the saved Watches while
	 * Trakt reports no Watch activity since a complete read, and read it again when
	 * the User or an error asked for that, when a Watch may be written to Trakt or
	 * linked for the first time, and at least daily. Every other record type is always read.
	 */
	protected async readRemote(
		c: IntegrationConnection,
		token: string,
		leaseId: string | undefined,
		freshKinds: ReadonlySet<string>,
	) {
		const saved = savedHistory(c.remoteFeed);
		const reusable =
			saved?.settled &&
			c.initialised &&
			c.remoteReadAt &&
			!freshKinds.has("watch") &&
			historyAge(saved) < FULL_HISTORY_READ_MS;
		let read: SavedHistory | null | undefined;
		const remote = await this.api.snapshot(
			token,
			c,
			leaseId,
			() => this.throwIfYieldRequested(c),
			{
				saved: reusable
					? {
							activity: saved.activity,
							nextPage: saved.nextPage,
							watches: records(c.remoteSnapshot).filter(
								(record) => record.kind === "watch",
							),
						}
					: undefined,
				onRead: (history) => {
					read = history;
				},
				onReuse: (nextPage) => {
					this.reusedHistory.add(c);
					c.remoteFeed = { ...saved, nextPage } as Prisma.JsonObject;
				},
			},
		);
		if (read !== undefined) {
			// The new snapshot is saved before the run finishes. Until it has, no
			// later run may rely on either read.
			await this.saveHistory(c, unsettled(saved), leaseId);
			c.remoteFeed = (read ?? {}) as Prisma.JsonObject;
		}
		return remote;
	}
	protected needsFreshRead(
		c: IntegrationConnection,
		kind: string,
		decision: "push" | "pull",
	) {
		const saved = kind === "watch" ? savedHistory(c.remoteFeed) : null;
		return (
			saved !== null &&
			(historyAge(saved) >= FRESH_HISTORY_MS ||
				(decision === "push" && this.reusedHistory.has(c)))
		);
	}
	protected async process(
		c: IntegrationConnection,
		lease: () => Promise<void>,
		leaseId?: string,
	) {
		const before = c.remoteFeed;
		const readAt = c.remoteReadAt;
		let idle: boolean;
		try {
			idle = await super.process(c, lease, leaseId);
		} catch (error) {
			// Failed, yielded or busy. The new read counts only once its snapshot is
			// saved. An old one is not worth resuming from: read again next run.
			const history = savedHistory(
				c.remoteReadAt === readAt ? before : c.remoteFeed,
			);
			await this.saveHistory(
				c,
				unsettled(history),
				leaseId,
				history !== null && historyAge(history) >= FRESH_HISTORY_MS,
			);
			throw error;
		}
		if (c.remoteFeed !== before)
			await this.saveHistory(c, savedHistory(c.remoteFeed), leaseId);
		return idle;
	}
	private saveHistory(
		c: IntegrationConnection,
		history: SavedHistory | null,
		leaseId?: string,
		readNext = false,
	) {
		return this.prisma.integrationConnection.updateMany({
			where: { id: c.id, ...(leaseId ? { leaseId } : {}) },
			data: {
				remoteFeed: history ?? {},
				...(readNext ? { remoteReadAt: null } : {}),
			},
		});
	}
	protected inReadScope(
		record: SyncRecord,
		target: SyncRecord,
		previous?: SyncRecord | null,
	) {
		return inRemoteScope(record, target, previous);
	}
	protected sameRemoteTitle(record: SyncRecord, peer: SyncRecord) {
		return sameTraktTitle(record, peer);
	}
	protected mappingKey(record: SyncRecord) {
		return traktMappingKey(record);
	}
	protected validateOutboundContent(record: SyncRecord) {
		validateOutboundContent(record);
	}
	protected validateOutboundList(value: ListValue) {
		if (value.items.some((item) => item.notes.length > 500))
			throw new Error(
				"A List note exceeds Trakt's 500-character limit. No text was truncated.",
			);
	}
}
