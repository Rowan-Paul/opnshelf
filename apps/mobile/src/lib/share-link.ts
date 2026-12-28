import { Share } from "react-native";
import { env } from "@/lib/env";
import { posthog } from "@/lib/posthog";

/** Hand a Web App path to the system share sheet. */
export function shareLink({
	path,
	title,
	surface,
}: {
	path: string;
	title: string;
	surface: string;
}) {
	// message carries the URL (Android ignores the `url` field).
	Share.share({ message: `${env.siteUrl}${path}`, title })
		.then((result) => {
			if (result.action === Share.sharedAction)
				posthog?.capture("share_completed", { surface });
		})
		.catch(() => {});
}
