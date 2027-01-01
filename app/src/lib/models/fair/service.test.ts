import { expect, test } from 'vitest';
import type { FromWorker, ToWorker } from './protocol';
import { FairService, isAbort } from './service';

class FakeWorker {
	sent: ToWorker[] = [];
	terminated = false;
	onmessage: ((event: { data: FromWorker }) => void) | null = null;
	onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
	postMessage(message: ToWorker) {
		this.sent.push(structuredClone(message));
	}
	terminate() {
		this.terminated = true;
	}
	calls() {
		return this.sent.filter((m) => m.type === 'call');
	}
	reply(id: number, result: unknown) {
		this.onmessage?.({ data: { id, ok: true, result } });
	}
}

function setup() {
	const workers: FakeWorker[] = [];
	const spawn = () => {
		const worker = new FakeWorker();
		workers.push(worker);
		return worker as unknown as Worker;
	};
	const service = new FairService(spawn, () => ({ wasmUrl: 'w', crate: 'c', version: '1', sha256: 's', manifestUrl: 'm' }));
	return { service, workers };
}

test('a newer run with the same key aborts the older one; other keys are left alone', async () => {
	const { service, workers } = setup();
	const other = service.run({ scenario: 'ssp585' }, { supersede: 'b' });
	const older = service.run({ scenario: 'ssp245' }, { supersede: 'a' });
	const failed = older.catch((err: unknown) => err);
	const newer = service.run({ scenario: 'ssp126' }, { supersede: 'a' });
	expect(isAbort(await failed)).toBe(true);
	const [b, a1, a2] = workers[0]!.calls();
	expect(workers[0]!.sent).toContainEqual({ type: 'cancel', id: a1!.id });
	// A late answer to the aborted run is ignored.
	workers[0]!.reply(a1!.id, 'old');
	workers[0]!.reply(a2!.id, 'new');
	workers[0]!.reply(b!.id, 'other');
	expect(await newer).toBe('new');
	expect(await other).toBe('other');
});

test('a caller can abort, before and during a run', async () => {
	const { service, workers } = setup();
	const control = new AbortController();
	const run = service.run({ scenario: 'ssp245' }, { signal: control.signal }).catch((err: unknown) => err);
	control.abort('any reason');
	expect(isAbort(await run)).toBe(true);
	expect(isAbort(await service.run({ scenario: 'ssp245' }, { signal: control.signal }).catch((err: unknown) => err))).toBe(true);
	expect(workers[0]!.calls()).toHaveLength(1);
});

test('a dead worker rejects what was waiting, and the next call gets a new one', async () => {
	const { service, workers } = setup();
	const lost = service.info();
	workers[0]!.onerror?.({ message: 'boom', preventDefault() {} });
	await expect(lost).rejects.toThrow('boom');
	expect(workers[0]!.terminated).toBe(true);
	const again = service.info();
	workers[1]!.reply(workers[1]!.calls()[0]!.id, { scenarios: [] });
	expect(await again).toEqual({ scenarios: [] });
	// A fatal reply, such as a trap, has the same effect.
	const trapped = service.run({ scenario: 'x' });
	workers[1]!.onmessage?.({ data: { id: workers[1]!.calls()[1]!.id, ok: false, message: 'unreachable', fatal: true } });
	await expect(trapped).rejects.toThrow('unreachable');
	expect(workers[1]!.terminated).toBe(true);
});
