import { publicWatchOwnerSql } from "../privacy/watch-access";
import { rebaseAvatarUrl } from "../users/avatar-url";
import {
	BadRequestException,
	Injectable,
	NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { safeFetch } from "../common/safe-fetch";
import { Prisma } from "../generated/client";
import type {
	FollowedWatcherActorDto,
	PaginatedSocialUsersDto,
	SocialActorDto,
	SocialUserCardDto,
} from "./dto/social.dto";
import {
	clampPage,
	clampPageSize,
	DEFAULT_SOCIAL_PAGE_SIZE,
	MAX_SOCIAL_PAGE_SIZE,
	paginateItems,
} from "../common/pagination";

const SEARCH_CANDIDATE_LIMIT = 500;
const BLUESKY_FOLLOWS_MAX_PAGES = 100;

export type SocialUserRecord = {
	did: string;
	handle: string;
	displayName: string | null;
	avatar: string | null;
	_count: {
		followers: number;
		following: number;
	};
};

type RankedSocialUserRow = Omit<SocialUserRecord, "_count"> & {
	followersCount: number;
	followingCount: number;
};

/**
 * User lookups shared by the social surfaces: the card/actor projections of a
 * User, existence checks, people search and follow suggestions.
 */
@Injectable()
export class SocialUsersService {
	constructor(private readonly prisma: PrismaService) {}

	async getSuggestions(
		viewerDid: string,
		limit = 10,
	): Promise<PaginatedSocialUsersDto> {
		const safeLimit = Math.min(Math.max(limit, 1), 20);

		const alreadyFollowing = await this.prisma.follow.findMany({
			where: { followerDid: viewerDid },
			select: { followingDid: true },
		});
		const excludeDids = new Set([
			viewerDid,
			...alreadyFollowing.map((f) => f.followingDid),
		]);

		const blueskyMatchDids = await this.fetchBlueskyOpnshelfMatches(
			viewerDid,
			excludeDids,
			safeLimit,
		);
		const blueskyMatches =
			blueskyMatchDids.length > 0
				? await this.prisma.user.findMany({
						where: { did: { in: blueskyMatchDids } },
						select: socialUserSelect(blueskyMatchDids),
						take: safeLimit,
					})
				: [];

		if (blueskyMatches.length > 0) {
			const cards = await this.buildSocialUserCards(
				blueskyMatches.map((u) => u.did),
				viewerDid,
				new Map(blueskyMatches.map((u) => [u.did, u])),
			);
			const items = blueskyMatches
				.map((u) => cards.get(u.did))
				.filter((u): u is SocialUserCardDto => Boolean(u));
			return {
				items,
				total: items.length,
				page: 1,
				pageSize: safeLimit,
				totalPages: 1,
				hasNextPage: false,
				hasPreviousPage: false,
			};
		}

		const ranked = await this.prisma.$queryRaw<{ did: string }[]>(Prisma.sql`
   SELECT u.did FROM "User" u
   WHERE u.did NOT IN (${Prisma.join([...excludeDids])})
   ORDER BY (SELECT COUNT(*) FROM "TrackedMovie" tm WHERE tm."userDid" = u.did
    AND ${publicWatchOwnerSql(Prisma.sql`u.did`)}) DESC, u.did ASC LIMIT ${safeLimit}`);
		const rankedDids = ranked.map((row) => row.did);
		const selected = await this.prisma.user.findMany({
			where: { did: { in: rankedDids } },
			select: socialUserSelect(rankedDids),
		});
		const byDid = new Map(selected.map((user) => [user.did, user]));
		const activeUsers = ranked.flatMap((row) => {
			const user = byDid.get(row.did);
			return user ? [user] : [];
		});

		const cards = await this.buildSocialUserCards(
			activeUsers.map((u) => u.did),
			viewerDid,
			new Map(activeUsers.map((u) => [u.did, u])),
		);
		const items = activeUsers
			.map((u) => cards.get(u.did))
			.filter((u): u is SocialUserCardDto => Boolean(u));
		return {
			items,
			total: items.length,
			page: 1,
			pageSize: safeLimit,
			totalPages: items.length > 0 ? 1 : 0,
			hasNextPage: false,
			hasPreviousPage: false,
		};
	}

	async searchPeople(
		viewerDid: string,
		query: string,
		page = 1,
		pageSize = DEFAULT_SOCIAL_PAGE_SIZE,
	): Promise<PaginatedSocialUsersDto> {
		const trimmedQuery = normalizeSearchQuery(query);
		if (trimmedQuery.length < 2) {
			throw new BadRequestException("Query must be at least 2 characters");
		}

		const safePageSize = clampPageSize(pageSize, MAX_SOCIAL_PAGE_SIZE);
		const safePage = clampPage(page);

		const rows = await this.prisma.$queryRaw<RankedSocialUserRow[]>(Prisma.sql`
			SELECT
				u."did", u."handle", u."displayName", u."avatar",
				(SELECT COUNT(*)::int FROM "Follow" f WHERE f."followingDid" = u."did") AS "followersCount",
				(SELECT COUNT(*)::int FROM "Follow" f WHERE f."followerDid" = u."did") AS "followingCount"
			FROM "User" u
			WHERE u."did" <> ${viewerDid}
				AND (
					strpos(lower(u."handle"), ${trimmedQuery}) > 0 OR
					strpos(lower(COALESCE(u."displayName", '')), ${trimmedQuery}) > 0
				)
			ORDER BY
				CASE
					WHEN lower(u."handle") = ${trimmedQuery} THEN 0
					WHEN strpos(lower(u."handle"), ${trimmedQuery}) = 1 THEN 1
					WHEN strpos(lower(COALESCE(u."displayName", '')), ${trimmedQuery}) = 1 THEN 2
					WHEN strpos(lower(u."handle"), ${trimmedQuery}) > 0 THEN 3
					ELSE 4
				END,
				"followersCount" DESC,
				lower(u."handle") ASC,
				u."did" ASC
			LIMIT ${SEARCH_CANDIDATE_LIMIT}
		`);
		const sortedMatches: SocialUserRecord[] = rows.map((row) => ({
			did: row.did,
			handle: row.handle,
			displayName: row.displayName,
			avatar: row.avatar,
			_count: {
				followers: row.followersCount,
				following: row.followingCount,
			},
		}));

		const paginated = paginateItems(sortedMatches, safePage, safePageSize);
		const cards = await this.buildSocialUserCards(
			paginated.items.map((user) => user.did),
			viewerDid,
			new Map(paginated.items.map((user) => [user.did, user])),
		);

		return {
			...paginated,
			items: paginated.items
				.map((user) => cards.get(user.did))
				.filter((item): item is SocialUserCardDto => Boolean(item)),
		};
	}

	async assertTargetUserExists(targetDid: string) {
		const user = await this.prisma.user.findUnique({
			where: { did: targetDid },
			select: { did: true },
		});

		if (!user) {
			throw new NotFoundException("User not found");
		}
	}

	async findUserByHandle(handle: string) {
		const normalizedHandle = normalizeHandle(handle);
		const user = await this.prisma.user.findUnique({
			where: { handle: normalizedHandle },
			select: { did: true, handle: true },
		});

		if (!user) {
			throw new NotFoundException("User not found");
		}

		return user;
	}

	async buildSocialUserCards(
		userDids: string[],
		viewerDid: string | null,
		baseUsers?: Map<string, SocialUserRecord>,
	): Promise<Map<string, SocialUserCardDto>> {
		const uniqueUserDids = [...new Set(userDids)];
		if (uniqueUserDids.length === 0) {
			return new Map();
		}

		const usersMap =
			baseUsers ??
			new Map(
				(
					await this.prisma.user.findMany({
						where: { did: { in: uniqueUserDids } },
						select: socialUserSelect(uniqueUserDids),
					})
				).map((user) => [user.did, user]),
			);

		let followingSet = new Set<string>();
		let followerSet = new Set<string>();

		if (viewerDid) {
			const [viewerFollowing, viewerFollowers] = await Promise.all([
				this.prisma.follow.findMany({
					where: {
						followerDid: viewerDid,
						followingDid: { in: uniqueUserDids },
					},
					select: { followingDid: true },
				}),
				this.prisma.follow.findMany({
					where: {
						followingDid: viewerDid,
						followerDid: { in: uniqueUserDids },
					},
					select: { followerDid: true },
				}),
			]);

			followingSet = new Set(
				viewerFollowing.map((follow) => follow.followingDid),
			);
			followerSet = new Set(
				viewerFollowers.map((follow) => follow.followerDid),
			);
		}

		return new Map(
			uniqueUserDids
				.map((did) => {
					const user = usersMap.get(did);
					if (!user) {
						return null;
					}

					return [
						did,
						{
							did: user.did,
							handle: user.handle,
							displayName: user.displayName,
							avatar: rebaseAvatarUrl(user.avatar),
							followersCount: user._count.followers,
							followingCount: user._count.following,
							isFollowing: followingSet.has(did),
							isFollowedBy: followerSet.has(did),
						} satisfies SocialUserCardDto,
					] as const;
				})
				.filter((entry): entry is readonly [string, SocialUserCardDto] =>
					Boolean(entry),
				),
		);
	}

	async buildSocialActorMap(
		userDids: string[],
	): Promise<Map<string, SocialActorDto>> {
		const uniqueUserDids = [...new Set(userDids)];
		if (uniqueUserDids.length === 0) {
			return new Map();
		}

		const users = await this.prisma.user.findMany({
			where: { did: { in: uniqueUserDids } },
			select: socialUserSelect(uniqueUserDids),
		});

		return new Map(
			users.map((user) => [
				user.did,
				{
					did: user.did,
					handle: user.handle,
					displayName: user.displayName,
					avatar: rebaseAvatarUrl(user.avatar),
					followersCount: user._count.followers,
					followingCount: user._count.following,
				} satisfies SocialActorDto,
			]),
		);
	}

	async buildFollowedWatcherActorMap(
		userDids: string[],
	): Promise<Map<string, FollowedWatcherActorDto>> {
		const uniqueUserDids = [...new Set(userDids)];
		if (uniqueUserDids.length === 0) {
			return new Map();
		}

		const users = await this.prisma.user.findMany({
			where: { did: { in: uniqueUserDids } },
			select: watcherUserSelect,
		});

		return new Map(
			users.map((user) => [
				user.did,
				{
					did: user.did,
					handle: user.handle,
					displayName: user.displayName,
					avatar: rebaseAvatarUrl(user.avatar),
				} satisfies FollowedWatcherActorDto,
			]),
		);
	}

	private async fetchBlueskyOpnshelfMatches(
		did: string,
		excludeDids: Set<string>,
		limit: number,
	): Promise<string[]> {
		const matchedDids: string[] = [];
		let cursor: string | undefined;
		let pageCount = 0;
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 30_000);

		try {
			do {
				pageCount += 1;
				let pageDids: string[];
				let nextCursor: string | undefined;

				try {
					const params = new URLSearchParams({
						actor: did,
						limit: "100",
						...(cursor ? { cursor } : {}),
					});
					const response = await safeFetch(
						`https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?${params}`,
						{
							headers: { Accept: "application/json" },
							signal: controller.signal,
						},
					);
					if (!response.ok) break;
					const data = (await response.json()) as {
						follows?: { did?: string }[];
						cursor?: string;
					};
					pageDids = (data.follows ?? [])
						.map((f) => f.did)
						.filter((d): d is string => typeof d === "string" && d.length > 0);
					nextCursor = data.cursor;
				} catch {
					break;
				}

				const candidates = pageDids.filter((d) => !excludeDids.has(d));
				if (candidates.length > 0) {
					const found = await this.prisma.user.findMany({
						where: { did: { in: candidates } },
						select: { did: true },
					});
					matchedDids.push(...found.map((u) => u.did));
				}

				cursor = nextCursor;
			} while (
				cursor !== undefined &&
				matchedDids.length < limit &&
				pageCount < BLUESKY_FOLLOWS_MAX_PAGES
			);
		} finally {
			clearTimeout(timeout);
		}

		return matchedDids;
	}
}

/** Pass the DIDs the query selects. Prisma counts a relation by grouping its
 * whole table, for every User, unless the count itself is filtered. */
function socialUserSelect(dids: string[]) {
	return {
		did: true,
		handle: true,
		displayName: true,
		avatar: true,
		_count: {
			select: {
				followers: { where: { followingDid: { in: dids } } },
				following: { where: { followerDid: { in: dids } } },
			},
		},
	} as const;
}

const watcherUserSelect = {
	did: true,
	handle: true,
	displayName: true,
	avatar: true,
} as const;

export function normalizeHandle(handle: string) {
	return handle.trim().replace(/^@/, "").toLowerCase();
}

export function normalizeSearchQuery(query: string) {
	return query.trim().replace(/^@/, "").toLowerCase();
}

export function compareSocialSearch(
	left: SocialUserRecord,
	right: SocialUserRecord,
	query: string,
) {
	const rankDifference =
		getSearchRank(left, query) - getSearchRank(right, query);
	if (rankDifference !== 0) {
		return rankDifference;
	}

	const followersDifference = right._count.followers - left._count.followers;
	if (followersDifference !== 0) {
		return followersDifference;
	}

	return left.handle.localeCompare(right.handle);
}

export function getSearchRank(user: SocialUserRecord, query: string) {
	const handle = user.handle.toLowerCase();
	const displayName = user.displayName?.toLowerCase() ?? "";

	if (handle === query) {
		return 0;
	}

	if (handle.startsWith(query)) {
		return 1;
	}

	if (displayName.startsWith(query)) {
		return 2;
	}

	if (handle.includes(query)) {
		return 3;
	}

	if (displayName.includes(query)) {
		return 4;
	}

	return 5;
}
