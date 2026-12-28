import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { ProfileAtmochi } from "./Atmochi";

const mocks = vi.hoisted(() => ({
	useQuery: vi.fn(),
	openURL: vi.fn(),
	capture: vi.fn(),
}));

vi.mock("@/lib/posthog", () => ({ posthog: { capture: mocks.capture } }));
vi.mock("react-native", () => ({
	Linking: { openURL: mocks.openURL },
	Pressable: "pressable",
	View: "view",
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("expo-image", () => ({ Image: "expo-image" }));
vi.mock("lucide-react-native", () => ({ PawPrint: "paw" }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("@tanstack/react-query", () => ({ useQuery: mocks.useQuery }));
vi.mock("@opnshelf/api", () => ({
	usersControllerGetProfileAtmochiOptions: (options: object) => options,
}));

const pet = {
	name: "Mochi",
	url: "https://atmochi.pet/@alice.test",
	spriteSheet: "data:image/png;base64,AAAA" as string | null,
};

function show(result: object): ReactTestRenderer {
	mocks.useQuery.mockReturnValue(result);
	let tree!: ReactTestRenderer;
	act(() => {
		tree = create(<ProfileAtmochi handle="alice.test" />);
	});
	return tree;
}

beforeEach(() => {
	mocks.openURL.mockReset().mockResolvedValue(undefined);
});

it("shows the standing frame and opens the pet's room", () => {
	const { root } = show({ data: { atmochi: pet }, isPending: false });
	const image = root.findByType("expo-image" as never);
	expect(image.props.source).toEqual({ uri: pet.spriteSheet });
	expect(image.props.style).toMatchObject({
		left: -48,
		width: 144,
		height: 192,
	});

	const link = root.findByType("pressable" as never);
	expect(link.props.accessibilityLabel).toBe("Mochi, Atmochi");
	act(() => link.props.onPress());
	expect(mocks.openURL).toHaveBeenCalledWith(pet.url);
	expect(mocks.capture).toHaveBeenCalledExactlyOnceWith("atmochi_opened");
});

it("shows a paw for a pet without a picture", () => {
	const { root } = show({
		data: { atmochi: { ...pet, spriteSheet: null } },
		isPending: false,
	});
	expect(root.findAllByType("expo-image" as never)).toHaveLength(0);
	expect(root.findAllByType("paw" as never)).toHaveLength(1);
});

it("shows nothing without a pet or when the read fails", () => {
	expect(
		show({ data: { atmochi: null }, isPending: false }).toJSON(),
	).toBeNull();
	expect(show({ data: undefined, isPending: false }).toJSON()).toBeNull();
});
