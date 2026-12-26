import {
	type AccountDeletionJobDto,
	type UserDto,
	usersControllerGetMyAccountDeletionOptions,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	useAccountDeletionGate,
	useAccountDeletionJob,
} from "./use-account-deletion";

const api = vi.hoisted(() => ({ getDeletion: vi.fn() }));
const auth = vi.hoisted(() => ({
	user: null as Partial<UserDto> | null,
	logout: vi.fn(),
}));

vi.mock("@opnshelf/api", async (importActual) => ({
	...(await importActual<typeof import("@opnshelf/api")>()),
	usersControllerGetMyAccountDeletionOptions: () => ({
		queryKey: ["account-deletion"],
		queryFn: api.getDeletion,
	}),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({
		user: auth.user,
		isAuthenticated: !!auth.user,
		logout: auth.logout,
	}),
}));
vi.mock("#/lib/recent-accounts", () => ({ forgetAccount: vi.fn() }));

const did = "did:plc:member";
const job = (
	status: string,
	id = "job-1",
	created = "2026-12-01",
): AccountDeletionJobDto => ({
	id,
	status: status as AccountDeletionJobDto["status"],
	totalRecords: 10,
	deletedRecords: 5,
	createdAt: `${created}T00:00:00.000Z`,
});

let queryClient: QueryClient;
/** What the gate returned in every render, in order. */
let renders: (string | null)[];

function renderGate() {
	return renderHook(
		() => {
			const blocking = useAccountDeletionGate();
			renders.push(blocking?.status ?? null);
			return { blocking, latest: useAccountDeletionJob() };
		},
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>
					{children}
				</QueryClientProvider>
			),
		},
	);
}

beforeEach(() => {
	queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: 60_000 } },
	});
	renders = [];
	auth.user = null;
	api.getDeletion.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
	cleanup();
	queryClient.clear();
	vi.useRealTimers();
	vi.resetAllMocks();
});

it("never blocks or asks again when the session answer says there is no deletion", async () => {
	const view = renderGate();
	auth.user = { did, accountDeletion: null };
	view.rerender();
	await act(async () => {});

	expect(new Set(renders)).toEqual(new Set([null]));
	expect(api.getDeletion).not.toHaveBeenCalled();
});

it("blocks in the first render that knows the user while a deletion runs", async () => {
	const view = renderGate();
	renders = [];
	auth.user = { did, accountDeletion: job("running") };
	view.rerender();

	expect(new Set(renders)).toEqual(new Set(["running"]));
	expect(view.result.current.latest?.status).toBe("running");
});

it("follows the deletion from the session answer until it is done", async () => {
	vi.useFakeTimers();
	api.getDeletion.mockResolvedValue(job("completed"));
	auth.user = { did, accountDeletion: job("running") };
	const view = renderGate();
	expect(view.result.current.blocking?.status).toBe("running");

	await act(() => vi.advanceTimersByTimeAsync(2_100));

	expect(view.result.current.blocking?.status).toBe("completed");
	expect(auth.logout).toHaveBeenCalledOnce();
});

it("does not let the session answer undo a deletion started on this page", async () => {
	auth.user = { did, accountDeletion: null };
	const view = renderGate();
	act(() => {
		queryClient.setQueryData(
			usersControllerGetMyAccountDeletionOptions().queryKey,
			job("queued"),
		);
	});
	await waitFor(() =>
		expect(view.result.current.blocking?.status).toBe("queued"),
	);

	auth.user = { did, accountDeletion: null };
	view.rerender();

	expect(view.result.current.blocking?.status).toBe("queued");
	expect(view.result.current.latest?.status).toBe("queued");
});

it.each([
	["no deletion", null],
	["an earlier failed attempt", job("failed", "job-0", "2026-11-01")],
])("blocks and polls when a later session answer brings a deletion after %s", async (_name, before) => {
	vi.useFakeTimers();
	auth.user = { did, accountDeletion: before };
	const view = renderGate();
	expect(view.result.current.blocking).toBeNull();

	api.getDeletion.mockResolvedValue(job("completed"));
	auth.user = { did, accountDeletion: job("running") };
	view.rerender();
	expect(view.result.current.blocking?.status).toBe("running");

	await act(() => vi.advanceTimersByTimeAsync(2_100));
	expect(view.result.current.blocking?.status).toBe("completed");
	expect(auth.logout).toHaveBeenCalledOnce();
});

it("keeps a failed attempt available for the settings page without blocking", () => {
	auth.user = { did, accountDeletion: job("failed") };
	const view = renderGate();

	expect(view.result.current.blocking).toBeNull();
	expect(view.result.current.latest?.status).toBe("failed");
});

it("asks an older API without covering the page, and blocks once it says so", async () => {
	let answer!: (value: AccountDeletionJobDto) => void;
	api.getDeletion.mockReturnValue(
		new Promise((resolve) => {
			answer = resolve;
		}),
	);
	auth.user = { did };
	const view = renderGate();
	expect(api.getDeletion).toHaveBeenCalledOnce();
	expect(view.result.current.blocking).toBeNull();

	await act(async () => answer(job("running")));
	await waitFor(() =>
		expect(view.result.current.blocking?.status).toBe("running"),
	);
});

it("does not block a healthy account when an older API fails the check", async () => {
	api.getDeletion.mockRejectedValue(new Error("offline"));
	auth.user = { did };
	const view = renderGate();
	await waitFor(() => expect(api.getDeletion).toHaveBeenCalledOnce());
	await act(async () => {});

	expect(view.result.current.blocking).toBeNull();
});
