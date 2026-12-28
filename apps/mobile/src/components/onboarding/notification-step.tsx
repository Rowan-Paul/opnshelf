import {
	getErrorMessage,
	type NotificationSettingsDto,
	notificationsControllerConfirmEmailMutation,
	notificationsControllerRequestEmailMutation,
	notificationsControllerSettingsOptions,
	notificationsControllerUpdateSettingsMutation,
	type OnboardingNotificationTopic,
	ONBOARDING_NOTIFICATION_TOPICS as TOPICS,
	type UpdateNotificationSettingsDto,
} from "@opnshelf/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Device from "expo-device";
import {
	Bookmark,
	CalendarDays,
	ChartNoAxesColumn,
	type LucideIcon,
	Tv,
} from "lucide-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { cn } from "@/lib/cn";
import { requestAndRegisterPush } from "@/lib/push-notifications";
import { useThemeColors } from "@/theme/colors";

const ICONS: Record<OnboardingNotificationTopic["push"], LucideIcon> = {
	pushWatchlistReleases: Bookmark,
	pushNewSeasons: Tv,
	pushNewReleases: CalendarDays,
	pushStats: ChartNoAxesColumn,
};

/** `address` and `confirmation` only appear for an unconfirmed email address. */
export type NotificationStage = "topics" | "address" | "confirmation";
type Channel = "push" | "email";
type Props = {
	stage: NotificationStage;
	onStageChange: (stage: NotificationStage) => void;
	onBusyChange: (busy: boolean) => void;
	onNext: () => void;
};

/** Onboarding drafts are separate from Settings' immediate-save controls. */
export function NotificationStep(props: Props) {
	const insets = useSafeAreaInsets();
	const query = useQuery(notificationsControllerSettingsOptions());
	// The parent keeps the stage but not the draft, so coming back starts over.
	const onNext = () => {
		props.onStageChange("topics");
		props.onNext();
	};
	if (!query.data) {
		return (
			<View className="flex-1">
				<View className="flex-1 gap-6 pt-1">
					{query.isError ? (
						<ErrorState
							message="Could not load notification settings."
							onRetry={() => void query.refetch()}
						/>
					) : (
						<>
							<View className="h-20 rounded-lg bg-background-subtle" />
							{TOPICS.map((topic) => (
								<View
									key={topic.push}
									className="h-24 rounded-xl bg-background-subtle"
								/>
							))}
						</>
					)}
				</View>
				<View style={{ paddingBottom: insets.bottom + 8 }}>
					<SkipButton onPress={onNext} />
				</View>
			</View>
		);
	}
	return <NotificationDraft {...props} onNext={onNext} settings={query.data} />;
}

function SkipButton({
	onPress,
	disabled = false,
}: {
	onPress: () => void;
	disabled?: boolean;
}) {
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel="Not now"
			accessibilityState={{ disabled }}
			disabled={disabled}
			onPress={onPress}
			className="min-h-11 items-center justify-center"
		>
			<Text className="text-muted-foreground text-sm">Not now</Text>
		</Pressable>
	);
}

function TopicCard({
	topic,
	selected,
	disabled,
	onPress,
}: {
	topic: OnboardingNotificationTopic;
	selected: boolean;
	disabled: boolean;
	onPress: () => void;
}) {
	const colors = useThemeColors();
	const Icon = ICONS[topic.push];
	return (
		<Pressable
			accessibilityRole="switch"
			accessibilityLabel={topic.label}
			accessibilityHint={`For example: ${topic.example}`}
			accessibilityState={{ checked: selected, disabled }}
			disabled={disabled}
			onPress={onPress}
			className="min-h-24 flex-row items-center gap-3.5 rounded-xl border border-border bg-card px-4 py-3"
		>
			<View
				className={cn(
					"h-10 w-10 items-center justify-center rounded-lg bg-background-subtle",
					!selected && "opacity-50",
				)}
			>
				<Icon color={colors.accentText} size={20} />
			</View>
			<View className="flex-1 gap-0.5">
				<Text className="font-semibold text-base text-foreground">
					{topic.label}
				</Text>
				<Text className="text-muted-foreground text-sm leading-5">
					“{topic.example}”
				</Text>
			</View>
			{/* The card is the control; the switch only shows its state. */}
			<View
				pointerEvents="none"
				accessibilityElementsHidden
				importantForAccessibility="no-hide-descendants"
			>
				<Switch
					value={selected}
					disabled={disabled}
					trackColor={{ false: colors.borderStrong, true: colors.accent }}
					thumbColor="#ffffff"
				/>
			</View>
		</Pressable>
	);
}

function NotificationDraft({
	settings,
	stage,
	onStageChange,
	onBusyChange,
	onNext,
}: Props & { settings: NotificationSettingsDto }) {
	const insets = useSafeAreaInsets();
	const queryClient = useQueryClient();
	const [initialTopics] = useState(() =>
		TOPICS.map((topic) =>
			settings.emailVerified || settings.pushDeviceCount > 0
				? (settings.emailVerified && settings[topic.email]) ||
					(settings.pushDeviceCount > 0 && settings[topic.push])
				: true,
		),
	);
	const [topics, setTopics] = useState(initialTopics);
	const [address, setAddress] = useState(settings.email ?? "");
	const [confirmedAddress, setConfirmedAddress] = useState(
		settings.emailVerified ? settings.email?.toLowerCase() : undefined,
	);
	const [sentAddress, setSentAddress] = useState("");
	const [code, setCode] = useState("");
	const [pending, setPending] = useState<Channel | null>(null);
	const [error, setError] = useState<string | null>(null);
	const inFlight = useRef(false);
	const requestEmail = useMutation({
		mutationKey: ["notifications", "email", "request"],
		...notificationsControllerRequestEmailMutation(),
	});
	const confirmEmail = useMutation({
		mutationKey: ["notifications", "email", "confirm"],
		...notificationsControllerConfirmEmailMutation(),
	});
	const update = useMutation({
		mutationKey: ["notifications", "settings", "update"],
		...notificationsControllerUpdateSettingsMutation(),
	});
	const normalizedAddress = address.trim().toLowerCase();
	const hasTopics = topics.some(Boolean);
	const addressConfirmed =
		!!normalizedAddress && normalizedAddress === confirmedAddress;
	const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedAddress);

	const run = async (channel: Channel, action: () => Promise<void>) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setPending(channel);
		onBusyChange(true);
		setError(null);
		try {
			await action();
		} catch (reason) {
			setError(
				getErrorMessage(reason, "Could not set up notifications. Try again."),
			);
		} finally {
			inFlight.current = false;
			setPending(null);
			onBusyChange(false);
		}
	};

	const active = {
		push: settings.pushDeviceCount > 0,
		email: settings.emailVerified,
	};
	// A confirmed email with every category on is also what a new User has.
	const returning =
		active.push ||
		(active.email && TOPICS.some((topic) => !settings[topic.email]));

	const patchFor = (channel: Channel) => {
		const other = channel === "push" ? "email" : "push";
		const patch: UpdateNotificationSettingsDto = {};
		for (const [index, topic] of TOPICS.entries()) {
			const selected = topics[index];
			if (!returning) {
				patch[topic[channel]] = selected;
				patch[topic[other]] = false;
				continue;
			}
			// Topics can differ per channel, so only write what the User changed.
			const changed = selected !== initialTopics[index];
			if (changed || !active[channel]) patch[topic[channel]] = selected;
			if (changed && !selected) patch[topic[other]] = false;
		}
		return patch;
	};

	const saveChannelTopics = (channel: Channel) =>
		update.mutateAsync({
			body: Object.fromEntries(
				TOPICS.map((topic, index) => [topic[channel], topics[index]]),
			),
		});

	const save = async (channel: Channel) => {
		if (channel === "push" && hasTopics) {
			// Registering starts delivery, so the choices have to be there first.
			if (!active.push) await saveChannelTopics("push");
			if (!(await requestAndRegisterPush())) {
				setError(
					Device.isDevice
						? "Mobile alerts are not connected. Check permission in device settings and try again, or use email instead."
						: "Mobile alerts need a physical device. Use email instead, or choose Not now.",
				);
				return;
			}
		}
		await update.mutateAsync({ body: patchFor(channel) });
		await queryClient.invalidateQueries({
			queryKey: notificationsControllerSettingsOptions().queryKey,
		});
		onNext();
	};

	const sendCode = async () => {
		await requestEmail.mutateAsync({ body: { email: normalizedAddress } });
		setSentAddress(normalizedAddress);
		setCode("");
		onStageChange("confirmation");
	};

	const chooseEmail = () => {
		if (addressConfirmed) {
			void run("email", () => save("email"));
			return;
		}
		setError(null);
		onStageChange("address");
	};

	const submitAddress = () =>
		void run("email", async () => {
			if (addressConfirmed) await save("email");
			else if (sentAddress === normalizedAddress) onStageChange("confirmation");
			else await sendCode();
		});

	const submitCode = () =>
		void run("email", async () => {
			// Confirming starts delivery, so the choices have to be there first.
			if (!active.email) await saveChannelTopics("email");
			await confirmEmail.mutateAsync({ body: { code: code.trim() } });
			setConfirmedAddress(normalizedAddress);
			// Verification succeeded even if the subsequent save needs a retry.
			onStageChange("address");
			await save("email");
		});

	const busy = pending !== null;
	const copy = {
		topics: {
			title: "Stay in the loop",
			body: "Here’s what we can send you. Turn off anything you don’t want.",
		},
		address: {
			title: "Where should we email you?",
			body: addressConfirmed
				? "This address is already confirmed."
				: "We’ll send a six-digit code to confirm your address.",
		},
		confirmation: {
			title: "Check your inbox",
			body: `Enter the six-digit code sent to ${sentAddress}.`,
		},
	}[stage];

	return (
		<View className="flex-1">
			<ScrollView
				className="flex-1"
				contentContainerClassName="gap-6 pt-1 pb-4"
				contentInsetAdjustmentBehavior="automatic"
				keyboardShouldPersistTaps="handled"
				showsVerticalScrollIndicator={false}
			>
				<View className="gap-2">
					<Text
						accessibilityRole="header"
						className="font-display-bold text-3xl text-foreground"
					>
						{copy.title}
					</Text>
					<Text className="text-base text-muted-foreground leading-6">
						{copy.body}
					</Text>
				</View>
				{stage === "topics" ? (
					<View className="gap-2.5">
						{TOPICS.map((topic, index) => (
							<TopicCard
								key={topic.push}
								topic={topic}
								selected={topics[index]}
								disabled={busy}
								onPress={() =>
									setTopics((current) =>
										current.map((selected, i) =>
											i === index ? !selected : selected,
										),
									)
								}
							/>
						))}
					</View>
				) : stage === "address" ? (
					<TextField
						label="Email address"
						accessibilityLabel="Email address"
						value={address}
						onChangeText={(value) => {
							setAddress(value);
							setError(null);
						}}
						editable={!busy}
						keyboardType="email-address"
						autoCapitalize="none"
						autoCorrect={false}
						autoComplete="email"
					/>
				) : (
					<View className="gap-4">
						<TextField
							label="Six-digit code"
							accessibilityLabel="Six-digit code"
							value={code}
							onChangeText={setCode}
							editable={!busy}
							keyboardType="number-pad"
							autoComplete="one-time-code"
							textContentType="oneTimeCode"
							maxLength={6}
						/>
						<Button
							label="Send a new code"
							variant="secondary"
							disabled={busy}
							onPress={() => void run("email", sendCode)}
						/>
						<Text className="text-muted-foreground text-sm">
							The code expires after 10 minutes. Go back to change the address.
						</Text>
					</View>
				)}
			</ScrollView>
			<View className="gap-2 pt-3" style={{ paddingBottom: insets.bottom + 8 }}>
				{error ? (
					<Text
						selectable
						accessibilityRole="alert"
						className="text-destructive text-sm leading-5"
					>
						{error}
					</Text>
				) : null}
				{stage === "topics" ? (
					<>
						<Button
							label={
								hasTopics ? "Turn on mobile alerts" : "Continue without alerts"
							}
							disabled={pending === "email"}
							loading={pending === "push"}
							loadingLabel="Setting up notifications…"
							onPress={() => void run("push", () => save("push"))}
						/>
						{hasTopics ? (
							<Button
								label="Use email instead"
								variant="secondary"
								disabled={pending === "push"}
								loading={pending === "email"}
								loadingLabel="Setting up notifications…"
								onPress={chooseEmail}
							/>
						) : null}
					</>
				) : (
					<Button
						label={
							stage === "confirmation"
								? "Confirm and continue"
								: addressConfirmed
									? "Continue"
									: "Send code"
						}
						disabled={
							stage === "confirmation"
								? !/^\d{6}$/.test(code.trim())
								: !validEmail
						}
						loading={busy}
						loadingLabel="Setting up notifications…"
						onPress={stage === "confirmation" ? submitCode : submitAddress}
					/>
				)}
				<SkipButton disabled={busy} onPress={onNext} />
			</View>
		</View>
	);
}
