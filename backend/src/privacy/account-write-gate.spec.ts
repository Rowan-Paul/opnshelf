import type { CallHandler, ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { from, lastValueFrom } from "rxjs";
import type { PrismaService } from "../prisma/prisma.service";
import {
	AccountDeletingError,
	AccountWriteGate,
	AccountWriteInterceptor,
	AllowedDuringAccountDeletion,
} from "./account-write-gate";

const DID = "did:plc:writer";

function setup(deleting = false) {
	const findFirst = vi.fn(async () => (deleting ? { id: "job" } : null));
	const gate = new AccountWriteGate({
		backgroundJob: { findFirst },
	} as unknown as PrismaService);
	const interceptor = new AccountWriteInterceptor(gate, new Reflector());
	const request = (
		method: string,
		handler: () => Promise<unknown>,
		{ did = DID as string | null, route = () => {} } = {},
	) =>
		lastValueFrom(
			interceptor.intercept(
				{
					getHandler: () => route,
					switchToHttp: () => ({
						getRequest: () => ({ method, user: did ? { did } : undefined }),
					}),
				} as unknown as ExecutionContext,
				{ handle: () => from(handler()) } as CallHandler,
			),
		);
	return { gate, request, findFirst };
}

describe("AccountWriteGate", () => {
	it("holds the account until the handler is done, also when it fails", async () => {
		const { gate, request } = setup();
		let finish!: () => void;
		const writing = request(
			"POST",
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		await vi.waitFor(() => expect(finish).toBeDefined());
		expect(gate.hasWrites(DID)).toBe(true);
		expect(gate.hasWrites("did:plc:other")).toBe(false);

		const failing = request("DELETE", async () => {
			throw new Error("PDS unavailable");
		});
		await expect(failing).rejects.toThrow("PDS unavailable");
		expect(gate.hasWrites(DID)).toBe(true);

		finish();
		await writing;
		expect(gate.hasWrites(DID)).toBe(false);
	});

	it("registers a write before it looks for a deletion", async () => {
		const { gate, request, findFirst } = setup();
		findFirst.mockImplementation(async () => {
			expect(gate.hasWrites(DID)).toBe(true);
			return null;
		});
		await request("POST", async () => "saved");
		expect(findFirst).toHaveBeenCalledOnce();
	});

	it("refuses writes while the account is being deleted", async () => {
		const { gate, request } = setup(true);
		const handler = vi.fn(async () => "saved");
		for (const method of ["POST", "PUT", "PATCH", "DELETE"])
			await expect(request(method, handler)).rejects.toBeInstanceOf(
				AccountDeletingError,
			);
		expect(handler).not.toHaveBeenCalled();
		expect(gate.hasWrites(DID)).toBe(false);
	});

	it("leaves reads, anonymous requests and allowed routes alone", async () => {
		const { request, findFirst } = setup(true);
		const route = () => {};
		AllowedDuringAccountDeletion()(route);
		await expect(request("GET", async () => "read")).resolves.toBe("read");
		await expect(
			request("POST", async () => "feedback", { did: null }),
		).resolves.toBe("feedback");
		await expect(
			request("DELETE", async () => "signed out", { route }),
		).resolves.toBe("signed out");
		expect(findFirst).not.toHaveBeenCalled();
	});
});
