import type { UserDto } from "@opnshelf/api";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { EditProfile } from "./EditProfile";

const mocks = vi.hoisted(() => ({ update: vi.fn() }));

vi.mock("react-native", () => ({
	ActivityIndicator: "spinner",
	Linking: { openURL: vi.fn() },
	Pressable: "pressable",
	Switch: "switch",
	View: "view",
}));
vi.mock("lucide-react-native", () => ({
	ExternalLink: "icon",
	RefreshCw: "icon",
}));
vi.mock("@/components/profile/AvatarEditor", () => ({
	AvatarEditor: "avatar",
}));
vi.mock("@/components/profile/Atmochi", () => ({ AtmochiSprite: "sprite" }));
vi.mock("@/components/marks/BlueskyMark", () => ({ BlueskyMark: "mark" }));
vi.mock("@/components/marks/TangledMark", () => ({ TangledMark: "mark" }));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/components/ui/text-field", () => ({ TextField: "text-field" }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: { atmochi: null }, isPending: false }),
}));
vi.mock("@opnshelf/api", () => ({
	usersControllerGetProfileAtmochiOptions: (options: object) => options,
}));
vi.mock("@/lib/use-profile", () => ({
	useProfileSetup: () => ({
		updateProfile: { mutate: mocks.update, isPending: false },
		uploadAvatar: {},
		deleteAvatar: {},
		refreshSocialLinks: {},
	}),
}));

it("puts the Atmochi switch back when saving fails, even without a pet", () => {
	let tree!: ReactTestRenderer;
	act(() => {
		tree = create(
			<EditProfile
				user={{ handle: "a.test", showAtmochiOnProfile: true } as UserDto}
			/>,
		);
	});
	const toggle = () =>
		tree.root.findByProps({
			accessibilityLabel: "Show Atmochi on your profile",
		}).props;

	act(() => toggle().onValueChange(false));
	expect(toggle().value).toBe(false);
	const [variables, options] = mocks.update.mock.calls[0] ?? [];
	expect(variables).toEqual({ body: { showAtmochiOnProfile: false } });

	act(() => options.onError());
	expect(toggle()).toMatchObject({ value: true, disabled: false });
});
