import { defaultReviewYear, yearInReviewPath } from "@opnshelf/api";
import { type Href, Link, router } from "expo-router";
import {
	CalendarDays,
	ChevronRight,
	Clock,
	Disc,
	Film,
	List,
	type LucideIcon,
	Megaphone,
	Pencil,
	Settings,
	Star,
	Users,
} from "lucide-react-native";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AchievementShelf } from "@/components/achievements/AchievementShelf";
import { SectionHeader } from "@/components/home/SectionHeader";
import { shelfItemToCardItem } from "@/components/home/ShelfPreviewRow";
import { MediaCard, type MediaCardItem } from "@/components/media/MediaCard";
import {
	NativeTabScreen,
	useNativeTabContentPadding,
} from "@/components/navigation/native-tab-screen";
import { ProfileHeader } from "@/components/profile/ProfileHeader";
import { UnreadDot } from "@/components/release-notes/UnreadDot";
import { ProfileWatchingActivity } from "@/components/social/WatchingActivity";
import {
	PosterRowSkeleton,
	ProfileHeaderSkeleton,
} from "@/components/ui/skeletons";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/lib/auth-context";
import { useProfileShelf, usePublicProfile } from "@/lib/use-public-profile";
import { useRefreshActiveQueries } from "@/lib/use-refresh";
import { useReleaseNotes } from "@/lib/use-release-notes";
import { useWideLayout } from "@/lib/use-wide-layout";
import { useThemeColors } from "@/theme/colors";

const POSTER_W = 110;

/** Personal hub; public profiles keep their separate browsing layout. */
export default function ProfileTab() {
	const themeColors = useThemeColors();
	const insets = useSafeAreaInsets();
	const paddingBottom = useNativeTabContentPadding();
	const { user, isAuthenticated } = useAuth();
	const { unread } = useReleaseNotes({ enabled: Boolean(user) });
	const handle = user?.handle ?? "";
	const { data: profile, isPending, refetch } = usePublicProfile(handle);
	const userDid = profile?.did ?? "";
	const shelf = useProfileShelf(userDid, { pageSize: 10 });
	const { refreshing, onRefresh } = useRefreshActiveQueries();
	const shelfHref = `/profile/${handle}/shelf` as Href;
	const publicHref = `/profile/${handle}` as Href;
	const shelfItems = shelf.data?.items ?? [];
	const reviewYear = defaultReviewYear();

	return (
		<NativeTabScreen>
			<ScrollView
				showsVerticalScrollIndicator={false}
				contentContainerStyle={{ paddingTop: insets.top, paddingBottom }}
				refreshControl={
					<RefreshControl
						refreshing={refreshing}
						onRefresh={onRefresh}
						tintColor={themeColors.accent}
						colors={[themeColors.accent]}
					/>
				}
			>
				<View className="flex-row items-center justify-between px-4 pt-3 pb-3">
					<Text className="text-display-2 text-foreground">Your profile</Text>
					<View className="flex-row items-center gap-1">
						<Link href="/whats-new" asChild>
							<Pressable
								accessibilityRole="link"
								accessibilityLabel={
									unread ? "What’s new, unread release notes" : "What’s new"
								}
								className="size-11 items-center justify-center"
							>
								<Megaphone color={themeColors.mutedForeground} size={22} />
								{unread && (
									<View className="absolute top-1 right-1">
										<UnreadDot />
									</View>
								)}
							</Pressable>
						</Link>
						<Link href="/settings" asChild>
							<Pressable
								accessibilityRole="button"
								accessibilityLabel="Settings"
								className="size-11 items-center justify-center"
							>
								<Settings color={themeColors.mutedForeground} size={22} />
							</Pressable>
						</Link>
					</View>
				</View>
				{isPending ? (
					<>
						<ProfileHeaderSkeleton />
						<View className="gap-6 px-4">
							<View className="h-11 rounded-lg bg-background-subtle" />
							<View className="flex-row flex-wrap gap-3">
								{[0, 1, 2, 3].map((key) => (
									<View
										key={key}
										className="h-24 grow basis-2/5 rounded-xl bg-background-subtle"
									/>
								))}
							</View>
						</View>
					</>
				) : !profile ? (
					<ErrorState
						title="Couldn't load your profile"
						message="Pull down or try again."
						onRetry={() => void refetch()}
					/>
				) : (
					<>
						<ProfileHeader
							profile={profile}
							handle={profile.handle}
							isOwner
							isAuthenticated={isAuthenticated}
							onPressConnections={(tab) =>
								router.push(`/profile/${handle}/connections?tab=${tab}` as Href)
							}
						/>
						<ProfileWatchingActivity did={userDid} />
						<View className="gap-6 px-4">
							<View className="flex-row gap-3">
								<Link href="/edit-profile" asChild>
									<Pressable
										accessibilityRole="button"
										className="min-h-11 flex-1 flex-row items-center justify-center gap-2 rounded-lg border border-border px-2 py-2.5"
									>
										<Pencil color={themeColors.mutedForeground} size={16} />
										<Text className="font-semibold text-foreground text-sm">
											Edit profile
										</Text>
									</Pressable>
								</Link>
								<Link href={publicHref} asChild>
									<Pressable
										accessibilityRole="link"
										className="min-h-11 flex-1 items-center justify-center rounded-lg border border-border px-2 py-2.5"
									>
										<Text className="text-center font-semibold text-foreground text-sm">
											View public profile
										</Text>
									</Pressable>
								</Link>
							</View>

							<View className="flex-row flex-wrap gap-3">
								<Destination
									icon={Film}
									title="Shelf"
									detail="Your Watches"
									href={shelfHref}
								/>
								<Destination
									icon={List}
									title="Lists"
									detail="Your curated picks"
									href={`/profile/${handle}/lists` as Href}
								/>
								<Destination
									icon={Disc}
									title="Library"
									detail="Films you own"
									href={`${publicHref}?tab=library` as Href}
								/>
								<Destination
									icon={Star}
									title="Reviews"
									detail="Your writing"
									href={`/profile/${handle}/reviews` as Href}
								/>
							</View>

							<LinkRow
								icon={Clock}
								title="Up Next"
								detail="Continue your shows"
								href={`/profile/${handle}/up-next` as Href}
							/>

							<LinkRow
								icon={CalendarDays}
								title={`${reviewYear} in Review`}
								detail="Top titles, streaks and the year month by month"
								href={yearInReviewPath(handle, reviewYear) as Href}
							/>

							<View>
								<SectionHeader title="Recently watched" href={shelfHref} />
								{shelf.isPending ? (
									<PosterRowSkeleton />
								) : !shelf.data && shelf.isError ? (
									<ErrorState
										title="Couldn't load your Shelf"
										onRetry={() => void shelf.refetch()}
									/>
								) : shelfItems.length ? (
									<PosterRow
										items={shelfItems.map((item) => ({
											key: item.id,
											card: shelfItemToCardItem(item),
											watchCount: item.watchCount,
										}))}
									/>
								) : (
									<EmptyPreview
										text="Your watching history starts with your first Watch."
										href="/search"
										label="Find something to watch"
									/>
								)}
							</View>

							<AchievementShelf
								handle={profile.handle}
								did={profile.did}
								isOwner
							/>

							<LinkRow
								icon={Users}
								title="Find people"
								detail="Find people to follow in Social"
								href="/social/find"
							/>
						</View>
					</>
				)}
			</ScrollView>
		</NativeTabScreen>
	);
}

function PosterRow({
	items,
}: {
	items: { key: string; card: MediaCardItem; watchCount?: number }[];
}) {
	return (
		<ScrollView horizontal showsHorizontalScrollIndicator={false}>
			<View className="flex-row gap-3">
				{items.map(({ key, card, watchCount }) => (
					<View key={key} style={{ width: POSTER_W }}>
						<MediaCard item={card} watchCount={watchCount} />
					</View>
				))}
			</View>
		</ScrollView>
	);
}

function Destination({
	icon: Icon,
	title,
	detail,
	href,
}: {
	icon: LucideIcon;
	title: string;
	detail: string;
	href: Href;
}) {
	const themeColors = useThemeColors();
	const wide = useWideLayout();
	return (
		<Link href={href} asChild>
			<Pressable
				accessibilityRole="link"
				style={{ width: wide ? "22%" : "46%", flexGrow: 1, minWidth: 0 }}
				className="min-h-16 flex-row items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
			>
				<Icon color={themeColors.accent} size={20} />
				<View className="min-w-0 flex-1">
					<Text className="font-display-semibold text-base text-foreground">
						{title}
					</Text>
					<Text className="mt-1 text-muted-foreground text-xs">{detail}</Text>
				</View>
			</Pressable>
		</Link>
	);
}

function LinkRow({
	icon: Icon,
	title,
	detail,
	href,
}: {
	icon: LucideIcon;
	title: string;
	detail: string;
	href: Href;
}) {
	const themeColors = useThemeColors();
	return (
		<Link href={href} asChild>
			<Pressable
				accessibilityRole="link"
				className="flex-row items-center gap-3 rounded-xl border border-border bg-card p-4"
			>
				<Icon color={themeColors.accent} size={20} />
				<View className="flex-1">
					<Text className="font-semibold text-foreground">{title}</Text>
					<Text className="mt-1 text-muted-foreground text-xs">{detail}</Text>
				</View>
				<ChevronRight color={themeColors.mutedForeground} size={18} />
			</Pressable>
		</Link>
	);
}

function EmptyPreview({
	text,
	href,
	label,
}: {
	text: string;
	href: Href;
	label: string;
}) {
	return (
		<View className="gap-3 rounded-xl border border-border bg-card p-4">
			<Text className="text-muted-foreground text-sm">{text}</Text>
			<Link href={href} asChild>
				<Pressable accessibilityRole="link" className="min-h-11 justify-center">
					<Text className="font-semibold text-accent-text text-sm">
						{label}
					</Text>
				</Pressable>
			</Link>
		</View>
	);
}
