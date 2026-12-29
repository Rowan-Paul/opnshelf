import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useChangelogs } from "./use-changelogs";

const mocks = vi.hoisted(() => ({
	foreground: true,
	feed: vi.fn(),
	read: vi.fn(),
}));
vi.mock("./auth-context", () => ({ useAuth: () => ({ user: { did: "a" } }) }));
vi.mock("./env", () => ({ env: { siteUrl: "https://example.test" } }));
vi.mock("./use-foreground", () => ({ useForeground: () => mocks.foreground }));
vi.mock("@opnshelf/api", () => ({ fetchChangelogs: mocks.feed }));
vi.mock("../../../../packages/api/src/generated/sdk.gen", () => ({
	releaseNotesControllerGetReadState: mocks.read,
}));
vi.mock(
	"../../../../packages/api/src/generated/@tanstack/react-query.gen",
	() => ({ releaseNotesControllerMarkReadMutation: () => ({}) }),
);

const MINUTE = 60_000;
let client: QueryClient;
let renderer: ReactTestRenderer;
function Reader() {
	useChangelogs();
	return null;
}
const tree = () => (
	<QueryClientProvider client={client}>
		<Reader />
	</QueryClientProvider>
);
const wait = (ms: number) =>
	act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function setForeground(value: boolean) {
	mocks.foreground = value;
	await act(async () => renderer.update(tree()));
	await wait(1);
}

beforeEach(async () => {
	vi.useFakeTimers();
	mocks.foreground = true;
	mocks.feed.mockReset().mockResolvedValue([]);
	mocks.read.mockReset().mockResolvedValue({ data: { readThrough: "" } });
	client = new QueryClient();
	await act(async () => {
		renderer = create(tree());
	});
	await wait(1);
});
afterEach(async () => {
	await act(async () => renderer.unmount());
	client.clear();
	vi.useRealTimers();
});

it("does not poll while the app stays open", async () => {
	await wait(3 * 60 * MINUTE);
	expect(mocks.feed).toHaveBeenCalledTimes(1);
	expect(mocks.read).toHaveBeenCalledTimes(1);
});

it("reads the feed again on a return to the app, at most hourly", async () => {
	await setForeground(false);
	await wait(10 * MINUTE);
	await setForeground(true);
	expect(mocks.feed).toHaveBeenCalledTimes(1);

	await setForeground(false);
	await wait(60 * MINUTE);
	expect(mocks.feed).toHaveBeenCalledTimes(1);
	await setForeground(true);
	expect(mocks.feed).toHaveBeenCalledTimes(2);
});
