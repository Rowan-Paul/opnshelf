import { Stack } from "expo-router";
import { LetterboxdTransfer } from "@/components/letterboxd/LetterboxdTransfer";
import { EndReachedScrollView } from "@/lib/use-end-reached";

export default function LetterboxdTransferScreen() {
	return (
		<EndReachedScrollView
			className="flex-1 bg-background"
			contentContainerClassName="px-4 py-4 pb-12"
			contentInsetAdjustmentBehavior="automatic"
			keyboardShouldPersistTaps="handled"
		>
			<Stack.Screen
				options={{ headerShown: true, title: "Letterboxd transfer" }}
			/>
			<LetterboxdTransfer />
		</EndReachedScrollView>
	);
}
