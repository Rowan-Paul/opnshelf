import { EventEmitter } from "node:events";
import type { AuthenticatedRequest } from "../auth/types";
import { WatchPickerController } from "./watch-picker.controller";
import type { WatchPickerService } from "./watch-picker.service";

vi.mock("../prisma/prisma.service", () => ({ PrismaService: vi.fn() }));

describe("Pick for me requests", () => {
	const get = vi.fn();
	const controller = new WatchPickerController({
		get,
	} as unknown as WatchPickerService);
	const request = (destroyed: boolean) =>
		({
			user: { did: "did:plc:test" },
			res: Object.assign(new EventEmitter(), { destroyed }),
		}) as unknown as AuthenticatedRequest;

	it("tells the picker when the client disconnects, also before it starts", () => {
		const open = request(false);
		controller.get(open, { minutes: 180 });
		const signal: AbortSignal = get.mock.calls[0][2];
		expect(signal.aborted).toBe(false);
		open.res?.emit("close");
		expect(signal.aborted).toBe(true);

		controller.get(request(true), { minutes: 180 });
		expect(get.mock.calls[1][2].aborted).toBe(true);
	});
});
