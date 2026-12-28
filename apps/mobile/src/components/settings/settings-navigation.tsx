import { integrationNames } from "@opnshelf/api";
import { nativeApplicationVersion } from "expo-application";
import { Link } from "expo-router";
import * as Updates from "expo-updates";
import {
	ArrowLeftRight,
	Bell,
	ChevronRight,
	CircleHelp,
	LogOut,
	type LucideIcon,
	PlugZap,
	ShieldCheck,
	SlidersHorizontal,
	UserCog,
	UserRound,
} from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { useDialog } from "@/components/ui/dialog";
import { Screen } from "@/components/ui/screen";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/lib/auth-context";
import { PANE_SWITCH_PARAMS } from "@/lib/settings-pane-screen";
import { usePaneWidth, useWideLayout } from "@/lib/use-wide-layout";
import { useThemeColors } from "@/theme/colors";

/** "v1.0.0 · production · update 019f40cf" once an OTA update is running, or
 * "v1.0.0 · embedded" for the build's own bundle (also what dev/Expo Go shows,
 * since `Updates.isEnabled` is false there).
 *
 * The update channel is named: `preview` and the store build carry the same
 * version, so without it there is nothing on screen to tell a tester which one
 * they are looking at. `Updates.channel` is null on a dev build. */
export function formatVersionLine(): string {
	const version = nativeApplicationVersion ?? "?";
	const parts = [`v${version}`];
	if (Updates.channel) {
		parts.push(Updates.channel);
	}
	if (!Updates.isEnabled || !Updates.updateId) {
		parts.push("embedded");
		return parts.join(" · ");
	}
	parts.push(`update ${Updates.updateId.slice(0, 8)}`);
	return parts.join(" · ");
}

/** A settings row for use inside a card. Sign out is reversible, so the row and
 * its dialog stay neutral. It has no chevron because it opens no page. */
export function SignOutRow() {
	const { signOut } = useAuth();
	const { showDialog } = useDialog();
	const colors = useThemeColors();
	const [isSigningOut, setIsSigningOut] = useState(false);

	const handleSignOut = async () => {
		setIsSigningOut(true);
		try {
			await signOut();
		} finally {
			setIsSigningOut(false);
		}
	};

	const confirmSignOut = () =>
		showDialog({
			title: "Sign out of Opnshelf?",
			description: "You will need to sign in again on this device.",
			actions: [
				{ label: "Cancel" },
				{ label: "Sign out", onPress: () => void handleSignOut() },
			],
		});

	return (
		<Pressable
			accessibilityRole="button"
			accessibilityState={{ disabled: isSigningOut, busy: isSigningOut }}
			disabled={isSigningOut}
			onPress={confirmSignOut}
			className="flex-row items-center gap-3 p-4"
		>
			<LogOut color={colors.mutedForeground} size={20} />
			<Text className="flex-1 font-medium text-foreground">Sign out</Text>
			{isSigningOut && (
				<ActivityIndicator size="small" color={colors.mutedForeground} />
			)}
		</Pressable>
	);
}

export type SettingsCategory =
	| "profile"
	| "preferences"
	| "privacy"
	| "notifications"
	| "connections"
	| "integrations"
	| "account"
	| "help";

export const SETTINGS_TITLES: Record<SettingsCategory, string> = {
	profile: "Profile",
	preferences: "Preferences",
	privacy: "Privacy",
	notifications: "Notifications",
	connections: "Connections",
	integrations: "Integrations",
	account: "Account",
	help: "Help",
};

const SETTINGS_AREAS: {
	href:
		| "/edit-profile"
		| "/settings/preferences"
		| "/settings/privacy"
		| "/settings/notifications"
		| "/settings/connections"
		| "/settings/integrations"
		| "/settings/account"
		| "/settings/help";
	label: string;
	description: string;
	Icon: LucideIcon;
}[] = [
	{
		href: "/edit-profile",
		label: SETTINGS_TITLES.profile,
		description: "Name, photo and social links",
		Icon: UserRound,
	},
	{
		href: "/settings/preferences",
		label: SETTINGS_TITLES.preferences,
		description: "Appearance, time, streaming and reviews",
		Icon: SlidersHorizontal,
	},
	{
		href: "/settings/privacy",
		label: SETTINGS_TITLES.privacy,
		description: "Public and Private data",
		Icon: ShieldCheck,
	},
	{
		href: "/settings/notifications",
		label: SETTINGS_TITLES.notifications,
		description: "Mobile push and email notifications",
		Icon: Bell,
	},
	{
		href: "/settings/connections",
		label: SETTINGS_TITLES.connections,
		description: "Blog mirroring and Bluesky",
		Icon: PlugZap,
	},
	{
		href: "/settings/integrations",
		label: SETTINGS_TITLES.integrations,
		description: `Sync with ${integrationNames()}`,
		Icon: ArrowLeftRight,
	},
	{
		href: "/settings/account",
		label: SETTINGS_TITLES.account,
		description: "Devices, sign out and account deletion",
		Icon: UserCog,
	},
	{
		href: "/settings/help",
		label: SETTINGS_TITLES.help,
		description: "Onboarding, welcome tour and feedback",
		Icon: CircleHelp,
	},
];

export function SettingsColumns({
	children,
	section,
	locked,
}: {
	children: ReactNode;
	section: SettingsCategory;
	locked: boolean;
}) {
	const wide = useWideLayout();
	const primaryWidth = usePaneWidth();
	const showNavigation = wide && !locked;
	return (
		<View style={{ flex: 1, flexDirection: "row", gap: 24 }}>
			{showNavigation && (
				<View style={{ width: primaryWidth }}>
					<SettingsNavigation active={SETTINGS_TITLES[section]} />
				</View>
			)}
			<View style={{ flex: 1, minWidth: 0 }}>{children}</View>
		</View>
	);
}

export function SettingsNavigation({ active }: { active?: string }) {
	const colors = useThemeColors();
	const { user } = useAuth();
	return (
		<Screen topInset={false}>
			<ScrollView
				className="flex-1"
				contentContainerClassName="gap-1 py-6"
				showsVerticalScrollIndicator={false}
			>
				<Text className="pb-3 text-muted-foreground text-sm">
					Choose an area to manage.
				</Text>
				<View className="overflow-hidden rounded-xl border border-border bg-card">
					{SETTINGS_AREAS.map(({ href, label, description, Icon }, index) => {
						// Replacing the current profile route can remount its editor and
						// discard an unsaved draft. The selected row is not a link.
						const profileSelected =
							href === "/edit-profile" && label === active;
						const row = (
							<Pressable
								key={href}
								disabled={profileSelected}
								accessibilityState={{ selected: label === active }}
								className={`flex-row items-center gap-3 p-4 ${
									index > 0 ? "border-border border-t" : ""
								} ${label === active ? "bg-accent-subtle" : ""}`}
							>
								<Icon color={colors.mutedForeground} size={20} />
								<View className="flex-1 gap-0.5">
									<View className="flex-row items-center gap-2">
										<Text className="font-medium text-foreground">{label}</Text>
										{href === "/settings/privacy" && (
											<View className="rounded-md bg-primary/10 px-2 py-1">
												<Text className="font-semibold text-foreground text-xs">
													Alpha
												</Text>
											</View>
										)}
									</View>
									<Text className="text-muted-foreground text-sm">
										{description}
									</Text>
								</View>
								<ChevronRight color={colors.mutedForeground} size={18} />
							</Pressable>
						);
						return profileSelected ? (
							row
						) : (
							<Link
								key={href}
								href={
									active ? { pathname: href, params: PANE_SWITCH_PARAMS } : href
								}
								replace={!!active}
								asChild
							>
								{row}
							</Link>
						);
					})}
				</View>
				{/* Sign out sits on the Settings index so it is one tap from the
				    list, not buried under Account (#769). It stays put when the wide
				    layout shows Account beside it, so it never jumps between panes.
				    A guest who deep-links here has no session to end. */}
				{user && (
					<View className="mt-5 overflow-hidden rounded-xl border border-border bg-card">
						<SignOutRow />
					</View>
				)}
				<Text
					selectable
					className="pt-6 text-center text-muted-foreground text-xs"
				>
					{formatVersionLine()}
				</Text>
			</ScrollView>
		</Screen>
	);
}
