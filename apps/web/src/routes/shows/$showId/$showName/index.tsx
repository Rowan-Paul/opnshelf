import {
	getHttpStatus,
	showsControllerGetShowDetailsOptions,
} from "@opnshelf/api";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { Play, Star } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { NotFoundComponent } from "#/components/ErrorBoundary";
import { GenreLinks } from "#/components/GenreLinks";
import { env } from "#/env";
import { posthog } from "#/integrations/posthog/provider";
import { useAuth } from "#/lib/auth-context";
import { publicMediaPageHeaders } from "#/lib/cache-control";
import { formatDate } from "#/lib/date-utils";
import {
	useShowDetails,
	useShowProgress,
	useShowRecommendations,
	useShowWatchProviders,
	useUserUpNext,
	useWatchActions,
} from "#/lib/hooks";
import { useMediaRating } from "#/lib/hooks/useRatings";
import {
	buildShowPageMeta,
	getOpenGraphMetaDescriptors,
} from "#/lib/media-meta";
import { buildShowUrl, slugifyName } from "#/lib/url-utils";
import CommunityReviews from "../../../../components/CommunityReviews";
import { CreditsSummary } from "../../../../components/CreditsSections";
import DetailsCard from "../../../../components/DetailsCard";
import ErrorState from "../../../../components/ErrorState";
import { FriendWatchers } from "../../../../components/FriendWatchers";
import MediaActionsBar from "../../../../components/MediaActionsBar";
import MediaHero, {
	MediaHeroActionsSkeleton,
} from "../../../../components/MediaHero";
import { ProgressShelfButton } from "../../../../components/ProgressShelfButton";
import { ReviewDialog } from "../../../../components/ReviewDialog";
import SimilarMediaGrid from "../../../../components/SimilarMediaGrid";
import SeasonRow from "../../../../components/shows/SeasonRow";
import { DetailPageSkeleton } from "../../../../components/skeletons";
import WatchProviders from "../../../../components/WatchProviders";
export const Route = createFileRoute("/shows/$showId/$showName/")({
	loader: ({ context, params }) => {
		return context.queryClient
			.ensureQueryData(
				showsControllerGetShowDetailsOptions({
					path: { showId: params.showId },
				}),
			)
			.catch((error: unknown) => {
				if (getHttpStatus(error) === 404) {
					throw notFound({
						routeId: "/shows/$showId/$showName/",
						data: /^[1-9][0-9]{0,9}$/.test(params.showId)
							? params.showId
							: undefined,
					});
				}
				throw error;
			});
	},
	headers: ({ loaderData }) => publicMediaPageHeaders(Boolean(loaderData)),
	head: ({ loaderData, match }) => {
		const meta = buildShowPageMeta(loaderData);
		const pageUrl = env.VITE_SITE_URL
			? `${env.VITE_SITE_URL}${match.pathname}`
			: undefined;

		return {
			meta: [
				{ title: meta.title },
				{
					name: "description",
					content: meta.description,
				},
				...getOpenGraphMetaDescriptors(meta, pageUrl),
			],
		};
	},
	component: ShowDetailPage,
	notFoundComponent: ShowNotFound,
});

function ShowNotFound({ data }: { data?: unknown }) {
	const lastReportedId = useRef<string | undefined>(undefined);

	useEffect(() => {
		if (typeof data !== "string" || lastReportedId.current === data) return;
		lastReportedId.current = data;
		// The numeric public catalogue ID resolves the same page. Its incoming
		// slug is free-form, so never copy it or the browser URL into analytics.
		posthog.capture("show_page_not_found", {
			show_url: `https://opnshelf.xyz${buildShowUrl(data, "")}`,
		});
	}, [data]);

	return <NotFoundComponent />;
}

function ShowDetailPage() {
	const { showId, showName } = Route.useParams();
	const {
		user,
		userSettings,
		isAuthenticated,
		isLoading: authLoading,
	} = useAuth();
	const userDid = user?.did || "";
	const userTimezone = userSettings?.timezone;

	const [processingSeason, setProcessingSeason] = useState<number | null>(null);
	const [reviewDialogOpen, setReviewDialogOpen] = useState(false);
	const [watchProvidersCountry, setWatchProvidersCountry] = useState("US");
	const hasSyncedCountry = useRef(false);
	useEffect(() => {
		if (!hasSyncedCountry.current && userSettings?.watchCountry) {
			hasSyncedCountry.current = true;
			setWatchProvidersCountry(userSettings.watchCountry);
		}
	}, [userSettings]);

	const { data: watchProvidersData } = useShowWatchProviders(
		showId,
		watchProvidersCountry,
	);

	const {
		data: show,
		isLoading: showLoading,
		error: showError,
	} = useShowDetails(showId);

	// The Continue link's destination comes from Up Next, so the actions keep
	// their skeleton until it loads instead of briefly offering episode 1.
	const { data: upNextData, isLoading: isUpNextLoading } = useUserUpNext(
		userDid,
		showId,
	);
	const { data: discoverShowsData } = useShowRecommendations(showId);
	const {
		data: showProgressData,
		isPending: isProgressPending,
		isError: isProgressError,
	} = useShowProgress([showId]);
	const showProgress = showProgressData?.items.find(
		(item) => item.showId === showId,
	);

	const upNextForShow = upNextData?.items?.find(
		(item) => item.showId === showId,
	);
	const nextEpisode = upNextForShow?.nextEpisode;

	// Watch actions
	const {
		markShowWatched,
		unmarkShowWatched,
		markSeasonWatched,
		unmarkSeasonWatched,
		isMarkShowPending,
		isUnmarkShowPending,
	} = useWatchActions({ mediaType: "show", showId });

	const { data: mediaRating } = useMediaRating({
		mediaType: "show",
		mediaId: showId,
	});

	const isTracking = showProgress?.state !== "unwatched";
	const uniqueEpisodesWatched = showProgress?.episodesWatched ?? 0;
	const totalEpisodes = showProgress?.episodesTotal ?? 0;

	const isSeasonFullyWatched = (seasonNum: number) => {
		const progress = showProgress?.seasons.find(
			(season) => season.seasonNumber === seasonNum,
		);
		return progress?.state === "complete";
	};

	const getCurrentEpisodeText = () => {
		if (nextEpisode) {
			return `Continue S${nextEpisode.seasonNumber}E${nextEpisode.episodeNumber}`;
		}
		if (isTracking && uniqueEpisodesWatched > 0) {
			return "Rewatch from start";
		}
		return "Start watching";
	};

	const firstSeasonNumber =
		show?.seasons
			?.filter((s) => s.season_number > 0)
			.sort((a, b) => a.season_number - b.season_number)[0]?.season_number || 1;

	const handleMarkSeasonWatched = (
		seasonNumber: number,
		episodeCount?: number,
	) => {
		if (!isAuthenticated) return;
		setProcessingSeason(seasonNumber);
		markSeasonWatched(seasonNumber, undefined, episodeCount);
		// Reset after a delay since useWatchActions doesn't expose onSettled per-call
		setTimeout(() => setProcessingSeason(null), 2000);
	};

	const handleUnmarkSeasonWatched = (seasonNumber: number) => {
		if (!isAuthenticated) return;
		setProcessingSeason(seasonNumber);
		unmarkSeasonWatched(seasonNumber);
		setTimeout(() => setProcessingSeason(null), 2000);
	};

	const handleMarkShowWatched = () => {
		if (!isAuthenticated) return;
		markShowWatched(undefined, totalEpisodes);
	};

	// null => one undated Watch per aired episode.
	const handleMarkShowWatchedAt = (watchedAt: string | null) => {
		if (!isAuthenticated) return;
		markShowWatched(watchedAt, totalEpisodes);
	};

	const handleUnmarkShowWatched = () => {
		if (!isAuthenticated) return;
		unmarkShowWatched();
	};

	if (showLoading) return <DetailPageSkeleton />;
	if (showError || !show) {
		return (
			<ErrorState
				message="Failed to load show"
				backTo="/"
				backLabel="Back to Home"
			/>
		);
	}

	const backdropUrl = show.backdrop_path
		? `https://image.tmdb.org/t/p/w1280${show.backdrop_path}`
		: show.poster_path
			? `https://image.tmdb.org/t/p/w780${show.poster_path}`
			: "";
	const posterUrl = show.poster_path
		? `https://image.tmdb.org/t/p/w500${show.poster_path}`
		: "";

	const creator =
		show.credits?.crew
			?.filter((person) => person.job === "Creator")
			.map((person) => person.name)
			.join(", ") || "Unknown";

	const similarShows =
		discoverShowsData?.items
			?.filter((s) => s.id !== Number(showId))
			?.slice(0, 6)
			?.map((s) => ({
				id: s.id,
				title: s.name,
				type: "show" as const,
				year: s.first_air_date
					? new Date(s.first_air_date).getFullYear()
					: undefined,
				posterUrl: s.poster_path
					? `https://image.tmdb.org/t/p/w300${s.poster_path}`
					: "",
				tmdbRating: s.vote_average || undefined,
			})) || [];

	return (
		<div className="min-h-screen pb-8">
			<MediaHero
				title={show.name}
				backdropUrl={backdropUrl}
				posterUrl={posterUrl}
				progress={
					isAuthenticated &&
					showProgress &&
					showProgress.state !== "unavailable"
						? showProgress
						: undefined
				}
				progressLabel="Show progress"
				isProgressLoading={
					// Until progress has answered, not only while it is fetching: SSR
					// never starts the request, so "loading" arrived after first paint.
					// A pending session check is probably a signed-in reader too
					// (ADR 0039).
					authLoading ||
					(isAuthenticated &&
						((isProgressPending && !isProgressError) || isUpNextLoading))
				}
				backLabel="Back to Home"
				metaItems={
					<>
						<div className="flex items-center gap-1">
							<Star className="size-4 fill-accent text-accent" />
							<span className="font-semibold">
								{(mediaRating?.averageRating ?? show.vote_average)?.toFixed(
									1,
								) || "N/A"}
							</span>
							<span className="text-(--foreground-muted)">/10</span>
						</div>
						<span className="text-(--border-strong)">•</span>
						<span>
							{show.number_of_seasons || 0} Season
							{show.number_of_seasons !== 1 ? "s" : ""}
						</span>
						<span className="text-(--border-strong)">•</span>
						<span>{show.number_of_episodes || 0} Episodes</span>
						<span className="text-(--border-strong)">•</span>
						<span className="badge badge-accent">
							{
								// @ts-expect-error - status may exist on TMDB result
								show.status || "Unknown"
							}
						</span>
						<span className="text-(--border-strong)">•</span>
						<div className="flex gap-2">
							<GenreLinks genres={show.genres} mediaType="show" />
						</div>
					</>
				}
				actions={
					authLoading ||
					(isAuthenticated &&
						((isProgressPending && !isProgressError) || isUpNextLoading)) ? (
						<MediaHeroActionsSkeleton />
					) : isAuthenticated ? (
						<>
							<Link
								to="/shows/$showId/$showName/seasons/$seasonNumber/episodes/$episodeNumber"
								params={{
									showId,
									showName: slugifyName(show.name),
									seasonNumber: String(
										nextEpisode?.seasonNumber ?? firstSeasonNumber,
									),
									episodeNumber: String(nextEpisode?.episodeNumber ?? 1),
								}}
								className="btn btn-primary gap-2"
							>
								<Play className="size-4" />
								{getCurrentEpisodeText()}
							</Link>
							<ProgressShelfButton
								episodesWatched={uniqueEpisodesWatched}
								episodesTotal={totalEpisodes}
								markLabel={
									uniqueEpisodesWatched > 0
										? "Mark remaining watched"
										: "Add to shelf"
								}
								unmarkLabel="Remove from shelf"
								isMarkPending={isMarkShowPending}
								isUnmarkPending={isUnmarkShowPending}
								onMarkWatched={handleMarkShowWatched}
								onUnmarkWatched={handleUnmarkShowWatched}
								onMarkWatchedAt={handleMarkShowWatchedAt}
							/>
							<MediaActionsBar mediaType="show" mediaId={showId} />
						</>
					) : (
						<Link to="/login" className="btn btn-primary gap-2">
							Sign in to add to shelf
						</Link>
					)
				}
			/>

			{/* Main Content */}
			<div className="container-app relative z-20 mt-6">
				<div className="grid gap-6 lg:grid-cols-[2fr_1fr] lg:gap-12">
					{/* Left Column */}
					<div className="space-y-6">
						{/* Overview */}
						<section>
							<h2 className="mb-3 text-display-3">Overview</h2>
							<p className="text-(--foreground-muted) leading-relaxed">
								{show.overview || "No overview available."}
							</p>
						</section>

						{/* Episodes */}
						{show.seasons && show.seasons.length > 0 && (
							<section>
								<h2 className="mb-3 text-display-3">Seasons</h2>
								<div className="space-y-3">
									{show.seasons
										.filter((season) => season.season_number > 0)
										.map((season) => (
											<SeasonRow
												key={season.id}
												season={season}
												showId={showId}
												showName={slugifyName(show.name)}
												isFullyWatched={isSeasonFullyWatched(
													season.season_number,
												)}
												progress={showProgress?.seasons.find(
													(item) => item.seasonNumber === season.season_number,
												)}
												onMarkSeasonWatched={() =>
													handleMarkSeasonWatched(
														season.season_number,
														season.episode_count || 0,
													)
												}
												onUnmarkSeasonWatched={() =>
													handleUnmarkSeasonWatched(season.season_number)
												}
												isProcessingSeason={
													processingSeason === season.season_number
												}
												isAuthenticated={isAuthenticated}
											/>
										))}
								</div>
							</section>
						)}

						<div className="hidden space-y-6 lg:block">
							<CreditsSummary
								credits={show.credits}
								creditsTo="/shows/$showId/$showName/credits"
								creditsParams={{ showId, showName }}
							/>
							<CommunityReviews
								mediaType="show"
								mediaId={showId}
								onAddReview={() => setReviewDialogOpen(true)}
							/>
							<SimilarMediaGrid items={similarShows} title="Similar Shows" />
						</div>
					</div>

					{/* Right Column - Sidebar */}
					<div className="min-w-0 space-y-6">
						<FriendWatchers mediaType="show" mediaId={showId} />

						<DetailsCard
							items={[
								{ label: "Creator", value: creator },
								{
									label: "Seasons",
									value: show.number_of_seasons || 0,
								},
								{
									label: "Episodes",
									value: show.number_of_episodes || 0,
								},
								{
									label: "Status",
									value:
										// @ts-expect-error - status may exist on TMDB result
										show.status || "Unknown",
								},
								{
									label: "First Aired",
									value: formatDate(show.first_air_date || "", userTimezone),
								},
								{
									label: "Genres",
									value: show.genres?.length ? (
										<GenreLinks genres={show.genres} mediaType="show" compact />
									) : (
										"N/A"
									),
								},
							]}
						/>

						<WatchProviders
							providers={watchProvidersData?.providers}
							availableCountries={watchProvidersData?.availableCountries}
							country={watchProvidersCountry}
							onCountryChange={setWatchProvidersCountry}
						/>
					</div>
				</div>

				<div className="mt-6 space-y-6 lg:hidden">
					<CreditsSummary
						credits={show.credits}
						creditsTo="/shows/$showId/$showName/credits"
						creditsParams={{ showId, showName }}
					/>
					<CommunityReviews
						mediaType="show"
						mediaId={showId}
						onAddReview={() => setReviewDialogOpen(true)}
					/>
					<SimilarMediaGrid items={similarShows} title="Similar Shows" />
				</div>
			</div>

			<ReviewDialog
				open={reviewDialogOpen}
				onOpenChange={setReviewDialogOpen}
				mediaType="show"
				mediaId={showId}
			/>
		</div>
	);
}
