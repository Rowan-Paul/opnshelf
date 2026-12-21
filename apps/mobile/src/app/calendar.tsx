import type { ReleaseCalendarItemDto } from "@opnshelf/api";
import { Stack } from "expo-router";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { Temporal } from "temporal-polyfill";
import { CalendarMonth } from "@/components/calendar/CalendarMonth";
import {
	ReleaseRow,
	ReleaseRowSkeleton,
} from "@/components/calendar/ReleaseRow";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useReleaseCalendar } from "@/lib/use-release-calendar";
import { useThemeColors } from "@/theme/colors";

type CalendarView = "week" | "month";

const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

/** Monday-anchored start of the week containing `date`. */
function getWeekStart(date: Temporal.PlainDate): Temporal.PlainDate {
	return date.subtract({ days: date.dayOfWeek - 1 });
}

function formatRange(weekStart: Temporal.PlainDate): string {
	const end = weekStart.add({ days: 6 });
	const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
	return `${weekStart.toLocaleString(undefined, opts)} – ${end.toLocaleString(undefined, opts)}`;
}

function formatDayLabel(date: Temporal.PlainDate, isToday: boolean): string {
	if (isToday) return "Today";
	return date.toLocaleString(undefined, {
		weekday: "short",
		month: "short",
		day: "numeric",
	});
}

function releaseRowKey(release: ReleaseCalendarItemDto): string {
	return `${release.releaseKind}-${release.movieId ?? release.showId}-${release.seasonNumber ?? ""}-${release.episodeNumber ?? ""}-${release.releaseDate}`;
}

export default function CalendarScreen() {
	const themeColors = useThemeColors();
	const today = Temporal.Now.plainDateISO();
	const todayKey = today.toString();
	const [view, setView] = useState<CalendarView>("week");
	const [weekStart, setWeekStart] = useState(() => getWeekStart(today));
	const [monthStart, setMonthStart] = useState(() => today.with({ day: 1 }));
	const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);

	// Fetch a window that covers the visible range plus padding so adjacent
	// navigation is instant. Week view needs a fortnight; month view fetches the
	// surrounding months (matching the web calendar's 3-month window).
	const { startDate, endDate } = useMemo(() => {
		if (view === "month") {
			return {
				startDate: monthStart.subtract({ months: 1 }).toString(),
				endDate: monthStart.add({ months: 2 }).subtract({ days: 1 }).toString(),
			};
		}
		return {
			startDate: weekStart.subtract({ days: 7 }).toString(),
			endDate: weekStart.add({ days: 13 }).toString(),
		};
	}, [view, weekStart, monthStart]);

	const { data, isLoading, isError, isRefetching, refetch } =
		useReleaseCalendar(startDate, endDate);

	const refreshControl = (
		<RefreshControl
			refreshing={isRefetching}
			onRefresh={() => {
				void refetch();
			}}
			tintColor={themeColors.accent}
			colors={[themeColors.accent]}
		/>
	);

	const byDate = useMemo(() => {
		const map = new Map<string, ReleaseCalendarItemDto[]>();
		for (const item of data?.items ?? []) {
			const key = item.releaseDate.split("T")[0];
			const list = map.get(key);
			if (list) list.push(item);
			else map.set(key, [item]);
		}
		return map;
	}, [data]);

	const days = useMemo(
		() =>
			Array.from({ length: 7 }, (_, i) => {
				const date = weekStart.add({ days: i });
				const key = date.toString();
				return {
					date,
					key,
					releases: byDate.get(key) ?? [],
				};
			}),
		[weekStart, byDate],
	);

	const selectedDayReleases = selectedDayKey
		? (byDate.get(selectedDayKey) ?? [])
		: [];

	const goToToday = () => {
		const now = Temporal.Now.plainDateISO();
		setWeekStart(getWeekStart(now));
		setMonthStart(now.with({ day: 1 }));
		setSelectedDayKey(null);
	};

	const stepMonth = (delta: number) => {
		setMonthStart((m) => m.add({ months: delta }));
		setSelectedDayKey(null);
	};

	const headerTitle =
		view === "month"
			? `${MONTH_NAMES[monthStart.month - 1]} ${monthStart.year}`
			: formatRange(weekStart);

	return (
		<View className="flex-1 bg-background">
			<Stack.Screen
				options={{ headerShown: true, title: "Release Calendar" }}
			/>

			<View className="flex-row items-center justify-center gap-2 border-border border-b px-4 py-3">
				{(["week", "month"] as const).map((v) => {
					const active = view === v;
					return (
						<Pressable
							key={v}
							onPress={() => setView(v)}
							className={
								active
									? "rounded-full bg-primary px-4 py-1.5"
									: "rounded-full bg-background-subtle px-4 py-1.5"
							}
						>
							<Text
								className={
									active
										? "font-medium text-primary-foreground text-sm capitalize"
										: "font-medium text-muted-foreground text-sm capitalize"
								}
							>
								{v}
							</Text>
						</Pressable>
					);
				})}
			</View>

			<View className="flex-row items-center justify-between border-border border-b px-4 py-3">
				<Pressable
					hitSlop={8}
					onPress={() =>
						view === "month"
							? stepMonth(-1)
							: setWeekStart((w) => w.subtract({ days: 7 }))
					}
					className="h-10 w-10 items-center justify-center rounded-lg border border-border"
				>
					<ChevronLeft color={themeColors.mutedForeground} size={20} />
				</Pressable>
				<Pressable onPress={goToToday}>
					<Text className="text-center font-display-semibold text-base text-foreground">
						{headerTitle}
					</Text>
					<Text className="text-center text-muted-foreground text-xs">
						Go to today
					</Text>
				</Pressable>
				<Pressable
					hitSlop={8}
					onPress={() =>
						view === "month"
							? stepMonth(1)
							: setWeekStart((w) => w.add({ days: 7 }))
					}
					className="h-10 w-10 items-center justify-center rounded-lg border border-border"
				>
					<ChevronRight color={themeColors.mutedForeground} size={20} />
				</Pressable>
			</View>

			{isLoading ? (
				<View className="gap-2 px-4 py-4">
					{Array.from({ length: 4 }, (_, i) => i).map((i) => (
						<ReleaseRowSkeleton key={i} />
					))}
				</View>
			) : isError ? (
				<ErrorState message="Couldn't load the release calendar. Try again." />
			) : view === "month" ? (
				<ScrollView
					className="flex-1"
					contentContainerClassName="gap-4 px-4 py-4 pb-12"
					showsVerticalScrollIndicator={false}
					refreshControl={refreshControl}
				>
					<CalendarMonth
						monthDate={monthStart}
						byDate={byDate}
						selectedKey={selectedDayKey}
						onSelectDay={setSelectedDayKey}
					/>

					<View className="gap-2">
						<Text className="font-display-semibold text-base text-foreground">
							{selectedDayKey
								? formatDayLabel(
										Temporal.PlainDate.from(selectedDayKey),
										selectedDayKey === todayKey,
									)
								: "Releases"}
						</Text>
						{!selectedDayKey ? (
							<Text className="text-muted-foreground text-sm">
								Tap a day with releases to see what's coming out.
							</Text>
						) : selectedDayReleases.length === 0 ? (
							<Text className="text-muted-foreground text-sm">No releases</Text>
						) : (
							<View className="gap-2">
								{selectedDayReleases.map((release) => (
									<ReleaseRow key={releaseRowKey(release)} item={release} />
								))}
							</View>
						)}
					</View>
				</ScrollView>
			) : (
				<ScrollView
					className="flex-1"
					contentContainerClassName="gap-3 px-4 py-4 pb-12"
					showsVerticalScrollIndicator={false}
					refreshControl={refreshControl}
				>
					{days.map((day) => {
						const isToday = day.key === todayKey;
						// Empty days collapse to one quiet row so the days that actually
						// have releases stand out instead of drowning in "No releases".
						if (day.releases.length === 0) {
							return (
								<View
									key={day.key}
									className="flex-row items-center justify-between"
								>
									<Text
										className={
											isToday
												? "font-display font-medium text-accent-text text-sm"
												: "font-display font-medium text-muted-foreground text-sm"
										}
									>
										{formatDayLabel(day.date, isToday)}
									</Text>
									<Text className="text-muted-foreground text-xs">
										No releases
									</Text>
								</View>
							);
						}
						return (
							<View key={day.key} className="gap-2 pt-1">
								<Text
									className={
										isToday
											? "text-accent-text text-display-3"
											: "text-display-3 text-foreground"
									}
								>
									{formatDayLabel(day.date, isToday)}
								</Text>
								<View className="gap-2">
									{day.releases.map((release) => (
										<ReleaseRow key={releaseRowKey(release)} item={release} />
									))}
								</View>
							</View>
						);
					})}
				</ScrollView>
			)}
		</View>
	);
}
