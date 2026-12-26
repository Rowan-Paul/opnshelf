import type { PublicUserProfileDto } from "@opnshelf/api";
import { Linking } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileHeader } from "./ProfileHeader";

vi.mock("react-native", () => ({
	Linking: { openURL: vi.fn(() => Promise.resolve()) },
	Pressable: "Pressable",
	StyleSheet: { absoluteFill: {} },
	View: "View",
}));
vi.mock("@opnshelf/api", () => ({
	socialControllerFollowMutation: () => ({}),
	socialControllerUnfollowMutation: () => ({}),
}));
vi.mock("@tanstack/react-query", () => ({
	useMutation: () => ({ isPending: false, mutate: vi.fn() }),
	useQueryClient: () => ({}),
}));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("lucide-react-native", () => ({
	Check: "Check",
	ExternalLink: "ExternalLink",
	User: "User",
	UserPlus: "UserPlus",
}));
vi.mock("@/components/ui/text", () => ({ Text: "Text" }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({}) }));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/use-public-profile", () => ({
	useRelationship: () => ({ data: undefined }),
}));
vi.mock("@/lib/use-social", () => ({ invalidateSocialQueries: vi.fn() }));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));

const profile = {
	did: "did:plc:test",
	handle: "rowan.test",
	displayName: "Rowan",
	avatar: null,
	blueskyProfileUrl: "https://bsky.app/profile/rowan.test",
	tangledProfileUrl: "https://tangled.org/rowan.test",
	showBlueskyOnProfile: true,
	showTangledOnProfile: true,
	followersCount: 0,
	followingCount: 0,
} as PublicUserProfileDto;

function renderLinks(overrides: Partial<PublicUserProfileDto> = {}) {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(
			<ProfileHeader
				profile={{ ...profile, ...overrides }}
				handle={profile.handle}
				isOwner
				isAuthenticated
				onPressConnections={vi.fn()}
			/>,
		);
	});
	return renderer.root.findAll(
		(node) =>
			(node.type as unknown) === "Pressable" &&
			node.props.accessibilityRole === "link",
	);
}

describe("ProfileHeader social links", () => {
	beforeEach(() => vi.clearAllMocks());

	it("opens the enabled links", () => {
		const links = renderLinks();
		expect(links.map((link) => link.props.accessibilityLabel)).toEqual([
			"Bluesky profile",
			"Tangled profile",
		]);
		act(() => links[1].props.onPress());
		expect(Linking.openURL).toHaveBeenCalledWith(profile.tangledProfileUrl);
	});

	it("hides links that are turned off or not found", () => {
		expect(
			renderLinks({ showBlueskyOnProfile: false, tangledProfileUrl: null }),
		).toEqual([]);
	});
});
