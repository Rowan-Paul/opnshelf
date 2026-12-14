import { router } from "expo-router";
import { Stack } from "expo-router/stack";
import { AppHeader, HeaderBackButton } from "@/components/AppHeader";

export default function ReleaseNotesLayout() {
	return (
		<Stack
			screenOptions={{
				header: (props) => <AppHeader {...props} insideModal />,
				headerLeft: () => <HeaderBackButton onPress={() => router.back()} />,
			}}
		/>
	);
}
