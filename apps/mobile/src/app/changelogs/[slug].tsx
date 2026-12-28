import { useLocalSearchParams } from "expo-router";
import { ChangelogsScreen } from "@/components/changelogs/ChangelogsScreen";
export default function ChangelogsDetail() {
	const { slug } = useLocalSearchParams<{ slug: string }>();
	return <ChangelogsScreen slug={slug} />;
}
