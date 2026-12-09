import {
	authControllerMeOptions,
	authControllerResendVerificationMutation,
	authControllerVerifyEmailMutation,
	bringsIntegrationWatches,
	findIntegration,
	INTEGRATIONS,
	type IntegrationId,
	integrationKey,
	type UserDto,
	type UserProfileDto,
	usersControllerCompleteOnboarding,
	usersControllerDeleteMyAvatarMutation,
	usersControllerGetMySettingsOptions,
	usersControllerUpdateMyProfileMutation,
	usersControllerUpdateMySettingsMutation,
} from "@opnshelf/api";
import {
	useMutation,
	useQueries,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
	ArrowRight,
	Camera,
	CheckCircle,
	Loader2,
	MailCheck,
	User,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import CountrySelector from "#/components/CountrySelector";
import Logo from "#/components/Logo";
import { FollowSuggestionsStep } from "#/components/onboarding/FollowSuggestionsStep";
import { IntegrationsStep } from "#/components/onboarding/IntegrationsStep";
import { WatchedSwipeStep } from "#/components/onboarding/WatchedSwipeStep";
import { WelcomeStep } from "#/components/onboarding/WelcomeStep";
import StreamingServicePicker, {
	sameServices,
	toggleService,
} from "#/components/StreamingServicePicker";
import { NotificationEmailSection } from "#/components/settings/NotificationEmailSection";
import { PrivacySection } from "#/components/settings/PrivacySection";
import { usePermissionChangeResult } from "#/components/settings/use-settings-mutations";
import TimezoneSelector from "#/components/TimezoneSelector";
import { posthog } from "#/integrations/posthog/provider";
import { apiConfig } from "#/lib/api";
import { useAuth } from "#/lib/auth-context";
import { guessWatchCountry } from "#/lib/countries";
import {
	buildDisplayNameUpdate,
	extractErrorMessage,
	getResendLabel,
	markOnboardingCompleted,
	nextOnboardingStep,
	ONBOARDING_INTEGRATION,
	ONBOARDING_LETTERBOXD,
	type OnboardingStep,
	RESEND_COOLDOWN_SECONDS,
	resolveOnboardingCountry,
} from "#/lib/onboarding-steps";

export const Route = createFileRoute("/onboarding")({
	head: () => ({
		meta: [{ title: "Welcome | Opnshelf" }],
	}),
	component: OnboardingPage,
});

function OnboardingPage() {
	const { user, isAuthenticated, isLoading: authLoading } = useAuth();
	const navigate = useNavigate();
	// Leaving for an Integration (Trakt's sign-in, or the account server for
	// Popfeed write access) returns here and resumes at that Integration.
	const [resume] = useState<{
		open: IntegrationId | null;
		failed: IntegrationId | null;
	} | null>(() => {
		if (typeof window === "undefined") return null;
		const connection = new URLSearchParams(window.location.search).get(
			"connection",
		);
		const provider =
			findIntegration(
				new URLSearchParams(window.location.search).get("provider") ?? "trakt",
			)?.id ?? "trakt";
		if (connection)
			return {
				open: connection === "connected" ? provider : null,
				failed: connection === "failed" ? provider : null,
			};
		const left = findIntegration(
			sessionStorage.getItem(ONBOARDING_INTEGRATION) ?? "",
		);
		if (left) return { open: left.id, failed: null };
		// Back from the Letterboxd transfer page: same step, nothing open.
		return sessionStorage.getItem(ONBOARDING_LETTERBOXD)
			? { open: null, failed: null }
			: null;
	});
	useEffect(() => {
		if (!resume) return;
		sessionStorage.removeItem(ONBOARDING_INTEGRATION);
		sessionStorage.removeItem(ONBOARDING_LETTERBOXD);
		const url = new URL(window.location.href);
		if (!url.searchParams.has("connection")) return;
		url.searchParams.delete("connection");
		url.searchParams.delete("provider");
		window.history.replaceState(null, "", url.toString());
	}, [resume]);
	// A declined Popfeed grant comes back with ?permission=declined.
	usePermissionChangeResult(Boolean(resume));
	const [step, setStep] = useState<OnboardingStep>(() => {
		if (typeof window === "undefined") return "welcome";
		const search = new URLSearchParams(window.location.search);
		if (resume) return "integrations";
		return sessionStorage.getItem("opnshelf-privacy-choice") ||
			search.has("privacyAuthorization")
			? "privacy"
			: "welcome";
	});
	const [followedAnyone, setFollowedAnyone] = useState(false);
	const [watchesAdded, setWatchesAdded] = useState(0);
	const initialCheckDone = useRef(false);

	// Redirect unauthenticated users to login
	useEffect(() => {
		if (!authLoading && !isAuthenticated) {
			navigate({ to: "/login" });
		}
	}, [authLoading, isAuthenticated, navigate]);

	// Redirect already onboarded users to dashboard (only once after initial auth load)
	useEffect(() => {
		if (authLoading) return;
		if (initialCheckDone.current) return;
		initialCheckDone.current = true;
		if (isAuthenticated && !user?.needsOnboarding) {
			navigate({ to: "/" });
		}
	}, [authLoading, isAuthenticated, user?.needsOnboarding, navigate]);

	// Shares the Integrations step's cache, so a Sync enabled there is seen here.
	const integrationStatuses = useQueries({
		queries: INTEGRATIONS.map((integration) => ({
			queryKey: [...integrationKey(integration), "status"],
			queryFn: ({ signal }: { signal: AbortSignal }) =>
				integration.api.status(signal),
			enabled: isAuthenticated && !authLoading,
		})),
	});
	// Watch history already coming from an Integration makes the watched step
	// redundant.
	const skipWatched = integrationStatuses.some(({ data }) =>
		bringsIntegrationWatches(data),
	);

	// Every step hands off to its linear successor.
	const goToNextStep = () =>
		setStep((current) => {
			const next = nextOnboardingStep(current);
			return next === "watched" && skipWatched
				? nextOnboardingStep(next)
				: next;
		});

	if (authLoading) {
		return (
			<div className="container-app flex min-h-[calc(100vh-4rem)] items-center justify-center">
				<Loader2 className="size-8 animate-spin text-(--accent)" />
			</div>
		);
	}

	return (
		<div className="container-app flex min-h-[calc(100vh-4rem)] items-center justify-center py-12">
			<div className="w-full max-w-lg">
				{/* Gate: the account can't write any records (profile, lists) until
				    its email is verified, so this blocks every onboarding step until
				    it is. Verifying invalidates /auth/me, which re-renders this with
				    needsEmailVerification === false and falls through to the steps. */}
				{user?.needsEmailVerification ? (
					<VerifyEmailStep />
				) : (
					<>
						{step === "welcome" && <WelcomeStep onNext={goToNextStep} />}
						{step === "profile" && <ProfileStep onNext={goToNextStep} />}
						{step === "privacy" && (
							<PrivacySection onboarding onContinue={goToNextStep} />
						)}
						{step === "preferences" && (
							<PreferencesStep onNext={goToNextStep} />
						)}
						{step === "services" && <ServicesStep onNext={goToNextStep} />}
						{step === "notifications" && (
							<div className="card space-y-6 p-5 sm:p-7">
								<NotificationEmailSection onboarding />
								<button
									type="button"
									className="btn btn-primary w-full"
									onClick={goToNextStep}
								>
									Continue
								</button>
							</div>
						)}
						{step === "integrations" && (
							<IntegrationsStep
								onNext={goToNextStep}
								initialOpen={resume?.open}
								connectionFailed={resume?.failed}
							/>
						)}
						{step === "suggestions" && (
							<FollowSuggestionsStep
								onFollowed={() => setFollowedAnyone(true)}
								onNext={goToNextStep}
							/>
						)}
						{step === "watched" && (
							<WatchedSwipeStep
								onWatched={() => setWatchesAdded((count) => count + 1)}
								onNext={goToNextStep}
							/>
						)}
						{step === "done" && (
							<DoneStep
								followedAnyone={followedAnyone}
								watchesAdded={watchesAdded}
							/>
						)}
					</>
				)}
			</div>
		</div>
	);
}

/* ------------------------------------------------------------------
   Step 0: Verify email (gate)

   New accounts on our PDS can't write records until their email is verified,
   so this blocks the rest of onboarding. createAccount already emailed the
   code; here the user enters it (resend available).
   ------------------------------------------------------------------ */
function VerifyEmailStep() {
	const { user } = useAuth();
	const [code, setCode] = useState("");
	const [cooldown, setCooldown] = useState(0);

	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
		return () => clearTimeout(timer);
	}, [cooldown]);

	const verifyMutation = useMutation({
		mutationKey: ["auth", "verify-email"],
		...authControllerVerifyEmailMutation(),
		onSuccess: async (result) => {
			posthog.capture("email_verified", { platform: "web" });
			// Native signup credentials are bootstrap-only. Continue through the
			// scoped Core OAuth flow before any repository seeding/onboarding.
			if (result.coreOAuthUrl) window.location.assign(result.coreOAuthUrl);
		},
		onError: (error) => {
			toast.error(
				extractErrorMessage(error, "Could not verify that code. Try again."),
			);
		},
	});

	const resendMutation = useMutation({
		mutationKey: ["auth", "resend-verification"],
		...authControllerResendVerificationMutation(),
		onSuccess: () => {
			setCooldown(RESEND_COOLDOWN_SECONDS);
			toast.success("We've sent a fresh code to your email.");
		},
		onError: (error) => {
			toast.error(
				extractErrorMessage(error, "Could not resend the code. Try again."),
			);
		},
	});

	const isSubmitting = verifyMutation.isPending;

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (isSubmitting) return;
		const trimmed = code.trim();
		if (!trimmed) return;
		verifyMutation.mutate({ body: { code: trimmed } });
	};

	return (
		<div className="card p-8">
			<div className="mb-6 flex justify-center">
				<div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-(--accent) text-[#3f2e00]">
					<MailCheck className="size-8" />
				</div>
			</div>
			<h1 className="mb-2 text-center text-display-2">Verify your email</h1>
			<p className="mx-auto mb-8 max-w-sm text-center text-(--foreground-muted)">
				We sent a verification code to the email you signed up with. Enter it
				below to finish setting up{" "}
				{user?.handle ? `@${user.handle}` : "your account"}.
			</p>

			<form onSubmit={handleSubmit} className="space-y-4">
				<div>
					<label
						htmlFor="verify-code"
						className="mb-1.5 block font-medium text-sm"
					>
						Verification code
					</label>
					<input
						id="verify-code"
						type="text"
						placeholder="Paste the code from your email"
						value={code}
						onChange={(e) => setCode(e.target.value)}
						className="input"
						autoComplete="one-time-code"
						disabled={isSubmitting}
						aria-busy={isSubmitting}
					/>
				</div>

				<button
					type="submit"
					disabled={isSubmitting || !code.trim()}
					aria-busy={isSubmitting}
					className="btn btn-primary w-full"
				>
					{isSubmitting ? (
						<>
							<Loader2 className="size-4 animate-spin" />
							Verifying...
						</>
					) : (
						<>
							Verify and continue
							<ArrowRight className="size-4" />
						</>
					)}
				</button>
			</form>

			<div className="mt-6 text-center text-(--foreground-muted) text-sm">
				<p>
					Didn&apos;t get it?{" "}
					<button
						type="button"
						onClick={() => resendMutation.mutate({})}
						disabled={resendMutation.isPending || cooldown > 0}
						className="text-(--accent-text) hover:underline disabled:cursor-not-allowed disabled:text-(--foreground-muted) disabled:no-underline"
					>
						{getResendLabel(cooldown, resendMutation.isPending)}
					</button>
				</p>
			</div>
		</div>
	);
}

/* ------------------------------------------------------------------
   Step 1: Welcome lives in #/components/onboarding/WelcomeStep.
   ------------------------------------------------------------------ */

/* ------------------------------------------------------------------
   Step 2: Profile Setup
   ------------------------------------------------------------------ */
function ProfileStep({ onNext }: { onNext: () => void }) {
	const { user } = useAuth();
	const queryClient = useQueryClient();
	const fileInputRef = useRef<HTMLInputElement>(null);

	const [displayName, setDisplayName] = useState(user?.displayName ?? "");

	useEffect(() => {
		setDisplayName(user?.displayName ?? "");
	}, [user?.displayName]);

	const updateProfileMutation = useMutation({
		mutationKey: ["users", "me", "profile", "update"],
		...usersControllerUpdateMyProfileMutation(),
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: authControllerMeOptions().queryKey,
			});
			toast.success("Display name updated");
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to update profile",
			);
		},
	});

	async function uploadAvatar(file: File): Promise<UserProfileDto> {
		const formData = new FormData();
		formData.append("avatar", file);

		const response = await fetch(
			`${apiConfig.baseUrl}/users/me/profile/avatar`,
			{
				method: "POST",
				body: formData,
				credentials: "include",
			},
		);

		if (!response.ok) {
			const errorData = await response.json().catch(() => ({
				message: "Failed to upload avatar",
			}));
			throw new Error(errorData.message || "Failed to upload avatar");
		}

		return response.json();
	}

	const uploadAvatarMutation = useMutation({
		mutationKey: ["users", "me", "profile", "avatar", "upload"],
		mutationFn: uploadAvatar,
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: authControllerMeOptions().queryKey,
			});
			toast.success("Profile photo updated");
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to upload profile photo",
			);
		},
	});

	const deleteAvatarMutation = useMutation({
		mutationKey: ["users", "me", "profile", "avatar", "delete"],
		...usersControllerDeleteMyAvatarMutation(),
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: authControllerMeOptions().queryKey,
			});
			toast.success("Profile photo removed");
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to remove profile photo",
			);
		},
	});

	const handleAvatarUpload = (file: File) => {
		uploadAvatarMutation.mutate(file);
	};

	const isMutating =
		updateProfileMutation.isPending ||
		uploadAvatarMutation.isPending ||
		deleteAvatarMutation.isPending;

	return (
		<div className="card p-6">
			<div className="mb-6">
				<h2 className="text-display-3">Set Up Your Profile</h2>
				<p className="mt-1 text-(--foreground-muted) text-sm">
					Customize how you appear on Opnshelf
				</p>
			</div>

			<div className="space-y-5">
				{/* Avatar */}
				<div className="flex items-center gap-4">
					<button
						type="button"
						onClick={() => fileInputRef.current?.click()}
						aria-label="Upload profile photo"
						className="group relative flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border-(--border) border-2 bg-(--background-subtle) transition-colors hover:border-(--accent) focus-visible:outline-none focus-visible:ring-(--ring) focus-visible:ring-2"
					>
						{user?.avatar ? (
							<img
								src={user.avatar}
								alt=""
								className="h-full w-full object-cover"
							/>
						) : (
							<User className="size-8 text-(--foreground-muted)" />
						)}
						<div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
							<Camera className="size-5 text-white" />
						</div>
						{uploadAvatarMutation.isPending && (
							<div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40">
								<Loader2 className="size-5 animate-spin text-white" />
							</div>
						)}
					</button>
					<input
						ref={fileInputRef}
						type="file"
						accept="image/*"
						className="sr-only"
						onChange={(e) => {
							const file = e.target.files?.[0];
							if (file) handleAvatarUpload(file);
							e.target.value = "";
						}}
					/>
					<div>
						<p className="font-medium text-sm">Profile photo</p>
						<p className="text-(--foreground-muted) text-sm">
							Click the avatar to upload a new photo
						</p>
						{user?.avatar && (
							<button
								type="button"
								onClick={() => deleteAvatarMutation.mutate({})}
								disabled={deleteAvatarMutation.isPending}
								className="mt-1 font-medium text-destructive text-sm hover:text-red-700 disabled:opacity-50"
							>
								{deleteAvatarMutation.isPending ? "Removing…" : "Remove photo"}
							</button>
						)}
					</div>
				</div>

				{/* Display Name */}
				<div className="space-y-2">
					<label
						htmlFor="onboarding-display-name"
						className="font-medium text-sm"
					>
						Display name
					</label>
					<input
						id="onboarding-display-name"
						type="text"
						value={displayName}
						onChange={(e) => setDisplayName(e.target.value)}
						placeholder="Your display name"
						className="input"
					/>
				</div>

				{/* Handle */}
				<div className="space-y-2">
					<label htmlFor="onboarding-handle" className="font-medium text-sm">
						Handle
					</label>
					<input
						id="onboarding-handle"
						type="text"
						value={`@${user?.handle ?? ""}`}
						disabled
						className="input cursor-not-allowed bg-(--background-subtle)"
						readOnly
					/>
					<p className="text-(--foreground-muted) text-xs">
						Your handle is managed by your Bluesky account
					</p>
				</div>

				<button
					type="button"
					onClick={async () => {
						const update = buildDisplayNameUpdate(
							displayName,
							user?.displayName,
						);
						if (update) {
							try {
								await updateProfileMutation.mutateAsync({ body: update });
							} catch {
								// Error handled by mutation onError
								return;
							}
						}
						onNext();
					}}
					disabled={isMutating}
					aria-busy={isMutating}
					className="btn btn-primary w-full"
				>
					{updateProfileMutation.isPending ? (
						<>
							<Loader2 className="size-4 animate-spin" />
							Saving…
						</>
					) : (
						<>
							Continue
							<ArrowRight className="size-4" />
						</>
					)}
				</button>
			</div>
		</div>
	);
}

/* ------------------------------------------------------------------
   Step 3: Preferences
   ------------------------------------------------------------------ */
function PreferencesStep({ onNext }: { onNext: () => void }) {
	const queryClient = useQueryClient();
	const { data: settings, isLoading: settingsLoading } = useQuery({
		...usersControllerGetMySettingsOptions(),
	});
	const [country, setCountry] = useState("US");
	const [timezone, setTimezone] = useState(
		Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
	);

	useEffect(() => {
		if (!settings) return;
		setCountry(
			resolveOnboardingCountry(settings.watchCountry, () =>
				guessWatchCountry(settings.timezone),
			),
		);
		setTimezone(settings.timezone);
	}, [settings]);

	const updateSettingsMutation = useMutation({
		mutationKey: ["users", "me", "settings", "update"],
		...usersControllerUpdateMySettingsMutation(),
		// Returned so the step's own onSuccess (which advances) waits for the
		// refetch: the next step reads the settings cache and must see this save.
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: usersControllerGetMySettingsOptions().queryKey,
			}),
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to save preferences",
			);
		},
	});

	function handleSave() {
		updateSettingsMutation.mutate(
			{ body: { watchCountry: country, timezone } },
			{ onSuccess: onNext },
		);
	}

	return (
		<div className="card p-8">
			<div className="mb-6 flex justify-center">
				<Logo className="size-16 rounded-2xl" />
			</div>
			<h1 className="mb-2 text-center text-display-2">Your Preferences</h1>
			<p className="mb-8 text-center text-(--foreground-muted)">
				Choose how watch dates are grouped and where streaming availability is
				shown.
			</p>

			<div className="space-y-5">
				<div className="space-y-2">
					<p className="font-medium text-sm">Timezone</p>
					<TimezoneSelector
						value={timezone}
						onChange={setTimezone}
						disabled={settingsLoading || updateSettingsMutation.isPending}
					/>
					<p className="text-(--foreground-subtle) text-xs">
						Used to group watches into the correct calendar day.
					</p>
				</div>

				<div className="space-y-2">
					<p className="font-medium text-sm">Streaming country</p>
					<CountrySelector
						value={country}
						onChange={setCountry}
						disabled={settingsLoading || updateSettingsMutation.isPending}
					/>
				</div>
				<p className="text-(--foreground-subtle) text-xs">
					You can change these at any time in Settings.
				</p>
			</div>

			<div className="mt-8">
				<button
					type="button"
					onClick={handleSave}
					disabled={settingsLoading || updateSettingsMutation.isPending}
					aria-busy={settingsLoading || updateSettingsMutation.isPending}
					className="btn btn-primary w-full"
				>
					{updateSettingsMutation.isPending ? (
						<Loader2 className="size-4 animate-spin" />
					) : (
						<>
							Continue
							<ArrowRight className="size-4" />
						</>
					)}
				</button>
			</div>
		</div>
	);
}

/* ------------------------------------------------------------------
   Step 3b: My Services
   ------------------------------------------------------------------ */
const SERVICE_SKELETON_KEYS = Array.from(
	{ length: 12 },
	(_, i) => `service-skeleton-${i + 1}`,
);

function ServicesStep({ onNext }: { onNext: () => void }) {
	const queryClient = useQueryClient();
	const { data: settings, isLoading: settingsLoading } = useQuery({
		...usersControllerGetMySettingsOptions(),
	});
	const [selected, setSelected] = useState<number[]>([]);

	useEffect(() => {
		if (settings) setSelected(settings.streamingServiceIds);
	}, [settings]);

	const updateSettingsMutation = useMutation({
		mutationKey: ["users", "me", "settings", "update"],
		...usersControllerUpdateMySettingsMutation(),
		// Returned so the step's own onSuccess (which advances) waits for the
		// refetch: the next step reads the settings cache and must see this save.
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: usersControllerGetMySettingsOptions().queryKey,
			}),
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to save your services",
			);
		},
	});

	function handleSave() {
		// Nothing to save when the selection is untouched, and never save over
		// services that failed to load: that would replace them with an empty list.
		if (!settings || sameServices(selected, settings.streamingServiceIds)) {
			onNext();
			return;
		}
		updateSettingsMutation.mutate(
			{ body: { streamingServiceIds: selected } },
			{ onSuccess: onNext },
		);
	}

	return (
		<div className="card p-8">
			<div className="mb-6 flex justify-center">
				<Logo className="size-16 rounded-2xl" />
			</div>
			<h1 className="mb-2 text-center text-display-2">Your Services</h1>
			<p className="mb-8 text-center text-(--foreground-muted)">
				Pick the streaming services you pay for, so Up Next and Discover can
				show what you can actually watch.
			</p>

			{settingsLoading ? (
				<div className="grid grid-cols-4 gap-2 sm:grid-cols-6" aria-busy="true">
					{SERVICE_SKELETON_KEYS.map((key) => (
						<div
							key={key}
							className="h-[72px] animate-pulse rounded-xl bg-(--background-subtle)"
						/>
					))}
				</div>
			) : (
				<StreamingServicePicker
					country={settings?.watchCountry ?? "US"}
					value={selected}
					onToggle={(id) =>
						setSelected((current) => toggleService(current, id))
					}
					disabled={updateSettingsMutation.isPending}
				/>
			)}
			<p className="mt-4 text-(--foreground-subtle) text-xs">
				You can change these at any time in Settings.
			</p>

			<div className="mt-8 space-y-2">
				<button
					type="button"
					onClick={handleSave}
					disabled={settingsLoading || updateSettingsMutation.isPending}
					aria-busy={settingsLoading || updateSettingsMutation.isPending}
					className="btn btn-primary w-full"
				>
					{updateSettingsMutation.isPending ? (
						<Loader2 className="size-4 animate-spin" />
					) : (
						<>
							Continue
							<ArrowRight className="size-4" />
						</>
					)}
				</button>
			</div>
		</div>
	);
}

/* ------------------------------------------------------------------
   Step 7: Done
   ------------------------------------------------------------------ */
function DoneStep({
	followedAnyone,
	watchesAdded,
}: {
	followedAnyone: boolean;
	watchesAdded: number;
}) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { user } = useAuth();

	const completeOnboarding = useMutation({
		mutationKey: ["users", "me", "completeOnboarding"],
		mutationFn: async () => {
			const { data } = await usersControllerCompleteOnboarding({
				throwOnError: true,
			});
			return data;
		},
		onSuccess: (data) => {
			posthog.capture("onboarding_completed", {
				followed_anyone: followedAnyone,
				watches_added: watchesAdded,
				platform: "web",
			});
			const meKey = authControllerMeOptions().queryKey;
			// Optimistically update auth cache so needsOnboarding becomes false
			queryClient.setQueryData(meKey, (old: UserDto | undefined) =>
				markOnboardingCompleted(old, data.onboardingCompletedAt),
			);
			// Trigger a background refetch to keep cache in sync
			queryClient.invalidateQueries({ queryKey: meKey });
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to complete onboarding",
			);
		},
	});

	useEffect(() => {
		// Auto-complete onboarding when this step mounts
		completeOnboarding.mutate();
	}, [completeOnboarding.mutate]);

	return (
		<div className="card p-8 text-center">
			<div className="mb-6 flex justify-center">
				<div className="flex h-16 w-16 items-center justify-center rounded-full bg-success/10">
					<CheckCircle className="size-8 text-success" />
				</div>
			</div>
			<h2 className="mb-2 text-display-2">You&apos;re all set!</h2>
			<p className="mx-auto mb-6 max-w-sm text-(--foreground-muted)">
				Welcome to Opnshelf{user?.displayName ? `, ${user.displayName}` : ""}.
				Start tracking what you watch and discover what your friends are into.
			</p>
			{completeOnboarding.isPending ? (
				<div className="flex items-center justify-center gap-2 text-(--foreground-muted) text-sm">
					<Loader2 className="size-4 animate-spin" />
					Finishing up...
				</div>
			) : (
				<button
					type="button"
					onClick={() => navigate({ to: "/" })}
					className="btn btn-primary inline-flex"
				>
					Go to Home
					<ArrowRight className="size-4" />
				</button>
			)}
		</div>
	);
}
