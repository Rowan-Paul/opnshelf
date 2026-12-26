import type { UserDto } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountSection } from "./AccountSection";

const mocks = vi.hoisted(() => ({ getAtmochi: vi.fn(), update: vi.fn() }));

vi.mock("@opnshelf/api", async (importActual) => ({
	...(await importActual<typeof import("@opnshelf/api")>()),
	usersControllerGetProfileAtmochiOptions: () => ({
		queryKey: ["atmochi"],
		queryFn: mocks.getAtmochi,
	}),
	usersControllerUpdateMyProfileMutation: () => ({ mutationFn: mocks.update }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const pet = { name: "Mochi", url: "https://atmochi.pet", spriteSheet: null };

function show(showAtmochiOnProfile: boolean) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<AccountSection
				user={{ handle: "alice.test", showAtmochiOnProfile } as UserDto}
			/>
		</QueryClientProvider>,
	);
	return screen.getByRole<HTMLButtonElement>("switch", { name: /Atmochi/ });
}

beforeEach(() => {
	mocks.getAtmochi.mockReset();
	mocks.update.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

it("turns the Atmochi on once one is found", async () => {
	mocks.getAtmochi.mockResolvedValue({ atmochi: pet });
	const toggle = show(false);
	await screen.findByText("View Mochi");
	expect(toggle.getAttribute("aria-checked")).toBe("false");
	fireEvent.click(toggle);
	await waitFor(() =>
		expect(mocks.update.mock.calls[0]?.[0]).toEqual({
			body: { showAtmochiOnProfile: true },
		}),
	);
});

it("tells a missing Atmochi from one it couldn't check", async () => {
	mocks.getAtmochi.mockRejectedValue(new Error("502"));
	const toggle = show(false);
	await screen.findByText("Couldn't check right now");
	expect(toggle.disabled).toBe(true);
});

it("can be turned off after the pet is gone, and again when saving fails", async () => {
	mocks.getAtmochi.mockResolvedValue({ atmochi: null });
	mocks.update.mockRejectedValue(new Error("offline"));
	const toggle = show(true);
	await waitFor(() => expect(screen.queryByText("Checking…")).toBeNull());
	fireEvent.click(toggle);
	await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce());
	await waitFor(() => expect(toggle.disabled).toBe(false));
	expect(toggle.getAttribute("aria-checked")).toBe("true");
});
