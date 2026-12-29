import { X } from "lucide-react-native";
import type { ReactNode } from "react";
import { Modal, Pressable, View } from "react-native";
import {
	initialWindowMetrics,
	SafeAreaProvider,
	useSafeAreaInsets,
} from "react-native-safe-area-context";
import { HeaderBackButton } from "@/components/AppHeader";
import { Text } from "@/components/ui/text";
import { useThemeColors } from "@/theme/colors";

type CardProps = {
	children: ReactNode;
	/** Opens the list. Left out on the list itself. */
	onAll?: () => void;
	onClose: () => void;
};

function Card({ children, onAll, onClose }: CardProps) {
	const colors = useThemeColors();
	const insets = useSafeAreaInsets();
	return (
		<View
			className="flex-1 items-center justify-center bg-black/50"
			style={{
				paddingTop: insets.top + 16,
				paddingBottom: insets.bottom + 16,
				paddingLeft: insets.left + 16,
				paddingRight: insets.right + 16,
			}}
		>
			<Pressable
				accessible={false}
				className="absolute inset-0"
				onPress={onClose}
			/>
			<View
				accessibilityViewIsModal
				className="w-full max-w-xl flex-1 overflow-hidden rounded-2xl border border-border bg-background"
				style={{ maxHeight: 800 }}
			>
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
			</View>
		</View>
	);
}

/**
 * The Changelogs on Android: a card over a dimmed Home, like the dialog on Web.
 * Android draws a `modal` route as a full page. A native Modal also covers the
 * Banner and the Watching dock, which sit above the navigator.
 */
export function ChangelogsCard({
	onBack,
	...card
}: CardProps & {
	/** The system back button or gesture. */
	onBack: () => void;
}) {
	return (
		<Modal
			visible
			transparent
			statusBarTranslucent
			navigationBarTranslucent
			animationType="fade"
			onRequestClose={onBack}
		>
			{/* The Banner takes the top inset from the screens below it, not from here. */}
			<SafeAreaProvider initialMetrics={initialWindowMetrics}>
				<Card {...card} />
			</SafeAreaProvider>
		</Modal>
	);
}
