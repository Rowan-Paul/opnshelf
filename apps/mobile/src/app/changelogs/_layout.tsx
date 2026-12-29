import { router, Slot, useNavigation, usePathname } from "expo-router";
import { Stack } from "expo-router/stack";
import { AppHeader, HeaderBackButton } from "@/components/AppHeader";
import { ChangelogsCard } from "@/components/changelogs/ChangelogsCard";

export default function ChangelogsLayout() {
	// A layout keeps the params it was opened with, so ask for the current path.
	const onList = usePathname() === "/changelogs";
	const navigation = useNavigation();

	if (process.env.EXPO_OS === "android")
		return (
			<ChangelogsCard
				onAll={onList ? undefined : () => router.dismissTo("/changelogs")}
				onBack={() => router.back()}
				onClose={() => navigation.goBack()}
			>
				<Slot />
			</ChangelogsCard>
		);
	return (
		<Stack
			screenOptions={{
				header: (props) => <AppHeader {...props} insideModal />,
				headerLeft: () => <HeaderBackButton onPress={() => router.back()} />,
			}}
		/>
	);
}
