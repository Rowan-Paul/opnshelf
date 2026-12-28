import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { AchievementShelf } from "@/components/achievements/AchievementShelf";
import { ProfileSubScreen } from "@/components/profile/ProfileSubScreen";

/** All Achievements at the Web App's `/profile/{handle}/achievements`. */
export default function ProfileAchievementsScreen() {
	const { handle, achievement } = useLocalSearchParams<{
		handle: string;
		/** Tier key of a shared Achievement, opened on top of the shelf. */
		achievement?: string;
	}>();

	return (
		<ProfileSubScreen handle={handle ?? ""} title="Achievements">
			{({ userDid, handle: profileHandle }) => (
				<View className="px-4 pt-4 pb-12">
					<AchievementShelf
						handle={profileHandle}
						did={userDid}
						openTier={achievement}
						onClose={() => router.setParams({ achievement: undefined })}
					/>
				</View>
			)}
		</ProfileSubScreen>
	);
}
