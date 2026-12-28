import {
	ACHIEVEMENT_SHELL,
	neighbouringReviewYears,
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
	yearInReviewCardPath,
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
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Download, Star } from "lucide-react";
import { type CSSProperties, Fragment, type ReactNode } from "react";
import { UserAvatar } from "#/components/following/UserAvatar";
import { ShareButton } from "#/components/ShareButton";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/components/ui/tooltip";
import { posthog } from "#/integrations/posthog/provider";

export type YearInReviewOwner = {
	did: string;
	handle: string;
	displayName?: string | null;
	avatar?: unknown;
};

const nameOf = (owner: YearInReviewOwner) => owner.displayName || owner.handle;

/** Re-points the theme's tokens at one year's colours, focus ring included. */
const paint = (wall: string, ink: string, muted: string, plank: string) =>
	({
		"--background": wall,
		"--background-elevated": wall,
		"--background-subtle": plank,
		"--foreground": ink,
		"--foreground-muted": muted,
		"--border": ink,
		"--border-strong": ink,
		"--ring": ink,
		"--plank": plank,
	}) as CSSProperties;

const lookStyle = ({ wall, ink, muted, plank }: YearInReviewLook) =>
	paint(wall, ink, muted, plank);

const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-(--ring) focus-visible:outline-offset-2";

/** A User's Year in Review. Mobile renders the same sections in the same order. */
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
	const { handle } = owner;
	const who = yearInReviewWho(nameOf(owner), isOwner);
	const { previous, next } = neighbouringReviewYears(review);
	const isEmpty = review.movieWatches + review.episodeWatches === 0;
	const look = yearInReviewLook(review.year);
	const otherYears = review.years.filter((year) => year !== review.year);

	return (
		<article
			style={lookStyle(look)}
			className="overflow-x-clip bg-(--background) text-(--foreground)"
		>
			<div className="container-app flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
				<Link
					to="/profile/$handle"
					params={{ handle }}
					className={`mr-auto flex min-w-0 items-center gap-2.5 rounded-md font-medium hover:underline ${FOCUS}`}
				>
					<UserAvatar src={owner.avatar} alt="" size="sm" />
					<span className="truncate">{nameOf(owner)}</span>
				</Link>
				<div className="flex items-center gap-1">
					<YearLink handle={handle} year={previous} direction="previous" />
					<YearLink handle={handle} year={next} direction="next" />
				</div>
				{!isEmpty && canShare && (
					<div className="flex gap-2">
						<a
							href={yearInReviewCardPath(handle, review.year)}
							download={`opnshelf-${review.year}-in-review.png`}
							onClick={() =>
								posthog.capture("year_in_review_card_opened", {
									year: review.year,
								})
							}
							className="btn btn-secondary btn-sm gap-1.5"
						>
							<Download className="size-3.5" />
							Image card
						</a>
						<ShareButton
							url={yearInReviewPath(owner.did, review.year)}
							surface="year_in_review"
						/>
					</div>
				)}
			</div>

			<h1 className="sr-only">
				{who.title} {review.year} in Review
			</h1>
			<Opening year={review.year} covers={yearInReviewCovers(review)} />

			<div className="wrap-anywhere container-app pt-8 pb-16 sm:pt-12 sm:pb-24">
				<p className="max-w-[22ch] text-balance font-bold font-display text-4xl leading-[1.08] sm:max-w-[26ch] sm:text-6xl">
					{isEmpty
						? `Nothing on the shelf for ${review.year}.`
						: `${who.subject} watched ${yearInReviewSummary(review)} in ${review.year}.`}
				</p>
				{!isEmpty && !canShare && (
					<p className="mt-5 text-(--foreground-muted) text-lg">
						Your Watches are private, so only you can see this page.
					</p>
				)}
			</div>

			{!isEmpty && (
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
					<Habits
						who={who}
						look={look}
						byMonth={yearInReviewMonthChart(review)}
						byWeekday={yearInReviewWeekdayChart(review)}
						byHour={hours && yearInReviewHourChart(hours, timeFormat)}
					/>
					<section className="container-app pb-20 sm:pb-28">
						<h2 className="sr-only">Days</h2>
						<dl className="grid gap-10 md:grid-cols-2">
							{yearInReviewFacts(review, who).map(({ headline, detail }) => (
								<div key={detail}>
									<dt className="text-balance font-bold font-display text-4xl leading-tight lg:text-5xl">
										{headline}
									</dt>
									<dd className="mt-2 max-w-[28ch] text-pretty text-(--foreground-muted) text-lg">
										{detail}
									</dd>
								</div>
							))}
						</dl>
					</section>
					<Bookends review={review} />
				</>
			)}

			{everyone && everyone.watchers > 0 && (
				<Everyone
					everyone={everyone}
					review={review}
					who={who}
					look={look}
					// A private year is not part of the public totals.
					comparable={canShare}
				/>
			)}

			{otherYears.length > 0 && (
				<nav aria-label="Other years" className="flex flex-wrap">
					{otherYears.map((year) => (
						<Link
							key={year}
							to="/profile/$handle/year/$year"
							params={{ handle, year: String(year) }}
							style={lookStyle(yearInReviewLook(year))}
							className={`flex-1 basis-44 bg-(--background) px-6 py-10 text-center font-bold font-display text-(--foreground) text-5xl hover:underline focus-visible:-outline-offset-4 ${FOCUS}`}
						>
							{year}
						</Link>
					))}
				</nav>
			)}
		</article>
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
	if (!year) return null;
	return (
		<Link
			to="/profile/$handle/year/$year"
			params={{ handle, year: String(year) }}
			aria-label={`${year} in Review`}
			className="btn btn-ghost btn-sm gap-1 tabular-nums"
		>
			{direction === "previous" && <ChevronLeft className="size-4" />}
			{year}
			{direction === "next" && <ChevronRight className="size-4" />}
		</Link>
	);
}

/** The year as objects on a plank, with two of its covers between the digits. */
function Opening({
	year,
	covers = [],
}: {
	year: number;
	covers?: YearInReviewTitleDto[];
}) {
	const digits = String(year);
	const [left, right] = covers.filter((cover) => cover.posterPath);
	const cover = (title: YearInReviewTitleDto | undefined) =>
		title && (
			<img
				src={posterSrc(title.posterPath, "w500")}
				alt=""
				className="year-cover-drop aspect-[2/3] h-[0.72em] rounded-[0.015em] object-cover"
			/>
		);
	const row =
		"flex h-[0.8em] items-end justify-center gap-[0.06em] border-(--plank) border-b-[3px] sm:border-b-0";
	return (
		<div
			aria-hidden
			className="flex flex-col overflow-hidden border-(--plank) pt-4 font-bold font-display text-[50vw] leading-none tracking-[-0.06em] [--year-gap:0.3em] sm:flex-row sm:justify-center sm:gap-[0.06em] sm:border-b-[3px] sm:text-[min(26vw,25rem)] sm:[--year-gap:0.52em]"
		>
			<div className={row}>
				<Digits className="year-part-left">{digits.slice(0, 2)}</Digits>
				{cover(left)}
			</div>
			<div className={row}>
				{cover(right)}
				<Digits className="year-part-right">{digits.slice(2)}</Digits>
			</div>
		</div>
	);
}

/** Digits that stand on the plank: the line box ends at their baseline. */
function Digits({
	className = "",
	children,
}: {
	className?: string;
	children: string;
}) {
	return (
		<span className={`block h-[0.72em] leading-[0.72em] ${className}`}>
			{children}
		</span>
	);
}

/** Every title of the year as a case, filed by month; planks repeat per row. */
function Shelf({
	months,
	who,
}: {
	months: YearInReviewMonthDto[];
	who: YearInReviewWho;
}) {
	return (
		<section className="pb-20 sm:pb-28">
			<div className="container-app mb-8">
				<h2 className="font-bold font-display text-3xl sm:text-4xl">
					The whole shelf
				</h2>
				<p className="wrap-anywhere mt-2 max-w-[60ch] text-(--foreground-muted) text-lg">
					Everything {who.inline} watched, month by month. The thick ones are
					the binges.
				</p>
			</div>
			<div className="bg-[repeating-linear-gradient(to_bottom,transparent_0_224px,var(--plank)_224px_227px,transparent_227px_256px)]">
				<ul className="container-app flex flex-wrap gap-x-[3px]">
					{months.map(({ month, watches, titleCount, titles }, position) =>
						titles.map((title, index) => (
							<li
								key={`${month}-${title.mediaType}-${title.mediaId}`}
								className="flex h-64 items-end gap-x-[3px] pb-8"
							>
								{index === 0 && (
									<h3
										className={`mr-3 pb-1 font-bold font-display text-3xl leading-none ${position > 0 ? "ml-6" : ""}`}
									>
										{yearInReviewMonth(month).slice(0, 3)}
										<span className="mt-1.5 block font-normal font-sans text-(--foreground-muted) text-sm tracking-normal">
											{watches} {watches === 1 ? "Watch" : "Watches"}
										</span>
									</h3>
								)}
								<Spine title={title} month={month} />
								{index === titles.length - 1 && titleCount > titles.length && (
									<span className="ml-2 max-w-20 pb-1 text-sm">
										and {titleCount - titles.length} more
									</span>
								)}
							</li>
						)),
					)}
				</ul>
			</div>
		</section>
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
	const label = `${title.title}: ${watchCountLabel(title)} in ${yearInReviewMonth(month)}`;
	return (
		<Link
			to={title.path}
			aria-label={label}
			title={label}
			style={
				{
					width,
					"--shell": ACHIEVEMENT_SHELL,
					"--cover": cover,
					"--ink": ink,
				} as CSSProperties
			}
			className="achievement-case year-case"
		>
			<span className="achievement-insert">
				<b style={{ WebkitLineClamp: yearInReviewCaseLines(width) }}>
					{title.title}
				</b>
				<em>{title.watchCount}</em>
			</span>
		</Link>
	);
}

const watchCountLabel = (
	title: Pick<YearInReviewTitleDto, "mediaType" | "watchCount">,
) =>
	title.mediaType === "show"
		? `${title.watchCount} ${title.watchCount === 1 ? "episode" : "episodes"}`
		: `${title.watchCount} ${title.watchCount === 1 ? "Watch" : "Watches"}`;

const posterSrc = (path: string | null, size: "w342" | "w500") =>
	`https://image.tmdb.org/t/p/${size}${path}`;

function Cover({
	title,
	size = "w342",
}: {
	title: Pick<YearInReviewTitleDto, "title" | "posterPath">;
	size?: "w342" | "w500";
}) {
	return title.posterPath ? (
		<img
			src={posterSrc(title.posterPath, size)}
			alt=""
			loading="lazy"
			className={`aspect-[2/3] w-full rounded-t-[4px] object-cover`}
		/>
	) : (
		<span
			aria-hidden
			className={`flex aspect-[2/3] w-full items-center justify-center rounded-t-[4px] bg-(--foreground) p-2 text-center font-bold text-(--background) text-sm`}
		>
			{title.title}
		</span>
	);
}

/** Covers facing out, the first one largest: size carries the rank. */
const DISPLAY_WIDTHS = [
	"col-span-4 sm:w-[28%]",
	"sm:w-[22%]",
	"sm:w-[18.5%]",
	"sm:w-[16.5%]",
	"sm:w-[15%]",
];

function Display({
	title,
	titles,
	year,
}: {
	title: string;
	titles: YearInReviewTopTitleDto[];
	year: number;
}) {
	if (titles.length === 0) return null;
	return (
		<section
			className={`container-app pb-20 sm:pb-28 ${titles[0]?.mediaType === "show" ? "[--caption:216px]" : "[--caption:168px]"}`}
		>
			<h2 className="mb-8 font-bold font-display text-3xl sm:text-4xl">
				{title}
			</h2>
			<ol
				// The plank runs on past the last cover, above the captions and their 12px margin.
				className="grid grid-cols-4 gap-y-8 sm:flex sm:items-end sm:after:mb-[calc(var(--caption)+12px)] sm:after:h-[3px] sm:after:flex-1 sm:after:bg-(--plank)"
			>
				{titles.map((item, index) => (
					<li
						key={item.mediaId}
						className={`flex flex-col ${DISPLAY_WIDTHS[index]}`}
					>
						<Link
							to={item.path}
							className={`group rounded-[4px] ${FOCUS}`}
							aria-label={item.title}
						>
							<div
								className={`border-(--plank) border-b-[3px] ${index === 0 ? "pr-[35%] sm:pr-8" : "px-1 sm:px-3"}`}
							>
								<div className="origin-bottom transition-transform duration-150 ease-out group-hover:scale-[1.03] motion-reduce:transition-none">
									<Cover title={item} size={index === 0 ? "w500" : "w342"} />
								</div>
							</div>
						</Link>
						<div
							className={`mt-3 sm:h-(--caption) ${index === 0 ? "sm:pr-8" : "px-1 sm:px-3"}`}
						>
							{item.mediaType === "show" && (
								<MonthBars
									show={item}
									look={yearInReviewLook(year)}
									isLarge={index === 0}
								/>
							)}
							<p
								aria-hidden
								className={`wrap-break-word line-clamp-2 font-bold font-display leading-tight ${index === 0 ? "text-3xl sm:text-2xl lg:text-3xl" : "text-sm sm:text-base"}`}
							>
								{item.title}
							</p>
							<p
								className={`mt-1 text-(--foreground-muted) ${index === 0 ? "text-lg" : "text-sm"}`}
							>
								{item.mediaType === "movie" && item.rating ? (
									<span className="inline-flex items-center gap-1">
										<Star aria-hidden className="size-[1em] fill-current" />
										<span className="sr-only">Rated</span>
										{item.rating}/10
									</span>
								) : (
									(item.mediaType === "show" || item.watchCount > 1) &&
									watchCountLabel(item)
								)}
							</p>
							<p
								className={`text-(--foreground-muted) ${index === 0 ? "text-lg" : "text-sm"}`}
							>
								{yearInReviewTitleDates(item, year)}
							</p>
						</div>
					</li>
				))}
			</ol>
		</section>
	);
}

function BarTooltip({
	label,
	look,
	children,
}: {
	label: string;
	look: YearInReviewLook;
	children: ReactNode;
}) {
	return (
		// A label is wider than its bar, so it must not keep the pointer from the next one.
		<Tooltip disableHoverableContent>
			<TooltipTrigger asChild>{children}</TooltipTrigger>
			<TooltipContent
				sideOffset={4}
				className="year-bar-tooltip"
				// Rendered outside the page, so it needs the year's colours again.
				style={
					{
						"--primary": look.ink,
						"--primary-foreground": look.wall,
					} as CSSProperties
				}
			>
				{label}
			</TooltipContent>
		</Tooltip>
	);
}

/** A bar per month. Pointing at one says how much of the show it stands for. */
function MonthBars({
	show,
	look,
	isLarge,
}: {
	show: YearInReviewTopTitleDto;
	look: YearInReviewLook;
	isLarge: boolean;
}) {
	const months = yearInReviewShowMonths(show).map((month) => ({
		...month,
		label: `${month.watches} ${month.watches === 1 ? "episode" : "episodes"} in ${month.month}`,
	}));
	return (
		<div className="relative">
			<p
				// biome-ignore lint/a11y/noNoninteractiveTabindex: Tooltips need a pointer; one stop per show gives the keyboard the same numbers.
				tabIndex={0}
				className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:inset-x-4 focus-visible:bottom-4 focus-visible:z-10 focus-visible:rounded-md focus-visible:bg-(--foreground) focus-visible:px-3 focus-visible:py-1.5 focus-visible:text-(--background) focus-visible:text-xs lg:focus-visible:absolute lg:focus-visible:inset-x-auto lg:focus-visible:bottom-full lg:focus-visible:left-0 lg:focus-visible:mb-1 lg:focus-visible:w-max lg:focus-visible:max-w-full"
			>
				{months
					.filter(({ watches }) => watches)
					.map(({ label }) => label)
					.join(", ")}
			</p>
			<div
				aria-hidden
				// Above the title, so its length never moves the bars off the line they share.
				className="mb-3 flex max-w-72 items-start"
			>
				{months.map(({ month, watches, share, label }) => {
					// The gap is padding, so the pointer never falls between two bars.
					const bar = (
						<span className={`flex-1 ${isLarge ? "px-0.5" : "px-px"}`}>
							<span
								className={`flex items-end ${isLarge ? "h-10" : "h-6 sm:h-10"}`}
							>
								<span
									className={`w-full rounded-t-[1px] ${share ? "bg-(--foreground)" : "bg-(--plank)"}`}
									style={{ height: share ? `${20 + share * 80}%` : 3 }}
								/>
							</span>
						</span>
					);
					if (!watches) return <Fragment key={month}>{bar}</Fragment>;
					return (
						<BarTooltip key={month} label={label} look={look}>
							{bar}
						</BarTooltip>
					);
				})}
			</div>
		</div>
	);
}

/** When the Watches happened. Months and weekdays share one bar width. */
function Habits({
	who,
	look,
	byMonth,
	byWeekday,
	byHour,
}: {
	who: YearInReviewWho;
	look: YearInReviewLook;
	byMonth?: YearInReviewChart;
	byWeekday?: YearInReviewChart;
	byHour?: YearInReviewChart;
}) {
	return (
		<section className="container-app pb-20 sm:pb-28">
			<h2 className="wrap-anywhere mb-8 font-bold font-display text-3xl sm:text-4xl">
				When {who.inline} watched
			</h2>
			<div className="grid gap-x-12 gap-y-14 lg:grid-cols-[12fr_7fr]">
				{byMonth && <Chart chart={byMonth} look={look} />}
				{byWeekday && <Chart chart={byWeekday} look={look} />}
				{byHour && (
					<div className="lg:col-span-2">
						<Chart chart={byHour} look={look} isDense />
					</div>
				)}
			</div>
		</section>
	);
}

/**
 * Bars on a plank under what they add up to; the highest one stands out, until
 * the pointer picks another.
 */
function Chart({
	chart: { headline, detail, summary, bars },
	look,
	isDense = false,
}: {
	chart: YearInReviewChart;
	look: YearInReviewLook;
	/** Many narrow bars: a phone has no room for their numbers. */
	isDense?: boolean;
}) {
	return (
		<div className="flex h-full flex-col">
			<h3 className="font-bold font-display text-4xl leading-tight lg:text-5xl">
				{headline}
			</h3>
			<p className="mt-2 max-w-[60ch] text-pretty text-(--foreground-muted) text-lg">
				{detail}
			</p>
			<p className="sr-only">{summary}</p>
			<div aria-hidden className="mt-auto pt-8">
				<div className="group/bars flex h-44 items-end border-(--plank) border-b-[3px] sm:h-56">
					{bars.map(({ label, watches, share }) => (
						<div
							key={label}
							className={`relative flex h-full min-w-0 flex-1 flex-col justify-end text-center text-sm tabular-nums ${isDense ? "px-px sm:px-0.5" : "px-0.5 sm:px-1"}`}
						>
							{watches > 0 && (
								<BarTooltip
									label={`${label}: ${watches} ${watches === 1 ? "Watch" : "Watches"}`}
									look={look}
								>
									<div
										// The tooltip sits on the bar, but the whole column answers the pointer.
										className="group/bar flex min-h-6.5 flex-col before:absolute before:inset-0"
										// 1.5rem is the number's line above the bar.
										style={{
											height: `calc((100% - 1.5rem) * ${share} + 1.5rem)`,
										}}
									>
										<span className={isDense ? "max-sm:invisible" : ""}>
											{watches}
										</span>
										<span
											className={`mt-1 flex-1 rounded-t-[2px] bg-(--foreground) transition-opacity duration-150 group-hover/bar:opacity-100! ${share === 1 ? "group-has-[[data-slot=tooltip-trigger]:hover]/bars:opacity-50" : "opacity-50"}`}
										/>
									</div>
								</BarTooltip>
							)}
						</div>
					))}
				</div>
				<div className="mt-1.5 flex text-(--foreground-muted) text-xs sm:text-sm">
					{bars.map(({ label, tick }) => (
						<span
							key={label}
							className={`min-w-0 flex-1 whitespace-nowrap ${isDense ? "" : "text-center"}`}
						>
							{tick}
						</span>
					))}
				</div>
			</div>
		</div>
	);
}

/** The first and last Watch hold up the days between them. */
function Bookends({ review }: { review: YearInReviewDto }) {
	const { firstWatch: first, lastWatch: last } = review;
	if (!first || !last) return null;
	const days = yearInReviewDaysBetween(review);
	const caption = (label: string, watch: YearInReviewHighlightDto) => (
		<>
			<h3 className="text-(--foreground-muted) sm:text-lg">
				{label},{" "}
				<span className="whitespace-nowrap">
					{yearInReviewDate(watch.date)}
				</span>
			</h3>
			<Link
				to={watch.path}
				className={`wrap-anywhere mt-1 inline-block text-balance rounded-sm font-bold font-display leading-tight hover:underline sm:text-2xl ${FOCUS}`}
			>
				{watch.title}
			</Link>
		</>
	);
	return (
		<section className="overflow-x-clip pb-20 sm:pb-28">
			<div className="container-app">
				<h2 className="mb-8 font-bold font-display text-3xl sm:text-4xl">
					Bookends
				</h2>
				<div className="grid grid-cols-[31%_1fr_31%] gap-x-3 sm:grid-cols-[13rem_1fr_13rem] sm:gap-x-8">
					<Cover title={first} size="w500" />
					<div aria-hidden className="@container self-end">
						{days > 0 && (
							<div
								className="text-center font-bold font-display tracking-[-0.05em]"
								// Up to three digits fill the width, never above the covers.
								style={{
									fontSize: `min(${150 / String(days).length}cqw, 25rem)`,
								}}
							>
								<Digits>{String(days)}</Digits>
							</div>
						)}
					</div>
					<Cover title={last} size="w500" />
					<div className="relative col-span-3 mb-4 h-[3px]">
						<div className="absolute inset-y-0 -left-[100vw] w-[300vw] bg-(--plank)" />
					</div>
					<div>{caption("First Watch", first)}</div>
					<p className="text-balance text-center text-(--foreground-muted) sm:text-lg">
						{days > 0 && (
							<>
								<span className="sr-only">{days}</span>{" "}
								{days === 1 ? "day" : "days"} from first to last
							</>
						)}
					</p>
					<div className="text-right">{caption("Last Watch", last)}</div>
				</div>
			</div>
		</section>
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
	return (
		<section
			style={paint(look.ink, look.wall, look.wall, look.wall)}
			className="bg-(--background) py-16 text-(--foreground) sm:py-24"
		>
			<div className="container-app">
				<h2 className="font-bold font-display text-3xl sm:text-4xl">
					Meanwhile on Opnshelf
				</h2>
				<p className="mt-6 max-w-[30ch] text-balance font-bold font-display text-4xl leading-[1.1] sm:text-6xl">
					{people(everyone.watchers)} watched {yearInReviewSummary(everyone)}.
				</p>
				{share && (
					<p className="wrap-anywhere mt-5 text-xl sm:text-2xl">
						1 in every {share.toLocaleString("en-US")} of those was {who.owned}.
					</p>
				)}
				<div className="mt-12 grid gap-12 lg:grid-cols-2">
					{(
						[
							["Most popular shows", everyone.topShows],
							["Most popular movies", everyone.topMovies],
						] as const
					).map(
						([label, titles]) =>
							titles.length > 0 && (
								<div key={label}>
									<h3 className="mb-4 font-bold text-xl">{label}</h3>
									<EveryoneTitles
										titles={titles}
										people={people}
										own={own}
										who={who}
									/>
								</div>
							),
					)}
				</div>
				<p className="mt-10">Private Watches aren't counted.</p>
			</div>
		</section>
	);
}

function EveryoneTitles({
	titles,
	people,
	own,
	who,
}: {
	titles: YearOnOpnshelfTitleDto[];
	people: (count: number) => string;
	own: ReadonlySet<string>;
	who: YearInReviewWho;
}): ReactNode {
	return (
		<ol className="grid grid-cols-3">
			{titles.map((title) => (
				<li key={title.mediaId}>
					<Link
						to={title.path}
						className={`group block rounded-[4px] ${FOCUS}`}
					>
						<div className="border-(--plank) border-b-[3px] px-1.5 sm:px-3">
							<Cover title={title} />
						</div>
						<p className="mt-3 line-clamp-2 px-1.5 font-bold font-display leading-tight group-hover:underline sm:px-3">
							{title.title}
						</p>
					</Link>
					<p className="wrap-anywhere mt-1 px-1.5 text-sm sm:px-3">
						{people(title.watchers)}
						{own.has(`${title.mediaType}:${title.mediaId}`) &&
							`, ${who.inline} too`}
					</p>
				</li>
			))}
		</ol>
	);
}

export function YearInReviewSkeleton({ year }: { year: number }) {
	return (
		<div
			aria-busy="true"
			style={lookStyle(yearInReviewLook(year))}
			className="overflow-x-clip bg-(--background) pt-16 text-(--foreground)"
		>
			<Opening year={year} />
			<div className="container-app animate-pulse space-y-4 pt-12 pb-24">
				<div className="h-12 w-4/5 max-w-2xl rounded bg-(--background-subtle)" />
				<div className="h-12 w-3/5 max-w-md rounded bg-(--background-subtle)" />
			</div>
			<div className="h-[512px] bg-[repeating-linear-gradient(to_bottom,transparent_0_224px,var(--plank)_224px_227px,transparent_227px_256px)]" />
		</div>
	);
}
