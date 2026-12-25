import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationEmailSection } from "./NotificationEmailSection";

const mocks = vi.hoisted(() => ({
	settings: { email: "viewer@example.com", emailVerified: true },
	mutateAsync: vi.fn(),
}));
vi.mock("@opnshelf/api", () => ({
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
