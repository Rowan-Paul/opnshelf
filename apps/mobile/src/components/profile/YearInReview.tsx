import {
	neighbouringReviewYears,
	type YearInReviewDto,
	type YearInReviewTitleDto,
	yearInReviewPath,
	yearInReviewStats,
} from "@opnshelf/api";
import { formatInstant } from "@opnshelf/api/time";
import { type Href, Link } from "expo-router";
import {
	CalendarDays,
	ChevronLeft,
	ChevronRight,
	Image as ImageIcon,
	Share2,
	Star,
} from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { PosterImage } from "@/components/media/PosterImage";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/ui/toast";
import { posthog } from "@/lib/posthog";
import {
	openYearInReviewCard,
	shareYearInReviewLink,
} from "@/lib/share-year-in-review";
import { posterUrl } from "@/lib/tmdb";
import { useThemeColors } from "@/theme/colors";

const MONTHS = Array.from({ length: 12 }, (_, month) => {
	const date = `2026-${String(month + 1).padStart(2, "0")}-01`;
	const name = (style: "narrow" | "long") =>
		formatInstant(date, "en-US", { month: style, timeZone: "UTC" });
	return { short: name("narrow"), long: name("long") };
});

/** A User's Year in Review. The Web App renders the same sections in the same order. */
export function YearInReview({
	review,
	handle,
	canShare,
}: {
	review: YearInReviewDto;
	handle: string;
	/** False while the owner's Watches are private: a link would open nothing. */
	canShare: boolean;
}) {
	const { previous, next } = neighbouringReviewYears(review);
	const isEmpty = review.movieWatches + review.episodeWatches === 0;
	return (
		<View className="gap-8 px-4 pt-4 pb-12">
			<View className="gap-4">
				<View className="flex-row items-center justify-between">
					<View className="flex-1">
						<Text accessibilityRole="header" className="text-display-2">
							{review.year} in Review
						</Text>
						<Text className="text-muted-foreground text-sm" numberOfLines={1}>
							@{handle}
						</Text>
					</View>
					<View className="flex-row">
						<YearLink handle={handle} year={previous} direction="previous" />
						<YearLink handle={handle} year={next} direction="next" />
					</View>
				</View>
				{isEmpty ? null : canShare ? (
					<ShareActions handle={handle} year={review.year} />
				) : (
					<Text className="text-muted-foreground text-sm">
						Your Watches are private, so only you can see this page.
					</Text>
				)}
			</View>

			{isEmpty ? (
				<EmptyState
					variant="card"
					icon={CalendarDays}
					message={`No dated Watches in ${review.year}.`}
				/>
			) : (
				<>
					<View className="flex-row flex-wrap gap-y-6 border-border border-y py-6">
						{yearInReviewStats(review).map(({ label, value }) => (
							<View key={label} className="w-1/2 gap-1" accessible>
								<Text className="font-display-bold text-4xl">{value}</Text>
								<Text className="text-muted-foreground text-sm">{label}</Text>
							</View>
						))}
					</View>
					<MonthlyWatches review={review} />
					<TopTitles title="Most-watched shows" titles={review.topShows} />
					<TopTitles title="Top movies" titles={review.topMovies} />
					<View className="gap-5 border-border border-t pt-6">
						{(
							[
								["First Watch", review.firstWatch],
								["Last Watch", review.lastWatch],
							] as const
						).map(
							([label, watch]) =>
								watch && (
									<View key={label} className="gap-1">
										<Text className="text-muted-foreground text-sm">
											{label}
										</Text>
										<Link href={watch.path as Href}>
											<Text className="font-display-bold text-lg">
												{watch.title}
											</Text>
										</Link>
										<Text className="text-muted-foreground text-sm">
											{formatInstant(watch.date, "en-GB", {
												timeZone: "UTC",
												day: "numeric",
												month: "long",
											})}
										</Text>
									</View>
								),
						)}
					</View>
				</>
			)}
		</View>
	);
}

function ShareActions({ handle, year }: { handle: string; year: number }) {
	const colors = useThemeColors();
	const toast = useToast();
	const [isOpeningCard, setIsOpeningCard] = useState(false);

	const shareLink = async () => {
		try {
			if (await shareYearInReviewLink(handle, year))
				posthog?.capture("share_completed", { surface: "year_in_review" });
		} catch {
			toast.error("Couldn't open the share sheet");
		}
	};
	const openCard = async () => {
		setIsOpeningCard(true);
		try {
			await openYearInReviewCard(handle, year);
			posthog?.capture("year_in_review_card_opened", { year });
		} catch {
			toast.error("Couldn't load the image card");
		} finally {
			setIsOpeningCard(false);
		}
	};
	return (
		<View className="flex-row gap-3">
			<Button
				label="Share link"
				size="sm"
				className="flex-1"
				leading={<Share2 color={colors.accentForeground} size={16} />}
				onPress={() => void shareLink()}
			/>
			<Button
				label="Image card"
				size="sm"
				variant="secondary"
				className="flex-1"
				loading={isOpeningCard}
				leading={<ImageIcon color={colors.foreground} size={16} />}
				onPress={() => void openCard()}
			/>
		</View>
	);
}

function YearLink({
	handle,
	year,
	direction,
}: {
	handle: string;
	year: number | undefined;
	direction: "previous" | "next";
}) {
	const colors = useThemeColors();
	if (!year) return null;
	const Icon = direction === "previous" ? ChevronLeft : ChevronRight;
	return (
		// Replace, so Back leaves the review instead of stepping through years.
		<Link href={yearInReviewPath(handle, year) as Href} replace asChild>
			<Pressable
				accessibilityRole="link"
				accessibilityLabel={`${year} in Review`}
				className="size-11 items-center justify-center active:opacity-70"
			>
				<Icon color={colors.foreground} size={22} />
			</Pressable>
		</Link>
	);
}

const BAR_HEIGHT = 104;

function MonthlyWatches({ review }: { review: YearInReviewDto }) {
	const max = Math.max(1, ...review.monthlyWatches);
	return (
		<View>
			<Text accessibilityRole="header" className="text-display-3">
				Month by month
			</Text>
			{review.busiestDay ? (
				<Text className="mt-1 text-muted-foreground text-sm">
					Busiest day:{" "}
					{formatInstant(review.busiestDay.date, "en-GB", {
						day: "numeric",
						month: "long",
						timeZone: "UTC",
					})}{" "}
					({review.busiestDay.count} watched)
				</Text>
			) : null}
			<View className="mt-4 flex-row items-end gap-1.5">
				{review.monthlyWatches.map((count, month) => (
					<View
						key={MONTHS[month].long}
						accessible
						accessibilityLabel={`${MONTHS[month].long}: ${count} watched`}
						className="flex-1 items-center gap-1"
					>
						{count > 0 ? (
							<Text
								className="text-muted-foreground text-xs"
								numberOfLines={1}
								adjustsFontSizeToFit
							>
								{count}
							</Text>
						) : null}
						<View
							className={
								count > 0
									? "w-full rounded-sm bg-accent"
									: "w-full rounded-sm bg-background-subtle"
							}
							style={{
								height: count > 0 ? Math.max(4, (count / max) * BAR_HEIGHT) : 3,
							}}
						/>
						<Text className="text-muted-foreground text-xs">
							{MONTHS[month].short}
						</Text>
					</View>
				))}
			</View>
		</View>
	);
}

function TopTitles({
	title,
	titles,
}: {
	title: string;
	titles: YearInReviewTitleDto[];
}) {
	const colors = useThemeColors();
	if (titles.length === 0) return null;
	return (
		<View className="gap-4">
			<Text accessibilityRole="header" className="text-display-3">
				{title}
			</Text>
			<View className="-mx-1.5 flex-row flex-wrap gap-y-4">
				{titles.map((item) => (
					<Link key={item.mediaId} href={item.path as Href} asChild>
						<Pressable className="w-1/3 gap-1 px-1.5 active:opacity-80">
							<View className="overflow-hidden rounded-lg">
								<PosterImage
									url={posterUrl(item.posterPath)}
									className="aspect-2/3 w-full"
								/>
							</View>
							<Text className="mt-1 font-medium text-sm" numberOfLines={2}>
								{item.title}
							</Text>
							{item.mediaType === "show" ? (
								<Text className="text-muted-foreground text-xs">
									{item.watchCount}{" "}
									{item.watchCount === 1 ? "episode" : "episodes"}
								</Text>
							) : item.rating ? (
								<View className="flex-row items-center gap-1">
									<Star color={colors.accent} fill={colors.accent} size={12} />
									<Text
										className="text-muted-foreground text-xs"
										accessibilityLabel={`Rated ${item.rating} out of 10`}
									>
										{item.rating}/10
									</Text>
								</View>
							) : item.watchCount > 1 ? (
								<Text className="text-muted-foreground text-xs">
									{item.watchCount} Watches
								</Text>
							) : null}
						</Pressable>
					</Link>
				))}
			</View>
		</View>
	);
}

export function YearInReviewSkeleton() {
	return (
		<View className="gap-8 px-4 pt-4 pb-12">
			<View className="gap-4">
				<View className="h-10 w-56 rounded bg-background-subtle" />
				<View className="h-10 w-full rounded bg-background-subtle" />
			</View>
			<View className="h-56 w-full rounded bg-background-subtle" />
			<View className="h-40 w-full rounded bg-background-subtle" />
			<View className="flex-row gap-3">
				{[1, 2, 3].map((i) => (
					<View
						key={i}
						className="aspect-2/3 flex-1 rounded-lg bg-background-subtle"
					/>
				))}
			</View>
		</View>
	);
}
