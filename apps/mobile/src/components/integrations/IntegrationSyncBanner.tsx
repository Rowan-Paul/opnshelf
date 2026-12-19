import {
	INTEGRATIONS,
	integrationBanner,
	integrationCatchUpMessage,
	integrationKey,
} from "@opnshelf/api";
import { useQueries } from "@tanstack/react-query";
import { Link, usePathname } from "expo-router";
import { AlertTriangle } from "lucide-react-native";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import {
	SafeAreaInsetsContext,
	useSafeAreaInsets,
} from "react-native-safe-area-context";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/lib/auth-context";
import { isUpdateBannerSuppressed } from "@/lib/update-banner-routes";
import { useThemeColors } from "@/theme/colors";
/** Strip above the root navigator for whichever integration needs attention. */
export function IntegrationSyncBanner({ children }: { children: ReactNode }) {
	const colors = useThemeColors();
	const insets = useSafeAreaInsets();
	const { isAuthenticated, user } = useAuth();
	const pathname = usePathname();
	const showBanner =
		isAuthenticated &&
		!user?.needsEmailVerification &&
		!user?.needsOnboarding &&
		!isUpdateBannerSuppressed(pathname);
	// Shares each Integration's status cache, so Settings changes show up here at once.
	const statuses = useQueries({
		queries: INTEGRATIONS.map((integration) => ({
			queryKey: [...integrationKey(integration), "status"],
			queryFn: ({ signal }: { signal: AbortSignal }) =>
				integration.api.status(signal),
			enabled: isAuthenticated,
			refetchInterval: (query: {
				state: { data?: Awaited<ReturnType<typeof integration.api.status>> };
			}) =>
				query.state.data?.status === "active" ||
				integrationCatchUpMessage(query.state.data, integration.name)
					? 5000
					: (false as const),
		})),
	});
	const banner = showBanner
		? integrationBanner(statuses.map((status) => status.data))
		: null;
	const progress = banner?.progress;
	const alreadyOnDetails =
		banner != null &&
		pathname.replace(/\/$/, "") === `/integrations/${banner.integration.id}`;
	const Surface = alreadyOnDetails ? View : Pressable;
	const strip = banner && (
		<Surface
			className={`border-b pb-2 ${banner.error ? "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950" : "border-border bg-background-subtle"}`}
			style={{
				paddingTop: insets.top + 4,
				paddingLeft: insets.left + 16,
				paddingRight: insets.right + 16,
			}}
		>
			<View className="flex-row items-center gap-2">
				{banner.error ? (
					<AlertTriangle color={colors.warning} size={17} />
				) : progress === undefined ? (
					<ActivityIndicator size="small" color={colors.accent} />
				) : null}
				<Text
					className={`flex-1 text-sm leading-5 ${banner.error ? "text-amber-950 dark:text-amber-100" : "text-muted-foreground"}`}
				>
					{banner.message}.{!alreadyOnDetails && " View details."}
				</Text>
				{progress !== undefined && (
					<Text className="font-semibold text-foreground text-sm">
						{progress}%
					</Text>
				)}
			</View>
			{progress !== undefined && (
				<View
					accessibilityLabel={`${banner.integration.name} catch-up progress`}
					accessibilityRole="progressbar"
					accessibilityValue={{ min: 0, max: 100, now: progress }}
					className="mt-1 h-1 overflow-hidden rounded-full bg-border"
				>
					<View
						className="h-full rounded-full bg-accent"
						style={{ width: `${progress}%` }}
					/>
				</View>
			)}
		</Surface>
	);
	return (
		<View className="flex-1 bg-background">
			{banner &&
				(alreadyOnDetails ? (
					strip
				) : (
					<Link
						href={{
							pathname: "/integrations/[provider]",
							params: { provider: banner.integration.id },
						}}
						asChild
					>
						{strip}
					</Link>
				))}
			<SafeAreaInsetsContext.Provider
				value={banner ? { ...insets, top: 0 } : insets}
			>
				{children}
			</SafeAreaInsetsContext.Provider>
		</View>
	);
}
