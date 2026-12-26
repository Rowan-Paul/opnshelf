import { getAccountDeletionStatusMessage } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	isAccountDeletionRunning,
	useAccountDeletionGate,
} from "./use-account-deletion";

// React Query only polls where `window` exists, as it does in React Native.
vi.hoisted(() => {
	Object.assign(globalThis, { window: globalThis });
});

const api = vi.hoisted(() => ({ getDeletion: vi.fn() }));
const auth = vi.hoisted(() => ({ signOut: vi.fn(), authenticated: true }));
const recent = vi.hoisted(() => ({ forgetAccount: vi.fn() }));

vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	usersControllerGetMyAccountDeletionQueryKey: () => [
		"users",
		"me",
		"account-deletion",
	],
	usersControllerGetMyAccountDeletion: async () => ({
		data: await api.getDeletion(),
	}),
}));

vi.mock("react-native", () => ({
	AppState: { addEventListener: () => ({ remove: () => {} }) },
}));

vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({
		isAuthenticated: auth.authenticated,
		signOut: auth.signOut,
		user: auth.authenticated ? { did: "did:plc:deleted" } : null,
	}),
}));

vi.mock("@/lib/recent-accounts", () => recent);

let mounted: { unmount(): void } | null = null;
let activeClient: QueryClient | null = null;

function renderHook() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: Infinity } },
	});
	activeClient = client;
	let current: ReturnType<typeof useAccountDeletionGate>["job"] = null;
	let checking = false;
	let initialError = false;
	let refetch: ReturnType<typeof useAccountDeletionGate>["refetch"];

	function TestComponent(): ReactNode {
		({
			job: current,
			checking,
			initialError,
			refetch,
		} = useAccountDeletionGate());
		return null;
	}

	const tree = () => (
		<QueryClientProvider client={client}>
			<TestComponent />
		</QueryClientProvider>
	);
	let view: ReturnType<typeof create>;
	act(() => {
		view = create(tree());
		mounted = view;
	});

	return {
		get current() {
			return current;
		},
		get checking() {
			return checking;
		},
		get initialError() {
			return initialError;
		},
		refetch: () => refetch(),
		rerender: () => act(() => view.update(tree())),
	};
}

afterEach(() => {
	// Tear the tree down, or a still-polling query keeps firing into the next test.
	act(() => {
		mounted?.unmount();
	});
	mounted = null;
	activeClient?.clear();
	activeClient = null;
	api.getDeletion.mockReset();
	auth.signOut.mockReset();
	auth.authenticated = true;
	recent.forgetAccount.mockReset();
});

describe("useAccountDeletionGate", () => {
	it("picks up a job already running on the server (app restart)", async () => {
		api.getDeletion.mockResolvedValue({
			id: "job-1",
			status: "running",
			currentStep: "movies",
		});
		const hook = renderHook();

		await act(async () => {
			await vi.waitFor(() => expect(hook.current?.status).toBe("running"));
		});
		expect(isAccountDeletionRunning(hook.current)).toBe(true);
		// Forgotten while running: a revoked session after an app restart would
		// never reach the completion branch.
		expect(recent.forgetAccount).toHaveBeenCalledWith("did:plc:deleted");
		expect(auth.signOut).not.toHaveBeenCalled();
	});

	it("shows the rate-limit wait for a pending job after app restart", async () => {
		const lastError =
			"Your data store is rate limiting deletion. We'll resume automatically.";
		api.getDeletion.mockResolvedValue({
			id: "job-1",
			status: "waiting_retry",
			currentStep: "episodes",
			deletedRecords: 3,
			totalRecords: 20,
			lastError,
		});
		const hook = renderHook();

		await act(async () => {
			await vi.waitFor(() =>
				expect(hook.current?.status).toBe("waiting_retry"),
			);
		});
		expect(isAccountDeletionRunning(hook.current)).toBe(true);
		expect(hook.current && getAccountDeletionStatusMessage(hook.current)).toBe(
			lastError,
		);
		expect(auth.signOut).not.toHaveBeenCalled();
	});

	it("keeps completion visible until sign-out clears the user", async () => {
		api.getDeletion.mockResolvedValue({ id: "job-1", status: "running" });
		const hook = renderHook();

		await act(async () => {
			await vi.waitFor(() => expect(hook.current?.status).toBe("running"));
		});
		expect(auth.signOut).not.toHaveBeenCalled();

		// Stand in for the next poll rather than waiting out the 2s interval.
		await act(async () => {
			activeClient?.setQueryData(["users", "me", "account-deletion"], {
				id: "job-1",
				status: "completed",
			});
			await vi.waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
		});
		expect(hook.current?.status).toBe("completed");

		await act(async () => {
			activeClient?.setQueryData(["users", "me", "account-deletion"], null);
		});
		expect(hook.current?.status).toBe("completed");
		expect(auth.signOut).toHaveBeenCalledTimes(1);

		auth.authenticated = false;
		hook.rerender();
		expect(hook.current).toBeNull();
	});

	it("blocks before the restored session's first deletion-status response", () => {
		api.getDeletion.mockReturnValue(new Promise(() => {}));
		const hook = renderHook();
		expect(hook.checking).toBe(true);
	});

	it("blocks after a failed initial check, while retrying, and releases only after success", async () => {
		let resolveRetry!: (value: null) => void;
		const pendingRetry = new Promise<null>((resolve) => {
			resolveRetry = resolve;
		});
		api.getDeletion
			.mockRejectedValueOnce(new Error("offline"))
			.mockReturnValueOnce(pendingRetry);
		const hook = renderHook();
		await act(async () => {
			await vi.waitFor(() => expect(hook.initialError).toBe(true));
		});
		expect(hook.checking).toBe(true);
		await act(async () => {
			void hook.refetch();
			await vi.waitFor(() => expect(api.getDeletion).toHaveBeenCalledTimes(2));
		});
		// Still no server response: the retry must keep the root gate blocking,
		// and the message must not blink back to the neutral loader.
		expect(hook.initialError).toBe(true);
		expect(hook.checking).toBe(true);
		expect(hook.current).toBeNull();

		await act(async () => {
			resolveRetry(null);
			await vi.waitFor(() => expect(hook.checking).toBe(false));
		});
		expect(hook.initialError).toBe(false);
		expect(hook.current).toBeNull();
	});

	it("checks again by itself after a failed initial check", async () => {
		api.getDeletion
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue(null);
		const hook = renderHook();
		await act(async () => {
			await vi.waitFor(() => expect(hook.initialError).toBe(true));
		});
		await act(async () => {
			await vi.waitFor(() => expect(hook.checking).toBe(false), {
				timeout: 5_000,
			});
		});
		expect(api.getDeletion).toHaveBeenCalledTimes(2);
	});

	it("reconciles an observed job with the latest failed attempt", async () => {
		api.getDeletion.mockResolvedValue({ id: "job-1", status: "running" });
		const hook = renderHook();
		await act(async () => {
			await vi.waitFor(() => expect(hook.current?.status).toBe("running"));
		});
		await act(async () => {
			activeClient?.setQueryData(["users", "me", "account-deletion"], {
				id: "job-2",
				status: "failed",
			});
			await vi.waitFor(() => expect(hook.current).toBeNull());
		});
		expect(hook.checking).toBe(false);
		expect(auth.signOut).not.toHaveBeenCalled();
	});

	it("stays signed in when the only job on file finished long ago", async () => {
		// An account that was deleted and signed up again keeps its old completed
		// job, and the server hands back the most recent job whatever its status.
		api.getDeletion.mockResolvedValue({ id: "old-job", status: "completed" });
		const hook = renderHook();

		await act(async () => {
			await vi.waitFor(() => expect(hook.checking).toBe(false));
			expect(hook.current).toBeNull();
		});
		expect(auth.signOut).not.toHaveBeenCalled();
	});

	it("stays put when there is no deletion job", async () => {
		api.getDeletion.mockResolvedValue(null);
		const hook = renderHook();

		await act(async () => {
			await vi.waitFor(() => expect(api.getDeletion).toHaveBeenCalled());
		});
		expect(isAccountDeletionRunning(hook.current)).toBe(false);
		expect(auth.signOut).not.toHaveBeenCalled();
	});
});
