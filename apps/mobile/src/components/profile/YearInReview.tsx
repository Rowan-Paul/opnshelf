import {
	ACHIEVEMENT_SHELL,
	neighbouringReviewYears,
	YEAR_IN_REVIEW_CASE_LINE,
	type YearInReviewChart,
	type YearInReviewDto,
	type YearInReviewHighlightDto,
	type YearInReviewHoursDto,
	type YearInReviewLook,
	type YearInReviewMonthDto,
	type YearInReviewTitleDto,
	type YearInReviewTopTitleDto,
	type YearInReviewWho,
	type YearOnOpnshelfDto,
	type YearOnOpnshelfTitleDto,
	yearInReviewCase,
	yearInReviewCaseLines,
	yearInReviewCaseWidth,
	yearInReviewCovers,
	yearInReviewDate,
	yearInReviewDaysBetween,
	yearInReviewFacts,
	yearInReviewHourChart,
	yearInReviewLook,
	yearInReviewMonth,
	yearInReviewMonthChart,
	yearInReviewPath,
	yearInReviewShowMonths,
	yearInReviewSummary,
	yearInReviewTitleDates,
	yearInReviewWeekdayChart,
	yearInReviewWho,
	yearOnOpnshelfShare,
} from "@opnshelf/api";
import { Image } from "expo-image";
import { type Href, Link, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import {
	ArrowLeft,
	ChevronLeft,
	ChevronRight,
	Image as ImageIcon,
	type LucideIcon,
	Share2,
	Star,
} from "lucide-react-native";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";
import {
	Pressable,
	ScrollView,
	StyleSheet,
	useWindowDimensions,
	View,
} from "react-native";
import Animated, {
	Easing,
	useAnimatedStyle,
	useSharedValue,
	withDelay,
	withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Text as SvgText } from "react-native-svg";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/ui/toast";
import { posthog } from "@/lib/posthog";
import {
	openYearInReviewCard,
	shareYearInReviewLink,
} from "@/lib/share-year-in-review";
import { posterUrl } from "@/lib/tmdb";

export type YearInReviewOwner = {
	did: string;
	handle: string;
	displayName?: string | null;
	avatar?: string | null;
};

type Colors = Pick<YearInReviewLook, "wall" | "ink" | "muted" | "plank">;

/** The year's colours replace the theme on this page, in light and dark alike. */
const LookContext = createContext<Colors>(yearInReviewLook(0));

const GUTTER = 16;
const PLANK = 3;
const nameOf = (owner: YearInReviewOwner) => owner.displayName || owner.handle;

/** A User's Year in Review. The Web App renders the same sections in the same order. */
export function YearInReview({
	review,
	owner,
	everyone,
	hours,
	timeFormat,
	isOwner,
	canShare,
}: {
	review: YearInReviewDto;
	owner: YearInReviewOwner;
	/** Only the owner's own page has these; the public one never does. */
	hours?: YearInReviewHoursDto;
	timeFormat?: string;
	/** The page then talks to the reader instead of about them. */
	isOwner: boolean;
	/** The same year over all public Watches; the section waits for it. */
	everyone?: YearOnOpnshelfDto;
	/** False while the owner's Watches are private: a link would open nothing. */
	canShare: boolean;
}) {
	const insets = useSafeAreaInsets();
	const look = yearInReviewLook(review.year);
	const { previous, next } = neighbouringReviewYears(review);
	const isEmpty = review.movieWatches + review.episodeWatches === 0;
	const otherYears = review.years.filter((year) => year !== review.year);
	const { handle } = owner;
	const who = yearInReviewWho(nameOf(owner), isOwner);

	return (
		<Page look={look}>
			<View className="flex-row items-center pr-2 pl-1">
				<BackButton />
				<Link href={`/profile/${encodeURIComponent(handle)}` as Href} asChild>
					<Pressable
						accessibilityRole="link"
						accessibilityLabel={`${nameOf(owner)}'s profile`}
						className="h-11 min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-70"
					>
						{owner.avatar ? (
							<Image source={{ uri: owner.avatar }} style={styles.avatar} />
						) : null}
						<Ink className="min-w-0 shrink font-medium" numberOfLines={1}>
							{nameOf(owner)}
						</Ink>
					</Pressable>
				</Link>
				<YearLink handle={handle} year={previous} direction="previous" />
				<YearLink handle={handle} year={next} direction="next" />
			</View>

			<Opening year={review.year} covers={yearInReviewCovers(review)} />

			<View className="gap-6 px-4 pt-8 pb-16">
				<Ink
					accessibilityRole="header"
					className="font-display-bold text-4xl leading-10"
				>
					{isEmpty
						? `Nothing on the shelf for ${review.year}.`
						: `${who.subject} watched ${yearInReviewSummary(review)} in ${review.year}.`}
				</Ink>
				{isEmpty ? null : canShare ? (
					<ShareActions did={owner.did} handle={handle} year={review.year} />
				) : (
					<Ink muted className="text-lg">
						Your Watches are private, so only you can see this page.
					</Ink>
				)}
			</View>

			{isEmpty ? null : (
				<>
					<Shelf months={review.months} who={who} />
					<Display
						title="Most-watched shows"
						titles={review.topShows}
						year={review.year}
					/>
					<Display
						title="Top movies"
						titles={review.topMovies}
						year={review.year}
					/>
					<View className="gap-12 px-4 pb-20">
						<Heading>{`When ${who.inline} watched`}</Heading>
						<Chart chart={yearInReviewMonthChart(review)} />
						<Chart chart={yearInReviewWeekdayChart(review)} />
						<Chart
							chart={hours && yearInReviewHourChart(hours, timeFormat)}
							isDense
						/>
					</View>
					<View className="gap-8 px-4 pb-20">
						{yearInReviewFacts(review, who).map(({ headline, detail }) => (
							<View key={detail} accessible className="gap-1">
								<Ink className="font-display-bold text-4xl leading-11">
									{headline}
								</Ink>
								<Ink muted className="text-lg">
									{detail}
								</Ink>
							</View>
						))}
					</View>
					<Bookends review={review} />
				</>
			)}

			{everyone && everyone.watchers > 0 ? (
				<Everyone
					everyone={everyone}
					review={review}
					who={who}
					look={look}
					// A private year is not part of the public totals.
					comparable={canShare}
				/>
			) : null}

			<View className="flex-row flex-wrap">
				{otherYears.map((year) => {
					const other = yearInReviewLook(year);
					return (
						<Link
							key={year}
							href={yearInReviewPath(handle, year) as Href}
							replace
							asChild
						>
							<Pressable
								accessibilityRole="link"
								accessibilityLabel={`Open ${year}`}
								className="min-w-[45%] flex-1 items-center py-10 active:opacity-80"
								style={{ backgroundColor: other.wall }}
							>
								<Text
									className="font-display-bold text-5xl leading-14"
									style={{ color: other.ink }}
								>
									{year}
								</Text>
							</Pressable>
						</Link>
					);
				})}
			</View>
			<View style={{ height: insets.bottom }} />
		</Page>
	);
}

/** One wall from edge to edge, behind the status bar too. */
function Page({
	look,
	children,
	isBusy = false,
}: {
	look: YearInReviewLook;
	children: ReactNode;
	isBusy?: boolean;
}) {
	const insets = useSafeAreaInsets();
	const isInkLight = yearInReviewLook(1).ink === look.ink;
	return (
		<LookContext.Provider value={look}>
			<StatusBar style={isInkLight ? "light" : "dark"} />
			<ScrollView
				accessibilityState={{ busy: isBusy }}
				showsVerticalScrollIndicator={false}
				style={{ backgroundColor: look.wall }}
				contentContainerStyle={{ paddingTop: insets.top + 4 }}
			>
				{children}
			</ScrollView>
		</LookContext.Provider>
	);
}

function Ink({
	muted = false,
	style,
	...props
}: React.ComponentProps<typeof Text> & { muted?: boolean }) {
	const look = useContext(LookContext);
	return (
		<Text
			style={[{ color: muted ? look.muted : look.ink }, style]}
			{...props}
		/>
	);
}

function BackButton() {
	const { ink } = useContext(LookContext);
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel="Back"
			onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
			className="size-11 items-center justify-center active:opacity-70"
		>
			<ArrowLeft color={ink} size={22} />
		</Pressable>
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
	const { ink } = useContext(LookContext);
	if (!year) return null;
	return (
		// Replace, so Back leaves the review instead of stepping through years.
		<Link href={yearInReviewPath(handle, year) as Href} replace asChild>
			<Pressable
				accessibilityRole="link"
				accessibilityLabel={`${year} in Review`}
				className="h-11 flex-row items-center gap-0.5 px-2 active:opacity-70"
			>
				{direction === "previous" ? (
					<ChevronLeft color={ink} size={18} />
				) : null}
				<Ink className="font-medium text-sm">{year}</Ink>
				{direction === "next" ? <ChevronRight color={ink} size={18} /> : null}
			</Pressable>
		</Link>
	);
}

/** Advance widths of Timeless Sans Bold's digits and its cap height, in em. */
const DIGIT_EM = [
	0.687, 0.447, 0.588, 0.596, 0.688, 0.607, 0.623, 0.565, 0.626, 0.636,
];
const CAP_EM = 0.72;
/** How far round digits reach past the cap height and the baseline. */
const OVERSHOOT_EM = 0.014;
const TRACKING_EM = -0.05;

/** The year as objects on two planks, each half beside one of its covers. */
function Opening({
	year,
	covers = [],
}: {
	year: number;
	covers?: YearInReviewTitleDto[];
}) {
	const { plank } = useContext(LookContext);
	const { width } = useWindowDimensions();
	const digits = String(year);
	const [left, right] = covers.filter((cover) => cover.posterPath);
	// Two digits, a cover and the gap are 1.9em at their widest.
	const size = Math.min((width - GUTTER * 2) / 1.9, 260);
	const gap = size * 0.06;
	const row = {
		height: size * 0.82,
		gap,
		borderBottomWidth: PLANK,
		borderColor: plank,
	};
	return (
		<View
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
			className="overflow-hidden"
		>
			<View className="flex-row items-end justify-center" style={row}>
				<Digits value={digits.slice(0, 2)} size={size} from={left ? 1 : 0} />
				{left ? <FallingCover title={left} size={size} delay={350} /> : null}
			</View>
			<View className="flex-row items-end justify-center" style={row}>
				{right ? <FallingCover title={right} size={size} delay={470} /> : null}
				<Digits value={digits.slice(2)} size={size} from={right ? -1 : 0} />
			</View>
		</View>
	);
}

/** Drawn as SVG: its baseline sits on the plank whatever the platform's line box. */
function Digits({
	value,
	size,
	from,
}: {
	value: string;
	size: number;
	/** The side the digits start from, in halves of a cover's width. */
	from: -1 | 0 | 1;
}) {
	const { ink } = useContext(LookContext);
	const progress = useSharedValue(0);
	useEffect(() => {
		progress.value = withTiming(1, {
			duration: 600,
			easing: Easing.bezier(0.77, 0, 0.18, 1),
		});
	}, [progress]);
	const distance = from * size * 0.27;
	const style = useAnimatedStyle(() => ({
		transform: [{ translateX: (1 - progress.value) * distance }],
	}));
	let x = 0;
	const glyphs = [...value].map((digit, index) => {
		const at = x;
		x += (DIGIT_EM[Number(digit)] + (index ? 0 : TRACKING_EM)) * size;
		return { digit, at, key: `${index}-${digit}` };
	});
	return (
		<Animated.View style={style}>
			<Svg width={x} height={size * (CAP_EM + OVERSHOOT_EM * 2)}>
				{glyphs.map(({ digit, at, key }) => (
					<SvgText
						key={key}
						x={at}
						y={size * (CAP_EM + OVERSHOOT_EM)}
						fill={ink}
						fontFamily="TimelessSans-Bold"
						fontSize={size}
					>
						{digit}
					</SvgText>
				))}
			</Svg>
		</Animated.View>
	);
}

function FallingCover({
	title,
	size,
	delay,
}: {
	title: YearInReviewTitleDto;
	size: number;
	delay: number;
}) {
	const height = size * CAP_EM;
	const progress = useSharedValue(0);
	useEffect(() => {
		progress.value = withDelay(
			delay,
			withTiming(1, { duration: 450, easing: Easing.bezier(0.3, 0, 0.3, 1) }),
		);
	}, [progress, delay]);
	const style = useAnimatedStyle(() => ({
		transform: [
			{ translateY: (progress.value - 1) * height * 1.3 },
			{ rotate: `${(progress.value - 1) * 8}deg` },
		],
	}));
	return (
		<Animated.View style={style}>
			<Image
				source={{ uri: posterUrl(title.posterPath, "w500") }}
				style={{ height, width: (height * 2) / 3, borderRadius: 3 }}
			/>
		</Animated.View>
	);
}

function ShareActions({
	did,
	handle,
	year,
}: {
	did: string;
	handle: string;
	year: number;
}) {
	const toast = useToast();
	const [isOpeningCard, setIsOpeningCard] = useState(false);

	const shareLink = async () => {
		try {
			if (await shareYearInReviewLink(did, year))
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
			<Action icon={Share2} label="Share link" onPress={shareLink} filled />
			<Action
				icon={ImageIcon}
				label="Image card"
				onPress={openCard}
				busy={isOpeningCard}
			/>
		</View>
	);
}

/** The app's small button in the year's colours, which no variant can know. */
function Action({
	icon: Icon,
	label,
	onPress,
	filled = false,
	busy = false,
}: {
	icon: LucideIcon;
	label: string;
	onPress: () => Promise<void>;
	filled?: boolean;
	busy?: boolean;
}) {
	const { ink, wall } = useContext(LookContext);
	const color = filled ? wall : ink;
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={label}
			accessibilityState={{ busy, disabled: busy }}
			disabled={busy}
			onPress={() => void onPress()}
			className="h-11 flex-1 flex-row items-center justify-center gap-2 rounded-md border active:opacity-80"
			style={{
				borderColor: ink,
				backgroundColor: filled ? ink : wall,
				opacity: busy ? 0.6 : 1,
			}}
		>
			<Icon color={color} size={16} />
			<Text className="font-semibold text-sm" style={{ color }}>
				{label}
			</Text>
		</Pressable>
	);
}

function Heading({ children }: { children: string }) {
	return (
		<Ink
			accessibilityRole="header"
			className="font-display-bold text-3xl leading-9"
		>
			{children}
		</Ink>
	);
}

/** An Achievement's disc case, taller and as thick as its Watches. */
const CASE_HEIGHT = 200;
/** Room for the title between the band and the number, before it is rotated. */
const TITLE_LENGTH = 144;
const ROW = 256;
const PLANK_TOP = 224;

/** Every title of the year as a case, filed by month; planks repeat per row. */
function Shelf({
	months,
	who,
}: {
	months: YearInReviewMonthDto[];
	who: YearInReviewWho;
}) {
	const { plank } = useContext(LookContext);
	const [height, setHeight] = useState(ROW);
	const rows = Array.from({ length: Math.round(height / ROW) }, (_, i) => i);
	return (
		<View className="pb-20">
			<View className="mb-4 gap-2 px-4">
				<Heading>The whole shelf</Heading>
				<Ink muted className="text-lg">
					Everything {who.inline} watched, month by month. The thick ones are
					the binges.
				</Ink>
			</View>
			<View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
				{rows.map((row) => (
					<View
						key={row}
						className="absolute inset-x-0"
						style={{
							top: row * ROW + PLANK_TOP,
							height: PLANK,
							backgroundColor: plank,
						}}
					/>
				))}
				<View className="flex-row flex-wrap px-4">
					{months.map(({ month, watches, titleCount, titles }, position) =>
						titles.map((title, index) => (
							<View
								key={`${month}-${title.mediaType}-${title.mediaId}`}
								className="flex-row items-end pr-[3px]"
								style={{ height: ROW, paddingBottom: ROW - PLANK_TOP }}
							>
								{index === 0 ? (
									<View
										accessible
										accessibilityRole="header"
										className={`pr-3 pb-1 ${position > 0 ? "pl-5" : ""}`}
									>
										<Ink className="font-display-bold text-3xl leading-9">
											{yearInReviewMonth(month).slice(0, 3)}
										</Ink>
										<Ink muted className="text-sm">
											{watches} {watches === 1 ? "Watch" : "Watches"}
										</Ink>
									</View>
								) : null}
								<Spine title={title} month={month} />
								{index === titles.length - 1 && titleCount > titles.length ? (
									<Ink className="w-20 pb-1 pl-2 text-sm">
										and {titleCount - titles.length} more
									</Ink>
								) : null}
							</View>
						)),
					)}
				</View>
			</View>
		</View>
	);
}

function Spine({
	title,
	month,
}: {
	title: YearInReviewTitleDto;
	month: number;
}) {
	const { cover, ink } = yearInReviewCase(title);
	const width = yearInReviewCaseWidth(title.watchCount);
	return (
		<Link href={title.path as Href} asChild>
			<Pressable
				accessibilityRole="link"
				accessibilityLabel={`${title.title}: ${watchCountLabel(title)} in ${yearInReviewMonth(month)}`}
				className="active:-translate-y-2"
				style={{
					width,
					height: CASE_HEIGHT,
					padding: 3,
					borderRadius: 5,
					backgroundColor: ACHIEVEMENT_SHELL,
				}}
			>
				<View
					className="flex-1 items-center overflow-hidden rounded-[2px] pb-1.5"
					style={{ backgroundColor: cover }}
				>
					<View className="h-[13px] w-full bg-white/30" />
					{/* Laid out flat around its own centre, then turned onto its side. */}
					<View className="flex-1 items-center justify-center">
						<View
							className="absolute"
							style={{
								width: TITLE_LENGTH,
								transform: [{ rotate: "90deg" }],
							}}
						>
							<Text
								className="text-center font-semibold"
								allowFontScaling={false}
								numberOfLines={yearInReviewCaseLines(width)}
								style={{
									color: ink,
									fontSize: 12,
									lineHeight: YEAR_IN_REVIEW_CASE_LINE,
								}}
							>
								{title.title}
							</Text>
						</View>
					</View>
					<View
						className="h-[17px] min-w-[17px] items-center justify-center rounded-full border px-[3px]"
						style={{ borderColor: ink }}
					>
						<Text
							className="font-semibold"
							allowFontScaling={false}
							style={{ color: ink, fontSize: 10, lineHeight: 13 }}
						>
							{title.watchCount}
						</Text>
					</View>
				</View>
			</Pressable>
		</Link>
	);
}

const watchCountLabel = (
	title: Pick<YearInReviewTitleDto, "mediaType" | "watchCount">,
) =>
	title.mediaType === "show"
		? `${title.watchCount} ${title.watchCount === 1 ? "episode" : "episodes"}`
		: `${title.watchCount} ${title.watchCount === 1 ? "Watch" : "Watches"}`;

function Cover({
	title,
	size = "w342",
}: {
	title: Pick<YearInReviewTitleDto, "title" | "posterPath">;
	size?: "w342" | "w500";
}) {
	const { ink, wall } = useContext(LookContext);
	const url = posterUrl(title.posterPath, size);
	return url ? (
		<Image source={{ uri: url }} style={styles.cover} transition={200} />
	) : (
		<View
			className="items-center justify-center p-2"
			style={[styles.cover, { backgroundColor: ink }]}
		>
			<Text className="text-center font-bold text-xs" style={{ color: wall }}>
				{title.title}
			</Text>
		</View>
	);
}

/** Covers facing out, the first one largest: size carries the rank. */
function Display({
	title,
	titles,
	year,
}: {
	title: string;
	titles: YearInReviewTopTitleDto[];
	year: number;
}) {
	const { ink, muted, plank } = useContext(LookContext);
	if (titles.length === 0) return null;
	return (
		<View className="gap-6 px-4 pb-20">
			<Heading>{title}</Heading>
			<View className="flex-row flex-wrap gap-y-8">
				{titles.map((item, index) => {
					const isFirst = index === 0;
					return (
						<Link key={item.mediaId} href={item.path as Href} asChild>
							<Pressable
								accessibilityRole="link"
								className={`active:opacity-80 ${isFirst ? "w-full" : "w-1/4"}`}
							>
								<View
									className={isFirst ? "pr-[35%]" : "px-1"}
									style={{ borderBottomWidth: PLANK, borderColor: plank }}
								>
									<Cover title={item} size={isFirst ? "w500" : "w342"} />
								</View>
								<View className={isFirst ? "gap-1 pt-3" : "gap-0.5 px-1 pt-2"}>
									{item.mediaType === "show" ? (
										<MonthBars show={item} isLarge={isFirst} />
									) : null}
									<Ink
										numberOfLines={2}
										className={
											isFirst
												? "font-display-bold text-3xl leading-9"
												: "font-bold text-xs"
										}
									>
										{item.title}
									</Ink>
									{item.mediaType === "movie" && item.rating ? (
										<View
											accessible
											accessibilityLabel={`Rated ${item.rating} out of 10`}
											className="flex-row items-center gap-1"
										>
											<Star color={ink} fill={ink} size={isFirst ? 16 : 11} />
											<Ink muted className={isFirst ? "text-lg" : "text-xs"}>
												{item.rating}/10
											</Ink>
										</View>
									) : item.mediaType === "show" || item.watchCount > 1 ? (
										<Text
											className={isFirst ? "text-lg" : "text-xs"}
											style={{ color: muted }}
										>
											{watchCountLabel(item)}
										</Text>
									) : null}
									<Ink muted className={isFirst ? "text-lg" : "text-xs"}>
										{yearInReviewTitleDates(item, year)}
									</Ink>
								</View>
							</Pressable>
						</Link>
					);
				})}
			</View>
		</View>
	);
}

/** A bar per month a show was watched in. */
function MonthBars({
	show,
	isLarge,
}: {
	show: YearInReviewTopTitleDto;
	isLarge: boolean;
}) {
	const { ink, plank } = useContext(LookContext);
	const months = yearInReviewShowMonths(show);
	const height = isLarge ? 40 : 24;
	return (
		<View
			accessible
			accessibilityLabel={months
				.filter(({ watches }) => watches)
				.map(({ month, watches }) => `${watches} in ${month}`)
				.join(", ")}
			className={`flex-row items-end pb-2 ${isLarge ? "gap-1" : "gap-px"}`}
		>
			{months.map(({ month, share }) => (
				<View key={month} className="flex-1">
					<View
						style={{
							height: share ? height * (0.2 + share * 0.8) : 3,
							backgroundColor: share ? ink : plank,
						}}
					/>
					{isLarge ? (
						<Ink className="text-center text-xs">{month[0]}</Ink>
					) : null}
				</View>
			))}
		</View>
	);
}

const CHART_HEIGHT = 144;

/** Bars on a plank under what they add up to; the highest one stands out. */
function Chart({
	chart,
	isDense = false,
}: {
	chart: YearInReviewChart | undefined;
	/** Many narrow bars: there is no room for their numbers. */
	isDense?: boolean;
}) {
	const { ink, plank } = useContext(LookContext);
	if (!chart) return null;
	const { headline, detail, summary, bars } = chart;
	return (
		<View
			accessible
			accessibilityLabel={`${headline}. ${detail} ${summary}`}
			className="gap-1"
		>
			<Ink className="font-display-bold text-4xl leading-11">{headline}</Ink>
			<Ink muted className="text-lg">
				{detail}
			</Ink>
			<View
				className="mt-5 flex-row items-end"
				style={{ borderBottomWidth: PLANK, borderColor: plank }}
			>
				{bars.map(({ label, watches, share }) => (
					<View
						key={label}
						className={`flex-1 ${isDense ? "px-px" : "px-0.5"}`}
					>
						{watches > 0 && !isDense ? (
							<Ink className="text-center text-xs" allowFontScaling={false}>
								{watches}
							</Ink>
						) : null}
						<View
							className="rounded-t-[2px]"
							style={{
								height: watches ? Math.max(2, share * CHART_HEIGHT) : 0,
								backgroundColor: ink,
								opacity: share === 1 ? 1 : 0.5,
							}}
						/>
					</View>
				))}
			</View>
			{/* An hour's label is wider than its bar, so it spans the six up to the next. */}
			<View className="flex-row">
				{bars
					.filter(({ tick }) => tick)
					.map(({ label, tick }) => (
						<Ink
							key={label}
							muted
							allowFontScaling={false}
							className={`flex-1 text-xs ${isDense ? "" : "text-center"}`}
						>
							{tick}
						</Ink>
					))}
			</View>
		</View>
	);
}

/** The first and last Watch hold up the days between them. */
function Bookends({ review }: { review: YearInReviewDto }) {
	const { plank } = useContext(LookContext);
	const { width } = useWindowDimensions();
	const { firstWatch: first, lastWatch: last } = review;
	if (!first || !last) return null;
	const days = yearInReviewDaysBetween(review);
	const caption = (
		label: string,
		watch: YearInReviewHighlightDto,
		align = "",
	) => (
		<Link href={watch.path as Href} asChild>
			<Pressable
				accessibilityRole="link"
				className="w-[31%] gap-1 active:opacity-80"
			>
				<Ink muted className={`text-sm ${align}`}>
					{label},{"\n"}
					{yearInReviewDate(watch.date)}
				</Ink>
				<Ink className={`font-display-bold leading-5 ${align}`}>
					{watch.title}
				</Ink>
			</Pressable>
		</Link>
	);
	return (
		<View className="gap-6 pb-20">
			<View className="px-4">
				<Heading>Bookends</Heading>
			</View>
			<View>
				<View
					accessibilityElementsHidden
					importantForAccessibility="no-hide-descendants"
					className="flex-row items-end justify-between px-4"
					style={{ borderBottomWidth: PLANK, borderColor: plank }}
				>
					<View className="w-[31%]">
						<Cover title={first} size="w500" />
					</View>
					{days > 0 ? (
						// A digit is 0.65em at its widest, and stays below the covers.
						<Digits
							value={String(days)}
							size={
								(width - GUTTER * 2) *
								Math.min(0.33 / (0.65 * String(days).length), 0.5)
							}
							from={0}
						/>
					) : null}
					<View className="w-[31%]">
						<Cover title={last} size="w500" />
					</View>
				</View>
				<View className="flex-row justify-between px-4 pt-3">
					{caption("First Watch", first)}
					{days > 0 ? (
						<Ink
							muted
							className="w-[31%] text-center text-sm"
							accessibilityLabel={`${days} ${days === 1 ? "day" : "days"} from first to last`}
						>
							{days === 1 ? "day" : "days"} from{"\n"}first to last
						</Ink>
					) : null}
					{caption("Last Watch", last, "text-right")}
				</View>
			</View>
		</View>
	);
}

/** The same year for all of Opnshelf, in the owner's colours turned inside out. */
function Everyone({
	everyone,
	review,
	who,
	look,
	comparable,
}: {
	everyone: YearOnOpnshelfDto;
	review: YearInReviewDto;
	who: YearInReviewWho;
	look: YearInReviewLook;
	comparable: boolean;
}) {
	const share = comparable ? yearOnOpnshelfShare(review, everyone) : undefined;
	const own = new Set(
		(comparable
			? [
					...review.months.flatMap((month) => month.titles),
					...review.topShows,
					...review.topMovies,
				]
			: []
		).map((title) => `${title.mediaType}:${title.mediaId}`),
	);
	const people = (count: number) =>
		`${count.toLocaleString("en-US")} ${count === 1 ? "person" : "people"}`;
	const caption = (title: YearOnOpnshelfTitleDto) =>
		own.has(`${title.mediaType}:${title.mediaId}`)
			? `${people(title.watchers)}, ${who.inline} too`
			: people(title.watchers);
	const lists = [
		{ label: "Most popular shows", titles: everyone.topShows },
		{ label: "Most popular movies", titles: everyone.topMovies },
	].filter(({ titles }) => titles.length > 0);
	return (
		<LookContext.Provider
			value={{
				wall: look.ink,
				ink: look.wall,
				muted: look.wall,
				plank: look.wall,
			}}
		>
			<View className="gap-6 px-4 py-16" style={{ backgroundColor: look.ink }}>
				<Heading>Meanwhile on Opnshelf</Heading>
				<Ink className="font-display-bold text-4xl leading-11">
					{people(everyone.watchers)} watched {yearInReviewSummary(everyone)}.
				</Ink>
				{share ? (
					<Ink className="text-xl">
						1 in every {share.toLocaleString("en-US")} of those was {who.owned}.
					</Ink>
				) : null}
				{lists.map(({ label, titles }) => (
					<View key={label} className="gap-4 pt-4">
						<Ink accessibilityRole="header" className="font-bold text-xl">
							{label}
						</Ink>
						<View className="flex-row">
							{titles.map((title) => (
								<Link key={title.mediaId} href={title.path as Href} asChild>
									<Pressable
										accessibilityRole="link"
										className="w-1/3 active:opacity-80"
									>
										<View
											className="px-1.5"
											style={{
												borderBottomWidth: PLANK,
												borderColor: look.wall,
											}}
										>
											<Cover title={title} />
										</View>
										<View className="gap-1 px-1.5 pt-3">
											<Ink className="font-bold text-sm" numberOfLines={2}>
												{title.title}
											</Ink>
											<Ink className="text-xs">{caption(title)}</Ink>
										</View>
									</Pressable>
								</Link>
							))}
						</View>
					</View>
				))}
				<Ink>Private Watches aren't counted.</Ink>
			</View>
		</LookContext.Provider>
	);
}

export function YearInReviewSkeleton({ year }: { year: number }) {
	const look = yearInReviewLook(Number.isNaN(year) ? 0 : year);
	return (
		<Page look={look} isBusy>
			<View className="h-11 px-1">
				<BackButton />
			</View>
			<Opening year={year} />
			<View className="gap-4 px-4 pt-8 opacity-60">
				{(["w-full", "w-4/5", "w-2/5"] as const).map((width) => (
					<View
						key={width}
						className={`h-9 rounded ${width}`}
						style={{ backgroundColor: look.plank }}
					/>
				))}
			</View>
		</Page>
	);
}

const styles = StyleSheet.create({
	avatar: { width: 32, height: 32, borderRadius: 16 },
	cover: {
		width: "100%",
		aspectRatio: 2 / 3,
		borderTopLeftRadius: 4,
		borderTopRightRadius: 4,
	},
});
