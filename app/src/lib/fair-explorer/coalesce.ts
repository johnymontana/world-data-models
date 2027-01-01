// Runs the newest request and never more than one at a time.
//
// While someone drags a control, aborting every unfinished run would mean no
// result until they stop. Here the run under way finishes and is shown, and
// then the newest request starts; those in between are dropped.

export class Coalescer<T> {
	private next: { value: T } | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private busy = false;

	constructor(
		/** Must not reject. */
		private readonly run: (value: T) => Promise<void>,
		/** Wait this long after the first of a burst, so a click on a stepper is one run. */
		private readonly delay = 16
	) {}

	request(value: T): void {
		this.next = { value };
		if (this.busy || this.timer !== undefined) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.drain();
		}, this.delay);
	}

	private async drain(): Promise<void> {
		this.busy = true;
		try {
			while (this.next) {
				const { value } = this.next;
				this.next = undefined;
				await this.run(value);
			}
		} finally {
			this.busy = false;
		}
	}
}
