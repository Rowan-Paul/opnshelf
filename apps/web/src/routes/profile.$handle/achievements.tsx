import {
	achievementPath,
	achievementsControllerGetAchievementsOptions,
	findAchievementCase,
	usersControllerGetPublicProfileOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AchievementShelf } from "#/components/achievements/AchievementShelf";
import { getPageMeta, getSharingImageUrl } from "#/lib/media-meta";

export const Route = createFileRoute("/profile/$handle/achievements")({
	validateSearch: z.object({
		// Tier key of a shared Achievement, opened on top of the shelf.
		achievement: z.string().max(64).optional().catch(undefined),
	}),
	loaderDeps: ({ search }) => ({ achievement: search.achievement }),
	loader: async ({ context, params, deps }) => {
		try {
			const path = { handle: params.handle };
			const [profile, achievements] = await Promise.all([
				context.queryClient.ensureQueryData(
					usersControllerGetPublicProfileOptions({ path }),
				),
				deps.achievement
					? context.queryClient
							.ensureQueryData(
								achievementsControllerGetAchievementsOptions({ path }),
							)
							.catch(() => undefined)
					: undefined,
			]);
			const shared = findAchievementCase(achievements?.items, deps.achievement);
			// Anything a visitor cannot open gets the plain page preview.
			return {
				profile,
				shared:
					shared?.achievement.public && shared.tier.unlocked
						? shared.tier
						: undefined,
			};
		} catch {
			return { profile: null, shared: undefined };
		}
	},
	head: ({ loaderData, match }) => {
		const name =
			loaderData?.profile?.displayName || loaderData?.profile?.handle || "User";
		if (loaderData?.profile && loaderData.shared) {
			const { key, name: tierName, summary } = loaderData.shared;
			const { handle } = loaderData.profile;
			return {
				meta: getPageMeta(
					{
						title: `${name} unlocked ${tierName} | Opnshelf`,
						description: `${summary} on Opnshelf.`,
						imageUrl: getSharingImageUrl({ handle, achievement: key }),
					},
					achievementPath(handle, key),
				),
			};
		}
		return {
			meta: getPageMeta(
				{
					title: `${name}'s Achievements | Opnshelf`,
					description: `View ${name}'s achievements on Opnshelf.`,
					imageUrl: loaderData?.profile
						? getSharingImageUrl({
								handle: loaderData.profile.handle,
								view: "profile",
							})
						: undefined,
				},
				match.pathname,
			),
		};
	},
	component: ProfileAchievementsPage,
});

function ProfileAchievementsPage() {
	const { handle } = Route.useParams();
	const { achievement } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { data: profile } = useQuery({
		...usersControllerGetPublicProfileOptions({ path: { handle } }),
	});
	if (!profile) return null;
	return (
		<AchievementShelf
			key={profile.did}
			handle={profile.handle}
			did={profile.did}
			openTier={achievement}
			onClose={() => {
				if (achievement)
					void navigate({ search: {}, replace: true, resetScroll: false });
			}}
		/>
	);
}
