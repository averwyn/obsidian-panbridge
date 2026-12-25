export interface SyncNoticeHandle {
	setMessage: (message: string) => void;
	hide: () => void;
}

type SyncNoticeFactory = (
	message: string,
	duration: number,
) => SyncNoticeHandle;

export class SyncNotifier {
	private active: SyncNoticeHandle | null = null;
	private stopped = false;

	constructor(
		private readonly enabled: () => boolean,
		private readonly create: SyncNoticeFactory,
	) {}

	start(message: string): void {
		if (this.stopped) return;
		this.closeActive();
		if (this.enabled()) this.active = this.create(message, 0);
	}

	update(message: string): void {
		if (this.stopped) return;
		if (!this.enabled()) {
			this.closeActive();
			return;
		}
		this.active?.setMessage(message);
	}

	finish(message: string, duration = 8_000): void {
		if (this.stopped) return;
		this.closeActive();
		if (this.enabled()) this.create(message, duration);
	}

	show(message: string, duration = 5_000): void {
		if (this.stopped) return;
		if (this.enabled()) this.create(message, duration);
	}

	stop(): void {
		this.stopped = true;
		this.closeActive();
	}

	private closeActive(): void {
		this.active?.hide();
		this.active = null;
	}
}
