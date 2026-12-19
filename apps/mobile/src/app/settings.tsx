import {
	accountDeletionSyncCopy,
	authControllerMeQueryKey,
	authControllerPermissionsMutation,
	getAccountDeletionProgress,
	getAccountDeletionStatusMessage,
	getSessionToken,
	integrationNames,
	integrationSyncBusyRetry,
	isIntegrationSyncBusy,
	reviewsControllerListMyPublicationsOptions,
	type UserDto,
	usersControllerDeleteMyAccount,
	usersControllerGetMyAccountDeletionOptions,
	usersControllerGetMySettingsOptions,
	usersControllerResetOnboardingMutation,
	usersControllerUpdateMySettingsMutation,
} from "@opnshelf/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { nativeApplicationVersion } from "expo-application";
import { Link, router, Stack, useFocusEffect } from "expo-router";
import * as Updates from "expo-updates";
import {
	AlertTriangle,
	ArrowLeftRight,
	Bell,
	ChevronRight,
	CircleHelp,
	Compass,
	type LucideIcon,
	MessageSquare,
	PlugZap,
	RotateCcw,
	ShieldCheck,
	SlidersHorizontal,
	Smartphone,
	Trash2,
	UserCog,
	UserPen,
	UserRound,
} from "lucide-react-native";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ActivityIndicator,
	AppState,
	Pressable,
	ScrollView,
	Switch,
	View,
} from "react-native";
import { ConfettiSetting } from "@/components/settings/confetti-setting";
import { IntegrationsSection } from "@/components/settings/IntegrationsSection";
import { IntegrationPermissionRow } from "@/components/settings/integration-permission-row";
import { NotificationPreferences } from "@/components/settings/NotificationPreferences";
import { PrivacySection } from "@/components/settings/privacy-section";
import { TimezonePicker } from "@/components/settings/TimezonePicker";
import { replayWelcomeTour } from "@/components/tour/WelcomeTour";
import { Button } from "@/components/ui/button";
import { CountryPicker } from "@/components/ui/country-picker";
import { useDialog } from "@/components/ui/dialog";
import { Screen } from "@/components/ui/screen";
import { ListRowsSkeleton } from "@/components/ui/skeletons";
import { ErrorState } from "@/components/ui/states";
import {
	StreamingServicePicker,
	toggleService,
} from "@/components/ui/streaming-service-picker";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { beginHandoff } from "@/lib/auth-handoff";
import { createCoalescedSaver, sameIdSet } from "@/lib/coalesced-save";
import { useFeedback } from "@/lib/feedback";
import { forgetAccount } from "@/lib/recent-accounts";
import type { ThemePreference } from "@/lib/theme-context";
import { useTheme } from "@/lib/theme-context";
import {
	isAccountDeletionRunning,
	useAccountDeletionJob,
} from "@/lib/use-account-deletion";
import { usePaneWidth, useWideLayout } from "@/lib/use-wide-layout";
import { useThemeColors } from "@/theme/colors";

/** Amber primary used for active switches + selected radios. */

/** Section card wrapper, matching the web settings `card` sections. */
function SettingsSection({
	title,
	description,
	icon,
	children,
}: {
	title: string;
	description?: string;
	icon?: React.ReactNode;
	children: React.ReactNode;
}) {
	return (
		<View className="gap-4 rounded-xl border border-border bg-card p-4">
			<View className="gap-1">
				<View className="flex-row items-center gap-2">
					{icon}
					<Text className="font-display-semibold text-foreground text-lg">
						{title}
					</Text>
				</View>
				{description ? (
					<Text className="text-muted-foreground text-sm leading-5">
						{description}
					</Text>
				) : null}
			</View>
			{children}
		</View>
	);
}

/** "v1.0.0 · production · update 019f40cf" once an OTA update is running, or
 * "v1.0.0 · embedded" for the build's own bundle (also what dev/Expo Go shows,
 * since `Updates.isEnabled` is false there).
 *
 * The update channel is named: `preview` and the store build carry the same
 * version, so without it there is nothing on screen to tell a tester which one
 * they are looking at. `Updates.channel` is null on a dev build. */
function formatVersionLine(): string {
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

const APPEARANCE_OPTIONS: { value: ThemePreference; label: string }[] = [
	{ value: "system", label: "System" },
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
];

/** Segmented pill row to pick the app appearance preference. */
function AppearanceSetting() {
	const { preference, setPreference } = useTheme();
	return (
		<View className="flex-row gap-2">
			{APPEARANCE_OPTIONS.map((option) => {
				const selected = preference === option.value;
				return (
					<Pressable
						key={option.value}
						onPress={() => setPreference(option.value)}
						className={
							selected
								? "flex-1 items-center rounded-lg border border-primary bg-primary/10 px-3 py-2.5"
								: "flex-1 items-center rounded-lg border border-border px-3 py-2.5"
						}
					>
						<Text
							className={
								selected
									? "font-semibold text-accent-text text-sm"
									: "font-medium text-foreground text-sm"
							}
						>
							{option.label}
						</Text>
					</Pressable>
				);
			})}
		</View>
	);
}

/** Sign out is reversible, so it stays a neutral outline button. */
function SignOutButton() {
	const { signOut } = useAuth();
	const [isSigningOut, setIsSigningOut] = useState(false);

	const handleSignOut = async () => {
		if (isSigningOut) {
			return;
		}
		setIsSigningOut(true);
		try {
			await signOut();
		} finally {
			setIsSigningOut(false);
		}
	};

	return (
		<Button
			label="Sign out"
			variant="secondary"
			loading={isSigningOut}
			onPress={handleSignOut}
		/>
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

const SETTINGS_TITLES: Record<SettingsCategory, string> = {
	profile: "Profile",
	preferences: "Preferences",
	privacy: "Privacy",
	notifications: "Notifications",
	connections: "Connections",
	integrations: "Integrations",
	account: "Account",
	help: "Help",
};

/** Shared implementation for the focused settings category routes. */
export function SettingsCategoryScreen({
	section,
}: {
	section: SettingsCategory;
}) {
	const colors = useThemeColors();
	const { showDialog } = useDialog();
	const { user, signOut, runAuthorizationUrl } = useAuth();
	const { open: openFeedback } = useFeedback();
	const toast = useToast();
	const queryClient = useQueryClient();
	const resetOnboarding = useMutation({
		mutationKey: ["users", "me", "onboarding", "reset"],
		...usersControllerResetOnboardingMutation(),
		onSuccess: async () => {
			await queryClient.cancelQueries({ queryKey: authControllerMeQueryKey() });
			queryClient.setQueryData<UserDto>(authControllerMeQueryKey(), (old) =>
				old
					? { ...old, onboardingCompletedAt: null, needsOnboarding: true }
					: old,
			);
			router.replace("/onboarding");
		},
		onError: () => toast.error("Could not reset onboarding. Please try again."),
	});
	// Settings (timezone / time format / watch country / reviews target). Same
	// query the web settings page reads.
	const {
		data: settings,
		isLoading: settingsLoading,
		isError: settingsError,
	} = useQuery({
		...usersControllerGetMySettingsOptions(),
		enabled: !!user && (section === "preferences" || section === "connections"),
	});

	const updateSettingsMutation = useMutation({
		mutationKey: ["users", "me", "settings", "update"],
		...usersControllerUpdateMySettingsMutation(),
		onSuccess: () => {
			toast.success("Settings updated");
			queryClient.invalidateQueries({
				queryKey: usersControllerGetMySettingsOptions().queryKey,
			});
		},
		onError: (error) =>
			toast.error(
				error instanceof Error ? error.message : "Failed to update settings",
			),
	});

	const permissionChangeMutation = useMutation({
		mutationKey: ["auth", "permissions", "change"],
		...authControllerPermissionsMutation(),
		onSuccess: async (result) => {
			await runAuthorizationUrl(result.authorizationUrl);
		},
		onError: (error) =>
			toast.error(
				error instanceof Error
					? error.message
					: "Could not start the permission change",
			),
	});

	const requestPermissionChange = async (
		integration: "blog" | "bluesky" | "spaces" | "watches",
		action: "connect" | "disconnect",
	) => {
		// Handoff code (ADR 0026): the challenge rides in the OAuth state so the
		// callback hands back a single-use code instead of the session id.
		const codeChallenge = (await beginHandoff()) ?? undefined;
		permissionChangeMutation.mutate({
			body: { integration, action, platform: "mobile", codeChallenge },
		});
	};

	// Blog-mirror publication (#118). Reviews are opnshelf-owned records; a
	// publication here is an *optional* blog to also mirror new reviews to. The
	// live picker — not the cached setting — is the source of truth at selection
	// time; the user can only pick a publication that exists in their own PDS.
	const {
		data: myPublications,
		isLoading: publicationsLoading,
		isError: publicationsError,
		isFetching: publicationsChecking,
		refetch: checkPublications,
	} = useQuery({
		...reviewsControllerListMyPublicationsOptions(),
		enabled: !!user && section === "connections",
	});
	useFocusEffect(
		useCallback(() => {
			if (!user || section !== "connections") return;
			void checkPublications({ cancelRefetch: false });
			let previousState = AppState.currentState;
			const subscription = AppState.addEventListener("change", (state) => {
				if (state === "active" && previousState !== "active") {
					void checkPublications({ cancelRefetch: false });
				}
				previousState = state;
			});
			return () => subscription.remove();
		}, [user, section, checkPublications]),
	);

	const storedPublicationUri = settings?.reviewsPublicationUri ?? null;

	const confirmPublicationService = (publication: {
		uri: string;
		name: string;
		url: string;
		service: "leaflet" | "offprint" | "pckt" | "unknown";
	}) => {
		const continueWithCompatibilityMode = () => {
			showDialog({
				title: "Choose the publication service",
				description:
					"If it isn't listed, we'll still mirror your reviews, but they may not display as expected.",
				actions: [
					{ label: "Cancel" },
					{
						label: "Leaflet",
						onPress: () =>
							updateSettingsMutation.mutate({
								body: {
									reviewsPublicationUri: publication.uri,
									reviewsMirrorFormat: "leaflet",
								},
							}),
					},
					{
						label: "Offprint",
						onPress: () =>
							updateSettingsMutation.mutate({
								body: {
									reviewsPublicationUri: publication.uri,
									reviewsMirrorFormat: "offprint",
								},
							}),
					},
					{
						label: "Pckt",
						onPress: () =>
							updateSettingsMutation.mutate({
								body: {
									reviewsPublicationUri: publication.uri,
									reviewsMirrorFormat: "pckt",
								},
							}),
					},
					{
						label: "Other or unknown",
						onPress: () =>
							updateSettingsMutation.mutate({
								body: {
									reviewsPublicationUri: publication.uri,
									reviewsMirrorFormat: "markdown",
								},
							}),
					},
				],
			});
		};

		if (publication.service === "unknown") {
			continueWithCompatibilityMode();
			return;
		}
		const mirrorFormat = publication.service;

		const serviceName =
			mirrorFormat === "leaflet"
				? "Leaflet"
				: mirrorFormat === "offprint"
					? "Offprint"
					: "Pckt";

		showDialog({
			title: `Is this a ${serviceName} publication?`,
			description: `We recognised ${publication.name} as ${serviceName}. Confirm to mirror your reviews there.`,
			actions: [
				{ label: "Cancel" },
				{
					label: `No, it isn't ${serviceName}`,
					onPress: continueWithCompatibilityMode,
				},
				{
					label: `Yes, this is ${serviceName}`,
					onPress: () =>
						updateSettingsMutation.mutate({
							body: {
								reviewsPublicationUri: publication.uri,
								reviewsMirrorFormat: mirrorFormat,
							},
						}),
				},
			],
		});
	};

	// D7 soft warning: the stored target is no longer present in the live list.
	const storedTargetMissing =
		storedPublicationUri !== null &&
		!publicationsLoading &&
		!publicationsError &&
		!myPublications?.items.some((pub) => pub.uri === storedPublicationUri);

	// Account deletion. The job itself lives on the server and is polled by
	// `useAccountDeletionJob` (also mounted at the app root, which renders the
	// blocking overlay), so it survives an app restart.
	const deletionJob = useAccountDeletionJob();

	const deleteAccountMutation = useMutation({
		mutationKey: ["users", "me", "account", "delete"],
		mutationFn: async ({
			deletePDSData,
			isCurrentSession,
		}: {
			deletePDSData: boolean;
			isCurrentSession: () => boolean;
		}) => {
			// TanStack may retry after a sync lock clears. Do not retry under a
			// replacement session or publish a result to that session's cache.
			if (!isCurrentSession()) throw new Error("Session changed");
			const { data } = await usersControllerDeleteMyAccount({
				body: { deletePDSData },
				throwOnError: true,
			});
			return data;
		},
		// A running sync can hold the account briefly; nothing is deleted until
		// it finishes, so wait for it instead of failing.
		...integrationSyncBusyRetry,
		onError: (error, { isCurrentSession }) => {
			if (isCurrentSession()) {
				toast.error(
					error instanceof Error ? error.message : "Failed to delete account",
				);
			}
		},
	});

	const runDeletion = async (deletePDSData: boolean) => {
		const token = getSessionToken();
		if (!token) return;
		const isCurrentSession = () => getSessionToken() === token;
		try {
			const job = await deleteAccountMutation.mutateAsync({
				deletePDSData,
				isCurrentSession,
			});
			if (!isCurrentSession()) return;
			if (!deletePDSData) {
				// Immediate deletion, no job returned (204).
				if (user) await forgetAccount(user.did);
				if (isCurrentSession()) await signOut();
				return;
			}
			// PDS deletion job started — let the shared query pick it up.
			const queryKey = usersControllerGetMyAccountDeletionOptions().queryKey;
			if (job) queryClient.setQueryData(queryKey, job);
			await queryClient.invalidateQueries({ queryKey });
		} catch {
			// Surfaced by the mutation's onError toast.
		}
	};

	// Two-step destructive confirmation mirroring the web dialog: first confirm
	// the irreversible delete, then ask whether to also wipe PDS data.
	const confirmDeleteAccount = () => {
		showDialog({
			title: "Delete your account?",
			description: `This action cannot be undone. All your data will be permanently removed. ${accountDeletionSyncCopy()}`,
			actions: [
				{ label: "Cancel" },
				{
					label: "Continue",
					variant: "destructive",
					onPress: () => {
						showDialog({
							title: "Also delete your records?",
							description:
								"Delete the records Opnshelf saved to your account's data store (your PDS)? This covers watch history, follows, lists, and list items.",
							actions: [
								{ label: "Cancel" },
								{
									label: "Keep them",
									onPress: () => void runDeletion(false),
								},
								{
									label: "Delete them",
									variant: "destructive",
									onPress: () => void runDeletion(true),
								},
							],
						});
					},
				},
			],
		});
	};

	const isDeleting = isAccountDeletionRunning(deletionJob);
	const deletionProgress = deletionJob
		? getAccountDeletionProgress(deletionJob)
		: null;
	const deletionMessage = deletionJob
		? getAccountDeletionStatusMessage(deletionJob)
		: "";

	const settingsBusy = updateSettingsMutation.isPending;
	const updateSettingsAsync = updateSettingsMutation.mutateAsync;
	const saveMyServices = useCallback(
		(streamingServiceIds: number[]) =>
			updateSettingsAsync({ body: { streamingServiceIds } }),
		[updateSettingsAsync],
	);

	return (
		<SettingsColumns section={section} locked={isDeleting}>
			<Stack.Screen
				options={{
					title: SETTINGS_TITLES[section],
					// While a PDS deletion job runs, lock the user on this screen:
					// hide the back button and disable the iOS swipe-back gesture.
					headerBackVisible: !isDeleting,
					gestureEnabled: !isDeleting,
				}}
			/>
			<Screen topInset={false}>
				<ScrollView
					className="flex-1"
					contentContainerClassName="gap-6 py-6"
					showsVerticalScrollIndicator={false}
				>
					{section === "profile" && user && (
						<View className="gap-1">
							<Text className="font-semibold text-foreground text-lg">
								{user.displayName ?? user.handle}
							</Text>
							<Text className="text-muted-foreground text-sm">
								@{user.handle}
							</Text>
						</View>
					)}

					{section === "profile" && (
						<View className="gap-3 rounded-xl border border-border bg-card p-4">
							<Text className="font-display-semibold text-foreground text-lg">
								Profile
							</Text>
							<Link href="/edit-profile" asChild>
								<Pressable className="flex-row items-center gap-3 rounded-lg border border-border bg-background-subtle p-3">
									<UserPen color={colors.mutedForeground} size={20} />
									<Text className="flex-1 font-medium text-foreground">
										Edit profile
									</Text>
									<ChevronRight color={colors.mutedForeground} size={18} />
								</Pressable>
							</Link>
						</View>
					)}

					{section === "help" && (
						<View className="gap-3 rounded-xl border border-border bg-card p-4">
							<Text className="font-display-semibold text-foreground text-lg">
								Welcome tour
							</Text>
							<Pressable
								onPress={replayWelcomeTour}
								accessibilityRole="button"
								className="flex-row items-center gap-3 rounded-lg border border-border bg-background-subtle p-3"
							>
								<Compass color={colors.mutedForeground} size={20} />
								<Text className="flex-1 font-medium text-foreground">
									Take the tour again
								</Text>
								<ChevronRight color={colors.mutedForeground} size={18} />
							</Pressable>
						</View>
					)}

					{section === "help" && (
						<View className="gap-3 rounded-xl border border-border bg-card p-4">
							<Text className="font-display-semibold text-foreground text-lg">
								Onboarding
							</Text>
							<Pressable
								accessibilityRole="button"
								accessibilityState={{
									disabled: resetOnboarding.isPending,
									busy: resetOnboarding.isPending,
								}}
								disabled={resetOnboarding.isPending}
								onPress={() => resetOnboarding.mutate({})}
								className="flex-row items-center gap-3 rounded-lg border border-border bg-background-subtle p-3"
							>
								<RotateCcw color={colors.mutedForeground} size={20} />
								<Text className="flex-1 font-medium text-foreground">
									{resetOnboarding.isPending
										? "Resetting onboarding…"
										: "Reset onboarding"}
								</Text>
								<ChevronRight color={colors.mutedForeground} size={18} />
							</Pressable>
						</View>
					)}

					{section === "privacy" && <PrivacySection />}
					{section === "preferences" && (
						<>
							<SettingsSection
								title="Appearance"
								description="Choose how Opnshelf looks. System follows your device."
							>
								<AppearanceSetting />
								<ConfettiSetting />
							</SettingsSection>

							{/* Time & Region */}
							<SettingsSection
								title="Time & Region"
								description="Choose how dates and times are displayed."
							>
								{settingsLoading ? (
									<View className="gap-5">
										<View className="gap-2">
											<View className="h-3.5 w-20 rounded bg-background-subtle" />
											<View className="h-11 w-full rounded-lg bg-background-subtle" />
										</View>
										<View className="flex-row items-center justify-between">
											<View className="gap-2">
												<View className="h-3.5 w-28 rounded bg-background-subtle" />
												<View className="h-2.5 w-40 rounded bg-background-subtle" />
											</View>
											<View className="h-6 w-11 rounded-full bg-background-subtle" />
										</View>
									</View>
								) : settingsError ? (
									<ErrorState message="Could not load your settings." />
								) : (
									<View className="gap-5">
										<View className="gap-2">
											<Text className="font-medium text-foreground text-sm">
												Timezone
											</Text>
											<TimezonePicker
												value={settings?.timezone}
												onChange={(timezone) =>
													updateSettingsMutation.mutate({
														body: { timezone },
													})
												}
												disabled={settingsBusy}
											/>
										</View>

										<View className="flex-row items-center justify-between">
											<View className="flex-1 pr-4">
												<Text className="font-medium text-foreground text-sm">
													24-hour time
												</Text>
												<Text className="text-muted-foreground text-sm">
													Display times in 24-hour format
												</Text>
											</View>
											<Switch
												value={settings?.timeFormat === "24h"}
												onValueChange={(checked) =>
													updateSettingsMutation.mutate({
														body: { timeFormat: checked ? "24h" : "12h" },
													})
												}
												disabled={settingsBusy}
												trackColor={{
													false: colors.borderStrong,
													true: colors.accent,
												}}
												thumbColor="#ffffff"
											/>
										</View>
									</View>
								)}
							</SettingsSection>
							{/* Streaming country */}
							<SettingsSection
								title="Streaming"
								description="Choose your country to see where movies and shows are available to watch."
							>
								{settingsLoading ? (
									<View className="gap-2">
										<View className="h-3.5 w-16 rounded bg-background-subtle" />
										<View className="h-11 w-full rounded-lg bg-background-subtle" />
									</View>
								) : settingsError ? (
									<ErrorState message="Could not load your settings." />
								) : (
									<View className="gap-2">
										<Text className="font-medium text-foreground text-sm">
											Country
										</Text>
										<CountryPicker
											value={settings?.watchCountry ?? "US"}
											onChange={(watchCountry) =>
												updateSettingsMutation.mutate({
													body: { watchCountry },
												})
											}
											disabled={settingsBusy}
										/>
										<Text className="mt-4 font-medium text-foreground text-sm">
											My services
										</Text>
										<Text className="text-muted-foreground text-sm">
											The streaming services you pay for. Used to show what you
											can watch on Up Next and Discover.
										</Text>
										<MyServicesField
											country={settings?.watchCountry ?? "US"}
											saved={settings?.streamingServiceIds ?? []}
											save={saveMyServices}
										/>
									</View>
								)}
							</SettingsSection>

							{/* Reviews */}
							<SettingsSection
								title="Reviews"
								description="Control how Spoiler Shields behave on reviews."
							>
								{settingsLoading ? (
									<View className="flex-row items-center justify-between">
										<View className="gap-2">
											<View className="h-3.5 w-40 rounded bg-background-subtle" />
											<View className="h-2.5 w-52 rounded bg-background-subtle" />
										</View>
										<View className="h-6 w-11 rounded-full bg-background-subtle" />
									</View>
								) : settingsError ? (
									<ErrorState message="Could not load your settings." />
								) : (
									<View className="flex-row items-center justify-between">
										<View className="flex-1 pr-4">
											<Text className="font-medium text-foreground text-sm">
												Always show spoiler content
											</Text>
											<Text className="text-muted-foreground text-sm">
												Skip the spoiler covers on reviews
											</Text>
										</View>
										<Switch
											value={settings?.alwaysShowSpoilers ?? false}
											onValueChange={(checked) =>
												updateSettingsMutation.mutate({
													body: { alwaysShowSpoilers: checked },
												})
											}
											disabled={settingsBusy}
											trackColor={{
												false: colors.borderStrong,
												true: colors.accent,
											}}
											thumbColor="#ffffff"
										/>
									</View>
								)}
							</SettingsSection>
						</>
					)}

					{section === "integrations" && <IntegrationsSection />}

					{section === "notifications" && (
						<SettingsSection
							title="Delivery"
							description="Choose the updates Opnshelf sends to your device and email."
						>
							<NotificationPreferences />
						</SettingsSection>
					)}

					{section === "connections" && (
						<>
							<SettingsSection
								title="Blog mirror"
								description="Your reviews always live on Opnshelf. Optionally also mirror new reviews to one of your own blogs."
							>
								{settings?.blogIntegrationEnabled ||
								myPublications?.items.some(
									(pub) => pub.uri === storedPublicationUri,
								) ? (
									<IntegrationPermissionRow
										integration="blog"
										name="Blog mirroring"
										description="Allow Opnshelf to publish and update Review mirrors in the selected publication."
										connected={settings?.blogIntegrationEnabled ?? false}
										disabled={permissionChangeMutation.isPending}
										onConfirm={(action) =>
											requestPermissionChange("blog", action)
										}
									/>
								) : (
									<Text className="text-muted-foreground text-sm leading-5">
										{myPublications?.items.length === 0
											? "Create a publication in a Standard.site-compatible app using this account, then return here to connect Blog mirroring."
											: "Choose a publication to connect Blog mirroring."}
									</Text>
								)}

								{storedTargetMissing && (
									<View className="flex-row items-start gap-2 rounded-lg border border-primary/40 bg-primary/10 p-3">
										<AlertTriangle color={colors.accent} size={16} />
										<Text className="flex-1 text-foreground text-sm leading-5">
											The blog you selected is no longer available on your
											account. New reviews still mirror to it, but you may want
											to choose another below.
										</Text>
									</View>
								)}

								{publicationsLoading ? (
									<ListRowsSkeleton rows={2} />
								) : publicationsError ? (
									<Text className="text-muted-foreground text-sm">
										Could not load your publications right now.
									</Text>
								) : (
									<View className="gap-2">
										{(myPublications?.items ?? []).map((pub) => {
											const checked = storedPublicationUri === pub.uri;
											return (
												<Pressable
													key={pub.uri}
													disabled={settingsBusy}
													onPress={() => confirmPublicationService(pub)}
													className={
														checked
															? "flex-row items-center gap-3 rounded-lg border border-primary bg-primary/10 p-3"
															: "flex-row items-center gap-3 rounded-lg border border-border p-3"
													}
													style={{ opacity: settingsBusy ? 0.6 : 1 }}
												>
													<View
														className={
															checked
																? "size-5 items-center justify-center rounded-full border-2 border-primary"
																: "size-5 items-center justify-center rounded-full border-2 border-border"
														}
													>
														{checked ? (
															<View className="size-2.5 rounded-full bg-primary" />
														) : null}
													</View>
													<View className="flex-1">
														<Text
															className="font-medium text-foreground text-sm"
															numberOfLines={1}
														>
															{pub.name}
														</Text>
														<Text
															className="text-muted-foreground text-xs"
															numberOfLines={1}
														>
															{pub.url}
														</Text>
													</View>
												</Pressable>
											);
										})}
										{settings?.blogIntegrationEnabled && (
											<Text className="pt-1 text-muted-foreground text-xs leading-5">
												Disconnect above to stop mirroring. Your publication
												choice stays saved for reconnection.
											</Text>
										)}
									</View>
								)}
								<View className="self-start">
									<Button
										label={
											publicationsChecking
												? "Checking…"
												: "Check for publications"
										}
										variant="secondary"
										size="sm"
										disabled={publicationsChecking}
										onPress={() =>
											void checkPublications({ cancelRefetch: false })
										}
									/>
								</View>
							</SettingsSection>

							<SettingsSection
								title="Bluesky Cross-posts"
								description="Connect once, then choose which Reviews should also appear on Bluesky when you publish them."
							>
								<IntegrationPermissionRow
									integration="bluesky"
									name="Bluesky Cross-posts"
									description="Allow Opnshelf to post to Bluesky for Reviews you explicitly select."
									connected={settings?.blueskyCrossPostEnabled ?? false}
									disabled={permissionChangeMutation.isPending}
									onConfirm={(action) =>
										requestPermissionChange("bluesky", action)
									}
								/>
							</SettingsSection>
						</>
					)}

					{section === "help" && (
						<View className="gap-3 rounded-xl border border-border bg-card p-4">
							<Text className="font-display-semibold text-foreground text-lg">
								Feedback
							</Text>
							<Pressable
								onPress={openFeedback}
								className="flex-row items-center gap-3 rounded-lg border border-border bg-background-subtle p-3"
							>
								<MessageSquare color={colors.mutedForeground} size={20} />
								<Text className="flex-1 font-medium text-foreground">
									Report a bug or send feedback
								</Text>
								<ChevronRight color={colors.mutedForeground} size={18} />
							</Pressable>
							<Text className="text-muted-foreground text-xs leading-5">
								Tip: shake your phone anywhere in the app to send feedback.
							</Text>
						</View>
					)}

					{section === "account" && (
						<>
							<Link href="/devices" asChild>
								<Pressable className="flex-row items-center gap-3 rounded-xl border border-border bg-card p-4">
									<Smartphone color={colors.mutedForeground} size={20} />
									<Text className="flex-1 font-medium text-foreground">
										Devices
									</Text>
									<ChevronRight color={colors.mutedForeground} size={18} />
								</Pressable>
							</Link>
							{/* Sign out — reversible, so a neutral outline; red stays reserved
							    for the irreversible Delete Account below. Same order as
							    the Web App: Devices, Sign out, Danger Zone. */}
							<SignOutButton />
							<View className="gap-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
								<View className="gap-1">
									<Text className="font-display-semibold text-destructive text-lg">
										Danger Zone
									</Text>
									<Text className="text-destructive/80 text-sm leading-5">
										Permanently delete your account and all associated data.{" "}
										{accountDeletionSyncCopy()}
									</Text>
								</View>

								{isDeleting && deletionJob ? (
									<View className="gap-3">
										<View className="flex-row items-center gap-2">
											<ActivityIndicator
												size="small"
												color={colors.destructive}
											/>
											<Text className="flex-1 font-medium text-destructive text-sm">
												{deletionMessage}
											</Text>
										</View>
										{deletionProgress !== null && (
											<View className="h-2 w-full overflow-hidden rounded-full bg-destructive/20">
												<View
													className="h-full rounded-full bg-destructive"
													style={{ width: `${deletionProgress}%` }}
												/>
											</View>
										)}
									</View>
								) : deletionJob?.status === "failed" ? (
									<View className="gap-3">
										<Text className="text-destructive text-sm">
											{deletionJob.lastError ?? "Account deletion failed."}
										</Text>
										<Button
											label="Retry"
											variant="destructive"
											loading={deleteAccountMutation.isPending}
											onPress={confirmDeleteAccount}
										/>
									</View>
								) : (
									<View className="gap-2">
										<Button
											label="Delete Account"
											variant="destructive"
											loading={deleteAccountMutation.isPending}
											leading={<Trash2 color={colors.destructive} size={18} />}
											onPress={confirmDeleteAccount}
										/>
										{deleteAccountMutation.isPending &&
											isIntegrationSyncBusy(
												deleteAccountMutation.failureReason,
											) && (
												<Text
													accessibilityLiveRegion="polite"
													className="text-muted-foreground text-sm"
												>
													Waiting for the current sync to finish…
												</Text>
											)}
									</View>
								)}
							</View>

							<Text className="text-center text-muted-foreground text-xs">
								{formatVersionLine()}
							</Text>
						</>
					)}
				</ScrollView>
			</Screen>
			{/* The blocking overlay during PDS deletion lives at the app root
			    (AccountDeletionGate), so it also shows after an app restart. */}
		</SettingsColumns>
	);
}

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

function SettingsColumns({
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
	if (!wide || locked) return children;
	return (
		<View style={{ flex: 1, flexDirection: "row", gap: 24 }}>
			<View style={{ width: primaryWidth }}>
				<SettingsNavigation active={SETTINGS_TITLES[section]} />
			</View>
			<View style={{ flex: 1, minWidth: 0 }}>{children}</View>
		</View>
	);
}

function SettingsNavigation({ active }: { active?: string }) {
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
					{SETTINGS_AREAS.map(({ href, label, description, Icon }, index) => (
						<Link key={href} href={href} replace={!!active} asChild>
							<Pressable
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
						</Link>
					))}
				</View>
				{/* Sign out sits on the Settings index so it is one tap from the
				    list, not buried under Account (#769). The Account pane already
				    shows it, so the wide layout skips this copy there. A guest who
				    deep-links here has no session to end. */}
				{user && active !== SETTINGS_TITLES.account && (
					<View className="pt-5">
						<SignOutButton />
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

/** The settings index is deliberately a short catalogue, not a control panel. */
export default function SettingsScreen() {
	return (
		<>
			<Stack.Screen options={{ title: "Settings" }} />
			<SettingsNavigation />
		</>
	);
}

/**
 * My Services in Settings saves on every toggle. The chosen set lives in
 * local state and writes go through a coalescing queue: one request at a
 * time, always carrying the full latest set, so quick toggles cannot race
 * each other. The server copy only overwrites local state once nothing is
 * in flight, so a refetch cannot undo a toggle that is still saving.
 */
function MyServicesField({
	country,
	saved,
	save,
}: {
	country: string;
	saved: number[];
	save: (ids: number[]) => Promise<unknown>;
}) {
	const [selected, setSelected] = useState<number[]>(saved);
	const saver = useMemo(() => createCoalescedSaver(save, sameIdSet), [save]);
	// Latest local set, independent of the render cycle, so toggles that
	// arrive before a re-render still build on each other.
	const latest = useRef(selected);
	useEffect(() => {
		if (!saver.isDirty()) {
			latest.current = saved;
			setSelected(saved);
		}
	}, [saved, saver]);
	return (
		<StreamingServicePicker
			country={country}
			value={selected}
			onToggle={(id) => {
				latest.current = toggleService(latest.current, id);
				setSelected(latest.current);
				saver.submit(latest.current);
			}}
		/>
	);
}
