import {
	choosePickerItem,
	getWatchProviderLink,
	initialPickerFilters,
	PICKER_GENRES,
	type PickerFilters,
	pickerEpisodeLabel,
	pickerServiceLabel,
	pickFromNewSet,
	restorePickerFilters,
	slugifyName,
	streamingServicesControllerListOptions,
	usersControllerGetMySettingsOptions,
	type WatchPickerItemDto,
	watchPickerControllerGetOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import {
	Link,
	Redirect,
	Stack,
	useLocalSearchParams,
	useRouter,
} from "expo-router";
import * as SecureStore from "expo-secure-store";
import {
	type ReactNode,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	AccessibilityInfo,
	Image,
	Keyboard,
	Linking,
	Pressable,
	ScrollView,
	TextInput,
	View,
} from "react-native";
import { Button } from "@/components/ui/button";
import { PageSheetModal } from "@/components/ui/page-sheet-modal";
import { Screen } from "@/components/ui/screen";
import { Text } from "@/components/ui/text";
import { UpNextServiceFilter } from "@/components/up-next/UpNextServiceFilter";
import { useAuth } from "@/lib/auth-context";
import { capturePickForMe } from "@/lib/product-events";
import { posterUrl, tmdbImageSource } from "@/lib/tmdb";
import { usePaneWidth, useWideLayout } from "@/lib/use-wide-layout";
import { useThemeColors } from "@/theme/colors";

export default function PickerScreen({ result = false }: { result?: boolean }) {
	const { user, isLoading: authLoading } = useAuth();
	const { shortcutRequest } = useLocalSearchParams<{
		shortcutRequest?: string;
	}>();
	const canUsePicker =
		!!user &&
		!authLoading &&
		!user.needsEmailVerification &&
		!user.needsOnboarding;
	const settingsQuery = useQuery({
		...usersControllerGetMySettingsOptions(),
		enabled: canUsePicker,
	});
	const country = settingsQuery.data?.watchCountry ?? "US";
	const servicesQuery = useQuery({
		...streamingServicesControllerListOptions({ query: { country } }),
		enabled: canUsePicker && !!settingsQuery.data,
	});
	if (!authLoading) {
		if (!user) return <Redirect href="/login" />;
		if (user.needsEmailVerification) return <Redirect href="/verify-email" />;
		if (user.needsOnboarding) return <Redirect href="/onboarding" />;
	}
	let content: ReactNode;
	if (
		authLoading ||
		(user && (settingsQuery.isLoading || servicesQuery.isLoading))
	)
		content = (
			<View className="gap-4 py-5">
				<View className="h-8 w-48 rounded bg-background-subtle" />
				<View className="h-80 rounded-xl bg-background-subtle" />
			</View>
		);
	else if (settingsQuery.isError || servicesQuery.isError)
		content = (
			<View className="gap-3 py-5">
				<Text accessibilityRole="alert">
					Couldn't load your picker preferences.
				</Text>
				<Button
					label="Try again"
					onPress={() => {
						void settingsQuery.refetch();
						void servicesQuery.refetch();
					}}
				/>
			</View>
		);
	else if (user && settingsQuery.data && servicesQuery.data)
		content = (
			<Picker
				result={result}
				key={`${user.did}:${country}:${shortcutRequest ?? ""}`}
				userDid={user.did}
				country={country}
				savedIds={settingsQuery.data.streamingServiceIds.filter((id) =>
					servicesQuery.data.services.some((service) => service.id === id),
				)}
			/>
		);
	return (
		<Screen topInset={false}>
			<Stack.Screen
				options={{
					title: result ? "Your pick" : "Pick for me",
					headerShown: true,
				}}
			/>
			{content}
		</Screen>
	);
}
function Choices<T extends string>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: T;
	options: { value: T; label: string }[];
	onChange: (value: T) => void;
}) {
	return (
		<View className="gap-2">
			<Text className="font-semibold">{label}</Text>
			<View className="flex-row flex-wrap gap-2">
				{options.map((option) => (
					<Pressable
						key={option.value}
						accessibilityRole="button"
						accessibilityState={{ selected: value === option.value }}
						className={
							value === option.value
								? "rounded-lg border border-primary bg-primary px-3 py-2"
								: "rounded-lg border border-border px-3 py-2"
						}
						onPress={() => onChange(option.value)}
					>
						<Text
							className={
								value === option.value
									? "text-primary-foreground"
									: "text-foreground"
							}
						>
							{option.label}
						</Text>
					</Pressable>
				))}
			</View>
		</View>
	);
}
function Picker({
	result,
	userDid,
	country,
	savedIds,
}: {
	result: boolean;
	userDid: string;
	country: string;
	savedIds: number[];
}) {
	const colors = useThemeColors();
	const router = useRouter();
	const wide = useWideLayout();
	const primaryWidth = usePaneWidth(16);
	const params = useLocalSearchParams<{
		minutes?: string;
		filters?: string;
		type?: string;
		shortcutRequest?: string;
	}>();
	const requestMinutes = Number(params.minutes);
	const validRequest =
		Number.isInteger(requestMinutes) &&
		requestMinutes >= 1 &&
		requestMinutes <= 1440;
	const storageKey = `picker.v1.${Array.from(userDid)
		.map((c) => c.charCodeAt(0).toString(16))
		.join("_")}.${country}`;
	const savedIdsKey = savedIds.join(",");
	const [filters, setFilters] = useState<PickerFilters>(
		restorePickerFilters(
			params.filters ?? null,
			initialPickerFilters(savedIds),
		),
	);
	const [ready, setReady] = useState(false);
	const [time, setTime] = useState(
		validRequest ? String(requestMinutes) : "180",
	);
	useEffect(() => {
		if (!result && validRequest) setTime(String(requestMinutes));
	}, [result, validRequest, requestMinutes]);
	const submitted = result && validRequest ? requestMinutes : undefined;
	const [selection, setSelection] = useState<WatchPickerItemDto>();
	const [skipped, setSkipped] = useState<string[]>([]);
	const [linkError, setLinkError] = useState(false);
	const [genreOpen, setGenreOpen] = useState(false);
	useEffect(() => {
		let active = true;
		void SecureStore.getItemAsync(storageKey)
			.then((value) => {
				if (active) {
					setFilters(
						restorePickerFilters(
							params.filters ?? value,
							initialPickerFilters(
								savedIdsKey ? savedIdsKey.split(",").map(Number) : [],
							),
						),
					);
					if (["both", "movie", "show"].includes(params.type ?? "")) {
						setFilters((current) => ({
							...current,
							type: params.type as PickerFilters["type"],
						}));
					}
					setReady(true);
				}
			})
			.catch(() => {
				if (active) setReady(true);
			});
		return () => {
			active = false;
		};
	}, [storageKey, savedIdsKey, params.filters, params.type]);
	const options = watchPickerControllerGetOptions({
		query: {
			minutes: submitted ?? 1,
			...filters,
			genre: filters.genre || undefined,
		},
	});
	const query = useQuery({
		...options,
		queryKey: [{ ...options.queryKey[0], tags: [userDid, country] }],
		enabled: ready && submitted !== undefined,
		staleTime: 0,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});
	// A pick on screen stays there while a refetch waits.
	const waiting = query.fetchStatus === "paused" && !selection;
	const settled = query.fetchStatus === "idle" && !query.isError;
	const shownDataAt = useRef(0);
	const showPick = useEffectEvent((items: WatchPickerItemDto[]) => {
		// Identical answers keep the same object, so the time tells sets apart.
		if (shownDataAt.current === query.dataUpdatedAt) return;
		shownDataAt.current = query.dataUpdatedAt;
		const next = pickFromNewSet(items, skipped);
		setSkipped(next.skipped);
		setSelection(next.selection);
		setLinkError(false);
		// With skips this set answers Look again, whose button is gone by now.
		if (skipped.length && next.selection)
			AccessibilityInfo.announceForAccessibility(
				`Your pick: ${next.selection.title}.`,
			);
	});
	// Before paint, so a new set never flashes the message about skipped picks.
	// A failed or paused fetch keeps the previous data, which is not a new set.
	useLayoutEffect(() => {
		if (query.data && query.dataUpdatedAt && settled)
			showPick(query.data.items);
	}, [query.data, query.dataUpdatedAt, settled]);
	const change = (next: PickerFilters) => {
		if (JSON.stringify(next) === JSON.stringify(filters)) return;
		setFilters(next);
		setSkipped([]);
		void SecureStore.setItemAsync(storageKey, JSON.stringify(next)).catch(
			() => {},
		);
	};
	const valid = /^\d+$/.test(time) && Number(time) >= 1 && Number(time) <= 1440;
	const timeError = !valid
		? time.trim()
			? "Enter a whole number between 1 and 1440 minutes."
			: "Enter how many minutes you have."
		: undefined;
	if (result && !validRequest) return <Redirect href="/pick-for-me" />;
	const controls = (
		<>
			<Text className="text-muted-foreground">
				Something from your Up Next or watchlist, for the time you have.
			</Text>
			<View className="gap-4 rounded-xl border border-border bg-card p-4">
				<Text className="font-semibold">How much time do you have?</Text>
				<View className="flex-row items-center gap-3">
					<TextInput
						accessibilityLabel="Available minutes"
						keyboardType="number-pad"
						placeholder="180"
						placeholderTextColor={colors.mutedForeground}
						className="h-12 w-28 rounded-lg border border-border px-3 text-foreground"
						value={time}
						onChangeText={(value) => {
							setTime(value);
							setSkipped([]);
						}}
					/>
					<Text>minutes</Text>
				</View>
				{timeError && (
					<Text accessibilityRole="alert" className="text-sm">
						{timeError}
					</Text>
				)}
				<Choices
					label="Type"
					value={filters.type}
					options={[
						{ value: "both", label: "Movies and shows" },
						{ value: "movie", label: "Movies" },
						{ value: "show", label: "Shows" },
					]}
					onChange={(type) => change({ ...filters, type })}
				/>
				<Choices
					label="Progress"
					value={filters.progress}
					options={[
						{ value: "both", label: "Start or continue" },
						{ value: "start", label: "Start something new" },
						{ value: "continue", label: "Continue a show" },
					]}
					onChange={(progress) => change({ ...filters, progress })}
				/>
				<View className="gap-2">
					<Text className="font-semibold">Genre</Text>
					<Button
						label={filters.genre || "Any genre"}
						variant="secondary"
						onPress={() => setGenreOpen(true)}
					/>
				</View>
				<PageSheetModal
					fitContent
					visible={genreOpen}
					onRequestClose={() => setGenreOpen(false)}
				>
					<View className="shrink grow bg-background p-5">
						<View className="mb-4 flex-row items-center justify-between">
							<Text className="font-bold text-xl">Genre</Text>
							<Button
								label="Done"
								variant="secondary"
								onPress={() => setGenreOpen(false)}
							/>
						</View>
						<ScrollView>
							<Choices
								label="Choose a genre"
								value={filters.genre}
								options={[
									{ value: "", label: "Any genre" },
									...[
										...new Set([
											...PICKER_GENRES,
											...(query.data?.genres ?? []),
										]),
									]
										.sort()
										.map((genre) => ({ value: genre, label: genre })),
								]}
								onChange={(genre) => {
									change({ ...filters, genre });
									setGenreOpen(false);
								}}
							/>
						</ScrollView>
					</View>
				</PageSheetModal>
				<UpNextServiceFilter
					showClear={false}
					country={country}
					savedIds={savedIds}
					value={filters.services}
					onChange={(services) => change({ ...filters, services })}
				/>
				<Button
					label="Pick for me"
					disabled={!valid || query.isFetching || !ready}
					onPress={() => {
						Keyboard.dismiss();
						capturePickForMe(Number(time), filters);
						router.replace({
							pathname: "/pick-for-me/result",
							params: { minutes: time, filters: JSON.stringify(filters) },
						});
					}}
				/>
				<Button
					label="Clear all filters"
					variant="secondary"
					onPress={() => change(initialPickerFilters([]))}
				/>
			</View>
		</>
	);
	const outcome = (
		<View className="gap-5">
			{!wide && (
				<Button
					label="Change filters"
					variant="secondary"
					onPress={() =>
						router.replace({
							pathname: "/pick-for-me",
							params: { minutes: time, filters: JSON.stringify(filters) },
						})
					}
				/>
			)}
			{query.isError && !waiting && (
				<View accessibilityRole="alert" className="gap-3">
					<Text>Couldn't find suggestions. Try again.</Text>
					<Button
						label="Try again"
						variant="secondary"
						onPress={() => void query.refetch()}
					/>
				</View>
			)}
			{waiting ? (
				<View
					accessibilityLiveRegion="polite"
					className="gap-3 rounded-xl border border-border p-4"
				>
					<Text className="text-display-3">Waiting for your connection</Text>
					<Text className="text-muted-foreground">
						The search continues when you’re back online.
					</Text>
				</View>
			) : query.isFetching && !selection ? (
				<View
					accessibilityLabel="Finding something to watch"
					className="gap-4 rounded-xl border border-border p-4"
				>
					<View className="h-56 w-36 self-center rounded-xl bg-background-subtle" />
					<View className="h-7 w-2/3 rounded bg-background-subtle" />
					<View className="h-4 rounded bg-background-subtle" />
					<View className="h-12 rounded bg-background-subtle" />
				</View>
			) : selection ? (
				<View
					className="gap-4 rounded-xl border border-border bg-card p-4"
					style={{ opacity: query.isFetching ? 0.5 : 1 }}
				>
					{selection.posterPath && (
						<Image
							accessibilityLabel={`${selection.title} poster`}
							source={tmdbImageSource(posterUrl(selection.posterPath))}
							className="h-56 w-36 self-center rounded-xl"
						/>
					)}
					<Text className="text-display-3">{selection.title}</Text>
					<Text className="text-muted-foreground">
						{pickerEpisodeLabel(selection)}
					</Text>
					<Text>
						{selection.estimated ? "About " : ""}
						{selection.minutes} minutes ·{" "}
						{Math.max(0, (submitted ?? 0) - selection.minutes)} minutes left
					</Text>
					{selection.services.map((service) => {
						const href = getWatchProviderLink(
							service.provider_id,
							selection.watchLink,
						);
						return href ? (
							<Button
								key={service.provider_id}
								label={`Watch on ${pickerServiceLabel(selection, service.provider_id, service.provider_name)}`}
								variant="secondary"
								onPress={() => {
									setLinkError(false);
									void Linking.openURL(href).catch(() => setLinkError(true));
								}}
							/>
						) : (
							<Text key={service.provider_id}>{service.provider_name}</Text>
						);
					})}
					{linkError && (
						<Text accessibilityRole="alert">
							Couldn't open the service. Try its website or app.
						</Text>
					)}
					{!selection.services.length && (
						<Text className="text-muted-foreground">
							Streaming availability is unknown or unavailable in your watch
							country.
						</Text>
					)}
					<Link
						href={
							selection.mediaType === "movie"
								? {
										pathname: "/movies/[id]/[name]",
										params: {
											id: selection.mediaId,
											name: slugifyName(selection.title),
										},
									}
								: {
										pathname: "/shows/[id]/[name]",
										params: {
											id: selection.mediaId,
											name: slugifyName(selection.title),
										},
									}
						}
						asChild
					>
						<Button label="View details" variant="secondary" />
					</Link>
					<Button
						label="Pick again"
						disabled={query.isFetching}
						onPress={() => {
							const next = [...skipped, selection.id];
							setSkipped(next);
							setSelection(choosePickerItem(query.data?.items ?? [], next));
							setLinkError(false);
						}}
					/>
				</View>
			) : submitted !== undefined &&
				query.data &&
				!query.isFetching &&
				!query.isError ? (
				<View className="gap-3 rounded-xl border border-border p-4">
					<Text className="text-display-3">
						{skipped.length
							? "You’ve skipped these picks"
							: "No titles fit these filters"}
					</Text>
					<Text className="text-muted-foreground">
						{skipped.length
							? "Look again to check for more titles, or change the filters. Skipped titles may come back."
							: "Try more time or clear filters. Add titles to your watchlist if you need more choices. Titles without a usable runtime cannot fit a time budget."}
					</Text>
					{skipped.length > 0 && (
						<Button
							label="Look again"
							variant="secondary"
							onPress={() => {
								AccessibilityInfo.announceForAccessibility(
									"Looking for more titles.",
								);
								void query.refetch({ cancelRefetch: false });
							}}
						/>
					)}
				</View>
			) : null}
		</View>
	);
	if (wide)
		return (
			<View style={{ flex: 1, flexDirection: "row", gap: 24 }}>
				<View style={{ width: primaryWidth }}>
					<ScrollView
						keyboardShouldPersistTaps="handled"
						contentContainerClassName="gap-5 py-5 pb-12"
					>
						{controls}
					</ScrollView>
				</View>
				<ScrollView
					style={{ flex: 1 }}
					contentContainerClassName="gap-5 py-5 pb-12"
				>
					{result ? (
						outcome
					) : (
						<View className="gap-3 rounded-xl border border-border bg-card p-5">
							<Text className="text-display-3">Your pick</Text>
							<Text className="text-muted-foreground">
								Choose your time and filters, then tap Pick for me. Your
								suggestion will appear here.
							</Text>
						</View>
					)}
				</ScrollView>
			</View>
		);
	return (
		<ScrollView
			keyboardShouldPersistTaps="handled"
			contentContainerClassName="gap-5 py-5 pb-12"
		>
			{result ? outcome : controls}
		</ScrollView>
	);
}
