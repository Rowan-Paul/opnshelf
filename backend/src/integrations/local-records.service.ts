import { LocalSyncContent } from "./local-content.service";
import { isContentRecord } from "./content-value";
import { LocalSyncLists } from "./local-lists.service";
import { createHash } from "node:crypto";
import { Agent } from "@atproto/api";
import { Inject, Injectable } from "@nestjs/common";
import { AUTH_SERVICE } from "../auth/auth.tokens";
import type { AuthService } from "../auth/auth.service";
import { isAtprotoRecordMissingError } from "../common/atproto-record-errors";
import { syncPdsSession } from "./sync-pds";
import { main as ratingSchema } from "../lexicons/xyz/opnshelf/rating";
import { MoviesService } from "../movies/movies.service";
import { PrismaService } from "../prisma/prisma.service";
import { RatingsService } from "../ratings/ratings.service";
import { buildEpisodeWatchRecord } from "../shows/episode-watch-record";
import { ShowsService } from "../shows/shows.service";
import { isListRecord, type SyncRecord } from "./reconcile";
import {
	rankMovieMatchCandidates,
	rankShowMatchCandidates,
} from "./match-candidates";
import { isoOf, nowIso, nowMs } from "../common/time";

export function collection(record: SyncRecord) {
	return record.kind === "rating"
		? "xyz.opnshelf.rating"
		: record.mediaType === "movie"
			? "xyz.opnshelf.movie"
			: "xyz.opnshelf.episode";
}
export function syncRkey(connectionId: string, remoteKey: string) {
	return createHash("sha256")
		.update(`trakt-sync:${connectionId}:${remoteKey}`)
		.digest("hex")
		.slice(0, 32);
}

@Injectable()
export class LocalSyncRecords {
	constructor(
		private readonly prisma: PrismaService,
		private readonly movies: MoviesService,
		private readonly shows: ShowsService,
		private readonly ratings: RatingsService,
		@Inject(AUTH_SERVICE) private readonly auth: Pick<AuthService, "restore">,
		private readonly lists: LocalSyncLists,
		private readonly content: LocalSyncContent,
	) {}
	async matches(record: SyncRecord, query: string) {
		if (record.mediaType === "movie")
			return rankMovieMatchCandidates(
				(await this.movies.searchMovies(query)).results,
				null,
			);
		return rankShowMatchCandidates(
			(await this.shows.searchShows(query)).results,
			null,
		);
	}
	/**
	 * Name titles Opnshelf does not store, keyed like the input ("movie:603").
	 * This only labels a comparison, so a title that cannot be read is left out,
	 * and a very long List keeps the IDs of the rest.
	 */
	async titles(keys: string[]) {
		const found = await Promise.all(
			keys.slice(0, 40).map(async (key) => {
				const id = key.slice(key.indexOf(":") + 1);
				try {
					const { title, date } = key.startsWith("movie:")
						? await this.movies
								.getMovieDetails(id)
								.then((m) => ({ title: m.title, date: m.release_date }))
						: await this.shows
								.getShowDetails(id)
								.then((s) => ({ title: s.name, date: s.first_air_date }));
					return title
						? ([
								key,
								{ title, year: Number(date?.slice(0, 4)) || null },
							] as const)
						: null;
				} catch {
					return null;
				}
			}),
		);
		return new Map(found.filter((entry) => entry !== null));
	}
	async validateMatch(record: SyncRecord, id: string) {
		const media =
			record.mediaType === "movie"
				? await this.movies.getMovieDetails(id)
				: await this.shows.getShowDetails(id);
		if (!media?.id) throw new Error("This title could not be found.");
	}
	/**
	 * With `indexed`, Lists and content come from the Postgres index instead of the
	 * User's repository. Watches and Ratings always do. Repository reads are paced
	 * at one request per second for Sync, which is far too slow for a page; the
	 * index may trail the repository, so use it for display and never to sync.
	 */
	async snapshot(
		userDid: string,
		options: {
			indexed?: { listRkeys: string[] };
			lists?: boolean;
			watchlist?: boolean;
			favorites?: boolean;
			notes?: boolean;
			library?: boolean;
			reviews?: boolean;
		} = {},
		kinds?: ReadonlySet<SyncRecord["kind"]>,
	): Promise<SyncRecord[]> {
		const [[movies, episodes], ratings] = await Promise.all([
			kinds && !kinds.has("watch")
				? [[], []]
				: this.prisma.$transaction([
						this.prisma.trackedMovie.findMany({
							where: { userDid, status: "watched" },
							select: {
								rkey: true,
								cid: true,
								movieId: true,
								watchedDate: true,
								movie: { select: { title: true } },
							},
						}),
						this.prisma.trackedEpisode.findMany({
							where: { userDid, status: "watched" },
							select: {
								rkey: true,
								cid: true,
								showId: true,
								seasonNumber: true,
								episodeNumber: true,
								watchedDate: true,
								show: { select: { title: true } },
							},
						}),
					]),
			kinds && !kinds.has("rating")
				? []
				: this.prisma.rating.findMany({
						where: { userDid },
						select: {
							rkey: true,
							cid: true,
							mediaType: true,
							mediaId: true,
							seasonNumber: true,
							episodeNumber: true,
							rating: true,
						},
					}),
		]);
		const movieIds = [
			...new Set(
				ratings.filter((r) => r.mediaType === "movie").map((r) => r.mediaId),
			),
		];
		const showIds = [
			...new Set(
				ratings.filter((r) => r.mediaType !== "movie").map((r) => r.mediaId),
			),
		];
		const [ratedMovies, ratedShows] = await Promise.all([
			movieIds.length
				? this.prisma.movie.findMany({
						where: { movieId: { in: movieIds } },
						select: { movieId: true, title: true },
					})
				: [],
			showIds.length
				? this.prisma.show.findMany({
						where: { showId: { in: showIds } },
						select: { showId: true, title: true },
					})
				: [],
		]);
		const movieTitles = new Map(ratedMovies.map((m) => [m.movieId, m.title]));
		const showTitles = new Map(ratedShows.map((s) => [s.showId, s.title]));
		const lists =
			options.lists || options.watchlist || options.favorites
				? options.indexed
					? await this.lists.indexed(
							userDid,
							options,
							options.indexed.listRkeys,
						)
					: await this.lists.snapshot(userDid, options)
				: [];
		const content =
			options.notes || options.library || options.reviews
				? options.indexed
					? await this.content.indexed(userDid, options)
					: await this.content.snapshot(userDid, options)
				: [];
		return [
			...content,
			...lists,
			...movies.map(
				(r): SyncRecord => ({
					key: `movie:${r.rkey}`,
					rkey: r.rkey,
					cid: r.cid,
					kind: "watch",
					mediaType: "movie",
					mediaId: r.movieId,
					season: 0,
					episode: 0,
					title: r.movie.title,
					value: r.watchedDate?.toISOString() ?? null,
				}),
			),
			...episodes.map(
				(r): SyncRecord => ({
					key: `episode:${r.rkey}`,
					rkey: r.rkey,
					cid: r.cid,
					kind: "watch",
					mediaType: "episode",
					mediaId: r.showId,
					season: r.seasonNumber,
					episode: r.episodeNumber,
					title: r.show.title,
					value: r.watchedDate?.toISOString() ?? null,
				}),
			),
			...ratings.map(
				(r): SyncRecord => ({
					key: `rating:${r.rkey}`,
					rkey: r.rkey,
					cid: r.cid,
					kind: "rating",
					mediaType: r.mediaType as SyncRecord["mediaType"],
					mediaId: r.mediaId,
					season: r.seasonNumber,
					episode: r.episodeNumber,
					title:
						(r.mediaType === "movie" ? movieTitles : showTitles).get(
							r.mediaId,
						) ?? `${r.mediaType} ${r.mediaId}`,
					value: r.rating,
				}),
			),
		];
	}
	private async agent(userDid: string) {
		const session = await syncPdsSession(this.auth, userDid);
		return new Agent(session);
	}
	/** Confirm absence in the source of truth, not merely a temporarily incomplete index. */
	async confirmDeleted(userDid: string, previous: SyncRecord) {
		if (isContentRecord(previous))
			return this.content.confirmDeleted(userDid, previous);
		if (isListRecord(previous))
			return this.lists.confirmDeleted(userDid, previous);
		const agent = await this.agent(userDid);
		try {
			await agent.com.atproto.repo.getRecord({
				repo: userDid,
				collection: collection(previous),
				rkey: previous.rkey ?? "",
			});
			throw new Error(
				"The PDS still has this record. Waiting for Opnshelf indexing to catch up.",
			);
		} catch (error) {
			if (!isAtprotoRecordMissingError(error)) throw error;
		}
	}
	async write(
		userDid: string,
		connectionId: string,
		desired: SyncRecord | null,
		previous: SyncRecord | null,
		reservedRkey?: string,
	): Promise<SyncRecord | null> {
		const source = desired ?? previous;
		if (!source) return null;
		if (isContentRecord(source)) {
			const rkey =
				previous?.rkey ?? reservedRkey ?? syncRkey(connectionId, source.key);
			if (desired) await this.validateMatch(desired, desired.mediaId ?? "");
			return this.content.write(userDid, desired, previous, rkey);
		}
		if (isListRecord(source)) {
			const listRkey = previous?.rkey ?? reservedRkey;
			if (!listRkey) throw new Error("Missing reserved List identity.");
			return this.lists.write(userDid, desired, previous, listRkey);
		}
		if (!source.mediaId)
			throw new Error("Choose a TMDB match before importing this item.");
		const agent = await this.agent(userDid);
		const rkey =
			previous?.rkey ?? reservedRkey ?? syncRkey(connectionId, source.key);
		const coll = collection(source);
		let existing: { value: Record<string, unknown>; cid?: string } | undefined;
		try {
			existing = (
				await agent.com.atproto.repo.getRecord({
					repo: userDid,
					collection: coll,
					rkey,
				})
			).data;
		} catch (error) {
			if (!isAtprotoRecordMissingError(error)) throw error;
		}
		const sameMedia =
			existing &&
			(source.kind === "rating"
				? existing.value.mediaType === source.mediaType &&
					existing.value.mediaId === source.mediaId &&
					(existing.value.seasonNumber ?? 0) === source.season &&
					(existing.value.episodeNumber ?? 0) === source.episode
				: source.mediaType === "movie"
					? existing.value.movieId === source.mediaId
					: existing.value.showId === source.mediaId &&
						existing.value.seasonNumber === source.season &&
						existing.value.episodeNumber === source.episode);
		const alreadyApplied =
			existing &&
			sameMedia &&
			desired &&
			(desired.kind === "rating"
				? existing.value.rating === desired.value
				: (existing.value.watchedAt ?? null) === desired.value);
		// A Watch written before TMDB rejected its title keeps this rkey. Once the
		// User has matched that title, correct the Watch instead of reporting a conflict.
		const correctsTitle =
			existing !== undefined &&
			desired?.kind === "watch" &&
			desired.replacesMediaId !== undefined &&
			(desired.mediaType === "movie"
				? existing.value.movieId === desired.replacesMediaId
				: existing.value.showId === desired.replacesMediaId &&
					existing.value.seasonNumber === desired.season &&
					existing.value.episodeNumber === desired.episode) &&
			(existing.value.watchedAt ?? null) === desired.value;
		if (!previous && existing && !alreadyApplied && !correctsTitle)
			throw new Error(
				"This record changed during recovery. Choose which version to keep.",
			);
		if (
			previous?.cid &&
			existing &&
			existing.cid !== previous.cid &&
			!alreadyApplied &&
			!correctsTitle
		)
			throw new Error(
				"This record changed while syncing. Refresh and resolve the conflict.",
			);
		if (previous && !existing && desired)
			throw new Error(
				"This record was deleted while syncing. Choose whether to restore it.",
			);
		if (!desired) {
			if (existing)
				await agent.com.atproto.repo.deleteRecord({
					repo: userDid,
					collection: coll,
					rkey,
					swapRecord: existing.cid,
				});
			if (source.kind === "rating")
				await this.prisma.rating.deleteMany({ where: { userDid, rkey } });
			else if (source.mediaType === "movie")
				await this.prisma.trackedMovie.deleteMany({ where: { userDid, rkey } });
			else
				await this.prisma.trackedEpisode.deleteMany({
					where: { userDid, rkey },
				});
			return null;
		}
		// Reject a title TMDB does not have before it reaches the User's repository.
		if (desired.kind === "watch")
			await this.validateMatch(desired, source.mediaId);
		let record: Record<string, unknown>;
		if (desired.kind === "rating")
			record = ratingSchema.build({
				mediaType: desired.mediaType as "movie" | "show" | "season" | "episode",
				mediaId: source.mediaId,
				seasonNumber: desired.season || undefined,
				episodeNumber: desired.episode || undefined,
				rating: Number(desired.value),
				createdAt:
					typeof existing?.value.createdAt === "string"
						? isoOf(existing.value.createdAt)
						: nowIso(),
			});
		else {
			record =
				existing?.value ??
				(desired.mediaType === "movie"
					? this.movies.buildMovieWatchRecord(
							source.mediaId,
							desired.value as string | null,
							rkey,
						).record
					: buildEpisodeWatchRecord(
							source.mediaId,
							desired.season,
							desired.episode,
							desired.value as string | null,
							rkey,
						).record);
			record = {
				...record,
				...(desired.mediaType === "movie"
					? { movieId: desired.mediaId }
					: {
							showId: desired.mediaId,
							seasonNumber: desired.season,
							episodeNumber: desired.episode,
						}),
			};
			if (desired.value === null) delete record.watchedAt;
			else record.watchedAt = desired.value;
		}
		const result =
			alreadyApplied && existing?.cid
				? {
						data: { uri: `at://${userDid}/${coll}/${rkey}`, cid: existing.cid },
					}
				: await agent.com.atproto.repo.putRecord({
						repo: userDid,
						collection: coll,
						rkey,
						record,
						swapRecord: existing?.cid ?? null,
						validate: false,
					});
		if (desired.kind === "rating")
			await this.ratings.indexRatingRecord(
				result.data.uri,
				result.data.cid,
				rkey,
				userDid,
				ratingSchema.parse(record),
			);
		else if (desired.mediaType === "movie")
			await this.movies.indexTrackedMovie(
				result.data.uri,
				result.data.cid,
				rkey,
				userDid,
				source.mediaId,
				(desired.value as string | undefined) ?? undefined,
			);
		else
			await this.shows.indexTrackedEpisode(
				result.data.uri,
				result.data.cid,
				rkey,
				userDid,
				source.mediaId,
				desired.season,
				desired.episode,
				(desired.value as string | undefined) ?? undefined,
			);
		return {
			...desired,
			key: `${desired.kind === "rating" ? "rating" : desired.mediaType}:${rkey}`,
			rkey,
			cid: result.data.cid,
		};
	}
}
