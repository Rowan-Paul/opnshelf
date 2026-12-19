import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDeletionGate } from "./AccountDeletionGate";

const mockUseQuery = vi.fn();
const mockLogout = vi.fn();
let isAuthenticated = true;
const modalOpened = vi.fn();
const modalClosed = vi.fn();

Object.defineProperties(HTMLDialogElement.prototype, {
	showModal: {
		configurable: true,
		value(this: HTMLDialogElement) {
			this.open = true;
			modalOpened();
		},
	},
	close: {
		configurable: true,
		value(this: HTMLDialogElement) {
			this.open = false;
			modalClosed();
		},
	},
});

vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({
		isAuthenticated,
		user: isAuthenticated ? { did: "did:plc:deleted" } : null,
		logout: mockLogout,
	}),
}));

vi.mock("@tanstack/react-query", () => ({
	useQuery: (opts: unknown) => mockUseQuery(opts),
}));

// Keep the real status helpers; stub only the generated query-options builder,
// which touches the unconfigured API client under test.
vi.mock("@opnshelf/api", async (importActual) => ({
	...(await importActual<typeof import("@opnshelf/api")>()),
	usersControllerGetMyAccountDeletionOptions: () => ({
		queryKey: ["account-deletion"],
	}),
}));

function job(overrides: Record<string, unknown>) {
	return {
		id: "job-1",
		status: "running",
		totalRecords: 10,
		deletedRecords: 5,
		currentStep: "movies",
		createdAt: "2026-08-01T00:00:00.000Z",
		...overrides,
	};
}

beforeEach(() => {
	isAuthenticated = true;
	mockUseQuery.mockReturnValue({ data: null, error: null });
});

afterEach(() => {
	cleanup();
	mockUseQuery.mockReset();
	mockLogout.mockReset();
});

describe("AccountDeletionGate", () => {
	it.each([
		{ status: "running", lastError: undefined, message: "Deleting movies…" },
		{
			status: "waiting_retry",
			lastError:
				"Your data store is rate limiting deletion. We'll resume automatically.",
			message:
				"Your data store is rate limiting deletion. We'll resume automatically.",
		},
	])("blocks the page for a $status job after reload", async ({
		status,
		lastError,
		message,
	}) => {
		mockUseQuery.mockReturnValue({
			data: job({ status, lastError }),
			error: null,
		});
		render(<AccountDeletionGate />);

		expect(await screen.findByText("Deleting your account")).toBeTruthy();
		expect(screen.getByText(message)).toBeTruthy();
		expect(mockLogout).not.toHaveBeenCalled();
	});

	it("keeps the dialog open until logout clears the user", async () => {
		mockUseQuery.mockReturnValue({ data: job({}), error: null });
		const view = render(<AccountDeletionGate />);

		mockUseQuery.mockReturnValue({
			data: job({ status: "completed" }),
			error: null,
		});
		view.rerender(<AccountDeletionGate />);

		await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
		expect(
			await screen.findByText("Your account has been deleted."),
		).toBeTruthy();

		mockUseQuery.mockReturnValue({
			data: undefined,
			error: null,
			isPending: true,
		});
		view.rerender(<AccountDeletionGate />);
		expect(screen.getByText("Your account has been deleted.")).toBeTruthy();
		expect(mockLogout).toHaveBeenCalledTimes(1);

		isAuthenticated = false;
		view.rerender(<AccountDeletionGate />);
		expect(screen.queryByText("Deleting your account")).toBeNull();
	});

	it("keeps the profile blocked when the poll first sees the revoked session", async () => {
		mockUseQuery.mockReturnValue({ data: job({}), error: null });
		const view = render(<AccountDeletionGate />);

		mockUseQuery.mockReturnValue({ data: job({}), error: { status: 401 } });
		view.rerender(<AccountDeletionGate />);

		expect(await screen.findByText("Signing you out…")).toBeTruthy();
		expect(screen.queryByText("Your account has been deleted.")).toBeNull();
		expect(mockLogout).toHaveBeenCalledTimes(1);
	});

	it("blocks a restored session while it checks for an active deletion", () => {
		mockUseQuery.mockReturnValue({
			data: undefined,
			error: null,
			isPending: true,
		});
		render(<AccountDeletionGate />);
		expect(
			screen.getByRole("alertdialog", { name: "Checking account status" }),
		).toBeTruthy();
	});

	it("keeps a failed initial check modal and lets the user retry", () => {
		const refetch = vi.fn();
		mockUseQuery.mockReturnValue({
			data: undefined,
			error: new Error("offline"),
			refetch,
		});
		const view = render(<AccountDeletionGate />);
		expect(
			screen.getByRole("alertdialog", { name: "Checking account status" }),
		).toBeTruthy();
		expect(modalOpened).toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(refetch).toHaveBeenCalledOnce();
		mockUseQuery.mockReturnValue({ data: null, error: null });
		view.rerender(<AccountDeletionGate />);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(modalClosed).toHaveBeenCalled();
	});

	it("unblocks after the latest attempt fails under a different job ID", async () => {
		mockUseQuery.mockReturnValue({ data: job({}), error: null });
		const view = render(<AccountDeletionGate />);
		expect(await screen.findByText("Deleting your account")).toBeTruthy();
		mockUseQuery.mockReturnValue({
			data: job({ id: "job-2", status: "failed" }),
			error: null,
		});
		view.rerender(<AccountDeletionGate />);
		expect(screen.queryByText("Deleting your account")).toBeNull();
		expect(mockLogout).not.toHaveBeenCalled();
	});

	it("stays logged in when the only job on file finished long ago", async () => {
		// An account that was deleted and signed up again keeps its old completed
		// job, and the server hands back the most recent job whatever its status.
		mockUseQuery.mockReturnValue({
			data: job({ status: "completed" }),
			error: null,
		});
		render(<AccountDeletionGate />);

		await waitFor(() =>
			expect(screen.queryByText("Deleting your account")).toBeNull(),
		);
		expect(mockLogout).not.toHaveBeenCalled();
	});

	it("renders nothing when there is no deletion job", () => {
		render(<AccountDeletionGate />);

		expect(screen.queryByText("Deleting your account")).toBeNull();
		expect(mockLogout).not.toHaveBeenCalled();
	});
});
