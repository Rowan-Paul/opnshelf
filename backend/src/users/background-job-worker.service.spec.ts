import { BackgroundJobWorkerService } from "./background-job-worker.service";

const STEPS = [
	"reapStaleRunningJobs",
	"processNextDeletionJob",
	"watchPrivacy",
	"contentPrivacy",
	"retiredSettings",
];

describe("BackgroundJobWorkerService", () => {
	it.each(STEPS)("runs the other steps in order when %s fails", async (bad) => {
		const ran: string[] = [];
		const step = (name: string) => async () => {
			ran.push(name);
			if (name === bad) throw new Error("broken step");
		};
		const worker = new BackgroundJobWorkerService(
			{
				reapStaleRunningJobs: step("reapStaleRunningJobs"),
				processNextDeletionJob: step("processNextDeletionJob"),
			} as never,
			{ tick: step("watchPrivacy") } as never,
			{ tick: step("contentPrivacy") } as never,
			{ tick: step("retiredSettings") } as never,
		);
		const error = vi.fn();
		Object.assign(worker, { logger: { error } });

		await (worker as unknown as { tick(): Promise<void> }).tick();

		expect(ran).toEqual(STEPS);
		expect(error).toHaveBeenCalledTimes(1);
		expect(error).toHaveBeenCalledWith(expect.stringContaining("broken step"));
	});
});
