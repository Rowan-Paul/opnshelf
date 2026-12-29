import {
	type IntegrationBulkReview,
	type IntegrationDefinition,
	type IntegrationIssueDto,
	type IntegrationReviewCard,
	type IntegrationReviewChoice,
	type IntegrationReviewGroup,
	type IntegrationReviewValue,
	integrationBulkGroup,
	integrationBulkReview,
	integrationCaughtUpCopy,
	integrationIgnoreAll,
	integrationIgnoreOne,
	integrationItemTitle,
	integrationKey,
	integrationKindLabel,
	integrationMatchChoice,
	integrationMatchLabel,
	integrationReviewCard,
	integrationReviewFilters,
	integrationReviewNotice,
	integrationReviewSummary,
	type SyncStatusDto,
	traktError,
} from "@opnshelf/api";
import {
	type IntegrationReviewSaved,
	useIgnoredIntegrationItems,
	useIntegrationGroupItems,
	useIntegrationReview,
} from "@opnshelf/api/integration-review-react";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { Link, useRouter } from "expo-router";
import { Check, Ellipsis } from "lucide-react-native";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	AccessibilityInfo,
	Platform,
	Pressable,
	ScrollView,
	Switch,
	Text,
	useWindowDimensions,
	View,
	type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StarRating } from "@/components/detail/StarRating";
import { IntegrationMark } from "@/components/integrations/IntegrationMark";
import { MatchPicker } from "@/components/MatchPicker";
import { PosterImage } from "@/components/media/PosterImage";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { posthog } from "@/lib/posthog";
import { posterUrl } from "@/lib/tmdb";
import { useThemeColors } from "@/theme/colors";

const card = "rounded-2xl border border-border bg-card p-4";
const muted = "text-sm leading-5 text-muted-foreground";
/** Two dates or Ratings fit side by side from this width, at a normal text size. */
const SIDE_BY_SIDE_WIDTH = 560;
const TONES = {
	primary: {
		box: "border-primary bg-primary",
		label: "text-primary-foreground",
	},
	secondary: { box: "border-border bg-card", label: "text-foreground" },
	destructive: { box: "border-border bg-card", label: "text-destructive" },
	solid: {
		box: "border-destructive-solid bg-destructive-solid",
		label: "text-white",
	},
};

/** VoiceOver ignores live regions, which announce this on Android. */
function useAnnouncement(message: string | null | undefined) {
	useEffect(() => {
		if (message && Platform.OS === "ios")
			AccessibilityInfo.announceForAccessibilityWithOptions(message, {
				queue: true,
			});
	}, [message]);
}

function capture(
	integration: IntegrationDefinition,
	{ kind, body }: IntegrationReviewSaved,
) {
	posthog?.capture("integration_issue_action_completed", {
		provider: integration.id,
		platform: "mobile",
		action: body.action,
		record_type: kind,
		all_ratings: body.allRatings ?? false,
	});
}

/** Wraps long labels: unlike `Button`, its height follows the text. */
function Action({
	label,
	onPress,
	tone = "secondary",
	disabled = false,
	busy = false,
	accessibilityLabel,
}: {
	label: string;
	onPress: () => void;
	tone?: keyof typeof TONES;
	disabled?: boolean;
	busy?: boolean;
	accessibilityLabel?: string;
}) {
	const dim = tone === "primary" && disabled && !busy;
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={accessibilityLabel}
			accessibilityState={{ disabled: disabled || busy, busy }}
			disabled={disabled || busy}
			onPress={onPress}
			className={`min-h-11 justify-center rounded-xl border px-4 py-2.5 ${dim ? "border-border bg-background-subtle" : TONES[tone].box} ${(disabled || busy) && !dim ? "opacity-60" : "active:opacity-80"}`}
		>
			<Text
				className={`text-center font-medium ${dim ? "text-muted-foreground" : TONES[tone].label}`}
			>
				{label}
			</Text>
		</Pressable>
	);
}

function TextAction({
	label,
	onPress,
	disabled = false,
}: {
	label: string;
	onPress: () => void;
	disabled?: boolean;
}) {
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityState={{ disabled }}
			disabled={disabled}
			onPress={onPress}
			hitSlop={4}
			className={`min-h-11 justify-center px-1 ${disabled ? "opacity-60" : "active:opacity-70"}`}
		>
			<Text className="font-medium text-muted-foreground text-sm underline">
				{label}
			</Text>
		</Pressable>
	);
}

export function IntegrationReview({
	integration,
	status,
}: {
	integration: IntegrationDefinition;
	status: SyncStatusDto;
}) {
	const { id, name } = integration;
	const colors = useThemeColors();
	const router = useRouter();
	const title = useRef<ViewInstance>(null);
	const [confirming, setConfirming] = useState<{
		id: string;
		choice: IntegrationReviewChoice;
	} | null>(null);
	const [bulkOpen, setBulkOpen] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const review = useIntegrationReview(integration, {
		onSaved: (choice) => {
			capture(integration, choice);
			setConfirming(null);
			setBulkOpen(false);
		},
		onArrive: () => {
			if (title.current)
				AccessibilityInfo.sendAccessibilityEvent(title.current, "focus");
		},
	});
	const { item, everything, progress, error, stale } = review;
	useAnnouncement(stale ? review.position : null);
	useAnnouncement(progress);
	useAnnouncement(review.feedback?.text);
	const busy = progress !== null;
	const notice = integrationReviewNotice(status, name);
	const connected = !notice?.reconnect;
	const filters = integrationReviewFilters(review.groups, review.group);
	const bulkGroup = integrationBulkGroup(review.groups, review.group);
	const bulk = connected
		? integrationBulkReview(bulkGroup, review.total, integration)
		: null;
	const choose = (choice: IntegrationReviewChoice) => {
		if (item && choice.confirm) setConfirming({ id: item.id, choice });
		else review.choose(choice);
	};
	const caughtUp = integrationCaughtUpCopy(name);
	const openIgnored = () =>
		router.push({
			pathname: "/integrations/[provider]/attention",
			params: { provider: id, view: "ignored" },
		});
	const ignoredCount = status.ignored.toLocaleString("en");
	return (
		<View className="gap-4">
			{everything > 0 && (
				<View className="gap-2">
					<View className="flex-row items-center gap-3">
						<Text className={`flex-1 ${muted}`}>
							{integrationReviewSummary(everything, review.done)}
						</Text>
						{everything > 1 && item && (
							<Pressable
								accessibilityRole="button"
								accessibilityLabel="More options"
								accessibilityState={{ expanded: menuOpen }}
								disabled={busy || stale}
								onPress={() => setMenuOpen(!menuOpen)}
								className="size-11 items-center justify-center rounded-xl active:bg-background-subtle"
							>
								<Ellipsis color={colors.foreground} size={22} />
							</Pressable>
						)}
					</View>
					{menuOpen && item && (
						<Action
							label={integrationIgnoreAll(everything).label}
							disabled={busy || stale}
							onPress={() => {
								setMenuOpen(false);
								choose(integrationIgnoreAll(everything));
							}}
						/>
					)}
					{status.ignored > 0 && (
						<View className="flex-row">
							<TextAction
								label={`Ignored (${ignoredCount})`}
								onPress={openIgnored}
							/>
						</View>
					)}
				</View>
			)}
			{notice && everything > 0 && (
				<View className="gap-3 rounded-xl bg-background-subtle p-4">
					<Text className="text-foreground text-sm leading-5">
						{notice.text}
					</Text>
					{notice.reconnect && (
						<Link
							href={{
								pathname: "/integrations/[provider]",
								params: { provider: id },
							}}
							asChild
						>
							<Pressable
								accessibilityRole="button"
								className="min-h-11 justify-center rounded-xl border border-border bg-card px-4 active:opacity-80"
							>
								<Text className="text-center font-medium text-foreground">
									Reconnect {name}
								</Text>
							</Pressable>
						</Link>
					)}
				</View>
			)}
			{filters.length > 0 && everything > 0 && (
				<ScrollView
					horizontal
					showsHorizontalScrollIndicator={false}
					className="-mx-4"
					contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
				>
					{filters.map(({ group, label, count }) => {
						const selected = review.group === group;
						return (
							<Pressable
								key={label}
								accessibilityRole="button"
								accessibilityLabel={`${label}, ${count}`}
								accessibilityState={{ selected }}
								hitSlop={4}
								onPress={() => review.filter(group)}
								className={`min-h-9 flex-row items-center gap-1.5 rounded-full border px-3.5 ${selected ? "border-foreground bg-foreground" : "border-border bg-card active:bg-background-subtle"}`}
							>
								<Text
									className={`text-sm ${selected ? "text-background" : "text-foreground"}`}
								>
									{label}
								</Text>
								<Text
									className={`text-sm ${selected ? "text-background" : "text-muted-foreground"}`}
								>
									{count.toLocaleString("en")}
								</Text>
							</Pressable>
						);
					})}
				</ScrollView>
			)}
			{bulk && (
				<View className="gap-3 rounded-xl bg-background-subtle p-4">
					<Text className="text-foreground text-sm leading-5">
						{bulk.prompt}
					</Text>
					<Action
						label={bulk.open}
						disabled={busy || stale}
						onPress={() => setBulkOpen(true)}
					/>
				</View>
			)}
			{review.feedback && (
				<View className="min-h-11 flex-row items-center gap-3 rounded-xl bg-success/15 px-4 py-2">
					<Text
						accessibilityLiveRegion="polite"
						className="flex-1 text-foreground text-sm leading-5"
					>
						{review.feedback.text}
					</Text>
					{review.feedback.undo && (
						<TextAction label="Undo" onPress={review.undo} />
					)}
				</View>
			)}
			{review.loading && <ReviewSkeleton />}
			{review.loadError && (
				<View className="gap-3">
					<Text selectable accessibilityRole="alert" className={muted}>
						{traktError(review.loadError)}
					</Text>
					<Action
						label="Load again"
						disabled={review.refreshing}
						onPress={review.retryLoad}
					/>
				</View>
			)}
			{item && (
				// The previous item stays until the next one arrives. Its actions must
				// not be used by mistake meanwhile.
				<View
					key={item.id}
					testID="sync-review-item"
					pointerEvents={stale ? "none" : "auto"}
					accessibilityElementsHidden={stale}
					importantForAccessibility={stale ? "no-hide-descendants" : "auto"}
					className={stale ? "opacity-40" : ""}
				>
					<ReviewCard
						integration={integration}
						item={item}
						connected={connected}
						progress={progress}
						error={confirming || bulkOpen ? null : error}
						titleRef={title}
						onChoose={choose}
					/>
				</View>
			)}
			{item && (review.total > 1 || stale) && (
				<View className="flex-row items-center justify-between gap-2">
					<TextAction
						label="Previous"
						disabled={review.previous.disabled}
						onPress={review.previous.go}
					/>
					<Text
						accessibilityLiveRegion="polite"
						className={`${muted} flex-1 text-center`}
					>
						{review.position}
					</Text>
					<TextAction
						label="Skip for now"
						disabled={review.next.disabled}
						onPress={review.next.go}
					/>
				</View>
			)}
			{!review.loading && !item && !review.loadError && (
				<View className={`${card} items-center gap-3 py-10`}>
					<View className="size-12 items-center justify-center rounded-full bg-success/15">
						<Check color={colors.success} size={24} />
					</View>
					<View ref={title} accessible accessibilityRole="header">
						<Text className="font-semibold text-foreground text-lg">
							{caughtUp.title}
						</Text>
					</View>
					<Text className={`${muted} text-center`}>
						{review.done ? caughtUp.body : "Nothing needs your attention."}
					</Text>
					<View className="mt-2 gap-2 self-stretch">
						<Action
							tone="primary"
							label={`Back to ${name} Sync`}
							onPress={() =>
								router.dismissTo({
									pathname: "/integrations/[provider]",
									params: { provider: id },
								})
							}
						/>
						{status.ignored > 0 && (
							<Action
								label={`View ignored (${ignoredCount})`}
								onPress={openIgnored}
							/>
						)}
					</View>
				</View>
			)}
			{confirming && confirming.id === item?.id && (
				<ConfirmSheet
					choice={confirming.choice}
					progress={progress}
					error={error}
					onConfirm={() => review.choose(confirming.choice)}
					onClose={() => setConfirming(null)}
				/>
			)}
			{bulk && bulkOpen && (
				<BulkSheet
					integration={integration}
					group={bulkGroup}
					bulk={bulk}
					total={review.total}
					progress={progress}
					error={error}
					onChoose={review.choose}
					onClose={() => setBulkOpen(false)}
				/>
			)}
		</View>
	);
}

function ReviewSkeleton() {
	const block = "rounded-lg bg-background-subtle";
	return (
		<View accessibilityLabel="Loading sync items" className={`${card} gap-4`}>
			<View className="flex-row gap-4">
				<View className={`h-20 w-14 ${block}`} />
				<View className="flex-1 gap-2">
					<View className={`h-4 w-16 ${block}`} />
					<View className={`h-5 w-44 ${block}`} />
				</View>
			</View>
			<View className={`h-5 w-56 ${block}`} />
			<View className={`h-28 ${block}`} />
			<View className={`h-28 ${block}`} />
		</View>
	);
}

function Poster({ path, small = false }: { path?: string; small?: boolean }) {
	const size = small ? "h-14 w-10" : "h-20 w-14";
	return (
		<View className={`${size} overflow-hidden rounded-md bg-background-subtle`}>
			{path ? (
				<PosterImage url={posterUrl(path, "w185")} className={size} />
			) : null}
		</View>
	);
}

function ReviewCard({
	integration,
	item,
	connected,
	progress,
	error,
	titleRef,
	onChoose,
}: {
	integration: IntegrationDefinition;
	item: IntegrationIssueDto;
	connected: boolean;
	progress: string | null;
	error: unknown;
	titleRef: React.RefObject<ViewInstance | null>;
	onChoose: (choice: IntegrationReviewChoice) => void;
}) {
	const { width, fontScale } = useWindowDimensions();
	const review = integrationReviewCard(item, integration);
	const busy = progress !== null;
	const act = (choice: IntegrationReviewChoice) => (
		<Action
			key={choice.label}
			tone={choice.tone}
			label={choice.label}
			busy={busy}
			onPress={() => onChoose(choice)}
		/>
	);
	return (
		<View className={`${card} gap-4`}>
			<View
				ref={titleRef}
				accessible
				accessibilityRole="header"
				className="flex-row gap-4"
			>
				{review.showPoster && <Poster path={review.posterPath} />}
				<View className="flex-1">
					<Text className={muted}>{review.kind}</Text>
					<Text className="font-semibold text-foreground text-lg">
						{review.title}
					</Text>
				</View>
			</View>
			<View className="gap-0.5">
				<Text className="font-semibold text-base text-foreground">
					{review.question}
				</Text>
				<Text selectable className={muted}>
					{review.detail}
				</Text>
			</View>
			{review.sides.length > 0 && (
				<View
					className={`gap-3 ${width >= SIDE_BY_SIDE_WIDTH && fontScale < 1.3 ? "flex-row" : ""}`}
				>
					{review.sides.map(({ side, service, value, choice }) => (
						<View
							key={side}
							className={`gap-3 rounded-xl bg-background-subtle p-3.5 ${width >= SIDE_BY_SIDE_WIDTH && fontScale < 1.3 ? "flex-1" : ""}`}
						>
							<View className="flex-row items-center gap-2">
								{side === "remote" ? (
									<IntegrationMark id={integration.id} size={16} />
								) : (
									<Image
										source={require("../../../assets/images/icon.png")}
										accessible={false}
										style={{ width: 16, height: 16, borderRadius: 4 }}
									/>
								)}
								<Text className={muted}>{service}</Text>
							</View>
							<Value value={value} />
							{connected && choice && act(choice)}
						</View>
					))}
				</View>
			)}
			{review.shared.length > 0 && <SharedTitles titles={review.shared} />}
			{connected && review.match && (
				<Matches
					integration={integration}
					item={item}
					match={review.match}
					busy={busy}
					onChoose={onChoose}
				/>
			)}
			{connected && review.choices.length > 0 && (
				<View className="gap-2.5">{review.choices.map(act)}</View>
			)}
			{progress && (
				<Text
					accessibilityLiveRegion="polite"
					className="font-medium text-foreground text-sm leading-5"
				>
					{progress}
				</Text>
			)}
			{Boolean(error) && (
				<Text
					selectable
					accessibilityRole="alert"
					className="text-destructive text-sm leading-5"
				>
					{traktError(error)}
				</Text>
			)}
			<View className="flex-row flex-wrap gap-x-5 border-border border-t pt-1">
				{[
					...(connected && review.retry ? [review.retry] : []),
					integrationIgnoreOne(review.title),
				].map((choice) => (
					<TextAction
						key={choice.label}
						label={choice.label}
						disabled={busy}
						onPress={() => onChoose(choice)}
					/>
				))}
			</View>
		</View>
	);
}

/** Marks the part of a value that the other service has differently. */
function Differs({ when, children }: { when: boolean; children: ReactNode }) {
	return when ? (
		<Text className="bg-accent-subtle text-accent-text">{children}</Text>
	) : (
		children
	);
}

function Value({ value }: { value: IntegrationReviewValue }) {
	if (value.type === "date")
		return (
			<View accessible>
				<Text className="font-medium text-foreground text-lg">
					<Differs when={value.dateDiffers}>{value.date}</Differs>
				</Text>
				<Text className={muted}>
					<Differs when={value.timeDiffers}>{value.time}</Differs>
				</Text>
			</View>
		);
	if (value.type === "rating")
		return (
			<View accessible accessibilityLabel={value.label} className="gap-1">
				<StarRating rating={value.value} size={20} showValue={false} />
				<Text className={muted}>{value.label}</Text>
			</View>
		);
	if (value.type === "titles")
		return (
			<View className="gap-1.5">
				{value.name && (
					<Text className="font-medium text-foreground text-sm">
						<Differs when>{value.name}</Differs>
					</Text>
				)}
				{value.sections.map(({ heading, titles }, index) => (
					<View key={heading} className={`gap-1.5 ${index ? "pt-1.5" : ""}`}>
						<Text className={muted}>{heading}</Text>
						<Titles titles={titles} />
					</View>
				))}
			</View>
		);
	return (
		<Text
			selectable
			numberOfLines={6}
			className={
				value.muted ? "text-muted-foreground" : "text-foreground leading-5"
			}
		>
			{value.text}
		</Text>
	);
}

const SHOWN_TITLES = 6;

function Titles({ titles }: { titles: string[] }) {
	const [open, setOpen] = useState(false);
	const shown = open ? titles : titles.slice(0, SHOWN_TITLES);
	return (
		<>
			{shown.map((title, index) => (
				// Two titles can share a name.
				// biome-ignore lint/suspicious/noArrayIndexKey: the list is only read
				<Text key={index} className="text-foreground text-sm leading-5">
					{title}
				</Text>
			))}
			{titles.length > shown.length && (
				<View className="flex-row">
					<TextAction
						label={`Show all ${titles.length.toLocaleString("en")}`}
						onPress={() => setOpen(true)}
					/>
				</View>
			)}
		</>
	);
}

function SharedTitles({ titles }: { titles: string[] }) {
	const [open, setOpen] = useState(false);
	return (
		<View>
			<View className="flex-row">
				<TextAction
					label={
						open
							? "Hide titles in both"
							: titles.length === 1
								? "1 title is in both"
								: `${titles.length.toLocaleString("en")} titles are in both`
					}
					onPress={() => setOpen(!open)}
				/>
			</View>
			{open &&
				titles.map((title, index) => (
					// Two titles can share a name.
					// biome-ignore lint/suspicious/noArrayIndexKey: the list is only read
					<Text key={index} className={muted}>
						{title}
					</Text>
				))}
		</View>
	);
}

function Matches({
	integration,
	item,
	match,
	busy,
	onChoose,
}: {
	integration: IntegrationDefinition;
	item: IntegrationIssueDto;
	match: NonNullable<IntegrationReviewCard["match"]>;
	busy: boolean;
	onChoose: (choice: IntegrationReviewChoice) => void;
}) {
	const { name, api } = integration;
	const [searching, setSearching] = useState(false);
	const queryKey = [
		...integrationKey(integration),
		"issues",
		item.id,
		"matches",
	];
	const search = (query: string, signal: AbortSignal) =>
		api.matches(item.id, query, signal);
	const suggestions = useQuery({
		queryKey: [...queryKey, match.search],
		queryFn: ({ signal }) => search(match.search, signal),
		enabled: match.prominent,
	});
	return (
		<View className="gap-2">
			{match.prominent && suggestions.isPending && (
				<View className="h-20 rounded-xl bg-background-subtle" />
			)}
			{suggestions.data?.slice(0, 3).map((candidate) => (
				<Pressable
					key={`${candidate.mediaType}:${candidate.tmdbId}`}
					accessibilityRole="button"
					accessibilityState={{ disabled: busy }}
					disabled={busy}
					onPress={() =>
						onChoose(integrationMatchChoice(candidate, item.kind, name))
					}
					className="flex-row items-center gap-3 rounded-xl border border-border p-2.5 active:bg-background-subtle"
				>
					<Poster path={candidate.posterPath ?? undefined} small />
					<View className="flex-1">
						<Text className="font-medium text-foreground">
							{integrationMatchLabel(candidate)}
						</Text>
						{candidate.overview ? (
							<Text className={muted} numberOfLines={2}>
								{candidate.overview}
							</Text>
						) : null}
					</View>
				</Pressable>
			))}
			<Action
				label={
					suggestions.data?.length
						? "Search for another title"
						: "Find the matching title"
				}
				disabled={busy}
				onPress={() => setSearching(true)}
			/>
			{searching && (
				<MatchPicker
					title="Which title is this?"
					description={`Choose the title this ${name} item is about.`}
					initialSearch={match.search}
					queryKey={queryKey}
					search={search}
					pickAfterClose
					onPick={(picked) => {
						setSearching(false);
						onChoose(integrationMatchChoice(picked, item.kind, name));
					}}
					onClose={() => setSearching(false)}
					errorCopy={traktError}
				/>
			)}
		</View>
	);
}

function Sheet({
	title,
	body,
	progress,
	error,
	onClose,
	children,
	actions,
}: {
	title: string;
	body?: string;
	progress: string | null;
	error: unknown;
	onClose: () => void;
	children?: ReactNode;
	actions: ReactNode;
}) {
	const insets = useSafeAreaInsets();
	return (
		<BottomSheetModal visible onRequestClose={onClose}>
			<View className="flex-1 justify-end">
				<Pressable
					accessibilityLabel="Close confirmation"
					className="flex-1"
					onPress={onClose}
				/>
				<View
					accessibilityViewIsModal
					className="max-h-[85%] rounded-t-2xl border border-border bg-card"
					style={{ paddingBottom: Math.max(insets.bottom, 16) }}
				>
					<ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
						<View className="gap-1.5">
							<Text
								accessibilityRole="header"
								className="font-semibold text-foreground text-xl"
							>
								{title}
							</Text>
							{body ? <Text className={muted}>{body}</Text> : null}
						</View>
						{children}
						{progress?.startsWith("Waiting") && (
							<Text accessibilityLiveRegion="polite" className={muted}>
								{progress}
							</Text>
						)}
						{Boolean(error) && (
							<Text
								accessibilityRole="alert"
								className="text-destructive text-sm leading-5"
							>
								{traktError(error)}
							</Text>
						)}
						<View className="gap-2.5">
							{actions}
							{/* Closing does not stop a choice that is being saved. */}
							<Action
								label={progress === null ? "Cancel" : "Close"}
								onPress={onClose}
							/>
						</View>
					</ScrollView>
				</View>
			</View>
		</BottomSheetModal>
	);
}

function ConfirmSheet({
	choice,
	progress,
	error,
	onConfirm,
	onClose,
}: {
	choice: IntegrationReviewChoice;
	progress: string | null;
	error: unknown;
	onConfirm: () => void;
	onClose: () => void;
}) {
	const [checked, setChecked] = useState(false);
	const { confirm } = choice;
	if (!confirm) return null;
	const busy = progress !== null;
	return (
		<Sheet
			title={confirm.title}
			body={confirm.body}
			progress={progress}
			error={error}
			onClose={onClose}
			actions={
				<Action
					tone={confirm.destructive ? "solid" : "primary"}
					label={busy ? "Saving…" : confirm.label}
					busy={busy}
					disabled={Boolean(confirm.check) && !checked}
					onPress={onConfirm}
				/>
			}
		>
			{confirm.change && (
				<View
					accessible
					accessibilityLabel={`${confirm.change.label}: from ${confirm.change.from} to ${confirm.change.to}`}
					className="gap-1 rounded-xl bg-background-subtle p-3.5"
				>
					<Text className={muted}>{confirm.change.label}</Text>
					<Text className="text-foreground text-sm leading-5">
						<Text className="text-muted-foreground line-through">
							{confirm.change.from}
						</Text>
						{" → "}
						<Text className="font-semibold">{confirm.change.to}</Text>
					</Text>
				</View>
			)}
			{confirm.lists.map(({ heading, titles }) => (
				<View
					key={heading}
					className="gap-1 rounded-xl bg-background-subtle p-3.5"
				>
					<Text className="font-semibold text-foreground text-sm">
						{heading}
					</Text>
					{titles.map((title, index) => (
						// Two titles can share a name.
						// biome-ignore lint/suspicious/noArrayIndexKey: the list is only read
						<Text key={index} className="text-foreground text-sm leading-5">
							• {title}
						</Text>
					))}
				</View>
			))}
			{confirm.check && (
				<View className="flex-row items-center gap-3">
					<Text className="flex-1 text-foreground text-sm leading-5">
						{confirm.check}
					</Text>
					<Switch
						accessibilityLabel={confirm.check}
						value={checked}
						onValueChange={setChecked}
					/>
				</View>
			)}
		</Sheet>
	);
}

function BulkSheet({
	integration,
	group,
	bulk,
	total,
	progress,
	error,
	onChoose,
	onClose,
}: {
	integration: IntegrationDefinition;
	group: IntegrationReviewGroup | undefined;
	bulk: IntegrationBulkReview;
	total: number;
	progress: string | null;
	error: unknown;
	onChoose: (choice: IntegrationReviewChoice) => void;
	onClose: () => void;
}) {
	const items = useIntegrationGroupItems(integration, group, true);
	const listed = items.data?.items ?? [];
	const more = total - listed.length;
	return (
		<Sheet
			title={bulk.title}
			body={bulk.body}
			progress={progress}
			error={error ?? items.error}
			onClose={onClose}
			actions={bulk.choices.map((choice) => (
				<Action
					key={choice.label}
					label={choice.label}
					busy={progress !== null}
					disabled={!items.data}
					onPress={() =>
						onChoose({
							...choice,
							body: { ...choice.body, selection: items.data?.selection },
						})
					}
				/>
			))}
		>
			<View className="min-h-20 gap-1 rounded-xl bg-background-subtle p-3.5">
				{listed.map((item) => (
					<Text key={item.id} className="text-foreground text-sm leading-5">
						{integrationItemTitle(item)}
					</Text>
				))}
				{listed.length > 0 && more > 0 && (
					<Text className={muted}>and {more.toLocaleString("en")} more</Text>
				)}
			</View>
		</Sheet>
	);
}

function IgnoredSkeleton() {
	const block = "rounded-lg bg-background-subtle";
	return (
		<View
			accessibilityLabel="Loading ignored items"
			className="rounded-2xl border border-border bg-card"
		>
			{[0, 1, 2].map((row) => (
				<View
					key={row}
					className={`flex-row items-center gap-3 px-4 py-3 ${row ? "border-border border-t" : ""}`}
				>
					<View className="flex-1 gap-2">
						<View className={`h-5 w-44 ${block}`} />
						<View className={`h-4 w-16 ${block}`} />
					</View>
					<View className={`h-11 w-24 ${block}`} />
				</View>
			))}
		</View>
	);
}

export function IgnoredSyncItems({
	integration,
}: {
	integration: IntegrationDefinition;
}) {
	const ignored = useIgnoredIntegrationItems(integration, (choice) =>
		capture(integration, choice),
	);
	useAnnouncement(ignored.restored);
	const busy = ignored.items.some((row) => row.busy);
	return (
		<View className="gap-4">
			<Text className={muted}>
				These don’t sync. Restore an item to decide on it again.
			</Text>
			{ignored.total > 1 && (
				<Action
					label={`Restore all ${ignored.total.toLocaleString("en")}`}
					disabled={busy || ignored.moving}
					onPress={ignored.restoreAll}
				/>
			)}
			{ignored.restored && (
				<View className="rounded-xl bg-success/15 px-4 py-3">
					<Text
						accessibilityLiveRegion="polite"
						className="text-foreground text-sm leading-5"
					>
						{ignored.restored}
					</Text>
				</View>
			)}
			{ignored.loading && <IgnoredSkeleton />}
			{ignored.loadError && (
				<View className="gap-3">
					<Text selectable accessibilityRole="alert" className={muted}>
						{traktError(ignored.loadError)}
					</Text>
					<Action label="Load again" onPress={ignored.retryLoad} />
				</View>
			)}
			{ignored.items.length > 0 && (
				<View className="rounded-2xl border border-border bg-card">
					{ignored.items.map(({ item, busy, error, restore }, index) => {
						const title = integrationItemTitle(item);
						return (
							<View
								key={item.id}
								className={`flex-row items-center gap-3 px-4 py-3 ${index ? "border-border border-t" : ""}`}
							>
								<View className="flex-1">
									<Text className="text-foreground">{title}</Text>
									<Text className={muted}>
										{integrationKindLabel(item.kind)}
									</Text>
									{Boolean(error) && (
										<Text
											accessibilityRole="alert"
											className="text-destructive text-sm leading-5"
										>
											{traktError(error)}
										</Text>
									)}
								</View>
								<Action
									label={busy ? "Restoring…" : "Restore"}
									accessibilityLabel={`Restore ${title}`}
									busy={busy}
									disabled={ignored.moving}
									onPress={() => restore(title)}
								/>
							</View>
						);
					})}
				</View>
			)}
			{!ignored.loading && !ignored.loadError && ignored.total === 0 && (
				<Text className={muted}>No ignored items.</Text>
			)}
			{ignored.pages > 1 && (
				<View className="flex-row items-center justify-between gap-2">
					<TextAction
						label="Previous"
						disabled={ignored.moving || ignored.page <= 1}
						onPress={() => ignored.goTo(ignored.page - 1)}
					/>
					<Text className={muted}>
						Page {ignored.page} of {ignored.pages}
					</Text>
					<TextAction
						label="Next"
						disabled={ignored.moving || ignored.page >= ignored.pages}
						onPress={() => ignored.goTo(ignored.page + 1)}
					/>
				</View>
			)}
		</View>
	);
}
