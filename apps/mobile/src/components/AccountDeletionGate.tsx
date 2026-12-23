import {
	getAccountDeletionProgress,
	getAccountDeletionStatusMessage,
} from "@opnshelf/api";
import { AlertTriangle } from "lucide-react-native";
import { ActivityIndicator, Modal, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { ToastHost } from "@/components/ui/toast-host";
import { useAccountDeletionGate } from "@/lib/use-account-deletion";
import { useThemeColors } from "@/theme/colors";

/**
 * App-wide block while a PDS deletion job runs. Mounted at the root so the
 * overlay comes back when the app is reopened mid-deletion — the job lives on
 * the server, not in the screen that started it. The no-op onRequestClose
 * swallows the Android hardware back button.
 */
export function AccountDeletionGate() {
	const colors = useThemeColors();
	const { job, checking, initialError, refetch } = useAccountDeletionGate();
	if (!job && !checking) return null;

	// The initial server check is part of normal startup, not proof that
	// deletion is underway. Keep the opaque, non-dismissable block, but
	// present the ordinary loading state instead of flashing a destructive
	// dialog on every successful session restore.
	if (!job && !initialError) {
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

	const progress = job && getAccountDeletionProgress(job);
	const hideProfile =
		!job || job.status === "completed" || job.status === "signing_out";

	return (
		<Modal visible transparent animationType="fade" onRequestClose={() => {}}>
			<View
				className={`flex-1 items-center justify-center p-6 ${hideProfile ? "bg-background" : "bg-black/70"}`}
			>
				<View className="w-full max-w-sm gap-4 rounded-2xl border border-destructive/40 bg-card p-6">
					<View className="flex-row items-center gap-2">
						<AlertTriangle color={colors.destructive} size={20} />
						<Text className="font-display-semibold text-destructive text-lg">
							{job ? "Deleting your account" : "Checking account status"}
						</Text>
					</View>
					<Text className="text-muted-foreground text-sm leading-5">
						{job
							? "This keeps running on our side if you close the app. You'll be signed out when it's done."
							: "Couldn’t check your account status. Please try again."}
					</Text>
					{!job ? (
						<Button label="Try again" onPress={() => void refetch()} />
					) : (
						<View className="flex-row items-center gap-2">
							<ActivityIndicator size="small" color={colors.destructive} />
							<Text className="flex-1 font-medium text-destructive text-sm">
								{getAccountDeletionStatusMessage(job)}
							</Text>
						</View>
					)}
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
