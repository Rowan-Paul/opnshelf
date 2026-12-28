import {
	type AtmochiDto,
	usersControllerGetProfileAtmochiOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { PawPrint } from "lucide-react-native";
import { Linking, Pressable, View } from "react-native";
import { Text } from "@/components/ui/text";
import { posthog } from "@/lib/posthog";
import { useThemeColors } from "@/theme/colors";

const FRAME = 24;

/** The pet facing forward and standing still: row 0, column 1 of its sheet. */
export function AtmochiSprite({
	spriteSheet,
	scale,
}: {
	spriteSheet: AtmochiDto["spriteSheet"];
	/** Whole numbers only, or the pixels smear. */
	scale: 1 | 2;
}) {
	const colors = useThemeColors();
	const size = FRAME * scale;
	return (
		<View
			className="shrink-0 items-center justify-center overflow-hidden"
			style={{ width: size, height: size }}
		>
			{spriteSheet ? (
				<Image
					source={{ uri: spriteSheet }}
					contentFit="fill"
					style={{
						position: "absolute",
						top: 0,
						left: -size,
						width: size * 3,
						height: size * 4,
					}}
				/>
			) : (
				<PawPrint color={colors.mutedForeground} size={size / 2} />
			)}
		</View>
	);
}

/** The Atmochi a user chose to show. Nothing when it can't be loaded. */
export function ProfileAtmochi({ handle }: { handle: string }) {
	const { data, isPending } = useQuery(
		usersControllerGetProfileAtmochiOptions({ path: { handle } }),
	);
	if (isPending) {
		return (
			<View className="flex-row items-center gap-2">
				<View className="size-12 rounded bg-background-subtle" />
				<View className="h-3.5 w-20 rounded bg-background-subtle" />
			</View>
		);
	}
	const pet = data?.atmochi;
	if (!pet) return null;
	return (
		<Pressable
			accessibilityRole="link"
			accessibilityLabel={`${pet.name}, Atmochi`}
			onPress={() => {
				posthog?.capture("atmochi_opened");
				Linking.openURL(pet.url).catch(() => {});
			}}
			className="max-w-full flex-row items-center gap-2 self-start"
		>
			<AtmochiSprite spriteSheet={pet.spriteSheet} scale={2} />
			<View className="min-w-0 shrink">
				<Text className="font-medium text-foreground text-sm" numberOfLines={1}>
					{pet.name}
				</Text>
				<Text className="text-muted-foreground text-xs">Atmochi</Text>
			</View>
		</Pressable>
	);
}
