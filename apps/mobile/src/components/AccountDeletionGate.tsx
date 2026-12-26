import {
	getAccountDeletionProgress,
	getAccountDeletionStatusMessage,
} from "@opnshelf/api";
import { AlertTriangle, CloudOff } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Modal, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { ToastHost } from "@/components/ui/toast-host";
import { useAuth } from "@/lib/auth-context";
import { useAccountDeletionGate } from "@/lib/use-account-deletion";
import { useThemeColors } from "@/theme/colors";

/**
 * App-wide block while a PDS deletion job runs. Mounted at the root so the
 * overlay comes back when the app is reopened mid-deletion — the job lives on
 * the server, not in the screen that started it. The no-op onRequestClose
 * swallows the Android hardware back button.
 *
 * It also covers a launch that cannot reach the API: who is signed in, or
 * whether that account is being deleted, is still unknown, and showing the app
 * for a guest would be wrong.
 */
export function AccountDeletionGate() {
	const colors = useThemeColors();
	const { user, sessionCheckFailed, retrySessionCheck } = useAuth();
	const { job, checking, initialError, refetch } = useAccountDeletionGate();
	const sessionUnknown = sessionCheckFailed && !user;
	if (!job && !checking && !sessionUnknown) return null;

	if (!job && (initialError || sessionUnknown)) {
		return (
			<Modal visible transparent animationType="none" onRequestClose={() => {}}>
				<UnreachableNotice
					onRetry={() =>
						Promise.all([
							sessionCheckFailed && retrySessionCheck(),
							initialError && refetch(),
						])
					}
				/>
			</Modal>
		);
	}

	// The initial server check is part of normal startup, not proof that
	// deletion is underway. Keep the opaque, non-dismissable block, but
	// present the ordinary loading state instead of flashing a destructive
	// dialog on every successful session restore.
	if (!job) {
		return (
			<Modal visible transparent animationType="none" onRequestClose={() => {}}>
				<View className="flex-1 items-center justify-center bg-background">
					<ActivityIndicator
						size="large"
						color={colors.accentText}
						accessibilityLabel="Loading"
					/>
				</View>
			</Modal>
		);
	}

	const progress = getAccountDeletionProgress(job);
	const hideProfile =
		job.status === "completed" || job.status === "signing_out";

	return (
		<Modal visible transparent animationType="fade" onRequestClose={() => {}}>
			<View
				className={`flex-1 items-center justify-center p-6 ${hideProfile ? "bg-background" : "bg-black/70"}`}
			>
				<View className="w-full max-w-sm gap-4 rounded-2xl border border-destructive/40 bg-card p-6">
					<View className="flex-row items-center gap-2">
						<AlertTriangle color={colors.destructive} size={20} />
						<Text className="font-display-semibold text-destructive text-lg">
							Deleting your account
						</Text>
					</View>
					<Text className="text-muted-foreground text-sm leading-5">
						This keeps running on our side if you close the app. You'll be
						signed out when it's done.
					</Text>
					<View className="flex-row items-center gap-2">
						<ActivityIndicator size="small" color={colors.destructive} />
						<Text className="flex-1 font-medium text-destructive text-sm">
							{getAccountDeletionStatusMessage(job)}
						</Text>
					</View>
					{progress !== null ? (
						<View className="h-2 w-full overflow-hidden rounded-full bg-destructive/20">
							<View
								className="h-full rounded-full bg-destructive"
								style={{ width: `${progress}%` }}
							/>
						</View>
					) : null}
				</View>
			</View>
			<ToastHost />
		</Modal>
	);
}

function UnreachableNotice({ onRetry }: { onRetry: () => Promise<unknown> }) {
	const colors = useThemeColors();
	const { signOut } = useAuth();
	const [retrying, setRetrying] = useState(false);
	const [signingOut, setSigningOut] = useState(false);
	const retry = async () => {
		setRetrying(true);
		try {
			await onRetry();
		} finally {
			setRetrying(false);
		}
	};
	// The way out for a session whose account keeps failing to load.
	const leave = async () => {
		setSigningOut(true);
		try {
			await signOut();
		} catch (error) {
			console.error("Failed to sign out", error);
			setSigningOut(false);
		}
	};

	return (
		<View className="flex-1 items-center justify-center bg-background p-6">
			<View className="w-full max-w-sm gap-4 rounded-2xl border border-border bg-card p-6">
				<View className="flex-row items-center gap-2">
					<CloudOff color={colors.mutedForeground} size={20} />
					<Text className="font-display-semibold text-foreground text-lg">
						Can’t reach Opnshelf
					</Text>
				</View>
				<Text className="text-muted-foreground text-sm leading-5">
					We couldn’t load your account. Check your connection. We’ll keep
					trying.
				</Text>
				<Button
					label="Try again"
					loading={retrying}
					disabled={signingOut}
					onPress={() => void retry()}
				/>
				<Button
					label="Sign out"
					variant="ghost"
					loading={signingOut}
					onPress={() => void leave()}
				/>
			</View>
		</View>
	);
}
