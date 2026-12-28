import "../global.css";

import { useFonts } from "expo-font";
import { Stack, usePathname } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef } from "react";
import { AccountDeletionGate } from "@/components/AccountDeletionGate";
import { AppHeader } from "@/components/AppHeader";
import { AchievementUnlocks } from "@/components/achievements/AchievementUnlocks";
import {
	DockClearFrame,
	WatchingDockLayout,
} from "@/components/detail/WatchingDock";
import { Providers } from "@/components/Providers";
import { WelcomeTour } from "@/components/tour/WelcomeTour";
import { initializeApiClient } from "@/lib/api";
import { env } from "@/lib/env";
import { PickForMeIntentBridge } from "@/lib/pick-for-me-intent-bridge";
import { noteCurrentPathname, posthog } from "@/lib/posthog";
import { PushNotificationBridge } from "@/lib/push-notification-bridge";
import { useTheme } from "@/lib/theme-context";
import { setWidgetApiUrl } from "../../modules/widget-bridge";

SplashScreen.preventAutoHideAsync();

export const unstable_settings = { anchor: "(tabs)" };

/** Manual screen tracking for Expo Router + PostHog. */
function useScreenTracking() {
	const pathname = usePathname();
	const screenSection = pathname.split("/")[1] || "home";
	const previous = useRef<string | undefined>(undefined);

	useEffect(() => noteCurrentPathname(pathname), [pathname]);

	useEffect(() => {
		if (previous.current !== screenSection) {
			posthog?.screen(screenSection, {
				previous_screen: previous.current ?? null,
			});
			previous.current = screenSection;
		}
	}, [screenSection]);
}

export default function RootLayout() {
	// One family per weight: the font tokens in global.css, Markdown and
	// ProviderButtons reference these names directly.
	const [fontsLoaded] = useFonts({
		TimelessSans: require("../../assets/fonts/TimelessSans-Regular.ttf"),
		"TimelessSans-Italic": require("../../assets/fonts/TimelessSans-RegularItalic.ttf"),
		"TimelessSans-Medium": require("../../assets/fonts/TimelessSans-Medium.ttf"),
		"TimelessSans-Semibold": require("../../assets/fonts/TimelessSans-Semibold.ttf"),
		"TimelessSans-Bold": require("../../assets/fonts/TimelessSans-Bold.ttf"),
	});

	useEffect(() => {
		initializeApiClient();
		// The Home-Screen Widget fetches the public profile endpoint itself, so
		// it needs the build-time API origin handed over once at startup.
		setWidgetApiUrl(env.apiUrl);
	}, []);

	useEffect(() => {
		if (fontsLoaded) {
			SplashScreen.hideAsync();
		}
	}, [fontsLoaded]);

	if (!fontsLoaded) {
		return null;
	}

	return (
		<Providers>
			<PushNotificationBridge />
			<PickForMeIntentBridge />
			<ScreenTracker />
			{/* Above the navigator so a downloaded OTA update is announced on every
			    screen, not just the tabs; hidden on the auth/onboarding routes. */}
			<WatchingDockLayout>
				{/* Custom `header` replaces the platform-native header on every screen
			    with headerShown: true, so iOS and Android render the same bar. */}
				<Stack
					screenLayout={({ children, route }) =>
						route.name === "(tabs)" ? (
							children
						) : (
							<DockClearFrame>{children}</DockClearFrame>
						)
					}
					screenOptions={{
						headerShown: false,
						header: (props) => <AppHeader {...props} />,
					}}
				>
					<Stack.Screen name="(tabs)" />
					<Stack.Screen name="social/find" options={{ headerShown: true }} />
					<Stack.Screen
						name="social/circles/index"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="social/circles/[circleId]"
						options={{ headerShown: true }}
					/>
					<Stack.Screen name="login" />
					<Stack.Screen name="auth/complete" />
					<Stack.Screen name="signup" />
					<Stack.Screen name="verify-email" />
					<Stack.Screen name="onboarding" />
					<Stack.Screen name="changelogs" options={{ presentation: "modal" }} />
					<Stack.Screen name="settings" options={{ headerShown: true }} />
					<Stack.Screen
						name="settings/privacy"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="settings/preferences"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="settings/notifications"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="settings/connections"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="settings/integrations"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="settings/account"
						options={{ headerShown: true }}
					/>
					<Stack.Screen name="settings/help" options={{ headerShown: true }} />
					<Stack.Screen name="edit-profile" options={{ headerShown: true }} />
					<Stack.Screen name="calendar" options={{ headerShown: true }} />
					<Stack.Screen
						name="pick-for-me/index"
						options={{ headerShown: true, title: "Pick for me" }}
					/>
					<Stack.Screen
						name="pick-for-me/result"
						options={{ headerShown: true, title: "Your pick" }}
					/>
					<Stack.Screen name="trakt-sync" options={{ headerShown: true }} />
					<Stack.Screen
						name="integrations/[provider]"
						options={{ headerShown: true }}
						// On Android a provider's sign-in return arrives as a link to
						// this screen. Reuse the one already open for that Integration
						// instead of stacking a second copy on top of it.
						dangerouslySingular={(_name, params) => String(params.provider)}
					/>
					<Stack.Screen
						name="integrations/[provider]/attention"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="letterboxd-transfer"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="atstore-review"
						options={{
							presentation: "formSheet",
							sheetAllowedDetents: [0.75, 1],
							sheetGrabberVisible: true,
							contentStyle: { backgroundColor: "transparent" },
						}}
					/>
					<Stack.Screen
						name="profile/[handle]"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="profile/[handle]/shelf"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="profile/[handle]/up-next"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="profile/[handle]/achievements"
						options={{ headerShown: true }}
					/>
					<Stack.Screen name="profile/[handle]/year/[year]" />
					<Stack.Screen
						name="profile/[handle]/reviews"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="profile/[handle]/connections"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="profile/[handle]/lists/index"
						options={{ headerShown: true }}
					/>
					<Stack.Screen
						name="profile/[handle]/lists/[slug]"
						options={{ headerShown: true }}
					/>
					<Stack.Screen name="movies/[id]/[name]/index" />
					<Stack.Screen name="people/[id]/[name]" />
					<Stack.Screen name="shows/[id]/[name]/index" />
					<Stack.Screen name="shows/[id]/[name]/seasons/[seasonNumber]/index" />
					<Stack.Screen name="shows/[id]/[name]/seasons/[seasonNumber]/episodes/[episodeNumber]/index" />
				</Stack>
			</WatchingDockLayout>
			<AchievementUnlocks />
			<AccountDeletionGate />
			{/* Above the tabs: the tour walks the user across them and has to
			    survive each navigation (ADR 0024). */}
			<WelcomeTour />
			<ThemedStatusBar />
		</Providers>
	);
}

/** StatusBar style follows the effective theme scheme from the context. */
function ThemedStatusBar() {
	const { scheme } = useTheme();
	return <StatusBar style={scheme === "dark" ? "light" : "dark"} />;
}

function ScreenTracker() {
	useScreenTracking();
	return null;
}
