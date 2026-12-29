import type { ComponentProps, ReactNode } from "react";
import { Modal, Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import {
	type EdgeInsets,
	initialWindowMetrics,
	SafeAreaProvider,
	useSafeAreaInsets,
} from "react-native-safe-area-context";
import { KeyboardSheetModal } from "@/components/ui/keyboard-sheet-modal";
import { cn } from "@/lib/cn";

const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Insets for content in a `PageSheetModal`: on Android the card is clear of them. */
export function usePageSheetInsets(): EdgeInsets {
	const insets = useSafeAreaInsets();
	return process.env.EXPO_OS === "android" ? NO_INSETS : insets;
}

type CardProps = {
	children: ReactNode;
	onClose: () => void;
	/** Make the card as tall as its content. The content must not be `flex-1`. */
	fitContent?: boolean;
};

/** A centred card inside a native Modal, closed by a tap outside it. */
export function ModalCard(props: CardProps) {
	// The Banner takes the top inset from the screens below it, not from here.
	return (
		<SafeAreaProvider initialMetrics={initialWindowMetrics}>
			<Card {...props} />
		</SafeAreaProvider>
	);
}

function Card({ children, onClose, fitContent }: CardProps) {
	const insets = useSafeAreaInsets();
	return (
		<View
			className="flex-1 items-center justify-center"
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
				className={cn(
					"w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-background",
					fitContent ? "shrink" : "flex-1",
				)}
				style={{ maxHeight: 800 }}
			>
				{children}
			</View>
		</View>
	);
}

/**
 * A page sheet on iOS. Android ignores `presentationStyle` and would draw a
 * full page, so there it is a card over the dimmed screen. Take the insets of
 * the content from `usePageSheetInsets`.
 */
export function PageSheetModal({
	visible,
	onRequestClose,
	onDismiss,
	fitContent,
	children,
}: {
	visible: boolean;
	onRequestClose: () => void;
	/** iOS only, like the prop of `Modal`. */
	onDismiss?: ComponentProps<typeof Modal>["onDismiss"];
	/** Android only: a page sheet always has the same height. */
	fitContent?: boolean;
	children: ReactNode;
}) {
	if (process.env.EXPO_OS === "android")
		return (
			<KeyboardSheetModal visible={visible} onRequestClose={onRequestClose}>
				<KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
					<ModalCard onClose={onRequestClose} fitContent={fitContent}>
						{children}
					</ModalCard>
				</KeyboardAvoidingView>
			</KeyboardSheetModal>
		);
	return (
		<Modal
			visible={visible}
			animationType="slide"
			presentationStyle="pageSheet"
			onRequestClose={onRequestClose}
			onDismiss={onDismiss}
		>
			{children}
		</Modal>
	);
}
