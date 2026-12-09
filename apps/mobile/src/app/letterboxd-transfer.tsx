import { router, Stack, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LetterboxdTransfer } from "@/components/letterboxd/LetterboxdTransfer";
import { EndReachedScrollView } from "@/lib/use-end-reached";

export default function LetterboxdTransferScreen() {
	const insets = useSafeAreaInsets();
	// Opened from onboarding, Done returns to the step it left.
	const { from } = useLocalSearchParams<{ from?: string }>();
	return (
		// The content grows to the viewport so the result's actions sit at its
		// foot. The bottom inset is padding here, not an automatic content inset:
		// that one is added on top of the grown content and makes a page that
		// fits scroll by the height of the home indicator.
		<EndReachedScrollView
			className="flex-1 bg-background"
			contentContainerClassName="grow px-4 pt-4"
			contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
			contentInsetAdjustmentBehavior="never"
			alwaysBounceVertical={false}
			keyboardShouldPersistTaps="handled"
		>
			<Stack.Screen
				options={{ headerShown: true, title: "Letterboxd transfer" }}
			/>
			<LetterboxdTransfer
				onDone={from === "onboarding" ? () => router.back() : undefined}
			/>
		</EndReachedScrollView>
	);
}
