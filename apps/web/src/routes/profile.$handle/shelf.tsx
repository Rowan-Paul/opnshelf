import {
	type EpisodeGrouping,
	episodeGrouping,
	episodeGroupingOptions,
	groupedEpisodeLabel,
	type ShelfEpisode,
	type ShelfResponseDto,
	shelfControllerGetUserShelfOptions,
	shelfDayLabel,
	shelfEpisodeTime,
	shelfEpisodeTitle,
	shelfItemCount,
	shelfItemKey,
	usersControllerGetPublicProfileOptions,
	useShelfEpisodes,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import {
	createFileRoute,
	useNavigate,
	useSearch,
} from "@tanstack/react-router";
import {
	ChevronDown,
	ChevronRight,
	Film,
	Layers,
	Search,
	SlidersHorizontal,
	Tv,
} from "lucide-react";
import { HoverCard } from "radix-ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import ActionableMediaCard from "#/components/ActionableMediaCard";
import { Pagination } from "#/components/Pagination";
import { PrivateNotice } from "#/components/profile/PrivateNotice";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "#/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { useAuth } from "#/lib/auth-context";
import { formatDateTime } from "#/lib/date-utils";
import { useWatchActions } from "#/lib/hooks/useWatchActions";
import { getPageMeta, getSharingImageUrl } from "#/lib/media-meta";
import { groupShelfItemsByDate } from "#/lib/shelf-sections";
import { buildEpisodeUrl } from "#/lib/url-utils";

const searchSchema = z.object({
	page: z._default(z.optional(z.coerce.number().check(z.minimum(1))), 1),
	type: z._default(z.optional(z.enum(["all", "movie", "episode"])), "all"),
	sort: z._default(z.optional(z.enum(["newest", "oldest"])), "newest"),
});

export const Route = createFileRoute("/profile/$handle/shelf")({
	loader: async ({ context, params }) => {
		try {
			const profile = await context.queryClient.ensureQueryData(
				usersControllerGetPublicProfileOptions({
					path: { handle: params.handle },
				}),
			);
			return { profile };
		} catch {
			return { profile: null };
		}
	},
	head: ({ loaderData, match }) => {
		const name =
			loaderData?.profile?.displayName || loaderData?.profile?.handle || "User";
		return {
			meta: getPageMeta(
				{
					title: `${name}'s Shelf | Opnshelf`,
					description: `View ${name}'s shelf on Opnshelf.`,
					imageUrl: loaderData?.profile
						? getSharingImageUrl({
								handle: loaderData.profile.handle,
								view: "shelf",
							})
						: undefined,
				},
				match.pathname,
			),
		};
	},
	component: ProfileShelfPage,
	validateSearch: searchSchema,
});

type FilterType = "all" | "movie" | "episode";
type SortOrder = "newest" | "oldest";

function ProfileShelfPage() {
	const { handle } = Route.useParams();
	const search = useSearch({ from: Route.id });
	const navigate = useNavigate();
	const { user } = useAuth();

	const page = search.page;
	const filter = search.type;
	const sort = search.sort;

	const { data: profile } = useQuery({
		...usersControllerGetPublicProfileOptions({ path: { handle } }),
	});
	const userDid = profile?.did || "";
	const isOwner = user?.did === userDid;
	const canReadWatches = isOwner || profile?.watchesPublic === true;

	const [searchQuery, setSearchQuery] = useState("");
	const [grouping, setGrouping] = useState<EpisodeGrouping>("none");
	useEffect(() => {
		try {
			setGrouping(episodeGrouping(localStorage.getItem("shelf-grouping")));
		} catch {}
	}, []);
	const [showDividers, setShowDividers] = useState(true);

	// Server-side pagination with filtering
	const { data, isLoading } = useQuery({
		...shelfControllerGetUserShelfOptions({
			path: { userDid },
			query: {
				page,
				pageSize: 24,
				includeDayCounts: "true",
				...(grouping === "none" ? {} : { groupEpisodes: grouping }),
				sortOrder: sort === "oldest" ? "asc" : "desc",
				...(filter !== "all" ? { type: filter } : {}),
				...(searchQuery.trim() ? { search: searchQuery.trim() } : {}),
			},
		}),
		enabled: !!userDid && canReadWatches,
	});

	const buildSearch = (
		newPage: number,
		newFilter: FilterType,
		newSort: SortOrder = sort,
	) => {
		const s: Record<string, unknown> = {};
		if (newFilter !== "all") s.type = newFilter;
		if (newSort !== "newest") s.sort = newSort;
		if (newPage > 1) s.page = newPage;
		return Object.keys(s).length > 0 ? s : undefined;
	};

	const navigateToPage = (newPage: number) => {
		navigate({
			to: "/profile/$handle/shelf",
			params: { handle },
			search: buildSearch(newPage, filter),
			replace: true,
		});
	};

	const handleFilterChange = (newFilter: FilterType) => {
		navigate({
			to: "/profile/$handle/shelf",
			params: { handle },
			search: buildSearch(1, newFilter),
			replace: true,
		});
	};

	const handleSortChange = (newSort: SortOrder) => {
		navigate({
			to: "/profile/$handle/shelf",
			params: { handle },
			search: buildSearch(1, filter, newSort),
			replace: true,
		});
	};

	const handleSearchChange = (value: string) => {
		setSearchQuery(value);
		if (page !== 1) {
			navigateToPage(1);
		}
	};

	const items = data?.items ?? [];
	const sections = groupShelfItemsByDate(
		items,
		shelfDayLabel(data?.shelfToday),
	);

	if (profile && !canReadWatches)
		return <PrivateNotice message="Watches are private." />;
	return (
		<div className="space-y-6">
			{/* Title & Controls */}
			<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
				<h1 className="text-display-2">Shelf</h1>

				<div className="flex items-center gap-3">
					{/* Search */}
					<div className="relative">
						<Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-(--foreground-muted)" />
						<input
							type="text"
							placeholder="Search shelf..."
							className="input h-9 w-48 pl-9! text-sm"
							value={searchQuery}
							onChange={(e) => handleSearchChange(e.target.value)}
						/>
					</div>
				</div>
			</div>

			{/* Filter Tabs */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap gap-2">
					{(
						[
							{ key: "all", label: "All", icon: undefined },
							{ key: "movie", label: "Movies", icon: Film },
							{ key: "episode", label: "TV Episodes", icon: Tv },
						] as const
					).map((f) => {
						const Icon = f.icon;
						return (
							<button
								key={f.key}
								type="button"
								onClick={() => handleFilterChange(f.key)}
								className={`flex items-center gap-2 rounded-full px-4 py-2 font-medium text-sm transition-colors ${
									filter === f.key
										? "bg-(--accent) text-[#3f2e00]"
										: "bg-(--background-elevated) text-(--foreground-muted) hover:bg-(--background-subtle) hover:text-(--foreground)"
								}`}
							>
								{Icon && <Icon className="h-4 w-4" />}
								{f.label}
							</button>
						);
					})}
				</div>

				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="sm" className="rounded-full">
							<SlidersHorizontal data-icon="inline-start" />
							View
							<ChevronDown data-icon="inline-end" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-52">
						<DropdownMenuLabel>View</DropdownMenuLabel>
						<DropdownMenuGroup>
							<DropdownMenuCheckboxItem
								checked={showDividers}
								onCheckedChange={(checked) => setShowDividers(checked === true)}
							>
								Show date dividers
							</DropdownMenuCheckboxItem>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuLabel>Group episodes</DropdownMenuLabel>
						<DropdownMenuRadioGroup
							value={grouping}
							onValueChange={(value) => {
								const next = episodeGrouping(value);
								setGrouping(next);
								if (page !== 1) navigateToPage(1);
								try {
									localStorage.setItem("shelf-grouping", next);
								} catch {}
							}}
						>
							{episodeGroupingOptions.map((option) => (
								<DropdownMenuRadioItem key={option.key} value={option.key}>
									{option.label}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
						<DropdownMenuSeparator />
						<DropdownMenuLabel>Sort</DropdownMenuLabel>
						<DropdownMenuGroup>
							<DropdownMenuRadioGroup
								value={sort}
								onValueChange={(value) => handleSortChange(value as SortOrder)}
							>
								<DropdownMenuRadioItem value="newest">
									Newest first
								</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="oldest">
									Oldest first
								</DropdownMenuRadioItem>
							</DropdownMenuRadioGroup>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>

			{/* Content */}
			{isLoading ? (
				<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-6">
					{[1, 2, 3, 4, 5, 6].map((i) => (
						<div
							key={i}
							className="aspect-[2/3] animate-pulse rounded-lg bg-(--background-subtle)"
						/>
					))}
				</div>
			) : items.length === 0 ? (
				<div className="card p-6 text-center">
					<p className="text-(--foreground-muted)">
						{searchQuery ? "No results found." : "Shelf is empty."}
					</p>
				</div>
			) : showDividers ? (
				<div className="space-y-6">
					{sections.map((section) => (
						<ShelfDay
							key={JSON.stringify([
								userDid,
								section.items[0]?.dayKey ?? section.label,
							])}
							label={section.label}
							count={shelfItemCount(section.items)}
						>
							<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-6">
								{section.items.map((item) => (
									<ShelfWatchCard
										key={shelfItemKey(item, grouping)}
										item={item}
										isOwner={isOwner}
										userDid={userDid}
										grouping={grouping}
									/>
								))}
							</div>
						</ShelfDay>
					))}
				</div>
			) : (
				<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-6">
					{items.map((item) => (
						<ShelfWatchCard
							key={shelfItemKey(item, grouping)}
							item={item}
							isOwner={isOwner}
							userDid={userDid}
							grouping={grouping}
						/>
					))}
				</div>
			)}

			{/* Pagination */}
			{data && data.totalPages > 1 && (
				<div className="flex justify-center pt-4">
					<Pagination
						page={data.page}
						totalPages={data.totalPages}
						onPageChange={navigateToPage}
					/>
				</div>
			)}
		</div>
	);
}

function ShelfDay({
	label,
	count,
	children,
}: {
	label: string;
	count: string;
	children: ReactNode;
}) {
	const [expanded, setExpanded] = useState(true);
	const Chevron = expanded ? ChevronDown : ChevronRight;
	return (
		<section className="space-y-3">
			<h2 className="text-display-3">
				<button
					type="button"
					aria-expanded={expanded}
					onClick={() => setExpanded((value) => !value)}
					className="flex min-h-11 w-full cursor-pointer items-center gap-3 border-(--border) border-b py-2 text-left"
				>
					<span className="flex-1">{label}</span>
					<span className="shrink-0 font-normal text-(--foreground-muted) text-sm tabular-nums">
						{count}
					</span>
					<Chevron
						aria-hidden="true"
						size={18}
						className="shrink-0 text-(--foreground-muted)"
					/>
				</button>
			</h2>
			{expanded && children}
		</section>
	);
}

function ShelfWatchCard({
	userDid,
	grouping,
	item,
	isOwner,
}: {
	item: ShelfResponseDto["items"][number];
	userDid: string;
	grouping: EpisodeGrouping;
	isOwner: boolean;
}) {
	const isMovie = item.type === "movie";
	const actions = useWatchActions(
		isMovie
			? { mediaType: "movie", movieId: item.movieId }
			: { mediaType: "show", showId: item.showId },
	);
	const grouped = !isMovie && item.groupedEpisodes;
	const watchId = item.id.replace(/^(movie|episode):/, "");
	const remove = () => {
		if (isMovie) actions.deleteMovieWatchHistoryEntry(watchId);
		else actions.deleteEpisodeWatchHistoryEntry(watchId);
	};

	const card = (
		<ActionableMediaCard
			fill
			id={isMovie ? item.movieId : item.showId}
			title={isMovie ? item.title : item.showTitle}
			posterUrl={`https://image.tmdb.org/t/p/w500${item.posterPath}`}
			type={isMovie ? "movie" : "show"}
			seasonNumber={isMovie || grouped ? undefined : item.seasonNumber}
			episodeNumber={isMovie || grouped ? undefined : item.episodeNumber}
			episodeInfo={
				grouped || isMovie
					? undefined
					: `S${item.seasonNumber}E${item.episodeNumber}${item.episodeTitle ? ` — ${item.episodeTitle}` : ""}`
			}
			watchedDate={item.watchedDate}
			undatedWatch={!item.watchedDate}
			interactive={false}
			isWatched
			watchCount={grouped ? undefined : item.watchCount}
			onRemove={isOwner && !grouped ? remove : undefined}
		/>
	);
	return grouped && !isMovie ? (
		<EpisodeDialog
			item={item}
			grouping={grouping}
			userDid={userDid}
			remove={isOwner ? actions.deleteEpisodeWatchHistoryEntry : undefined}
			pending={actions.isDeleteEpisodeHistoryPending}
		>
			{card}
		</EpisodeDialog>
	) : (
		card
	);
}

type EpisodeDialogProps = {
	item: ShelfEpisode;
	grouping: EpisodeGrouping;
	userDid: string;
	remove?: (id: string) => void;
	pending: boolean;
};

function EpisodeDialog({
	children,
	...props
}: EpisodeDialogProps & { children: ReactNode }) {
	const heading = useRef<HTMLHeadingElement>(null);
	const [open, setOpen] = useState(false);
	const [hovering, setHovering] = useState(false);
	function changeDialog(next: boolean) {
		setHovering(false);
		setOpen(next);
	}
	return (
		<Dialog open={open} onOpenChange={changeDialog}>
			<HoverCard.Root
				openDelay={300}
				closeDelay={200}
				open={!open && hovering}
				onOpenChange={(next) => setHovering(!open && next)}
			>
				<HoverCard.Trigger asChild onFocus={(event) => event.preventDefault()}>
					<div className="relative">
						{children}
						<DialogTrigger asChild>
							<button
								type="button"
								aria-label={`View all ${groupedEpisodeLabel(props.item.groupedEpisodes ?? 0)} of ${props.item.showTitle}`}
								className="absolute top-2 left-2 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-black/70 px-2.5 font-semibold text-sm text-white tabular-nums backdrop-blur-sm transition-colors hover:bg-black/85 sm:h-7"
							>
								<Layers aria-hidden="true" size={15} />
								{props.item.groupedEpisodes}
							</button>
						</DialogTrigger>
					</div>
				</HoverCard.Trigger>
				<HoverCard.Portal>
					<HoverCard.Content
						side="right"
						sideOffset={6}
						collisionPadding={12}
						className="z-50 w-80 max-w-[90vw] rounded-lg border bg-popover p-4 text-popover-foreground shadow-lg"
					>
						<h3 className="font-semibold">
							{props.item.showTitle} ·{" "}
							{groupedEpisodeLabel(props.item.groupedEpisodes ?? 0)}
						</h3>
						<div className="max-h-[50dvh] overflow-y-auto">
							<EpisodeRows {...props} preview />
						</div>
						<Button
							variant="link"
							className="mt-2 w-full"
							onClick={() => changeDialog(true)}
						>
							View all episodes
						</Button>
					</HoverCard.Content>
				</HoverCard.Portal>
			</HoverCard.Root>
			<DialogContent
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					heading.current?.focus();
				}}
				className="flex max-h-[85dvh] flex-col overflow-hidden"
			>
				<DialogHeader className="pr-6 text-left">
					<DialogTitle ref={heading} tabIndex={-1} className="break-words">
						{props.item.showTitle}
					</DialogTitle>
					<DialogDescription>
						{groupedEpisodeLabel(props.item.groupedEpisodes ?? 0)} · Most recent
						first
					</DialogDescription>
				</DialogHeader>
				<div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
					<EpisodeRows {...props} />
				</div>
			</DialogContent>
		</Dialog>
	);
}

function EpisodeRows({
	item,
	userDid,
	grouping,
	remove,
	pending,
	preview = false,
}: EpisodeDialogProps & { preview?: boolean }) {
	const list = useShelfEpisodes(userDid, item.id, grouping);
	const { userSettings } = useAuth();
	const time = (entry: ShelfEpisode) =>
		shelfEpisodeTime(entry, (date) =>
			formatDateTime(date, userSettings?.timezone, userSettings?.timeFormat),
		);
	const entries = preview ? list.episodes.slice(0, 5) : list.episodes;
	return (
		<>
			{list.loading && <output>Loading episodes…</output>}
			{entries.map((entry) => (
				<div
					key={entry.id}
					className="flex items-center gap-2 border-(--border) border-b py-2"
				>
					<a
						className="min-w-0 flex-1 text-sm hover:underline"
						href={buildEpisodeUrl(
							entry.showId,
							entry.showTitle,
							entry.seasonNumber,
							entry.episodeNumber,
						)}
					>
						{shelfEpisodeTitle(entry)}
						<span className="block text-(--foreground-muted) text-xs">
							{time(entry)}
						</span>
					</a>
					{remove && (
						<Button
							variant="ghost"
							size="sm"
							disabled={pending}
							aria-label={`Remove ${shelfEpisodeTitle(entry)} · ${time(entry)}`}
							onClick={() => {
								if (
									window.confirm(
										`Remove ${shelfEpisodeTitle(entry)} from your Shelf?\n${time(entry)}`,
									)
								)
									remove(entry.id.replace(/^episode:/, ""));
							}}
						>
							Remove
						</Button>
					)}
				</div>
			))}
			{((!preview && list.more) || list.error) && (
				<Button variant="link" disabled={list.busy} onClick={list.load}>
					{list.error ? "Retry" : list.more}
				</Button>
			)}
		</>
	);
}
