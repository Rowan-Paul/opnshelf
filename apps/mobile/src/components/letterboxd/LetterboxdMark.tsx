import { Image } from "expo-image";

/**
 * Letterboxd's own dots decal from letterboxd.com/about/brand, shown
 * unaltered, to say where a transfer comes from. Same choice as the Web App's
 * `LetterboxdMark`.
 */
export function LetterboxdMark({ size = 44 }: { size?: number }) {
	return (
		<Image
			source={require("../../../assets/images/letterboxd.png")}
			accessible={false}
			style={{ width: size, height: size }}
		/>
	);
}
