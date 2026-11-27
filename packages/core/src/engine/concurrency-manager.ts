import { CancellationError, ConfigError, ErrorCode } from "@llmbench/types";

interface QueueWaiter {
	wake: () => void;
	cancelled: boolean;
}

const COMPACTION_THRESHOLD = 64;

export class ConcurrencyManager {
	private running = 0;
	private queue: Array<QueueWaiter | undefined> = [];
	private head = 0;

	constructor(private maxConcurrency: number) {
		if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
			throw new ConfigError(
				ErrorCode.CONFIG_INVALID,
				"maxConcurrency must be a positive integer",
				"concurrency",
			);
		}
	}

	async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		if (signal?.aborted) {
			throw new CancellationError();
		}

		if (this.running < this.maxConcurrency) {
			this.running++;
		} else {
			await this.acquireSlot(signal);
		}

		try {
			return await fn();
		} finally {
			this.releaseSlot();
		}
	}

	private acquireSlot(signal?: AbortSignal): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			if (!signal) {
				this.queue.push({ wake: resolve, cancelled: false });
				return;
			}

			const waiter: QueueWaiter = {
				wake: () => {
					signal.removeEventListener("abort", onAbort);
					resolve();
				},
				cancelled: false,
			};

			const onAbort = () => {
				waiter.cancelled = true;
				reject(new CancellationError());
			};

			signal.addEventListener("abort", onAbort, { once: true });
			this.queue.push(waiter);
		});
	}

	private releaseSlot(): void {
		const next = this.dequeueNext();
		if (next) {
			// Hand the running slot directly to the queued waiter so no concurrent
			// newcomer can steal it while the waiter's promise resumes.
			next.wake();
		} else {
			this.running--;
		}
	}

	private dequeueNext(): QueueWaiter | undefined {
		while (this.head < this.queue.length) {
			const waiter = this.queue[this.head];
			this.queue[this.head] = undefined;
			this.head++;

			if (this.head === this.queue.length) {
				this.queue.length = 0;
				this.head = 0;
			} else if (this.head >= COMPACTION_THRESHOLD && this.head * 2 >= this.queue.length) {
				this.queue = this.queue.slice(this.head);
				this.head = 0;
			}

			if (waiter && !waiter.cancelled) {
				return waiter;
			}
		}
		return undefined;
	}
}
