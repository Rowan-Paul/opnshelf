import {
	projectContent,
	type ProjectionSource,
} from "../privacy/content-public-projection";
import { Agent } from "@atproto/api";
import { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import { spaceUri } from "../privacy/space-uri";
import { watchOperation } from "../privacy/watch-operation";
import { createWatchAgent } from "../privacy/watch-operation";
import { isAtprotoRecordMissingError } from "../common/atproto-record-errors";
import { isSocketFailure } from "../common/pds-transport-error";
import { withPdsWriteRateLimit } from "../common/pds-request-error";
import { TID } from "@atproto/common";
import {
	BadRequestException,
	ConflictException,
	Injectable,
	Logger,
	NotFoundException,
} from "@nestjs/common";
import {
	$nsid as LIST_COLLECTION,
	main as listSchema,
} from "../lexicons/xyz/opnshelf/list";
import type { Main as ListRecord } from "../lexicons/xyz/opnshelf/list.defs";
import {
	$nsid as LIST_ITEM_COLLECTION,
	main as listItemSchema,
} from "../lexicons/xyz/opnshelf/list/item";
import type { Main as ListItemRecord } from "../lexicons/xyz/opnshelf/list/item.defs";
import {
	clampPage,
	clampPageSize,
	DEFAULT_PAGE_SIZE,
	getPaginationMeta,
	MAX_PAGE_SIZE,
} from "../common/pagination";
import { MoviesService } from "../movies/movies.service";
import { PrismaService } from "../prisma/prisma.service";
import { ShowsService } from "../shows/shows.service";
import { TmdbNotFoundError, TmdbServiceError } from "../tmdb/tmdb-http";
import type {
	AddToListDto,
	CreateListDto,
	ListSort,
	MediaInListDto,
	ListDto,
	ListSummaryDto,
	ListWithItemsDto,
	ListMembershipDto,
	ListsForItemDto,
	UpdateListDto,
} from "./dto/list.dto";
import { mapItemToDto } from "./list-mappers";
import { LIST_ORDER, listOrderChanged, orderVersion } from "./list-order";
import { dbDateOf, dbNow, nowIso } from "../common/time";

type ItemScope = {
	mediaType: "movie" | "show" | "season" | "episode";
	mediaId: string;
	seasonNumber: number;
	episodeNumber: number;
};

type ListItemSummaryRow = {
	listId: string;
	itemCount: number;
	coverPosterPath: string | null;
};

export interface ATSession {
	did: string;
}

const DEFAULT_LISTS: Array<{
	name: string;
	slug: string;
	description: string;
}> = [
	{
		name: "Watchlist",
		slug: "watchlist",
		description: "Items you want to watch",
	},
	{
		name: "Favorites",
		slug: "favorites",
		description: "Your favorite items",
	},
];
const DEFAULT_LIST_SLUGS = new Set(DEFAULT_LISTS.map((list) => list.slug));
const LIST_RECORDS_PAGE_SIZE = 100;

@Injectable()
export class ListsService {
	private readonly logger = new Logger(ListsService.name);

	constructor(
		private prisma: PrismaService,
		private moviesService: MoviesService,
		private showsService: ShowsService,
		private readonly privacy: ContentPrivacyCoordinator,
	) {}

	async getUserLists(
		userDid: string,
		excludedRkeys: string[] = [],
	): Promise<ListSummaryDto[]> {
		const lists = await this.prisma.list.findMany({
			where: {
				userDid,
				...(excludedRkeys.length ? { rkey: { notIn: excludedRkeys } } : {}),
			},
			orderBy: [{ isDefault: "desc" }, { name: "asc" }],
		});
		const summaries = await this.itemSummaries(lists.map((list) => list.id));

		return lists.map((list) => {
			const summary = summaries.get(list.id);
			return {
				id: list.id,
				rkey: list.rkey,
				name: list.name,
				description: list.description ?? undefined,
				slug: list.slug,
				isDefault: list.isDefault,
				itemCount: summary?.itemCount ?? 0,
				coverPosterPath: summary?.coverPosterPath ?? undefined,
				createdAt: list.createdAt.toISOString(),
				updatedAt: list.updatedAt.toISOString(),
			};
		});
	}

	/**
	 * Item count and cover per List, in one query for all of them. Raw SQL
	 * because Prisma reads every item of every List for a relation `take: 1` and
	 * trims in Node, and counts the items of all users for a relation `_count`.
	 *
	 * The cover is the List's first item in manual order. The order must match
	 * `getList`'s `position` sort, or the cover would be a different item than
	 * the detail page leads with. Seasons and episodes hang off a show, so the
	 * show's poster stands in for them.
	 */
	private async itemSummaries(listIds: string[]) {
		if (listIds.length === 0) return new Map<string, ListItemSummaryRow>();
		const rows = await this.prisma.$queryRaw<ListItemSummaryRow[]>`
			SELECT
				l.id AS "listId",
				(
					SELECT COUNT(*)::int FROM "ListItem" i WHERE i."listId" = l.id
				) AS "itemCount",
				COALESCE(m."posterPath", s."posterPath") AS "coverPosterPath"
			FROM "List" l
			LEFT JOIN LATERAL (
				SELECT i."movieId", i."showId"
				FROM "ListItem" i
				WHERE i."listId" = l.id
				ORDER BY i.position, i."createdAt", i.id
				LIMIT 1
			) first ON true
			LEFT JOIN "Movie" m ON m."movieId" = first."movieId"
			LEFT JOIN "Show" s ON s."showId" = first."showId"
			WHERE l.id = ANY(${listIds}::text[])
		`;
		return new Map(rows.map((row) => [row.listId, row]));
	}

	async getPublicUserLists(userDid: string): Promise<ListSummaryDto[]> {
		const hidden = await this.prisma.privacyScope.findMany({
			where: {
				userDid,
				category: "lists",
				OR: [{ visibility: "private" }, { targetVisibility: { not: null } }],
			},
			select: { listRkey: true },
		});
		return this.getUserLists(
			userDid,
			hidden.flatMap((s) => (s.listRkey ? [s.listRkey] : [])),
		);
	}

	async getPublicList(
		userDid: string,
		slug: string,
		viewerDid: string | null,
		page?: number,
		pageSize?: number,
		sort?: ListSort,
	): Promise<ListWithItemsDto | null> {
		if (viewerDid !== userDid) {
			const list = await this.prisma.list.findUnique({
				where: { userDid_slug: { userDid, slug } },
				select: { rkey: true },
			});
			if (!list) return null;
			const state = await this.prisma.privacyScope.findUnique({
				where: { userDid_key: { userDid, key: `lists:${list.rkey}` } },
			});
			if (state && (state.visibility !== "public" || state.targetVisibility))
				return null;
		}
		return this.getList(userDid, slug, viewerDid, page, pageSize, sort);
	}

	async getList(
		userDid: string,
		slug: string,
		viewerDid: string | null,
		page?: number,
		pageSize?: number,
		sort: ListSort = "position",
	): Promise<ListWithItemsDto | null> {
		const shouldPaginate = page !== undefined || pageSize !== undefined;
		const safePageSize = shouldPaginate
			? clampPageSize(pageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)
			: undefined;
		const requestedPage = clampPage(page ?? 1);

		const list = await this.prisma.list.findFirst({
			where: { userDid, slug },
			include: {
				_count: {
					select: { items: true },
				},
			},
		});

		if (!list) {
			return null;
		}

		const total = list._count.items;
		const pagination = getPaginationMeta(
			total,
			requestedPage,
			shouldPaginate && safePageSize ? safePageSize : total,
		);
		const offset =
			shouldPaginate && safePageSize ? (pagination.page - 1) * safePageSize : 0;

		let allScopes: ItemScope[] | undefined;

		// `title`/`year` sort across a mix of movie + show relations can't be
		// expressed as a single deterministic Prisma orderBy, so we sort the whole
		// (bounded, user-curated) list in memory and slice the page. `position`
		// and `added` are plain columns and paginate in the DB.
		const usesRelationSort = sort === "title" || sort === "year";

		let items: Awaited<ReturnType<ListsService["fetchItemsForSort"]>>;
		if (total === 0) {
			items = [];
		} else if (usesRelationSort) {
			const allItems = await this.fetchItemsForSort(list.id);
			allScopes = allItems;
			allItems.sort(this.compareBySort(sort));
			items =
				shouldPaginate && safePageSize
					? allItems.slice(offset, offset + safePageSize)
					: allItems;
		} else {
			items = await this.prisma.listItem.findMany({
				where: { listId: list.id },
				orderBy: sort === "added" ? [{ createdAt: "desc" }] : LIST_ORDER,
				include: {
					movie: true,
					show: true,
				},
				...(shouldPaginate && safePageSize
					? { skip: offset, take: safePageSize }
					: {}),
			});
		}

		// A partial database page still needs the entire List for watchedCount.
		const watchState = await this.buildWatchState(
			viewerDid,
			list.id,
			allScopes ?? (items.length === total ? items : undefined),
		);

		const episodeItems = items.filter(
			(item) => item.mediaType === "episode" && item.showId,
		);
		const episodeKeys = episodeItems.map((item) => ({
			showId: item.mediaId,
			seasonNumber: item.seasonNumber,
			episodeNumber: item.episodeNumber,
		}));

		const episodes =
			episodeKeys.length > 0
				? await this.prisma.episode.findMany({
						where: {
							OR: episodeKeys.map((k) => ({
								showId: k.showId,
								seasonNumber: k.seasonNumber,
								episodeNumber: k.episodeNumber,
							})),
						},
						select: {
							showId: true,
							seasonNumber: true,
							episodeNumber: true,
							name: true,
						},
					})
				: [];

		const episodeMap = new Map(
			episodes.map((ep) => [
				`${ep.showId}:${ep.seasonNumber}:${ep.episodeNumber}`,
				ep.name,
			]),
		);

		return {
			id: list.id,
			rkey: list.rkey,
			uri: list.uri,
			userDid: list.userDid,
			name: list.name,
			description: list.description ?? undefined,
			slug: list.slug,
			isDefault: list.isDefault,
			createdAt: list.createdAt.toISOString(),
			updatedAt: list.updatedAt.toISOString(),
			items: items.map((item) => {
				const episodeName =
					item.mediaType === "episode"
						? episodeMap.get(
								`${item.mediaId}:${item.seasonNumber}:${item.episodeNumber}`,
							)
						: undefined;
				return mapItemToDto(item, episodeName, watchState.watchCount(item));
			}),
			orderVersion:
				sort === "position" && !shouldPaginate
					? orderVersion(items.map((item) => item.id))
					: undefined,
			...pagination,
			watchedCount: watchState.watchedCount,
		};
	}

	private fetchItemsForSort(listId: string) {
		return this.prisma.listItem.findMany({
			where: { listId },
			include: { movie: true, show: true },
		});
	}

	private compareBySort(
		sort: "title" | "year",
	): (
		a: Awaited<ReturnType<ListsService["fetchItemsForSort"]>>[number],
		b: Awaited<ReturnType<ListsService["fetchItemsForSort"]>>[number],
	) => number {
		const titleOf = (
			item: Awaited<ReturnType<ListsService["fetchItemsForSort"]>>[number],
		): string =>
			(item.mediaType === "movie" ? item.movie?.title : item.show?.title) ?? "";
		const yearOf = (
			item: Awaited<ReturnType<ListsService["fetchItemsForSort"]>>[number],
		): number | null =>
			item.mediaType === "movie"
				? (item.movie?.releaseYear ?? null)
				: (item.show?.firstAirYear ?? null);

		if (sort === "title") {
			const collator = new Intl.Collator(undefined, { sensitivity: "base" });
			return (a, b) =>
				collator.compare(titleOf(a), titleOf(b)) ||
				a.createdAt.getTime() - b.createdAt.getTime();
		}
		return (a, b) => {
			const ay = yearOf(a);
			const by = yearOf(b);
			// Nulls sort last regardless of direction.
			if (ay === null && by !== null) return 1;
			if (ay !== null && by === null) return -1;
			if (ay !== null && by !== null && ay !== by) return ay - by;
			// Deterministic tiebreak.
			return a.createdAt.getTime() - b.createdAt.getTime();
		};
	}

	/**
	 * Builds viewer-relative watched lookups for a whole list in a fixed number
	 * of queries (independent of page size). Returns per-item Watch counts and the
	 * list-wide `watchedCount`. When there is no viewer
	 * (unauthenticated public request) everything is unwatched.
	 */
	private async buildWatchState(
		viewerDid: string | null,
		listId: string,
		loadedScopes?: ItemScope[],
	): Promise<{
		isWatched: (item: ItemScope) => boolean;
		watchCount: (item: ItemScope) => number;
		watchedCount: number;
	}> {
		if (!viewerDid) {
			return { isWatched: () => false, watchCount: () => 0, watchedCount: 0 };
		}

		const scopes =
			loadedScopes ??
			(await this.prisma.listItem.findMany({
				where: { listId },
				select: {
					mediaType: true,
					mediaId: true,
					seasonNumber: true,
					episodeNumber: true,
				},
			}));

		if (scopes.length === 0) {
			return { isWatched: () => false, watchCount: () => 0, watchedCount: 0 };
		}

		const movieIds = [
			...new Set(
				scopes.filter((s) => s.mediaType === "movie").map((s) => s.mediaId),
			),
		];
		const showIds = [
			...new Set(
				scopes.filter((s) => s.mediaType !== "movie").map((s) => s.mediaId),
			),
		];

		const [watchedMovies, watchedEpisodes] = await Promise.all([
			movieIds.length > 0
				? this.prisma.trackedMovie.findMany({
						where: {
							userDid: viewerDid,
							status: "watched",
							movieId: { in: movieIds },
						},
						select: { movieId: true },
					})
				: Promise.resolve([]),
			showIds.length > 0
				? this.prisma.trackedEpisode.findMany({
						where: {
							userDid: viewerDid,
							status: "watched",
							showId: { in: showIds },
						},
						select: {
							showId: true,
							seasonNumber: true,
							episodeNumber: true,
						},
					})
				: Promise.resolve([]),
		]);

		const movieWatchCounts = new Map<string, number>();
		for (const movie of watchedMovies) {
			movieWatchCounts.set(
				movie.movieId,
				(movieWatchCounts.get(movie.movieId) ?? 0) + 1,
			);
		}
		const showWatchCounts = new Map<string, number>();
		const seasonWatchCounts = new Map<string, number>();
		const episodeWatchCounts = new Map<string, number>();
		for (const ep of watchedEpisodes) {
			const seasonKey = `${ep.showId}:${ep.seasonNumber}`;
			const episodeKey = `${seasonKey}:${ep.episodeNumber}`;
			showWatchCounts.set(ep.showId, (showWatchCounts.get(ep.showId) ?? 0) + 1);
			seasonWatchCounts.set(
				seasonKey,
				(seasonWatchCounts.get(seasonKey) ?? 0) + 1,
			);
			episodeWatchCounts.set(
				episodeKey,
				(episodeWatchCounts.get(episodeKey) ?? 0) + 1,
			);
		}

		const watchCount = (item: ItemScope): number => {
			switch (item.mediaType) {
				case "movie":
					return movieWatchCounts.get(item.mediaId) ?? 0;
				case "show":
					return showWatchCounts.get(item.mediaId) ?? 0;
				case "season":
					return (
						seasonWatchCounts.get(`${item.mediaId}:${item.seasonNumber}`) ?? 0
					);
				case "episode":
					return (
						episodeWatchCounts.get(
							`${item.mediaId}:${item.seasonNumber}:${item.episodeNumber}`,
						) ?? 0
					);
				default:
					return 0;
			}
		};
		const isWatched = (item: ItemScope): boolean => watchCount(item) > 0;

		const watchedCount = scopes.reduce(
			(count, scope) => count + (isWatched(scope) ? 1 : 0),
			0,
		);

		return { isWatched, watchCount, watchedCount };
	}

	/**
	 * Reassigns list-item positions to match the given full ordering. Owner-only.
	 * `basedOn` is the `orderVersion` the ordering started from; a List that
	 * changed since is refused instead of overwritten.
	 * `position` is a DB-only projection (not part of the AT Protocol list-item
	 * record), so reordering does NOT touch the PDS.
	 */
	async reorderListItems(
		userDid: string,
		slug: string,
		ids: string[],
		basedOn?: string,
	): Promise<void> {
		const list = await this.prisma.list.findFirst({
			where: { userDid, slug },
		});

		if (!list) {
			throw new NotFoundException("List not found");
		}

		const existing = await this.prisma.listItem.findMany({
			where: { listId: list.id },
			orderBy: LIST_ORDER,
			select: { id: true },
		});
		// The caller holds the account's write lock (ContentPrivacyInterceptor),
		// so no other request can change the order between this check and the save.
		if (basedOn !== undefined) {
			const current = existing.map((item) => item.id);
			if (orderVersion(current) !== basedOn) {
				// A repeat of a save whose answer got lost.
				if (orderVersion(current) === orderVersion(ids)) return;
				throw listOrderChanged();
			}
		}
		const existingIds = new Set(existing.map((item) => item.id));

		if (ids.length !== existingIds.size) {
			throw new BadRequestException(
				"ids must contain every item in the list exactly once",
			);
		}

		const seen = new Set<string>();
		for (const id of ids) {
			if (!existingIds.has(id)) {
				throw new BadRequestException(
					`Item ${id} does not belong to this list`,
				);
			}
			if (seen.has(id)) {
				throw new BadRequestException(`Duplicate item id ${id}`);
			}
			seen.add(id);
		}

		await this.prisma.$transaction(async (tx) => {
			const updated = await tx.$executeRaw`
				UPDATE "ListItem" AS item
				SET position = (ordering.ordinality - 1)::int
				FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)
					WITH ORDINALITY AS ordering(id, ordinality)
				WHERE item."listId" = ${list.id} AND item.id = ordering.id
			`;
			if (updated !== ids.length) throw listOrderChanged();
		});

		this.logger.log(`Reordered ${ids.length} items in list ${slug}`);
	}

	async getListsForItem(
		userDid: string,
		mediaType: "movie" | "show" | "season" | "episode",
		mediaId: string,
		seasonNumber?: number,
		episodeNumber?: number,
	): Promise<ListsForItemDto[]> {
		const lists = await this.prisma.list.findMany({
			where: { userDid },
			orderBy: [{ isDefault: "desc" }, { name: "asc" }],
			include: {
				items: {
					where: {
						mediaType,
						mediaId,
						seasonNumber: seasonNumber ?? 0,
						episodeNumber: episodeNumber ?? 0,
					},
					select: { id: true },
				},
			},
		});

		return lists.map((list) => ({
			listId: list.id,
			listName: list.name,
			listSlug: list.slug,
			isDefault: list.isDefault,
			isInList: list.items.length > 0,
		}));
	}

	/**
	 * Every item in the user's lists with the lists that hold it, so a page of
	 * posters asks once instead of once per card (`getListsForItem`).
	 */
	async getListMemberships(userDid: string): Promise<ListMembershipDto[]> {
		const lists = await this.prisma.list.findMany({
			where: { userDid },
			select: {
				id: true,
				items: {
					select: {
						mediaType: true,
						mediaId: true,
						seasonNumber: true,
						episodeNumber: true,
					},
				},
			},
		});

		const byItem = new Map<string, ListMembershipDto>();
		for (const list of lists) {
			for (const item of list.items) {
				const key = `${item.mediaType}:${item.mediaId}:${item.seasonNumber}:${item.episodeNumber}`;
				const membership = byItem.get(key);
				if (membership) {
					membership.listIds.push(list.id);
				} else {
					byItem.set(key, {
						mediaType: item.mediaType as ListMembershipDto["mediaType"],
						mediaId: item.mediaId,
						seasonNumber: item.seasonNumber,
						episodeNumber: item.episodeNumber,
						listIds: [list.id],
					});
				}
			}
		}
		return [...byItem.values()];
	}

	async hasAllDefaultLists(userDid: string): Promise<boolean> {
		const defaultLists = await this.prisma.list.findMany({
			where: { userDid, isDefault: true },
			select: { slug: true },
		});
		const existingSlugs = new Set(defaultLists.map((list) => list.slug));

		return DEFAULT_LISTS.every((list) => existingSlugs.has(list.slug));
	}

	async provisionDefaultLists(
		userDid: string,
		session: ATSession,
	): Promise<ListDto[]> {
		const existingLists = await this.prisma.list.findMany({
			where: { userDid, isDefault: true },
		});
		const hydratedLists = [...existingLists];

		const existingSlugs = new Set(existingLists.map((l) => l.slug));

		if (existingSlugs.size < DEFAULT_LISTS.length) {
			const repoDefaults = await this.listRepoDefaultLists(userDid, session);

			for (const repoDefault of repoDefaults) {
				if (existingSlugs.has(repoDefault.slug)) {
					continue;
				}

				const indexedDefault = await this.prisma.list.upsert({
					where: {
						userDid_rkey: { userDid, rkey: repoDefault.rkey },
					},
					create: {
						rkey: repoDefault.rkey,
						uri: repoDefault.uri,
						cid: repoDefault.cid,
						userDid,
						name: repoDefault.name,
						description: repoDefault.description,
						slug: repoDefault.slug,
						isDefault: true,
					},
					update: {
						uri: repoDefault.uri,
						cid: repoDefault.cid,
						name: repoDefault.name,
						description: repoDefault.description,
						slug: repoDefault.slug,
						isDefault: true,
					},
				});

				hydratedLists.push(indexedDefault);
				existingSlugs.add(repoDefault.slug);
			}
		}

		const listsToCreate = DEFAULT_LISTS.filter(
			(dl) => !existingSlugs.has(dl.slug),
		);

		for (const defaultList of listsToCreate) {
			const createdDefault = await this.createDefaultList(
				userDid,
				session,
				defaultList,
			);
			hydratedLists.push({
				id: createdDefault.id,
				rkey: createdDefault.rkey,
				uri: createdDefault.uri,
				cid: null,
				userDid: createdDefault.userDid,
				name: createdDefault.name,
				description: createdDefault.description ?? null,
				slug: createdDefault.slug,
				isDefault: createdDefault.isDefault,
				createdAt: dbDateOf(createdDefault.createdAt),
				updatedAt: dbDateOf(createdDefault.updatedAt),
			});
			existingSlugs.add(defaultList.slug);
		}

		const allLists =
			listsToCreate.length > 0 || hydratedLists.length !== existingLists.length
				? await this.prisma.list.findMany({
						where: { userDid, isDefault: true },
						orderBy: { createdAt: "asc" },
					})
				: hydratedLists.sort(
						(a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
					);

		return allLists.map((list) => ({
			id: list.id,
			rkey: list.rkey,
			uri: list.uri,
			userDid: list.userDid,
			name: list.name,
			description: list.description ?? undefined,
			slug: list.slug,
			isDefault: list.isDefault,
			createdAt: list.createdAt.toISOString(),
			updatedAt: list.updatedAt.toISOString(),
		}));
	}

	private async createDefaultList(
		userDid: string,
		session: ATSession,
		defaultList: { name: string; slug: string; description: string },
	): Promise<ListDto> {
		if (
			watchOperation.getStore()?.repository?.spaceType !== "xyz.opnshelf.lists"
		)
			return this.privacy.write(userDid, "lists", undefined, () =>
				this.createDefaultList(userDid, session, defaultList),
			);
		const rkey = TID.nextStr();
		await this.privacy.prepareNewList(userDid, rkey);
		const now = nowIso();

		const record: ListRecord = listSchema.build({
			name: defaultList.name,
			description: defaultList.description,
			slug: defaultList.slug,
			isDefault: true,
			createdAt: now,
		});

		const agent = createWatchAgent(session, true);
		const response = await agent.com.atproto.repo.putRecord({
			repo: session.did,
			collection: LIST_COLLECTION,
			rkey,
			record,
			validate: false,
		});

		await this.privacy.activateNewList(userDid, rkey);

		this.logger.log(`Created default list: ${response.data.uri}`);

		const list = await this.prisma.list.create({
			data: {
				rkey,
				uri: response.data.uri,
				cid: response.data.cid,
				userDid,
				name: defaultList.name,
				description: defaultList.description,
				slug: defaultList.slug,
				isDefault: true,
			},
		});

		return {
			id: list.id,
			rkey: list.rkey,
			uri: list.uri,
			userDid: list.userDid,
			name: list.name,
			description: list.description ?? undefined,
			slug: list.slug,
			isDefault: list.isDefault,
			createdAt: list.createdAt.toISOString(),
			updatedAt: list.updatedAt.toISOString(),
		};
	}

	async createList(
		userDid: string,
		session: ATSession,
		dto: CreateListDto,
	): Promise<ListDto> {
		if (
			watchOperation.getStore()?.repository?.spaceType !== "xyz.opnshelf.lists"
		)
			return this.privacy.write(userDid, "lists", undefined, () =>
				this.createList(userDid, session, dto),
			);
		const slug = this.generateSlug(dto.name, userDid);

		const rkey = TID.nextStr();
		await this.privacy.prepareNewList(userDid, rkey);
		const now = nowIso();

		const record: ListRecord = listSchema.build({
			name: dto.name,
			description: dto.description,
			slug,
			isDefault: false,
			createdAt: now,
		});

		const agent = createWatchAgent(session, true);
		const response = await agent.com.atproto.repo.putRecord({
			repo: session.did,
			collection: LIST_COLLECTION,
			rkey,
			record,
			validate: false,
		});

		await this.privacy.activateNewList(userDid, rkey);

		this.logger.log(`Created AT list record: ${response.data.uri}`);

		const list = await this.prisma.list.create({
			data: {
				rkey,
				uri: response.data.uri,
				cid: response.data.cid,
				userDid,
				name: dto.name,
				description: dto.description,
				slug,
				isDefault: false,
			},
		});

		return {
			id: list.id,
			rkey: list.rkey,
			uri: list.uri,
			userDid: list.userDid,
			name: list.name,
			description: list.description ?? undefined,
			slug: list.slug,
			isDefault: list.isDefault,
			createdAt: list.createdAt.toISOString(),
			updatedAt: list.updatedAt.toISOString(),
		};
	}

	async updateList(
		userDid: string,
		session: ATSession,
		slug: string,
		dto: UpdateListDto,
	): Promise<ListDto> {
		const list = await this.prisma.list.findFirst({
			where: { userDid, slug },
		});

		if (!list) {
			throw new NotFoundException("List not found");
		}

		const newName = dto.name ?? list.name;
		const newDescription = dto.description ?? list.description;
		const newSlug =
			dto.name && dto.name !== list.name
				? this.generateSlug(dto.name, userDid)
				: list.slug;

		const _now = nowIso();

		const record: ListRecord = listSchema.build({
			name: newName,
			description: newDescription ?? undefined,
			slug: newSlug,
			isDefault: list.isDefault,
			createdAt: list.createdAt.toISOString(),
		});

		const agent = createWatchAgent(session);
		await agent.com.atproto.repo.putRecord({
			repo: session.did,
			collection: LIST_COLLECTION,
			rkey: list.rkey,
			record,
			validate: false,
		});

		const updated = await this.prisma.list.update({
			where: { id: list.id },
			data: {
				name: newName,
				description: newDescription,
				slug: newSlug,
			},
		});

		return {
			id: updated.id,
			rkey: updated.rkey,
			uri: updated.uri,
			userDid: updated.userDid,
			name: updated.name,
			description: updated.description ?? undefined,
			slug: updated.slug,
			isDefault: updated.isDefault,
			createdAt: updated.createdAt.toISOString(),
			updatedAt: updated.updatedAt.toISOString(),
		};
	}

	async deleteList(
		userDid: string,
		session: ATSession,
		slug: string,
	): Promise<void> {
		const list = await this.prisma.list.findFirst({
			where: { userDid, slug },
		});

		if (!list) {
			throw new NotFoundException("List not found");
		}

		if (list.isDefault) {
			throw new Error("Cannot delete default lists");
		}

		const agent = createWatchAgent(session);
		await agent.com.atproto.repo.deleteRecord({
			repo: session.did,
			collection: LIST_COLLECTION,
			rkey: list.rkey,
		});

		await this.prisma.list.delete({
			where: { id: list.id },
		});

		// Keep its Space identity for account cleanup, but stop polling a deleted List.
		await this.prisma.privacyScope.updateMany({
			where: { userDid, key: `lists:${list.rkey}` },
			data: { status: "deleted" },
		});
		this.logger.log(`Deleted list ${slug} for user ${userDid}`);
	}

	async addToList(
		userDid: string,
		session: ATSession,
		slug: string,
		dto: AddToListDto,
		identity?: { recordKey: string; createdAt: Date },
	): Promise<MediaInListDto> {
		const list = await this.prisma.list.findFirst({
			where: { userDid, slug },
		});

		if (!list) {
			throw new NotFoundException("List not found");
		}

		const showId = dto.mediaType === "movie" ? null : dto.mediaId;
		const membership = {
			listId_mediaType_mediaId_seasonNumber_episodeNumber: {
				listId: list.id,
				mediaType: dto.mediaType,
				mediaId: dto.mediaId,
				seasonNumber: dto.seasonNumber ?? 0,
				episodeNumber: dto.episodeNumber ?? 0,
			},
		};
		const include = { movie: true, show: true } as const;
		const existing = await this.prisma.listItem.findUnique({
			where: membership,
			include,
		});

		if (existing) {
			return mapItemToDto(existing);
		}

		if (dto.mediaType === "movie") {
			const movieData = await this.moviesService.getMovieDetails(dto.mediaId);
			await this.moviesService.upsertMovie(movieData);
		} else {
			const showData = await this.showsService.getShowDetails(dto.mediaId);
			await this.showsService.upsertShow(showData);
		}

		const rkey = identity?.recordKey ?? TID.nextStr();
		const now = (identity?.createdAt ?? dbNow()).toISOString();

		const record: ListItemRecord = listItemSchema.build({
			listRkey: list.rkey,
			mediaType: dto.mediaType,
			mediaId: dto.mediaId,
			seasonNumber: dto.seasonNumber,
			episodeNumber: dto.episodeNumber,
			notes: dto.notes,
			createdAt: now,
		});

		const repo = createWatchAgent(session).com.atproto.repo;
		const target = {
			repo: session.did,
			collection: LIST_ITEM_COLLECTION,
			rkey,
		};
		const { data } = await withPdsWriteRateLimit(() =>
			repo.putRecord({ ...target, record, validate: false }),
		).catch(async (error: unknown) => {
			if (!isSocketFailure(error)) throw error;

			// A lost response is not a rejected write. Confirm only the original
			// key in the same repository (including Space); never replay the write.
			const confirmed = await repo.getRecord(target).catch(() => undefined);
			const value = confirmed?.data.value;
			const recordPath = `/${LIST_ITEM_COLLECTION}/${rkey}`;
			const context = watchOperation.getStore();
			const space = context?.repository;
			const expectedUri =
				context?.visibility === "private"
					? space &&
						`${spaceUri(session.did, space.spaceType, space.skey)}/${session.did}${recordPath}`
					: `at://${session.did}${recordPath}`;
			if (
				!confirmed ||
				!confirmed.data.cid ||
				!expectedUri ||
				confirmed.data.uri !== expectedUri ||
				!value ||
				value.$type !== record.$type ||
				value.listRkey !== record.listRkey ||
				value.mediaType !== record.mediaType ||
				value.mediaId !== record.mediaId ||
				(value.seasonNumber ?? 0) !== (record.seasonNumber ?? 0) ||
				(value.episodeNumber ?? 0) !== (record.episodeNumber ?? 0) ||
				(value.notes ?? null) !== (record.notes ?? null) ||
				value.createdAt !== record.createdAt
			) {
				throw error;
			}
			return confirmed;
		});

		this.logger.log(`Added ${dto.mediaType} ${dto.mediaId} to list ${slug}`);

		const itemCount = await this.prisma.listItem.count({
			where: { listId: list.id },
		});

		const item = await this.prisma.listItem
			.create({
				data: {
					rkey,
					uri: data.uri,
					cid: data.cid,
					listId: list.id,
					userDid,
					mediaType: dto.mediaType,
					mediaId: dto.mediaId,
					seasonNumber: dto.seasonNumber ?? 0,
					episodeNumber: dto.episodeNumber ?? 0,
					movieId: dto.mediaType === "movie" ? dto.mediaId : null,
					showId: dto.mediaType === "movie" ? null : showId,
					notes: dto.notes,
					position: itemCount,
				},
				include,
			})
			.catch(async (error: unknown) => {
				if (
					typeof error !== "object" ||
					error === null ||
					!("code" in error) ||
					error.code !== "P2002"
				) {
					throw error;
				}
				// The stream can project the same record before this request.
				const indexed = await this.prisma.listItem.findUnique({
					where: membership,
					include,
				});
				if (indexed?.rkey !== rkey || indexed.uri !== data.uri) throw error;
				return indexed;
			});

		return mapItemToDto(item);
	}

	async updateListItemNote(
		userDid: string,
		session: ATSession,
		slug: string,
		itemId: string,
		rawNote: string,
	): Promise<void> {
		const item = await this.prisma.listItem.findFirst({
			where: { id: itemId, list: { userDid, slug } },
		});
		if (!item) throw new NotFoundException("List item not found");

		const repo = createWatchAgent(session).com.atproto.repo;
		const target = {
			repo: session.did,
			collection: LIST_ITEM_COLLECTION,
			rkey: item.rkey,
		};
		const notes = rawNote.trim() || null;
		let cid: string;
		try {
			const existing = await repo.getRecord(target);
			const record = { ...existing.data.value };
			if (notes === null) delete record.notes;
			else record.notes = notes;

			const response = await repo.applyWrites({
				repo: target.repo,
				validate: false,
				writes: [
					{
						$type: "com.atproto.repo.applyWrites#update",
						collection: target.collection,
						rkey: target.rkey,
						value: record,
					},
				],
			});
			const result = response.data.results?.[0];
			if (!result || !("cid" in result) || typeof result.cid !== "string") {
				throw new Error("PDS did not return the updated List item");
			}
			cid = result.cid;
		} catch (error) {
			if (
				isAtprotoRecordMissingError(error) ||
				(error instanceof Error &&
					error.message.includes("Update target record does not exist"))
			) {
				throw new NotFoundException("List item not found");
			}
			throw error;
		}

		await this.prisma.listItem.update({
			where: { id: item.id },
			data: { notes, cid },
		});
	}

	async removeFromList(
		userDid: string,
		session: ATSession,
		slug: string,
		mediaType: "movie" | "show" | "season" | "episode",
		mediaId: string,
		seasonNumber?: number,
		episodeNumber?: number,
	): Promise<void> {
		const list = await this.prisma.list.findFirst({
			where: { userDid, slug },
		});

		if (!list) {
			throw new NotFoundException("List not found");
		}

		const item = await this.prisma.listItem.findUnique({
			where: {
				listId_mediaType_mediaId_seasonNumber_episodeNumber: {
					listId: list.id,
					mediaType,
					mediaId,
					seasonNumber: seasonNumber ?? 0,
					episodeNumber: episodeNumber ?? 0,
				},
			},
		});

		if (!item) {
			return;
		}

		const agent = createWatchAgent(session);
		await agent.com.atproto.repo.deleteRecord({
			repo: session.did,
			collection: LIST_ITEM_COLLECTION,
			rkey: item.rkey,
		});

		await this.prisma.listItem.deleteMany({
			where: { id: item.id },
		});

		this.logger.log(`Removed ${mediaType} ${mediaId} from list ${slug}`);
	}

	async removeUnconfirmedRecord(
		session: ATSession,
		membership: {
			listRkey: string;
			mediaType: "movie" | "show";
			mediaId: string;
		},
		recordKey: string,
	) {
		const repo = createWatchAgent(session).com.atproto.repo;
		const location = {
			repo: session.did,
			collection: LIST_ITEM_COLLECTION,
			rkey: recordKey,
		};
		try {
			const { data } = await repo.getRecord(location);
			const record = data.value;
			if (
				record.$type !== LIST_ITEM_COLLECTION ||
				record.listRkey !== membership.listRkey ||
				record.mediaType !== membership.mediaType ||
				record.mediaId !== membership.mediaId ||
				(record.seasonNumber ?? 0) !== 0 ||
				(record.episodeNumber ?? 0) !== 0
			) {
				throw new ConflictException(
					"The unconfirmed List record no longer matches.",
				);
			}
			await repo.deleteRecord({
				...location,
				...(watchOperation.getStore()?.visibility === "public"
					? { swapRecord: data.cid }
					: {}),
			});
		} catch (error) {
			if (!isAtprotoRecordMissingError(error)) throw error;
		}
	}

	async indexListRecord(
		uri: string,
		cid: string,
		rkey: string,
		userDid: string,
		record: ListRecord,
		source: ProjectionSource = "repository",
	): Promise<void> {
		await projectContent(
			this.prisma,
			userDid,
			[`lists:${rkey}`],
			source,
			(db) =>
				db.list.upsert({
					where: { userDid_rkey: { userDid, rkey } },
					create: {
						rkey,
						uri,
						cid,
						userDid,
						name: record.name,
						description: record.description,
						slug: record.slug,
						isDefault: record.isDefault,
					},
					update: {
						cid,
						name: record.name,
						description: record.description,
						slug: record.slug,
						isDefault: record.isDefault,
					},
				}),
		);
	}

	async deleteListRecord(
		userDid: string,
		rkey: string,
		source: ProjectionSource = "repository",
	): Promise<void> {
		await projectContent(
			this.prisma,
			userDid,
			[`lists:${rkey}`],
			source,
			(db) =>
				db.list.deleteMany({
					where: { userDid, rkey },
				}),
		);
	}

	/** Returns "notFound" when TMDB has no such title, so it cannot be indexed. */
	async indexListItemRecord(
		uri: string,
		cid: string,
		rkey: string,
		userDid: string,
		record: ListItemRecord,
		source: ProjectionSource = "repository",
	): Promise<"notFound" | undefined> {
		const list = await this.prisma.list.findFirst({
			where: { userDid, rkey: record.listRkey },
		});

		if (!list) {
			this.logger.warn(
				`List not found for listRkey ${record.listRkey}, skipping item`,
			);
			return;
		}

		// Backward compatibility: normalize old-format scoped show IDs
		let mediaType = record.mediaType;
		let mediaId = record.mediaId;
		let seasonNumber = record.seasonNumber ?? 0;
		let episodeNumber = record.episodeNumber ?? 0;

		if (mediaType === "show" && mediaId.includes(":")) {
			const episodeMatch = mediaId.match(
				/^([^:]+):season:(\d+):episode:(\d+)$/,
			);
			if (episodeMatch) {
				mediaId = episodeMatch[1];
				seasonNumber = Number(episodeMatch[2]);
				episodeNumber = Number(episodeMatch[3]);
				mediaType = "episode";
			} else {
				const seasonMatch = mediaId.match(/^([^:]+):season:(\d+)$/);
				if (seasonMatch) {
					mediaId = seasonMatch[1];
					seasonNumber = Number(seasonMatch[2]);
					mediaType = "season";
				}
			}
		}

		if (mediaType === "movie") {
			const existingMovie = await this.moviesService.getMovieByTMDBId(mediaId);
			if (!existingMovie) {
				try {
					const movieData = await this.moviesService.getMovieDetails(mediaId);
					await this.moviesService.upsertMovie(movieData);
				} catch (err) {
					if (err instanceof TmdbServiceError) throw err;
					this.logger.error(
						`Failed to fetch movie ${mediaId} from TMDB, skipping item`,
						err,
					);
					return err instanceof TmdbNotFoundError ? "notFound" : undefined;
				}
			}
		} else {
			const existingShow = await this.showsService.getShowByTMDBId(mediaId);
			if (!existingShow) {
				try {
					const showData = await this.showsService.getShowDetails(mediaId);
					await this.showsService.upsertShow(showData);
				} catch (err) {
					if (err instanceof TmdbServiceError) throw err;
					this.logger.error(
						`Failed to fetch show ${mediaId} from TMDB, skipping item`,
						err,
					);
					return err instanceof TmdbNotFoundError ? "notFound" : undefined;
				}
			}
		}

		const previous =
			source === "stream"
				? await this.prisma.listItem.findUnique({
						where: { userDid_rkey: { userDid, rkey } },
						select: { list: { select: { rkey: true } } },
					})
				: null;

		await projectContent(
			this.prisma,
			userDid,
			[
				...(previous ? [`lists:${previous.list.rkey}`] : []),
				`lists:${record.listRkey}`,
			],
			source,
			(db) =>
				db.listItem.upsert({
					where: { userDid_rkey: { userDid, rkey } },
					create: {
						rkey,
						uri,
						cid,
						userDid,
						listId: list.id,
						mediaType,
						mediaId,
						seasonNumber,
						episodeNumber,
						movieId: mediaType === "movie" ? mediaId : null,
						showId: mediaType === "movie" ? null : mediaId,
						notes: record.notes ?? null,
					},
					update: {
						cid,
						mediaType,
						mediaId,
						seasonNumber,
						episodeNumber,
						movieId: mediaType === "movie" ? mediaId : null,
						showId: mediaType === "movie" ? null : mediaId,
						notes: record.notes ?? null,
					},
				}),
		);
	}

	async deleteListItemRecord(
		userDid: string,
		rkey: string,
		source: ProjectionSource = "repository",
	): Promise<void> {
		const previous =
			source === "stream"
				? await this.prisma.listItem.findUnique({
						where: { userDid_rkey: { userDid, rkey } },
						select: { list: { select: { rkey: true } } },
					})
				: null;

		await projectContent(
			this.prisma,
			userDid,
			[...(previous ? [`lists:${previous.list.rkey}`] : [])],
			source,
			(db) =>
				db.listItem.deleteMany({
					where: { userDid, rkey },
				}),
		);
	}

	private generateSlug(name: string, userDid: string): string {
		const baseSlug = name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "");

		const uniqueSuffix = userDid.slice(-6);

		return `${baseSlug}-${uniqueSuffix}`;
	}

	private async listRepoDefaultLists(
		_userDid: string,
		session: ATSession,
	): Promise<
		Array<{
			rkey: string;
			uri: string;
			cid: string;
			name: string;
			description?: string;
			slug: string;
		}>
	> {
		const agent = new Agent(
			session as unknown as ConstructorParameters<typeof Agent>[0],
		);
		const repoDefaults: Array<{
			rkey: string;
			uri: string;
			cid: string;
			name: string;
			description?: string;
			slug: string;
		}> = [];
		let cursor: string | undefined;

		do {
			const response = await agent.com.atproto.repo.listRecords({
				repo: session.did,
				collection: LIST_COLLECTION,
				limit: LIST_RECORDS_PAGE_SIZE,
				cursor,
			});

			for (const record of response.data.records) {
				let parsedRecord: ListRecord;
				try {
					parsedRecord = listSchema.parse(record.value);
				} catch {
					continue;
				}

				if (
					!parsedRecord.isDefault ||
					!DEFAULT_LIST_SLUGS.has(parsedRecord.slug)
				) {
					continue;
				}

				repoDefaults.push({
					rkey: this.extractRkeyFromUri(record.uri, session.did),
					uri: record.uri,
					cid: record.cid,
					name: parsedRecord.name,
					description: parsedRecord.description,
					slug: parsedRecord.slug,
				});
			}

			cursor = response.data.cursor;
		} while (cursor);

		return repoDefaults;
	}

	private extractRkeyFromUri(uri: string, userDid: string): string {
		const prefix = `at://${userDid}/${LIST_COLLECTION}/`;

		if (!uri.startsWith(prefix)) {
			throw new Error(`Unexpected list URI returned from repo: ${uri}`);
		}

		return uri.slice(prefix.length);
	}
}
