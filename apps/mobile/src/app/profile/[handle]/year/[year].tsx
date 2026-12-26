import {
	getHttpStatus,
	retryTransientFailures,
	usersControllerGetMySettingsOptions,
	yearInReviewControllerGetYearInReviewHoursOptions,
	yearInReviewControllerGetYearInReviewOptions,
	yearOnOpnshelfControllerGetYearOnOpnshelfOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";
import { Lock } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import {
	YearInReview,
	YearInReviewSkeleton,
} from "@/components/profile/YearInReview";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { useAuth } from "@/lib/auth-context";
import { usePublicProfile } from "@/lib/use-public-profile";

/**
 * Same URL as the Web App's page, so a shared link opens here (ADR 0023). The
 * review draws its own top bar in the year's colours; only a dead end gets the
 * native header.
 */
export default function YearInReviewScreen() {
	const { handle = "", year = "" } = useLocalSearchParams<{
		handle: string;
		year: string;
	}>();
	const { user, isLoading: isAuthLoading } = useAuth();
	const profileQuery = usePublicProfile(handle);
	const profile = profileQuery.data;
	const isYear = /^\d{4}$/.test(year);
	const watchesPublic = profile?.watchesPublic === true;
	const isOwner = !!user && user.did === profile?.did;
	const canRead = watchesPublic || isOwner;
	const {
		data: review,
		error,
		refetch,
	} = useQuery({
		...yearInReviewControllerGetYearInReviewOptions({
			path: { userDid: profile?.did ?? "", year: Number(year) },
		}),
		enabled: isYear && !!profile && canRead,
		retry: retryTransientFailures,
	});
	const { data: hours } = useQuery({
		...yearInReviewControllerGetYearInReviewHoursOptions({
			path: { userDid: profile?.did ?? "", year: Number(year) },
		}),
		enabled: isYear && isOwner,
		retry: retryTransientFailures,
	});
	const { data: settings } = useQuery({
		...usersControllerGetMySettingsOptions(),
		enabled: isOwner,
	});
	const { data: everyone } = useQuery({
		...yearOnOpnshelfControllerGetYearOnOpnshelfOptions({
			path: { year: Number(year) },
		}),
		enabled: isYear,
		retry: retryTransientFailures,
	});

	if (profileQuery.isError && !profile)
		return (
			<Notice>
				<ErrorState
					title="Profile not found"
					message="This user doesn't exist or their profile is unavailable."
				/>
			</Notice>
		);
	// Until the session check settles, a private year may still be the reader's own.
	if (isYear && profile && !canRead && isAuthLoading)
		return <YearInReviewSkeleton year={Number(year)} />;
	// A 403 wins over the copy read before the owner made their Watches private.
	if ((profile && !canRead) || getHttpStatus(error) === 403)
		return (
			<Notice>
				<View className="px-4 pt-4 pb-12">
					<EmptyState
						variant="card"
						icon={Lock}
						message="Watches are private."
					/>
				</View>
			</Notice>
		);
	if (review && profile)
		return (
			<YearInReview
				// The opening plays again for another year.
				key={review.year}
				review={review}
				owner={profile}
				everyone={everyone}
				hours={isOwner ? hours : undefined}
				timeFormat={settings?.timeFormat}
				isOwner={isOwner}
				canShare={watchesPublic}
			/>
		);
	if (!isYear || getHttpStatus(error) === 404)
		return (
			<Notice>
				<ErrorState title={`There is no ${year} in Review`} />
			</Notice>
		);
	if (error)
		return (
			<Notice>
				<ErrorState
					message="Couldn't load this Year in Review."
					onRetry={() => void refetch()}
				/>
			</Notice>
		);
	return <YearInReviewSkeleton year={Number(year)} />;
}

function Notice({ children }: { children: ReactNode }) {
	return (
		<View className="flex-1 bg-background">
			<Stack.Screen options={{ headerShown: true, title: "Year in Review" }} />
			{children}
		</View>
	);
}
