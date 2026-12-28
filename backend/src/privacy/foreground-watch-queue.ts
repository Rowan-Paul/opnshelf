const MAX_PENDING = 64;

type Wake = () => void;

/** Wait for the previous write without holding a PostgreSQL connection. */
export class ForegroundWatchQueue {
	private readonly accounts = new Map<string, Wake[]>();
	private waiting = 0;

	constructor(
		private readonly busy: () => Error,
		private readonly timeoutMs: number,
		private readonly maxWaitingPerAccount = 8,
	) {}

	has(ownerDid: string) {
		return this.accounts.has(ownerDid);
	}

	async run<T>(
		ownerDid: string,
		work: (deadline: number) => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		signal?.throwIfAborted();
		const deadline = performance.now() + this.timeoutMs;
		if (this.accounts.size + this.waiting >= MAX_PENDING) throw this.busy();
		const existing = this.accounts.get(ownerDid);
		const queue = existing ?? [];
		if (existing) {
			if (queue.length >= this.maxWaitingPerAccount) throw this.busy();

			await new Promise<void>((resolve, reject) => {
				const abort = () => remove(signal?.reason);
				const wake = () => {
					cleanup();
					resolve();
				};
				const cleanup = () => {
					this.waiting--;
					clearTimeout(timer);
					signal?.removeEventListener("abort", abort);
				};
				const remove = (error: unknown) => {
					const index = queue.indexOf(wake);
					if (index === -1) return;
					queue.splice(index, 1);
					cleanup();
					reject(error);
				};
				const timer = setTimeout(() => remove(this.busy()), this.timeoutMs);
				queue.push(wake);
				this.waiting++;
				signal?.addEventListener("abort", abort, { once: true });
			});
		} else {
			this.accounts.set(ownerDid, queue);
		}

		try {
			signal?.throwIfAborted();
			if (performance.now() >= deadline) throw this.busy();
			return await work(deadline);
		} finally {
			const next = queue.shift();
			if (next) next();
			else this.accounts.delete(ownerDid);
		}
	}
}
