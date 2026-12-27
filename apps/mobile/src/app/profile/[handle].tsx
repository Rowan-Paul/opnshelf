import { router, Stack, useLocalSearchParams } from "expo-router";
import { Lock } from "lucide-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { ProfileHeader } from "@/components/profile/ProfileHeader";
import {
	type ProfileTab,
	ProfileTabBar,
} from "@/components/profile/ProfileTabBar";
import { ConnectionsTab } from "@/components/profile/tabs/ConnectionsTab";
import { LibraryTab } from "@/components/profile/tabs/LibraryTab";
import { ListsTab } from "@/components/profile/tabs/ListsTab";
import { NotesTab } from "@/components/profile/tabs/NotesTab";
import { OverviewTab } from "@/components/profile/tabs/OverviewTab";
import { ReviewsTab } from "@/components/profile/tabs/ReviewsTab";
import { ShelfTab } from "@/components/profile/tabs/ShelfTab";
import { UpNextTab } from "@/components/profile/tabs/UpNextTab";
import { ProfileWatchingActivity } from "@/components/social/WatchingActivity";
import { ProfileHeaderSkeleton } from "@/components/ui/skeletons";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { useAuth } from "@/lib/auth-context";
import { EndReachedScrollView } from "@/lib/use-end-reached";
import { usePublicProfile } from "@/lib/use-public-profile";
import { useScrollToSection } from "@/lib/use-scroll-to-section";

/**
 * Public profile screen for any handle (own or another user's). Renders a
 * header (avatar, name, follow), a scrollable tab bar, and the active tab's
 * content — mirroring the web `profile.$handle` route group (Overview, Shelf,
 * Up Next, Lists, Notes, Reviews, Connections) plus the stats strip.
 *
 * Implemented as one screen with internal tab state (rather than nested Expo
 * Router routes) so the header + profile query are shared and switching tabs is
 * instant; deep tabs are still reachable via the header counts ("View all").
 */
const PROFILE_TABS: readonly ProfileTab[] = [
	"overview",
	"shelf",
	"up-next",
	"lists",
	"library",
	"notes",
	"reviews",
	"connections",
];

function toProfileTab(value: string | undefined): ProfileTab {
	return value && (PROFILE_TABS as readonly string[]).includes(value)
		? (value as ProfileTab)
		: "overview";
}

export default function ProfileScreen() {
	const {
		handle,
		tab: tabParam,
		type: typeParam,
		achievement,
		"#": hash,
	} = useLocalSearchParams<{
		handle: string;
		tab?: string;
		type?: string;
		/** Tier key of a shared Achievement, opened on the Overview. */
		achievement?: string;
		/** `#achievements` scrolls to that section, as on the Web App. */
		"#"?: string;
	}>();
	const { user, isAuthenticated } = useAuth();

	const { data: profile, isLoading, isError } = usePublicProfile(handle ?? "");

	const [tab, setTab] = useState<ProfileTab>(() => toProfileTab(tabParam));
	useEffect(() => {
		if (achievement) setTab("overview");
	}, [achievement]);
	const achievements = useScrollToSection(hash === "achievements");
	const [shelfFilter, setShelfFilter] = useState<"all" | "movie" | "episode">(
		() =>
			typeParam === "movie" || typeParam === "episode" ? typeParam : "all",
	);
	const [connectionsTab, setConnectionsTab] = useState<
		"followers" | "following"
	>("followers");

	// Switch tab from the Overview "View all" links; for the shelf, also carry
	// the type filter so e.g. "Recent Movies → View all" lands on movies only.
	const navigate = (next: ProfileTab, shelfType?: "movie" | "episode") => {
		if (shelfType) setShelfFilter(shelfType);
		setTab(next);
	};

	const userDid = profile?.did ?? "";
	const isOwner = !!user?.did && user.did === userDid;
	const myDid = user?.did ?? "";

	const title = profile?.displayName || profile?.handle || "Profile";

	const goToConnections = (sub: "followers" | "following") => {
		setConnectionsTab(sub);
		setTab("connections");
	};

	return (
		<View className="flex-1 bg-background">
			<Stack.Screen options={{ headerShown: true, title }} />

			{isLoading ? (
				<ProfileHeaderSkeleton />
			) : isError || !profile ? (
				<ErrorState
					title="Profile not found"
					message="This user doesn't exist or their profile is unavailable."
				/>
			) : (
				<EndReachedScrollView
					ref={achievements.scrollRef}
					onContentSizeChange={achievements.onContentSizeChange}
					onScrollBeginDrag={achievements.onScrollBeginDrag}
					stickyHeaderIndices={[1]}
					keyboardShouldPersistTaps={tab === "library" ? "handled" : undefined}
					showsVerticalScrollIndicator={false}
				>
					<ProfileHeader
						profile={profile}
						handle={profile.handle}
						isOwner={isOwner}
						isAuthenticated={isAuthenticated}
						onPressConnections={goToConnections}
					/>

					<View
						className="bg-background"
						onLayout={({ nativeEvent }) => {
							achievements.stickyHeight.current = nativeEvent.layout.height;
						}}
					>
						<ProfileTabBar active={tab} onChange={setTab} />
					</View>

					<ProfileWatchingActivity did={userDid} />
					{!isOwner &&
					!profile.watchesPublic &&
					(tab === "shelf" || tab === "up-next") ? (
						<View className="px-4 pt-4 pb-12">
							<EmptyState
								variant="card"
								icon={Lock}
								message="Watches are private."
							/>
						</View>
					) : tab === "overview" ? (
						<OverviewTab
							canReadWatches={isOwner || profile.watchesPublic}
							profile={profile}
							userDid={userDid}
							isOwner={isOwner}
							achievementsRef={achievements.sectionRef}
							openAchievement={achievement}
							onCloseAchievement={() =>
								router.setParams({ achievement: undefined })
							}
							onNavigate={navigate}
						/>
					) : tab === "shelf" ? (
						<ShelfTab
							key={`shelf-${shelfFilter}`}
							userDid={userDid}
							initialFilter={shelfFilter}
						/>
					) : tab === "up-next" ? (
						<UpNextTab
							userDid={userDid}
							isOwner={isOwner}
							filterHandle={profile.handle}
						/>
					) : tab === "lists" ? (
						<ListsTab userDid={userDid} handle={profile.handle} />
					) : tab === "library" ? (
						isOwner || profile.libraryPublic !== false ? (
							<LibraryTab key={userDid} userDid={userDid} />
						) : (
							<View className="px-4 pt-4 pb-12">
								<EmptyState
									variant="card"
									icon={Lock}
									message="This Library is private."
								/>
							</View>
						)
					) : tab === "notes" ? (
						isOwner || profile.notesPublic !== false ? (
							<NotesTab userDid={userDid} isOwner={isOwner} />
						) : (
							<View className="px-4 pt-4 pb-12">
								<EmptyState
									variant="card"
									icon={Lock}
									message="These Notes are private."
								/>
							</View>
						)
					) : tab === "reviews" ? (
						<ReviewsTab
							userDid={userDid}
							handle={profile.handle}
							isOwner={isOwner}
						/>
					) : (
						<ConnectionsTab
							handle={profile.handle}
							myDid={myDid}
							initialTab={connectionsTab}
						/>
					)}
				</EndReachedScrollView>
			)}
		</View>
	);
}
