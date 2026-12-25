import {
	integrationNames,
	notificationsControllerConfirmEmailMutation,
	notificationsControllerRequestEmailMutation,
	notificationsControllerSettingsOptions,
	notificationsControllerTestNotificationMutation,
	notificationsControllerUpdateSettingsMutation,
	type UpdateNotificationSettingsDto,
} from "@opnshelf/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Pressable, Switch, View } from "react-native";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
	invalidatePushRegistration,
	isCurrentPushRegistered,
	requestAndRegisterPush,
	subscribeToPushRegistration,
} from "@/lib/push-notifications";
import { useThemeColors } from "@/theme/colors";

const CATEGORIES = [
	{
		label: "New releases",
		detail: "A weekly digest of new movies and shows",
		push: "pushNewReleases",
		email: "emailNewReleases",
	},
	{
		label: "Watchlist releases",
		detail: "When a title on your Watchlist releases",
		push: "pushWatchlistReleases",
		email: "emailWatchlistReleases",
	},
	{
		label: "New seasons",
		detail: "When a show you watch or save starts a new season",
		push: "pushNewSeasons",
		email: "emailNewSeasons",
	},
	{
		label: "Watch stats",
		detail: "Weekly, monthly and yearly summaries",
		push: "pushStats",
		email: "emailStats",
	},
] as const;
type SettingKey = keyof UpdateNotificationSettingsDto;

const CHANNELS = [
	{ key: "push", label: "Mobile" },
	{ key: "email", label: "Email" },
] as const;
type Channel = (typeof CHANNELS)[number]["key"];

const CARD = "rounded-xl border border-border bg-card p-4";

function ChannelTabs({
	active,
	onChange,
}: {
	active: Channel;
	onChange: (channel: Channel) => void;
}) {
	return (
		<View
			accessibilityRole="tablist"
			className="flex-row gap-1 rounded-xl border border-border bg-card p-1"
		>
			{CHANNELS.map(({ key, label }) => {
				const selected = active === key;
				return (
					<Pressable
						key={key}
						accessibilityRole="tab"
						accessibilityLabel={label}
						accessibilityState={{ selected }}
						onPress={() => onChange(key)}
						className={cn(
							"min-h-11 flex-1 items-center justify-center rounded-lg px-3",
							selected && "bg-background-subtle",
						)}
					>
						<Text
							className={cn(
								"font-semibold text-sm",
								selected ? "text-foreground" : "text-muted-foreground",
							)}
						>
							{label}
						</Text>
					</Pressable>
				);
			})}
		</View>
	);
}

function PreferenceRow({
	label,
	detail,
	value,
	disabled,
	divided,
	onChange,
}: {
	label: string;
	detail: string;
	value: boolean;
	disabled: boolean;
	divided: boolean;
	onChange: (checked: boolean) => void;
}) {
	const colors = useThemeColors();
	return (
		<View
			className={cn(
				"flex-row items-center justify-between gap-3 py-3",
				divided && "border-border border-t",
			)}
		>
			<View className="flex-1 gap-0.5">
				<Text className="font-medium text-foreground text-sm">{label}</Text>
				<Text className="text-muted-foreground text-xs">{detail}</Text>
			</View>
			<Switch
				accessibilityLabel={label}
				value={value}
				onValueChange={onChange}
				disabled={disabled}
				trackColor={{ false: colors.borderStrong, true: colors.accent }}
				thumbColor="#ffffff"
			/>
		</View>
	);
}

/** Settings → Notifications: one tab per delivery channel. */
export function NotificationPreferences() {
	const [channel, setChannel] = useState<Channel>("push");
	const [editingEmail, setEditingEmail] = useState(false);
	const toast = useToast();
	const queryClient = useQueryClient();
	const [emailInput, setEmailInput] = useState("");
	const [code, setCode] = useState("");
	const [awaitingCode, setAwaitingCode] = useState(false);
	const [pushGranted, setPushGranted] = useState(false);
	const pushRegistered = useSyncExternalStore(
		subscribeToPushRegistration,
		isCurrentPushRegistered,
	);
	const [pushPending, setPushPending] = useState(false);
	const [pushError, setPushError] = useState<string | null>(null);
	const pushInFlight = useRef(false);
	const [pendingKey, setPendingKey] = useState<SettingKey | null>(null);
	const {
		data: settings,
		isLoading,
		isError,
		refetch,
	} = useQuery({
		...notificationsControllerSettingsOptions(),
	});
	const testNotification = useMutation({
		mutationKey: ["notifications", "test"],
		...notificationsControllerTestNotificationMutation(),
	});
	const sendTest = async (channel: "push" | "email") => {
		try {
			await testNotification.mutateAsync({ body: { channel } });
			toast.success(
				"Test accepted for delivery. Check your " +
					(channel === "push" ? "device." : "inbox."),
			);
		} catch {
			if (channel === "push") {
				invalidatePushRegistration();
				void refresh().catch(() => {});
			}
			toast.error(
				"Could not send the test. Check notification setup and try again.",
			);
		}
	};

	const update = useMutation({
		mutationKey: ["notifications", "settings", "update"],
		...notificationsControllerUpdateSettingsMutation(),
	});
	const requestEmail = useMutation({
		mutationKey: ["notifications", "email", "request"],
		...notificationsControllerRequestEmailMutation(),
	});
	const confirmEmail = useMutation({
		mutationKey: ["notifications", "email", "confirm"],
		...notificationsControllerConfirmEmailMutation(),
	});

	useEffect(() => {
		if (!Device.isDevice) return;
		let active = true;
		const refreshPermission = async () => {
			try {
				const permission = await Notifications.getPermissionsAsync();
				if (active)
					setPushGranted(
						permission.granted ||
							permission.ios?.status ===
								Notifications.IosAuthorizationStatus.PROVISIONAL,
					);
			} catch {
				if (active)
					setPushError("Could not read notification permission. Try again.");
			}
		};
		void refreshPermission();
		const listener = AppState.addEventListener("change", (state) => {
			if (state === "active") void refreshPermission();
		});
		return () => {
			active = false;
			listener.remove();
		};
	}, []);

	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: notificationsControllerSettingsOptions().queryKey,
		});

	const change = async (key: SettingKey, checked: boolean) => {
		setPendingKey(key);
		try {
			await update.mutateAsync({ body: { [key]: checked } });
			await refresh();
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Could not update notifications",
			);
		} finally {
			setPendingKey(null);
		}
	};

	const enablePush = async () => {
		if (pushInFlight.current) return;
		pushInFlight.current = true;
		setPushPending(true);
		setPushError(null);
		try {
			const registered = await requestAndRegisterPush(setPushGranted);
			if (!registered) {
				setPushError(
					"Mobile alerts are not connected. Check notification permission in device settings and try again.",
				);
				return;
			}
			await refresh();
			toast.success("Mobile notifications enabled");
		} catch {
			setPushError(
				"We could not connect this device for mobile alerts. Check your connection and try again.",
			);
		} finally {
			pushInFlight.current = false;
			setPushPending(false);
		}
	};

	const sendCode = async () => {
		try {
			await requestEmail.mutateAsync({ body: { email: emailInput.trim() } });
			setAwaitingCode(true);
			toast.success("Confirmation code sent");
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Could not send the code",
			);
		}
	};

	const verifyCode = async () => {
		try {
			await confirmEmail.mutateAsync({ body: { code: code.trim() } });
			setAwaitingCode(false);
			setCode("");
			setEditingEmail(false);
			await refresh();
			toast.success("Email confirmed");
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Could not confirm email",
			);
		}
	};

	if (isLoading) {
		return (
			<View className="gap-4">
				<View className="h-14 rounded-xl bg-background-subtle" />
				<View className="h-20 rounded-xl bg-background-subtle" />
				<View className="h-80 rounded-xl bg-background-subtle" />
			</View>
		);
	}
	if (isError || !settings) {
		return (
			<ErrorState
				message="Could not load notification settings."
				onRetry={() => void refetch()}
			/>
		);
	}

	const pushConnected =
		pushGranted && pushRegistered && settings.pushDeviceCount > 0;
	const emailConfirmed = settings.emailVerified && !!settings.email;

	const mobileStatus = (
		<View className={cn(CARD, "gap-3")}>
			<View className="flex-row items-center gap-3">
				<View className="flex-1 gap-0.5">
					<Text className="font-medium text-foreground text-sm">
						This device
					</Text>
					<Text className="text-muted-foreground text-xs">
						{!Device.isDevice
							? "A physical device is required for push notifications."
							: pushConnected
								? "Connected"
								: pushGranted
									? "Allowed, but not connected"
									: "Enable alerts to receive mobile notifications."}
					</Text>
				</View>
				{pushConnected && (
					<Button
						label="Send test"
						accessibilityLabel="Send test mobile notification"
						size="sm"
						variant="secondary"
						disabled={testNotification.isPending}
						onPress={() => void sendTest("push")}
					/>
				)}
			</View>
			{!pushConnected && (
				<Button
					label={
						pushGranted
							? "Reconnect mobile notifications"
							: "Enable mobile notifications"
					}
					loading={pushPending}
					loadingLabel="Connecting mobile alerts…"
					size="sm"
					onPress={() => void enablePush()}
					disabled={!Device.isDevice}
				/>
			)}
			{pushError && (
				<Text accessibilityRole="alert" className="text-destructive text-sm">
					{pushError}
				</Text>
			)}
		</View>
	);

	const emailStatus = (
		<View className={cn(CARD, "gap-3")}>
			<View className="gap-0.5">
				<Text className="font-medium text-foreground text-sm">
					{emailConfirmed ? settings.email : "Email address"}
				</Text>
				<Text className="text-muted-foreground text-xs">
					{emailConfirmed
						? "Confirmed"
						: "Confirm an email address to receive email notifications."}
				</Text>
			</View>
			{awaitingCode ? (
				<>
					<TextField
						label="Six-digit code"
						value={code}
						onChangeText={setCode}
						keyboardType="number-pad"
						maxLength={6}
					/>
					<Button
						label="Confirm email"
						size="sm"
						loading={confirmEmail.isPending}
						loadingLabel="Confirming email…"
						disabled={code.length !== 6}
						onPress={() => void verifyCode()}
					/>
					<View className="flex-row flex-wrap gap-2">
						<Button
							label="Resend code"
							size="sm"
							variant="secondary"
							loading={requestEmail.isPending}
							loadingLabel="Resending code…"
							onPress={() => void sendCode()}
						/>
						<Button
							label="Change email address"
							size="sm"
							variant="secondary"
							disabled={requestEmail.isPending || confirmEmail.isPending}
							onPress={() => {
								setCode("");
								setAwaitingCode(false);
							}}
						/>
					</View>
				</>
			) : !emailConfirmed || editingEmail ? (
				<>
					<TextField
						label="Email address"
						value={emailInput}
						onChangeText={setEmailInput}
						// The code goes to this address, so it stays put while sending.
						editable={!requestEmail.isPending}
						keyboardType="email-address"
						autoCapitalize="none"
						autoComplete="email"
					/>
					<View className="flex-row flex-wrap gap-2">
						<Button
							label="Send confirmation code"
							size="sm"
							loading={requestEmail.isPending}
							loadingLabel="Sending code…"
							disabled={!emailInput.trim()}
							onPress={() => void sendCode()}
						/>
						{emailConfirmed && (
							<Button
								label="Cancel"
								size="sm"
								variant="ghost"
								disabled={requestEmail.isPending}
								onPress={() => setEditingEmail(false)}
							/>
						)}
					</View>
				</>
			) : (
				<View className="flex-row flex-wrap gap-2">
					<Button
						label="Send test"
						accessibilityLabel="Send test email"
						size="sm"
						variant="secondary"
						disabled={testNotification.isPending}
						onPress={() => void sendTest("email")}
					/>
					<Button
						label="Change"
						accessibilityLabel="Use a different email"
						size="sm"
						variant="secondary"
						onPress={() => {
							setEmailInput(settings.email ?? "");
							setEditingEmail(true);
						}}
					/>
				</View>
			)}
		</View>
	);

	return (
		<View className="gap-4">
			<ChannelTabs active={channel} onChange={setChannel} />
			{channel === "push" ? mobileStatus : emailStatus}
			<View className="rounded-xl border border-border bg-card px-4 py-1">
				{CATEGORIES.map((category, index) => {
					const key = category[channel];
					const available =
						channel === "push" ? pushGranted : settings.emailVerified;
					return (
						<PreferenceRow
							key={key}
							label={category.label}
							detail={category.detail}
							// Push keeps showing the saved choice while permission is off.
							value={
								channel === "push"
									? settings[key]
									: settings.emailVerified && settings[key]
							}
							disabled={!available || pendingKey === key}
							divided={index > 0}
							onChange={(checked) => void change(key, checked)}
						/>
					);
				})}
				{channel === "push" && (
					<PreferenceRow
						label="Sync errors and disconnections"
						detail={`Mobile alerts for ${integrationNames()} Sync`}
						value={settings.pushSyncErrors}
						disabled={!pushGranted || pendingKey === "pushSyncErrors"}
						divided
						onChange={(checked) => void change("pushSyncErrors", checked)}
					/>
				)}
			</View>
		</View>
	);
}
