import { X } from "lucide-react-native";
import type { ReactNode } from "react";
import { Modal, Pressable, View } from "react-native";
import { HeaderBackButton } from "@/components/AppHeader";
import { ModalCard } from "@/components/ui/page-sheet-modal";
import { Text } from "@/components/ui/text";
import { useThemeColors } from "@/theme/colors";

/**
 * The Changelogs on Android: a card over a dimmed Home, like the dialog on Web.
 * Android draws a `modal` route as a full page. A native Modal also covers the
 * Banner and the Watching dock, which sit above the navigator.
 */
export function ChangelogsCard({
	children,
	onAll,
	onBack,
	onClose,
}: {
	children: ReactNode;
	/** Opens the list. Left out on the list itself. */
	onAll?: () => void;
	/** The system back button or gesture. */
	onBack: () => void;
	onClose: () => void;
}) {
	const colors = useThemeColors();
	return (
		<Modal
			visible
			transparent
			statusBarTranslucent
			navigationBarTranslucent
			animationType="fade"
			onRequestClose={onBack}
		>
			<View className="flex-1 bg-black/50">
				<ModalCard onClose={onClose}>
					<View className="h-14 flex-row items-center gap-3 border-border border-b px-4">
						{onAll ? <HeaderBackButton onPress={onAll} /> : null}
						<Text className="flex-1 font-display-semibold text-foreground text-xl">
							Changelogs
						</Text>
						<Pressable
							accessibilityRole="button"
							accessibilityLabel="Close"
							hitSlop={12}
							onPress={onClose}
						>
							<X color={colors.mutedForeground} size={24} />
						</Pressable>
					</View>
					{children}
				</ModalCard>
			</View>
		</Modal>
	);
}
