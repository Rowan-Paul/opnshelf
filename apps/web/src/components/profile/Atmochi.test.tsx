import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProfileAtmochi } from "./Atmochi";

const mocks = vi.hoisted(() => ({ getAtmochi: vi.fn() }));

vi.mock("@opnshelf/api", async (importActual) => ({
	...(await importActual<typeof import("@opnshelf/api")>()),
	usersControllerGetProfileAtmochiOptions: () => ({
		queryKey: ["atmochi"],
		queryFn: mocks.getAtmochi,
	}),
}));

const pet = {
	name: "Mochi",
	url: "https://atmochi.pet/@alice.test",
	spriteSheet: "data:image/png;base64,AAAA",
};

function show() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<ProfileAtmochi handle="alice.test" />
		</QueryClientProvider>,
	).container;
}

beforeEach(() => {
	mocks.getAtmochi.mockReset();
});
afterEach(cleanup);

it("links the pet to its room", async () => {
	mocks.getAtmochi.mockResolvedValue({ atmochi: pet });
	const container = show();
	const link = await screen.findByRole("link", { name: /Mochi/ });
	expect(link.getAttribute("href")).toBe(pet.url);
	expect(container.querySelector("img")?.getAttribute("src")).toBe(
		pet.spriteSheet,
	);
});

it("shows a pet without a picture by name", async () => {
	mocks.getAtmochi.mockResolvedValue({
		atmochi: { ...pet, spriteSheet: null },
	});
	const container = show();
	await screen.findByRole("link", { name: /Mochi/ });
	expect(container.querySelector("img")).toBeNull();
});

it("shows nothing without a pet", async () => {
	mocks.getAtmochi.mockResolvedValue({ atmochi: null });
	const container = show();
	await waitFor(() => expect(container.innerHTML).toBe(""));
});

it("shows nothing when the read fails", async () => {
	mocks.getAtmochi.mockRejectedValue(new Error("502"));
	const container = show();
	await waitFor(() => expect(container.innerHTML).toBe(""));
});
