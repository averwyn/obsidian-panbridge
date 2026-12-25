export function shouldRunScheduledSync(
	lastAttemptAt: number,
	intervalMinutes: number,
	now: number,
): boolean {
	if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return false;
	return now - lastAttemptAt >= intervalMinutes * 60_000;
}

export class DebouncedSyncTrigger {
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly sync: () => void | Promise<void>,
		private readonly delayMs: number,
		private readonly timers: {
			setTimeout: typeof setTimeout;
			clearTimeout: typeof clearTimeout;
		},
	) {}

	notify(delayMs = this.delayMs): void {
		this.cancel();
		this.timer = this.timers.setTimeout(() => {
			this.timer = null;
			void Promise.resolve(this.sync());
		}, delayMs);
	}

	cancel(): void {
		if (this.timer !== null) this.timers.clearTimeout(this.timer);
		this.timer = null;
	}
}
