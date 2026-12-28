import {
	getErrorMessage,
	notificationsControllerConfirmEmailMutation,
	notificationsControllerRequestEmailMutation,
	notificationsControllerSettingsOptions,
} from "@opnshelf/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/button";
import { KeyboardSheetModal } from "@/components/ui/keyboard-sheet-modal";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useToast } from "@/components/ui/toast";
import { useTwStyle } from "@/lib/use-tw-style";
import { useThemeColors } from "@/theme/colors";

/**
 * Button plus bottom sheet for confirming the address email Notifications go
 * to. Closing the sheet keeps a sent code pending, so a viewer who leaves to
 * check their inbox reopens it on the code step.
 */
export function NotificationEmailSheet({
	verifiedEmail,
}: {
	/** The confirmed address, or null while there is none. */
	verifiedEmail: string | null;
}) {
	const colors = useThemeColors();
	const insets = useSafeAreaInsets();
	const toast = useToast();
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [code, setCode] = useState("");
	const [sentTo, setSentTo] = useState<string | null>(null);
	// KeyboardAvoidingView is third-party, so resolve its layout classes to a
	// style object (Uniwind className only works on RN-core components).
	const avoidingStyle = useTwStyle("flex-1 justify-end");
	const requestEmail = useMutation({
		mutationKey: ["notifications", "email", "request"],
		...notificationsControllerRequestEmailMutation(),
	});
	const confirmEmail = useMutation({
		mutationKey: ["notifications", "email", "confirm"],
		...notificationsControllerConfirmEmailMutation(),
	});
	const pending = requestEmail.isPending || confirmEmail.isPending;
	const linkClass = pending
		? "font-semibold text-muted-foreground text-sm"
		: "font-semibold text-accent-text text-sm";
	const close = () => setOpen(false);

	const sendCode = async (address: string) => {
		try {
			await requestEmail.mutateAsync({ body: { email: address } });
			setCode("");
			setSentTo(address);
			toast.success("Confirmation code sent");
		} catch (error) {
			toast.error(getErrorMessage(error, "Could not send the code"));
		}
	};

	const verifyCode = async () => {
		try {
			await confirmEmail.mutateAsync({ body: { code } });
			close();
			setSentTo(null);
			setCode("");
			setEmail("");
			toast.success("Email confirmed");
			await queryClient.invalidateQueries({
				queryKey: notificationsControllerSettingsOptions().queryKey,
			});
		} catch (error) {
			toast.error(getErrorMessage(error, "Could not confirm email"));
		}
	};

	return (
		<>
			<Button
				label={
					sentTo
						? "Enter confirmation code"
						: verifiedEmail
							? "Use a different email"
							: "Add email address"
				}
				size="sm"
				variant="secondary"
				onPress={() => setOpen(true)}
			/>
			<KeyboardSheetModal visible={open} onRequestClose={close}>
				<KeyboardAvoidingView behavior="padding" style={avoidingStyle}>
					<Pressable
						className="flex-1"
						onPress={close}
						accessibilityLabel="Close"
					/>
					<View
						className="gap-4 rounded-t-2xl border border-border bg-card p-5"
						style={{ paddingBottom: insets.bottom + 20 }}
					>
						<View className="flex-row items-start justify-between gap-3">
							<View className="flex-1 gap-1.5">
								<Text
									accessibilityRole="header"
									className="font-display-bold text-foreground text-lg"
								>
									{sentTo
										? "Confirm your email"
										: verifiedEmail
											? "Use a different email"
											: "Add email address"}
								</Text>
								<Text className="text-muted-foreground text-sm">
									{sentTo
										? "Enter the six-digit code we sent you. It expires after 10 minutes."
										: verifiedEmail
											? `We’ll send a code to confirm the new address. Until then, emails keep going to ${verifiedEmail}.`
											: "We’ll send a code to confirm your address."}
								</Text>
							</View>
							<Pressable
								hitSlop={8}
								onPress={close}
								accessibilityRole="button"
								accessibilityLabel="Close"
							>
								<X color={colors.mutedForeground} size={22} />
							</Pressable>
						</View>
						{sentTo ? (
							<>
								<View className="flex-row items-center justify-between gap-3">
									<Text className="shrink font-medium text-foreground text-sm">
										{sentTo}
									</Text>
									<Pressable
										hitSlop={12}
										accessibilityRole="button"
										accessibilityLabel="Change email address"
										disabled={pending}
										onPress={() => {
											setCode("");
											setSentTo(null);
										}}
									>
										<Text className={linkClass}>Change</Text>
									</Pressable>
								</View>
								<TextField
									key="code"
									variant="subtle"
									label="Six-digit code"
									accessibilityLabel="Six-digit code"
									value={code}
									onChangeText={(value) => setCode(value.replace(/\D/g, ""))}
									keyboardType="number-pad"
									autoComplete="one-time-code"
									textContentType="oneTimeCode"
									maxLength={6}
									autoFocus
								/>
								<View className="flex-row items-center">
									<Text className="text-muted-foreground text-sm">
										Didn’t get it?{" "}
									</Text>
									<Pressable
										hitSlop={12}
										accessibilityRole="button"
										disabled={pending}
										onPress={() => void sendCode(sentTo)}
									>
										<Text className={linkClass}>
											{requestEmail.isPending ? "Sending…" : "Resend code"}
										</Text>
									</Pressable>
								</View>
								<Button
									label="Confirm email"
									loading={confirmEmail.isPending}
									loadingLabel="Confirming email…"
									disabled={code.length !== 6 || pending}
									onPress={() => void verifyCode()}
								/>
							</>
						) : (
							<>
								<TextField
									key="email"
									variant="subtle"
									label="Email address"
									accessibilityLabel="Email address"
									value={email}
									onChangeText={setEmail}
									keyboardType="email-address"
									autoCapitalize="none"
									autoCorrect={false}
									autoComplete="email"
								/>
								<Button
									label="Send confirmation code"
									loading={requestEmail.isPending}
									loadingLabel="Sending code…"
									disabled={!email.trim() || pending}
									onPress={() => void sendCode(email.trim())}
								/>
							</>
						)}
					</View>
				</KeyboardAvoidingView>
			</KeyboardSheetModal>
		</>
	);
}
