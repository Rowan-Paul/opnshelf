/** Lives outside `src/app`: Expo Router would turn a test there into a route. */
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import YearInReviewScreen from "@/app/profile/[handle]/year/[year]";

const did = "did:plc:owner";
const mocks = vi.hoisted(() => ({
	auth: { user: null as { did: string } | null, isLoading: true },
}));

vi.mock("expo-router", () => ({
	Stack: { Screen: "stack-screen" },
	useLocalSearchParams: () => ({ handle: "owner.test", year: "2026" }),
}));
vi.mock("react-native", () => ({ View: "view" }));
vi.mock("lucide-react-native", () => ({ Lock: "icon" }));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: ({ enabled }: { enabled: boolean }) => ({
		data: enabled ? { year: 2026 } : undefined,
		error: null,
	}),
}));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/lib/use-public-profile", () => ({
	usePublicProfile: () => ({ data: { did, watchesPublic: false } }),
}));
vi.mock("@/components/ui/states", () => ({
	EmptyState: "empty-state",
	ErrorState: "error-state",
}));
vi.mock("@/components/profile/YearInReview", () => ({
	YearInReview: "year-in-review",
	YearInReviewSkeleton: "year-in-review-skeleton",
}));

it("waits for the session check before calling a year private", () => {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(<YearInReviewScreen />);
	});
	const shown = () => JSON.stringify(renderer.toJSON());
	expect(shown()).toContain("year-in-review-skeleton");

	mocks.auth = { user: { did }, isLoading: false };
	act(() => renderer.update(<YearInReviewScreen />));
	expect(shown()).toContain('"type":"year-in-review"');

	mocks.auth = { user: null, isLoading: false };
	act(() => renderer.update(<YearInReviewScreen />));
	expect(shown()).toContain("Watches are private.");
});
