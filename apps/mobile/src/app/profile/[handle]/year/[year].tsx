import {
	getHttpStatus,
	retryTransientFailures,
	yearInReviewControllerGetYearInReviewOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { Lock } from "lucide-react-native";
import { View } from "react-native";
import { ProfileSubScreen } from "@/components/profile/ProfileSubScreen";
import {
	YearInReview,
	YearInReviewSkeleton,
} from "@/components/profile/YearInReview";
import { EmptyState, ErrorState } from "@/components/ui/states";

/** Same URL as the Web App's page, so a shared link opens here (ADR 0023). */
export default function YearInReviewScreen() {
	const { handle, year } = useLocalSearchParams<{
		handle: string;
		year: string;
	}>();
	return (
		<ProfileSubScreen handle={handle ?? ""} title="Year in Review">
			{(profile) => <YearInReviewContent {...profile} year={year ?? ""} />}
		</ProfileSubScreen>
	);
}

function YearInReviewContent({
	userDid,
	handle,
	isOwner,
	watchesPublic,
	year,
}: {
	userDid: string;
	handle: string;
	isOwner: boolean;
	watchesPublic: boolean;
	year: string;
}) {
	const isYear = /^\d{4}$/.test(year);
	const canRead = isOwner || watchesPublic;
	const {
		data: review,
		error,
		refetch,
	} = useQuery({
		...yearInReviewControllerGetYearInReviewOptions({
			path: { userDid, year: Number(year) },
		}),
		enabled: isYear && canRead,
		retry: retryTransientFailures,
	});

	// A 403 wins over the copy read before the owner made their Watches private.
	if (!canRead || getHttpStatus(error) === 403)
		return (
			<View className="px-4 pt-4 pb-12">
				<EmptyState variant="card" icon={Lock} message="Watches are private." />
			</View>
		);
	if (review)
		return (
			<YearInReview review={review} handle={handle} canShare={watchesPublic} />
		);
	if (!isYear || getHttpStatus(error) === 404)
		return <ErrorState title={`There is no ${year} in Review`} />;
	if (error)
		return (
			<ErrorState
				message="Couldn't load this Year in Review."
				onRetry={() => void refetch()}
			/>
		);
	return <YearInReviewSkeleton />;
}
