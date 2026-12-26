import { yearInReviewCardPath, yearInReviewPath } from "@opnshelf/api";
import { File, Paths } from "expo-file-system";
import { openBrowserAsync } from "expo-web-browser";
import { Platform, Share } from "react-native";
import { env } from "@/lib/env";

/** Share the public page. Resolves to whether the User completed the share. */
export async function shareYearInReviewLink(
	handle: string,
	year: number,
): Promise<boolean> {
	// message carries the URL (Android ignores the `url` field).
	const result = await Share.share({
		message: `${env.siteUrl}${yearInReviewPath(handle, year)}`,
		title: `${year} in Review`,
	});
	return result.action === Share.sharedAction;
}

/**
 * Hand over the image card. iOS shares the file itself. React Native cannot
 * share a file on Android, and a native module for it would need a store build,
 * so Android opens the image in the browser, which can save and share it.
 */
export async function openYearInReviewCard(
	handle: string,
	year: number,
): Promise<void> {
	const url = `${env.siteUrl}${yearInReviewCardPath(handle, year)}`;
	if (Platform.OS !== "ios") {
		await openBrowserAsync(url);
		return;
	}
	const file = await File.downloadFileAsync(
		url,
		new File(Paths.cache, `opnshelf-${year}-in-review.png`),
		{ idempotent: true },
	);
	await Share.share({ url: file.uri });
}
