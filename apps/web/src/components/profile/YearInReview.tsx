import {
	neighbouringReviewYears,
	type YearInReviewDto,
	type YearInReviewTitleDto,
	yearInReviewCardPath,
	yearInReviewPath,
	yearInReviewStats,
} from "@opnshelf/api";
import { formatInstant } from "@opnshelf/api/time";
import { Link } from "@tanstack/react-router";
import {
	CalendarDays,
	ChevronLeft,
	ChevronRight,
	Download,
	Star,
} from "lucide-react";
import { ShareButton } from "#/components/ShareButton";
import { posthog } from "#/integrations/posthog/provider";

const MONTHS = Array.from({ length: 12 }, (_, month) => {
	const date = `2026-${String(month + 1).padStart(2, "0")}-01`;
	const name = (style: "narrow" | "long") =>
		formatInstant(date, "en-US", { month: style, timeZone: "UTC" });
	return { short: name("narrow"), long: name("long") };
});

/** A User's Year in Review. Mobile renders the same sections in the same order. */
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
		<div className="space-y-8">
			<header className="flex flex-wrap items-center justify-between gap-4">
				<div className="flex items-center gap-2">
					<YearLink handle={handle} year={previous} direction="previous" />
					<h2 className="text-display-2">{review.year} in Review</h2>
					<YearLink handle={handle} year={next} direction="next" />
				</div>
				{!isEmpty &&
					(canShare ? (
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
								url={yearInReviewPath(handle, review.year)}
								surface="year_in_review"
							/>
						</div>
					) : (
						<p className="text-(--foreground-muted) text-sm">
							Your Watches are private, so only you can see this page.
						</p>
					))}
			</header>

			{isEmpty ? (
				<div className="card flex flex-col items-center gap-3 p-8 text-center">
					<CalendarDays
						aria-hidden
						className="size-10 text-(--foreground-muted)"
					/>
					<p className="text-(--foreground-muted)">
						No dated Watches in {review.year}.
					</p>
				</div>
			) : (
				<>
					<dl className="grid grid-cols-2 gap-x-6 gap-y-6 border-(--border) border-y py-6 sm:grid-cols-3 lg:grid-cols-5">
						{yearInReviewStats(review).map(({ label, value }) => (
							<div key={label} className="flex flex-col-reverse justify-end">
								<dt className="mt-1 text-(--foreground-muted) text-sm">
									{label}
								</dt>
								<dd className="font-bold font-display text-4xl tabular-nums">
									{value}
								</dd>
							</div>
						))}
					</dl>

					<MonthlyWatches review={review} />

					<TopTitles title="Most-watched shows" titles={review.topShows} />
					<TopTitles title="Top movies" titles={review.topMovies} />

					<section className="grid gap-6 border-(--border) border-t pt-6 sm:grid-cols-2">
						{(
							[
								["First Watch", review.firstWatch],
								["Last Watch", review.lastWatch],
							] as const
						).map(
							([label, watch]) =>
								watch && (
									<div key={label} className="space-y-1">
										<h3 className="text-(--foreground-muted) text-sm">
											{label}
										</h3>
										<Link
											to={watch.path}
											className="font-bold font-display text-lg underline-offset-4 hover:underline"
										>
											{watch.title}
										</Link>
										<p className="text-(--foreground-muted) text-sm">
											{formatInstant(watch.watchedAt, "en-GB", {
												timeZone: review.timezone,
												day: "numeric",
												month: "long",
											})}
										</p>
									</div>
								),
						)}
					</section>
				</>
			)}
		</div>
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
	const Icon = direction === "previous" ? ChevronLeft : ChevronRight;
	return (
		<Link
			to="/profile/$handle/year/$year"
			params={{ handle, year: String(year) }}
			aria-label={`${year} in Review`}
			title={String(year)}
			className="btn btn-ghost size-9 p-0"
		>
			<Icon className="size-5" />
		</Link>
	);
}

function MonthlyWatches({ review }: { review: YearInReviewDto }) {
	const max = Math.max(1, ...review.monthlyWatches);
	return (
		<section>
			<div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
				<h3 className="text-display-3">Month by month</h3>
				{review.busiestDay && (
					<p className="text-(--foreground-muted) text-sm">
						Busiest day:{" "}
						{formatInstant(review.busiestDay.date, "en-GB", {
							day: "numeric",
							month: "long",
							timeZone: "UTC",
						})}{" "}
						({review.busiestDay.count} watched)
					</p>
				)}
			</div>
			<ol className="flex gap-1.5 sm:gap-3">
				{review.monthlyWatches.map((count, month) => (
					<li
						key={MONTHS[month].long}
						className="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-xs"
					>
						<span className="sr-only">
							{MONTHS[month].long}: {count} watched
						</span>
						<div
							aria-hidden
							className="flex h-32 w-full flex-col items-center justify-end gap-1"
						>
							{count > 0 && (
								<span className="text-(--foreground-muted) tabular-nums">
									{count}
								</span>
							)}
							<span
								className={`w-full rounded-sm ${count > 0 ? "bg-(--accent)" : "bg-(--background-subtle)"}`}
								// 80% leaves room for the number above the tallest bar.
								style={{
									height:
										count > 0 ? `${Math.max(4, (count / max) * 80)}%` : "3px",
								}}
							/>
						</div>
						<span aria-hidden className="text-(--foreground-muted)">
							{MONTHS[month].short}
						</span>
					</li>
				))}
			</ol>
		</section>
	);
}

function TopTitles({
	title,
	titles,
}: {
	title: string;
	titles: YearInReviewTitleDto[];
}) {
	if (titles.length === 0) return null;
	return (
		<section>
			<h3 className="mb-4 text-display-3">{title}</h3>
			<ol className="grid grid-cols-3 gap-3 sm:grid-cols-5 sm:gap-4">
				{titles.map((item) => (
					<li key={item.mediaId} className="min-w-0">
						<Link to={item.path} className="group block">
							{item.posterPath ? (
								<img
									src={`https://image.tmdb.org/t/p/w342${item.posterPath}`}
									alt=""
									loading="lazy"
									className="aspect-[2/3] w-full rounded-lg object-cover"
								/>
							) : (
								<div className="aspect-[2/3] w-full rounded-lg bg-(--background-subtle)" />
							)}
							<p className="mt-2 line-clamp-2 font-medium text-sm group-hover:underline">
								{item.title}
							</p>
						</Link>
						<p className="flex items-center gap-1 text-(--foreground-muted) text-xs">
							{item.mediaType === "show" ? (
								`${item.watchCount} ${item.watchCount === 1 ? "episode" : "episodes"}`
							) : item.rating ? (
								<>
									<Star
										aria-hidden
										className="size-3 fill-(--accent) text-(--accent)"
									/>
									<span className="sr-only">Rated</span>
									{item.rating}/10
								</>
							) : (
								item.watchCount > 1 && `${item.watchCount} Watches`
							)}
						</p>
					</li>
				))}
			</ol>
		</section>
	);
}

export function YearInReviewSkeleton() {
	const pulse = "animate-pulse rounded bg-(--background-subtle)";
	return (
		<div className="space-y-8" aria-busy="true">
			<div className={`h-10 w-64 ${pulse}`} />
			<div className="grid grid-cols-2 gap-6 border-(--border) border-y py-6 sm:grid-cols-3 lg:grid-cols-5">
				{[1, 2, 3, 4, 5].map((i) => (
					<div key={i} className={`h-16 ${pulse}`} />
				))}
			</div>
			<div className={`h-44 ${pulse}`} />
			<div className="grid grid-cols-3 gap-3 sm:grid-cols-5 sm:gap-4">
				{[1, 2, 3, 4, 5].map((i) => (
					<div key={i} className={`aspect-[2/3] ${pulse}`} />
				))}
			</div>
		</div>
	);
}
