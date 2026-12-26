import {
	socialControllerFollowMutation,
	socialControllerGetRelationshipOptions,
	socialControllerUnfollowMutation,
	usersControllerGetPublicProfileOptions,
	usersControllerGetPublicProfileQueryKey,
} from "@opnshelf/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	notFound,
	Outlet,
	useParams,
} from "@tanstack/react-router";
import {
	Clock,
	Disc,
	Film,
	LayoutGrid,
	List,
	Loader2,
	Star,
	StickyNote,
	UserCheck,
	UserPlus,
} from "lucide-react";
import { UserAvatar } from "#/components/following/UserAvatar";
import { ProfileAtmochi } from "#/components/profile/Atmochi";
import { ProfileWatchingActivity } from "#/components/WatchingActivity";
import { posthog } from "#/integrations/posthog/provider";
import { useAuth } from "#/lib/auth-context";
import { redirectDidLink } from "#/lib/did-link";

export const Route = createFileRoute("/profile/$handle")({
	loader: async ({ context, params, location }) => {
		try {
			const profile = await context.queryClient.ensureQueryData(
				usersControllerGetPublicProfileOptions({
					path: { handle: params.handle },
				}),
			);
			redirectDidLink(params.handle, profile.handle, location);
			return { profile };
		} catch (error) {
			if (
				typeof error === "object" &&
				error !== null &&
				("status" in error || "statusCode" in error) &&
				((error as Record<string, unknown>).status === 404 ||
					(error as Record<string, unknown>).statusCode === 404)
			) {
				throw notFound();
			}
			throw error;
		}
	},
	head: ({ loaderData }) => {
		const name =
			loaderData?.profile.displayName || loaderData?.profile.handle || "User";
		return {
			meta: [
				{ title: `${name} | Opnshelf` },
				{
					name: "description",
					content: `View ${name}'s shelf, lists, and activity on Opnshelf.`,
				},
			],
		};
	},
	component: ProfileLayout,
});

const tabs = [
	{ label: "Overview", to: "/profile/$handle", icon: LayoutGrid, exact: true },
	{ label: "Shelf", to: "/profile/$handle/shelf", icon: Film },
	{ label: "Up Next", to: "/profile/$handle/up-next", icon: Clock },
	{ label: "Lists", to: "/profile/$handle/lists", icon: List },
	{ label: "Library", to: "/profile/$handle/library", icon: Disc },
	{ label: "Notes", to: "/profile/$handle/notes", icon: StickyNote },
	{ label: "Reviews", to: "/profile/$handle/reviews", icon: Star },
	// Following/Followers are reached via the tappable counts in the profile
	// header, not a tab — "Connections" is reserved for the social hub (ADR 0012).
];

function ProfileLayout() {
	const { handle } = useParams({ from: "/profile/$handle" });
	const { profile: loaderProfile } = Route.useLoaderData();
	const { user, isAuthenticated } = useAuth();
	const queryClient = useQueryClient();

	const { data: liveProfile } = useQuery({
		...usersControllerGetPublicProfileOptions({ path: { handle } }),
	});
	const profile = liveProfile ?? loaderProfile;

	const isOwner = user?.did === profile.did;

	const { data: relationship } = useQuery({
		...socialControllerGetRelationshipOptions({
			path: { targetDid: profile.did },
		}),
		enabled: isAuthenticated && !isOwner,
	});

	const relationshipQueryKey = socialControllerGetRelationshipOptions({
		path: { targetDid: profile.did },
	}).queryKey;

	const profileQueryKey = usersControllerGetPublicProfileQueryKey({
		path: { handle },
	});

	const followMutation = useMutation({
		mutationKey: ["social", profile.did, "follow"],
		...socialControllerFollowMutation(),
		onSuccess: () => {
			posthog.capture("user_followed", { source: "profile" });
			queryClient.invalidateQueries({ queryKey: relationshipQueryKey });
			queryClient.invalidateQueries({ queryKey: profileQueryKey });
			queryClient.invalidateQueries({
				predicate: (query) =>
					(query.queryKey[0] as { _id?: string } | undefined)?._id ===
					"socialControllerGetFeed",
			});
		},
	});

	const unfollowMutation = useMutation({
		mutationKey: ["social", profile.did, "unfollow"],
		...socialControllerUnfollowMutation(),
		onSuccess: () => {
			posthog.capture("user_unfollowed", { source: "profile" });
			queryClient.invalidateQueries({ queryKey: relationshipQueryKey });
			queryClient.invalidateQueries({ queryKey: profileQueryKey });
			queryClient.invalidateQueries({
				predicate: (query) =>
					(query.queryKey[0] as { _id?: string } | undefined)?._id ===
					"socialControllerGetFeed",
			});
		},
	});

	const isPending = followMutation.isPending || unfollowMutation.isPending;

	return (
		<div className="container-app py-6">
			{/* Profile Header. On a phone the avatar sits beside the name, like
			    the Mobile App, with the counts on their own row below. */}
			<div className="mb-6 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 sm:flex sm:gap-4">
				{/* Avatar */}
				<div className="flex size-16 items-center justify-center overflow-hidden rounded-full border border-(--border) bg-(--background-elevated) sm:size-20">
					<UserAvatar
						src={profile.avatar}
						alt={profile.displayName || profile.handle}
						className="h-full w-full rounded-full"
					/>
				</div>

				{/* Name, Handle & Follow */}
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<h1 className="min-w-0 break-words text-display-2">
							{profile.displayName || profile.handle}
						</h1>
						{isOwner && <span className="badge badge-subtle text-xs">You</span>}
					</div>
					<p className="break-words text-(--foreground-muted)">
						@{profile.handle}
					</p>

					{/* Social Links */}
					{(profile.blueskyProfileUrl || profile.tangledProfileUrl) && (
						<div className="mt-2 flex items-center gap-3">
							{profile.blueskyProfileUrl && profile.showBlueskyOnProfile && (
								<a
									href={profile.blueskyProfileUrl}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex items-center gap-1.5 rounded-md bg-(--background-subtle) px-2 py-1 text-(--foreground-muted) text-xs transition-colors hover:bg-(--background-elevated) hover:text-(--foreground)"
								>
									<img src="/bluesky.svg" alt="Bluesky" className="size-3.5" />
									Bluesky
								</a>
							)}
							{profile.tangledProfileUrl && profile.showTangledOnProfile && (
								<a
									href={profile.tangledProfileUrl}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex items-center gap-1.5 rounded-md bg-(--background-subtle) px-2 py-1 text-(--foreground-muted) text-xs transition-colors hover:bg-(--background-elevated) hover:text-(--foreground)"
								>
									<div className="relative size-3.5">
										<img
											src="/tangled-black.svg"
											alt="Tangled"
											className="absolute inset-0 block h-full w-full object-contain dark:hidden"
										/>
										<img
											src="/tangled-white.svg"
											alt="Tangled"
											className="absolute inset-0 hidden h-full w-full object-contain dark:block"
										/>
									</div>
									Tangled
								</a>
							)}
						</div>
					)}

					{profile.showAtmochiOnProfile && (
						<ProfileAtmochi handle={profile.handle} />
					)}

					{isAuthenticated && !isOwner && relationship?.canFollow && (
						<div className="mt-3">
							{relationship.isFollowing ? (
								<button
									type="button"
									onClick={() =>
										unfollowMutation.mutate({
											path: { targetDid: profile.did },
										})
									}
									disabled={isPending}
									className="btn btn-secondary gap-2"
								>
									{isPending ? (
										<Loader2 className="size-4 animate-spin" />
									) : (
										<UserCheck className="size-4" />
									)}
									Following
								</button>
							) : (
								<button
									type="button"
									onClick={() =>
										followMutation.mutate({
											path: { targetDid: profile.did },
										})
									}
									disabled={isPending}
									aria-busy={isPending}
									className="btn btn-primary gap-2"
								>
									{isPending ? (
										<Loader2 className="size-4 animate-spin" />
									) : (
										<UserPlus className="size-4" />
									)}
									Follow
								</button>
							)}
						</div>
					)}
				</div>

				{/* Stats */}
				<div className="col-span-2 flex gap-6 sm:col-span-1">
					<Link
						to="/profile/$handle/connections"
						params={{ handle }}
						search={{ tab: "followers" }}
						className="rounded-md text-center transition-colors hover:text-(--accent-text)"
					>
						<p className="font-semibold text-lg">{profile.followersCount}</p>
						<p className="text-(--foreground-muted) text-sm">Followers</p>
					</Link>
					<Link
						to="/profile/$handle/connections"
						params={{ handle }}
						search={{ tab: "following" }}
						className="rounded-md text-center transition-colors hover:text-(--accent-text)"
					>
						<p className="font-semibold text-lg">{profile.followingCount}</p>
						<p className="text-(--foreground-muted) text-sm">Following</p>
					</Link>
				</div>
			</div>

			{/* Tab Navigation */}
			<div className="mb-6 border-(--border) border-b">
				<nav className="flex gap-1 overflow-x-auto">
					{tabs.map((tab) => {
						const Icon = tab.icon;
						return (
							<Link
								key={tab.label}
								to={tab.to}
								params={{ handle }}
								activeOptions={tab.exact ? { exact: true } : undefined}
								activeProps={{
									className: "border-(--accent) text-(--accent-text)",
								}}
								inactiveProps={{
									className:
										"border-transparent text-(--foreground-muted) hover:text-(--foreground) hover:border-(--border-strong)",
								}}
								className="flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-3 font-medium text-sm transition-colors"
							>
								<Icon className="h-4 w-4" />
								{tab.label}
							</Link>
						);
					})}
				</nav>
			</div>

			{/* Child Route Content */}
			<ProfileWatchingActivity did={profile.did} />
			<Outlet />
		</div>
	);
}
