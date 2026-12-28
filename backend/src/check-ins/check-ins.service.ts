import { Agent } from "@atproto/api";
import { TID } from "@atproto/common";
import {
	BadRequestException,
	ConflictException,
	Injectable,
	Logger,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import { captureProductEvent } from "../analytics/capture";
import { AuthService } from "../auth/auth.service";
import type { ATSession } from "../reviews/reviews.service";
import { isAtprotoRecordMissingError } from "../common/atproto-record-errors";
import {
	type BlueskyCrossPostResult,
	blueskyPostUrl,
	prepareBlueskyPost,
	publishBlueskyPost,
	truncateGraphemes,
} from "../common/bluesky-post";
import { BackendEnv } from "../config/env.schema";
import type { Prisma, WatchingCheckIn } from "../generated/client";
import { MoviesService } from "../movies/movies.service";
import { publicWatchOwner } from "../privacy/watch-access";
import { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import { createWatchAgent, watchOperation } from "../privacy/watch-operation";
import { PrismaService } from "../prisma/prisma.service";
import { mediaPageUrl } from "../reviews/review-presentation";
import { buildEpisodeWatchRecord } from "../shows/episode-watch-record";
import { ShowsService } from "../shows/shows.service";
import type {
	StartCheckInDto,
	StartedCheckInDto,
	WatchingCheckInDto,
} from "./check-ins.dto";
import { dbDateFromMs, dbDateFromNow, dbNow } from "../common/time";

const selectOwner = { user: { select: { handle: true } } } as const;
const BLUESKY_CTA = "See it on Opnshelf";
/** Leaves room for the fixed copy in Bluesky's 300-grapheme post limit. */
const BLUESKY_TITLE_MAX_GRAPHEMES = 200;
/** A check-in on a Private Shelf is visible only to its owner, so it has no public post. */
const blueskyPoster = {
	blueskyCrossPostEnabled: true,
	...publicWatchOwner,
} satisfies Prisma.UserWhereInput;
type WithOwner = WatchingCheckIn & { user: { handle: string } };

function project(row: WithOwner): WatchingCheckInDto {
	return {
		rkey: row.rkey,
		userDid: row.userDid,
		handle: row.user.handle,
		mediaId: row.mediaId,
		title: row.title,
		seasonNumber: row.seasonNumber,
		episodeNumber: row.episodeNumber,
		startedAt: row.startedAt,
		endsAt: row.endsAt,
		finishing: !!row.finishingAt || (!!row.endsAt && row.endsAt <= dbNow()),
	};
}

@Injectable()
export class CheckInsService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(CheckInsService.name);
	private timer?: NodeJS.Timeout;
	private running = false;

	constructor(
		private readonly prisma: PrismaService,
		private readonly movies: MoviesService,
		private readonly shows: ShowsService,
		private readonly auth: AuthService,
		private readonly coordinator: WatchPrivacyCoordinator,
		private readonly config: BackendEnv,
	) {}

	onModuleInit() {
		this.timer = setInterval(() => void this.finishDue(), 10_000).unref();
	}

	onModuleDestroy() {
		clearInterval(this.timer);
	}

	async own(userDid: string) {
		const row = await this.prisma.watchingCheckIn.findUnique({
			where: { userDid },
			include: selectOwner,
		});
		return { items: row ? [project(row)] : [] };
	}

	async visible(owner: Prisma.UserWhereInput) {
		const rows = await this.prisma.watchingCheckIn.findMany({
			where: {
				user: { ...owner, ...publicWatchOwner },
				finishingAt: null,
				OR: [{ endsAt: null }, { endsAt: { gt: dbNow() } }],
			},
			include: selectOwner,
			orderBy: { startedAt: "desc" },
		});
		return { items: rows.map(project) };
	}

	async start(
		userDid: string,
		dto: StartCheckInDto,
	): Promise<StartedCheckInDto> {
		const { mediaId, seasonNumber, episodeNumber } = dto;
		if ((seasonNumber == null) !== (episodeNumber == null)) {
			throw new BadRequestException("Provide both season and episode numbers");
		}
		const { title, runtime } =
			seasonNumber != null && episodeNumber != null
				? await this.shows
						.getEpisodeDetails(mediaId, seasonNumber, episodeNumber)
						.then((episode) => ({
							title: episode.name,
							runtime: episode.runtime,
						}))
				: await this.movies.getMovieDetails(mediaId);
		return this.coordinator.write(userDid, async (_, signal) => {
			const existing = await this.prisma.watchingCheckIn.findUnique({
				where: { userDid },
			});
			const startedAt = dbNow();
			if (
				existing &&
				(existing.rkey !== dto.replaceId ||
					existing.finishingAt ||
					(existing.endsAt && existing.endsAt <= startedAt))
			) {
				throw new ConflictException("Your check-in has changed");
			}
			const blueskyPosting = await this.blueskyPosting(userDid);
			signal.throwIfAborted();
			const data = {
				rkey: TID.nextStr(),
				mediaId,
				title,
				seasonNumber: seasonNumber ?? null,
				episodeNumber: episodeNumber ?? null,
				startedAt,
				endsAt:
					runtime && runtime > 0
						? dbDateFromMs(startedAt.getTime() + runtime * 60_000)
						: null,
				finishingAt: null,
				retryAfter: null,
			};
			const row = await this.prisma.watchingCheckIn.upsert({
				where: { userDid },
				create: { userDid, ...data },
				update: data,
				include: selectOwner,
			});
			captureProductEvent(this.config, userDid, "check_in_started", {
				media_type: episodeNumber == null ? "movie" : "episode",
				replaced: Boolean(existing),
			});
			return { ...project(row), blueskyPosting };
		});
	}

	private async blueskyPosting(
		userDid: string,
	): Promise<StartedCheckInDto["blueskyPosting"]> {
		const poster = await this.prisma.user.findFirst({
			where: { did: userDid, ...publicWatchOwner },
			select: {
				blueskyCheckInPosts: true,
				blueskyCrossPostEnabled: true,
				blueskyProfileUrl: true,
			},
		});
		if (!poster) return "unavailable";
		if (poster.blueskyCheckInPosts === false) return "never";
		if (poster.blueskyCrossPostEnabled)
			return poster.blueskyCheckInPosts ? "always" : "ask";
		// Someone who said yes and later disconnected chose that, so only offer
		// connecting to a User who was never asked and has a Bluesky profile.
		return poster.blueskyCheckInPosts === null && poster.blueskyProfileUrl
			? "connect"
			: "unavailable";
	}

	/**
	 * Save the first-time answer. It is tied to the check-in that asked, so a
	 * prompt left open cannot give consent for another account or overwrite a
	 * choice made elsewhere since. Repeating the same answer is safe.
	 */
	async answerBlueskyPrompt(userDid: string, rkey: string, post: boolean) {
		const { count } = await this.prisma.user.updateMany({
			where: {
				did: userDid,
				watchingCheckIn: { is: { rkey } },
				OR: [{ blueskyCheckInPosts: null }, { blueskyCheckInPosts: post }],
			},
			data: { blueskyCheckInPosts: post },
		});
		return { saved: count > 0 };
	}

	/**
	 * Post an active check-in to Bluesky once (ADR 0060). Separate from `start`,
	 * so a slow or failed post never holds up the check-in. The post reuses the
	 * check-in's record key, so a retry rewrites it instead of adding another.
	 */
	async postToBluesky(
		userDid: string,
		rkey: string,
		session: ATSession,
	): Promise<BlueskyCrossPostResult> {
		const findPostable = () =>
			this.prisma.watchingCheckIn.findFirst({
				where: {
					userDid,
					rkey,
					user: { ...blueskyPoster, blueskyCheckInPosts: true },
					finishingAt: null,
					OR: [{ endsAt: null }, { endsAt: { gt: dbNow() } }],
				},
				include: selectOwner,
			});
		const row = await findPostable();
		if (!row) return { status: "not_requested" };
		try {
			const { label, url, posterPath } = await this.describeMedia(row);
			const agent = new Agent(
				session as unknown as ConstructorParameters<typeof Agent>[0],
			);
			const prepared = await prepareBlueskyPost(agent, {
				rkey,
				text: `Now watching ${truncateGraphemes(label, BLUESKY_TITLE_MAX_GRAPHEMES)}\n\n${BLUESKY_CTA}`,
				linkText: BLUESKY_CTA,
				url,
				cardTitle: label,
				cardDescription: `@${row.user.handle} is watching this on Opnshelf.`,
				posterPath,
				createdAt: row.startedAt,
			});
			// Preparing takes seconds. Cancelling, replacing and privacy changes share
			// this lock, so checking again inside it means none can slip in before the
			// public write.
			return await this.coordinator.write(
				userDid,
				async (_, signal) => {
					if (!(await findPostable())) return { status: "not_requested" };
					const { uri } = await publishBlueskyPost(
						agent,
						userDid,
						prepared,
						AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
					);
					return { status: "posted", uri, url: blueskyPostUrl(userDid, rkey) };
				},
				"watch.check-in.bluesky-post",
			);
		} catch (error) {
			this.logger.warn(
				`Bluesky Cross-post failed for check-in ${rkey}`,
				error instanceof Error ? error.stack : undefined,
			);
			return { status: "failed" };
		}
	}

	private async describeMedia(row: WatchingCheckIn) {
		const { mediaId, seasonNumber, episodeNumber, title } = row;
		if (seasonNumber == null || episodeNumber == null) {
			const movie = await this.movies.getMovieDetails(mediaId);
			return {
				label: title,
				url: mediaPageUrl("movie", mediaId, undefined, undefined, title),
				posterPath: movie.poster_path ?? null,
			};
		}
		const show = await this.shows.getShowDetails(mediaId);
		return {
			label: `${show.name} — S${seasonNumber}E${episodeNumber}: ${title}`,
			url: mediaPageUrl(
				"episode",
				mediaId,
				seasonNumber,
				episodeNumber,
				show.name,
			),
			posterPath: show.poster_path ?? null,
		};
	}

	async cancel(userDid: string, rkey: string) {
		await this.coordinator.write(userDid, async (_, signal) => {
			signal.throwIfAborted();
			const cancelled = await this.prisma.watchingCheckIn.deleteMany({
				where: {
					userDid,
					rkey,
					finishingAt: null,
					OR: [{ endsAt: null }, { endsAt: { gt: dbNow() } }],
				},
			});
			if (cancelled.count)
				captureProductEvent(this.config, userDid, "check_in_cancelled");
		});
		return this.own(userDid);
	}

	async finish(userDid: string, rkey: string, session?: unknown) {
		await this.complete(userDid, rkey, session);
		return this.own(userDid);
	}

	private async complete(userDid: string, rkey: string, session?: unknown) {
		const requestedAt = dbNow();
		await this.coordinator.write(
			userDid,
			(visibility, signal) =>
				watchOperation.run({ did: userDid, visibility, signal }, async () => {
					const row = await this.prisma.watchingCheckIn.findUnique({
						where: { userDid, rkey },
					});
					if (!row || (!session && row.retryAfter && row.retryAfter > dbNow()))
						return;
					const finishingAt = row.finishingAt ?? requestedAt;
					// A manual completion before the deadline uses its first request time.
					// A due check-in uses the scheduled end even if the worker runs late.
					// Keep the first claim across retries, including a manual retry after expiry.
					const completedAt = (
						row.endsAt && row.endsAt < finishingAt ? row.endsAt : finishingAt
					).toISOString();
					await this.prisma.watchingCheckIn.update({
						where: { userDid, rkey },
						data: { finishingAt, retryAfter: dbDateFromNow(60_000) },
					});
					const restored = session ?? (await this.auth.restore(userDid));
					if (
						!restored ||
						typeof restored !== "object" ||
						!("did" in restored) ||
						restored.did !== userDid
					) {
						throw new ConflictException("Sign in again to finish this Watch");
					}
					const agent = createWatchAgent(restored as { did: string });
					const repo = agent.com.atproto.repo;
					const { mediaId, seasonNumber, episodeNumber } = row;
					const built =
						seasonNumber == null || episodeNumber == null
							? this.movies.buildMovieWatchRecord(mediaId, completedAt, rkey)
							: buildEpisodeWatchRecord(
									mediaId,
									seasonNumber,
									episodeNumber,
									completedAt,
									rkey,
								);
					const params = { repo: userDid, collection: built.collection, rkey };
					const existing = await repo
						.getRecord(params)
						.catch((error: unknown) => {
							if (!isAtprotoRecordMissingError(error)) throw error;
							return undefined;
						});
					const { uri, cid } =
						existing?.data ??
						(
							await repo.putRecord({
								...params,
								record: {
									...built.record,
									createdAt: finishingAt.toISOString(),
								},
								validate: false,
							})
						).data;
					// An already accepted record is authoritative, including a Watch
					// written before the timestamp policy changed or corrected later.
					const recordedAt = existing
						? existing.data.value.watchedAt
						: completedAt;
					if (recordedAt !== undefined && typeof recordedAt !== "string")
						throw new Error("Completed Watch has an invalid timestamp");
					if (!cid) throw new Error("Completed Watch has no CID");
					if (seasonNumber == null || episodeNumber == null) {
						await this.movies.indexTrackedMovie(
							uri,
							cid,
							rkey,
							userDid,
							mediaId,
							recordedAt,
							true,
						);
					} else {
						await this.shows.indexTrackedEpisode(
							uri,
							cid,
							rkey,
							userDid,
							mediaId,
							seasonNumber,
							episodeNumber,
							recordedAt,
							true,
						);
					}
					signal.throwIfAborted();
					const removed = await this.prisma.watchingCheckIn.deleteMany({
						where: { userDid, rkey },
					});
					// Only the run that removed the check-in reports its Watch.
					if (removed.count)
						captureProductEvent(
							this.config,
							userDid,
							"watch_saved",
							{
								watch_scope: seasonNumber == null ? "movie" : "episode",
								via: "check_in",
							},
							`watch_saved:${userDid}:${rkey}`,
							finishingAt,
						);
				}),
			"watch.check-in.finish",
		);
	}

	private async finishDue() {
		if (this.running) return;
		this.running = true;
		try {
			const now = dbNow();
			const rows = await this.prisma.watchingCheckIn.findMany({
				where: {
					AND: [
						{ OR: [{ endsAt: { lte: now } }, { finishingAt: { not: null } }] },
						{ OR: [{ retryAfter: null }, { retryAfter: { lte: now } }] },
					],
				},
				orderBy: [
					{ retryAfter: { sort: "asc", nulls: "first" } },
					{ endsAt: "asc" },
				],
				take: 20,
				select: { userDid: true, rkey: true },
			});
			for (const { userDid, rkey } of rows) {
				try {
					await this.complete(userDid, rkey);
				} catch (error) {
					// Contention and an in-progress privacy migration can fail before
					// complete() claims the row. Back off so other due check-ins can run.
					await this.prisma.watchingCheckIn.updateMany({
						where: {
							userDid,
							rkey,
							OR: [{ retryAfter: null }, { retryAfter: { lte: now } }],
						},
						data: { retryAfter: dbDateFromNow(60_000) },
					});
					this.logger.warn(
						`Check-in completion will retry (${error instanceof Error ? error.name : "UnknownError"})`,
					);
				}
			}
		} catch (error) {
			this.logger.warn(error);
		} finally {
			this.running = false;
		}
	}
}
