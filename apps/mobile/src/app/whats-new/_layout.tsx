import { router, Stack } from "expo-router";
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
