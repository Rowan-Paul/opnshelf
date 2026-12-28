import { Link } from "@tanstack/react-router";
import { ChevronLeft, ImageOff } from "lucide-react";
import type { ReactNode } from "react";
import { backdropSrcSet, posterSrcSet } from "#/lib/tmdb-image";
import {
	PosterProgress,
	type PosterProgressValue,
	progressPercentage,
} from "./PosterProgress";

interface Breadcrumb {
	label: string;
	to: string;
}

interface MediaHeroProps {
	title: string;
	backdropUrl: string;
	posterUrl: string;
	/** When set, the poster becomes a link (e.g. season/episode → its parent). */
	posterLink?: Breadcrumb;
	metaItems?: ReactNode;
	/** A small line above the title, e.g. where a movie sits in its collection. */
	eyebrow?: ReactNode;
	breadcrumbPager?: ReactNode;
	actions?: ReactNode;
	breadcrumbs?: Breadcrumb[];
	progress?: PosterProgressValue;
	progressLabel?: "Show progress" | "Season progress";
	isProgressLoading?: boolean;
	backLabel?: string;
}

export default function MediaHero({
	title,
	backdropUrl,
	posterUrl,
	posterLink,
	metaItems,
	eyebrow,
	breadcrumbPager,
	actions,
	breadcrumbs,
	progress,
	progressLabel = "Show progress",
	isProgressLoading = false,
	backLabel = "Back to Home",
}: MediaHeroProps) {
	const percentage = progress ? progressPercentage(progress) : undefined;
	const showProgressSummary = progress && progress.episodesTotal > 0;
	const progressOverlay = (
		<PosterProgress
			progress={progress}
			label={progressLabel}
			isLoading={isProgressLoading}
		/>
	);

	return (
		<div className="relative z-10 min-h-[50vh] overflow-hidden">
			{/* Backdrop Image */}
			<div className="absolute inset-0 h-[60vh] overflow-hidden">
				{backdropUrl ? (
					<img
						src={backdropUrl}
						srcSet={backdropSrcSet(backdropUrl)}
						// object-cover scales a 16:9 backdrop to fill the 60vh box, so on
						// a portrait screen it is drawn about 107vh wide, not 100vw.
						sizes="(orientation: portrait) 107vh, 100vw"
						alt={title}
						className="h-full w-full object-cover"
						fetchPriority="high"
					/>
				) : (
					<div className="h-full w-full bg-(--background-subtle)" />
				)}
				{/* Gradient Overlays */}
				<div className="absolute inset-0 bg-linear-to-t from-(--background) via-(--background)/60 to-transparent" />
				<div className="absolute inset-0 bg-linear-to-r from-(--background) via-(--background)/40 to-transparent" />
				{/* Top scrim (last, so it wins) keeps the white breadcrumbs readable over bright backdrops */}
				<div className="absolute inset-x-0 top-0 h-44 bg-linear-to-b from-black/70 via-black/40 to-transparent" />
			</div>

			{/* Content */}
			<div className="container-app relative pt-6">
				{/* Breadcrumbs / Back Button. White + text shadow: these sit on the raw
				    backdrop image where the gradient overlays are transparent, so theme
				    text colors vanish. */}
				<div className="mb-4 flex items-center justify-between gap-2">
					{breadcrumbs && breadcrumbs.length > 0 ? (
						<nav
							aria-label="Breadcrumb"
							className="flex min-w-0 items-center gap-2 overflow-x-auto text-sm [scrollbar-width:none] [text-shadow:0_1px_3px_rgb(0_0_0/0.6)] [&::-webkit-scrollbar]:hidden"
						>
							{breadcrumbs.map((crumb, index) => (
								<span
									key={crumb.to}
									// Beside a pager there is no room for the current page on
									// a phone, and the title below already names it.
									className={`min-w-0 shrink-0 items-center gap-2 last:min-w-0 last:shrink ${
										breadcrumbPager && index === breadcrumbs.length - 1
											? "hidden sm:flex"
											: "flex"
									}`}
								>
									{index > 0 && <span className="text-white/60">/</span>}
									{index === breadcrumbs.length - 1 ? (
										<span className="truncate whitespace-nowrap text-white">
											{crumb.label}
										</span>
									) : (
										<Link
											to={crumb.to}
											className="inline-flex min-w-0 items-center gap-1 text-white/80 transition-colors hover:text-white"
										>
											{index === 0 && (
												<ChevronLeft className="size-4 shrink-0 drop-shadow-[0_1px_2px_rgb(0_0_0/0.6)]" />
											)}
											<span
												className={
													index === 0
														? "max-w-[40vw] truncate whitespace-nowrap sm:max-w-xs"
														: "whitespace-nowrap"
												}
											>
												{crumb.label}
											</span>
										</Link>
									)}
								</span>
							))}
						</nav>
					) : (
						<Link to="/" className="btn btn-secondary inline-flex gap-2">
							<ChevronLeft className="size-4" />
							{backLabel}
						</Link>
					)}
					{breadcrumbPager}
				</div>

				{/* Media Info Header */}
				<div className="grid gap-8 lg:grid-cols-[300px_1fr] lg:gap-12">
					{/* Poster */}
					<div className="hidden lg:block">
						<PosterFrame
							link={posterLink}
							className="relative block aspect-2/3 overflow-hidden rounded-xl shadow-2xl"
						>
							{posterUrl ? (
								<img
									src={posterUrl}
									srcSet={posterSrcSet(posterUrl)}
									sizes="300px"
									alt={title}
									className="h-full w-full object-cover"
									// Hidden below lg, where a lazy image is never fetched.
									loading="lazy"
								/>
							) : (
								<div className="flex h-full w-full items-center justify-center bg-(--background-subtle)">
									<ImageOff
										className="size-10 text-(--foreground-muted)"
										aria-label="No poster"
									/>
								</div>
							)}
							{progressOverlay}
						</PosterFrame>
					</div>

					{/* Info */}
					<div className="flex flex-col justify-end pb-6 lg:pb-10">
						{/* Mobile Poster */}
						<div className="mb-4 flex gap-4 lg:hidden">
							<PosterFrame
								link={posterLink}
								className="relative block h-40 w-28 shrink-0 overflow-hidden rounded-lg"
							>
								{posterUrl ? (
									<img
										src={posterUrl}
										srcSet={posterSrcSet(posterUrl)}
										sizes="112px"
										alt={title}
										className="h-full w-full object-cover"
									/>
								) : (
									<div className="flex h-full w-full items-center justify-center bg-(--background-subtle)">
										<ImageOff
											className="size-8 text-(--foreground-muted)"
											aria-label="No poster"
										/>
									</div>
								)}
								{progressOverlay}
							</PosterFrame>
							<div className="flex min-w-0 flex-col items-start justify-center overflow-hidden">
								{eyebrow}
								<h1 className="break-words text-display-2">{title}</h1>
							</div>
						</div>

						{/* Desktop Title */}
						<div className="hidden lg:block">
							{eyebrow}
							<h1 className="break-words text-display-2">{title}</h1>
						</div>

						{/* Meta Info */}
						{metaItems && (
							<div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
								{metaItems}
							</div>
						)}

						{showProgressSummary ? (
							<p className="mt-3 text-(--foreground-muted) text-sm tabular-nums">
								{progress.episodesWatched} of {progress.episodesTotal} episodes
								watched · {percentage}% watched
							</p>
						) : isProgressLoading ? (
							// Holds the summary's line so the page below does not drop
							// when progress arrives.
							<div
								aria-hidden
								className="mt-3 h-5 w-56 animate-pulse rounded bg-(--background-subtle)"
							/>
						) : null}

						{/* Action Buttons */}
						{actions && (
							<div className="mt-5 flex flex-wrap gap-2 lg:gap-3">
								{actions}
							</div>
						)}

						{/* Current Progress */}
					</div>
				</div>
			</div>
		</div>
	);
}

function PosterFrame({
	link,
	className,
	children,
}: {
	link?: Breadcrumb;
	className: string;
	children: ReactNode;
}) {
	if (!link) return <div className={className}>{children}</div>;
	return (
		// Named after where it goes: the image's alt is the current page's title.
		// The focus ring sits inside the poster because the hero clips overflow.
		<Link
			to={link.to}
			aria-label={link.label}
			className={`focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:-outline-offset-2 ${className}`}
		>
			{children}
		</Link>
	);
}

/**
 * Stands in for a signed-in reader's action row while its labels are still
 * unknown: the primary and shelf buttons change wording with progress, and
 * swapping one row for another pushed the page down. Sized like those two
 * labelled buttons and the four icon buttons, so it wraps as the real row
 * does at every width.
 */
export function MediaHeroActionsSkeleton() {
	const pulse = "animate-pulse rounded-lg bg-(--background-subtle)";
	return (
		<>
			<div aria-hidden className={`h-[38px] w-44 ${pulse}`} />
			<div aria-hidden className={`h-[38px] w-48 ${pulse}`} />
			{["a", "b", "c", "d"].map((key) => (
				<div key={key} aria-hidden className={`size-10 ${pulse}`} />
			))}
		</>
	);
}
