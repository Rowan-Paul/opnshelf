import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { NotificationsStep } from "./NotificationsStep";

const mocks = vi.hoisted(() => ({
	settings: undefined as Record<string, unknown> | undefined,
	request: vi.fn(),
	confirm: vi.fn(),
	update: vi.fn(),
	next: vi.fn(),
}));
vi.mock("@opnshelf/api", async () => ({
	ONBOARDING_NOTIFICATION_TOPICS: (
		await import("../../../../../packages/api/src/onboarding-notifications")
	).ONBOARDING_NOTIFICATION_TOPICS,
	getErrorMessage: (error: { message?: string }, fallback: string) =>
		error.message ?? fallback,
	notificationsControllerSettingsOptions: () => ({
		queryKey: ["notifications"],
	}),
	notificationsControllerRequestEmailMutation: () => ({
		mutationFn: mocks.request,
	}),
	notificationsControllerConfirmEmailMutation: () => ({
		mutationFn: mocks.confirm,
	}),
	notificationsControllerUpdateSettingsMutation: () => ({
		mutationFn: mocks.update,
	}),
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: mocks.settings, isError: false }),
	useMutation: (options: { mutationFn: unknown }) => ({
		mutateAsync: options.mutationFn,
	}),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.stubGlobal(
	"ResizeObserver",
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	},
);

const ALL = {
	emailWatchlistReleases: true,
	emailNewSeasons: true,
	emailNewReleases: true,
	emailStats: true,
};
beforeEach(() => {
	vi.resetAllMocks();
	mocks.settings = { email: "viewer@example.com", emailVerified: true, ...ALL };
});
const click = (name: string) =>
	fireEvent.click(screen.getByRole("button", { name }));
const setup = () => render(<NotificationsStep onNext={mocks.next} />);

it("saves only email topics to a confirmed address with one click", async () => {
	setup();
	fireEvent.click(screen.getByRole("switch", { name: "New seasons" }));
	expect(mocks.update).not.toHaveBeenCalled();
	click("Email me updates");
	await waitFor(() => expect(mocks.next).toHaveBeenCalledOnce());
	expect(mocks.update).toHaveBeenCalledWith({
		body: { ...ALL, emailNewSeasons: false },
	});
	expect(mocks.request).not.toHaveBeenCalled();
});

it("confirms a new address before saving, and survives a wrong code", async () => {
	mocks.settings = { email: null, emailVerified: false, ...ALL };
	mocks.confirm.mockRejectedValueOnce(new Error("Invalid code"));
	setup();
	click("Email me updates");
	fireEvent.change(
		screen.getByRole("textbox", { name: "Notification email address" }),
		{ target: { value: "New@Example.com" } },
	);
	click("Send code");
	const code = await screen.findByRole("textbox", {
		name: "Six-digit confirmation code",
	});
	expect(mocks.request).toHaveBeenCalledWith({
		body: { email: "new@example.com" },
	});
	fireEvent.change(code, { target: { value: "123456" } });
	click("Confirm and continue");
	expect((await screen.findByRole("alert")).textContent).toBe("Invalid code");
	expect(mocks.next).not.toHaveBeenCalled();
	click("Confirm and continue");
	await waitFor(() => expect(mocks.next).toHaveBeenCalledOnce());
	expect(mocks.update).toHaveBeenCalledWith({ body: ALL });
});

it("does not confirm the first address when the choices cannot be saved", async () => {
	mocks.settings = { email: "new@example.com", emailVerified: false, ...ALL };
	mocks.update.mockRejectedValue(new Error("Could not save"));
	setup();
	click("Email me updates");
	click("Send code");
	fireEvent.change(
		await screen.findByRole("textbox", { name: "Six-digit confirmation code" }),
		{ target: { value: "123456" } },
	);
	click("Confirm and continue");
	expect((await screen.findByRole("alert")).textContent).toBe("Could not save");
	expect(mocks.confirm).not.toHaveBeenCalled();
});

it("can switch to a different address and back", () => {
	setup();
	click("Use a different email");
	expect(
		screen.getByRole("textbox", { name: "Notification email address" }),
	).toBeDefined();
	click("Back");
	expect(screen.getAllByRole("switch")).toHaveLength(4);
});

it("turns email off when no topic is left on", async () => {
	setup();
	for (const topic of screen.getAllByRole("switch")) fireEvent.click(topic);
	click("Continue without updates");
	await waitFor(() => expect(mocks.next).toHaveBeenCalledOnce());
	expect(mocks.update).toHaveBeenCalledWith({
		body: {
			emailWatchlistReleases: false,
			emailNewSeasons: false,
			emailNewReleases: false,
			emailStats: false,
		},
	});
});

it("skips without saving, also while settings are unavailable", () => {
	const { unmount } = setup();
	click("Not now");
	unmount();
	mocks.settings = undefined;
	setup();
	click("Not now");
	expect(mocks.next).toHaveBeenCalledTimes(2);
	expect(mocks.update).not.toHaveBeenCalled();
});
