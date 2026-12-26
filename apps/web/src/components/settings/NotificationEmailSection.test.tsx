import { act, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationEmailSection } from "./NotificationEmailSection";

const mocks = vi.hoisted(() => ({
	settings: { email: "viewer@example.com", emailVerified: true },
	mutateAsync: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@opnshelf/api", () => ({
	getErrorMessage: (error: { message: string }) => error.message,
	notificationsControllerSettingsOptions: () => ({
		queryKey: ["notifications"],
	}),
	notificationsControllerConfirmEmailMutation: () => ({}),
	notificationsControllerRequestEmailMutation: () => ({}),
	notificationsControllerTestNotificationMutation: () => ({}),
	notificationsControllerUpdateSettingsMutation: () => ({}),
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: mocks.settings, isLoading: false, isError: false }),
	useMutation: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
beforeEach(() => {
	mocks.settings = { email: "viewer@example.com", emailVerified: true };
	vi.clearAllMocks();
});

describe("email setup", () => {
	it("shows verified email options directly during onboarding", () => {
		render(<NotificationEmailSection onboarding />);
		expect(screen.getByText("Sending to viewer@example.com")).toBeDefined();
		expect(
			screen.queryByRole("button", { name: "Send test email" }),
		).toBeNull();
		expect(
			screen.getByRole("button", { name: "Use a different email" }),
		).toBeDefined();
	});
	it("shows setup before verification and keeps options visible after verification", () => {
		mocks.settings.emailVerified = false;
		const { rerender } = render(<NotificationEmailSection onboarding />);
		expect(
			screen.getByRole("button", { name: "Add email address" }),
		).toBeDefined();
		expect(screen.queryByRole("textbox")).toBeNull();
		mocks.settings = { ...mocks.settings, emailVerified: true };
		rerender(<NotificationEmailSection onboarding />);
		expect(
			screen.queryByRole("button", { name: "Send test email" }),
		).toBeNull();
		expect(screen.getAllByRole("switch")).toHaveLength(4);
	});
	it("sends and confirms the code in a dialog, keeping the step when closed", async () => {
		mocks.mutateAsync.mockResolvedValue(undefined);
		render(<NotificationEmailSection onboarding />);
		fireEvent.click(
			screen.getByRole("button", { name: "Use a different email" }),
		);
		expect(
			screen.getByRole("dialog", { name: "Use a different email" }),
		).toBeDefined();
		fireEvent.change(
			screen.getByRole("textbox", { name: "Notification email address" }),
			{ target: { value: " new@example.com " } },
		);
		await act(async () =>
			fireEvent.click(
				screen.getByRole("button", { name: "Send confirmation code" }),
			),
		);
		expect(mocks.mutateAsync).toHaveBeenCalledWith({
			body: { email: "new@example.com" },
		});

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		fireEvent.click(
			screen.getByRole("button", { name: "Enter confirmation code" }),
		);
		fireEvent.change(
			screen.getByRole("textbox", { name: "Six-digit confirmation code" }),
			{ target: { value: "123456" } },
		);
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Confirm email" })),
		);
		expect(mocks.mutateAsync).toHaveBeenLastCalledWith({
			body: { code: "123456" },
		});
		expect(screen.queryByRole("dialog")).toBeNull();
	});
	it("stays on the code step when the code is rejected", async () => {
		mocks.mutateAsync.mockResolvedValueOnce(undefined);
		render(<NotificationEmailSection />);
		fireEvent.click(
			screen.getByRole("button", { name: "Use a different email" }),
		);
		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: "new@example.com" },
		});
		await act(async () =>
			fireEvent.click(
				screen.getByRole("button", { name: "Send confirmation code" }),
			),
		);
		mocks.mutateAsync.mockRejectedValueOnce({ message: "Invalid code" });
		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: "000000" },
		});
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Confirm email" })),
		);
		expect(
			screen.getByRole("dialog", { name: "Confirm your email" }),
		).toBeDefined();
		expect(toast.error).toHaveBeenCalledWith("Invalid code");
	});
	it("keeps maintenance options visible and mobile categories in the Mobile App", () => {
		render(<NotificationEmailSection />);
		expect(
			screen.getByRole("button", { name: "Send test email" }),
		).toBeDefined();
		expect(
			screen.queryByRole("switch", { name: "Sync errors and disconnections" }),
		).toBeNull();
	});
});
