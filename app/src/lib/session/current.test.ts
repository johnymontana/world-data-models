import { expect, test } from 'vitest';
import type { FairRequest, FairRun } from '../models/fair/types';
import { Session, type SessionState } from './current';
import { writable } from './store';

interface Call {
	request: FairRequest;
	resolve: (run: FairRun) => void;
	reject: (error: unknown) => void;
}

function setup() {
	const calls: Call[] = [];
	const session = new Session((request) => new Promise((resolve, reject) => calls.push({ request, resolve, reject })));
	const states: SessionState[] = [];
	session.current.subscribe((state) => states.push(state));
	return { session, calls, states };
}
const run = (scenario: string) => ({ inputs: { scenario } }) as FairRun;

test('a store calls back at once, on change, and not after unsubscribing', () => {
	const store = writable(1);
	const seen: number[] = [];
	const stop = store.subscribe((v) => seen.push(v));
	store.set(2);
	stop();
	store.set(3);
	expect(seen).toEqual([1, 2]);
	expect(store.get()).toBe(3);
});

test('a run goes from running to ready, and warming is always asked for', async () => {
	const { session, calls, states } = setup();
	const done = session.select({ scenario: 'ssp126' }, { outputs: ['forcing'] });
	expect(calls[0]!.request).toEqual({ scenario: 'ssp126', outputs: ['warming', 'forcing'] });
	calls[0]!.resolve(run('ssp126'));
	expect(await done).toEqual(run('ssp126'));
	expect(states.map((s) => s.status)).toEqual(['idle', 'running', 'ready']);
	expect(states[2]!.run).toEqual(run('ssp126'));
});

test('the latest choice wins, whatever order the answers come in', async () => {
	const { session, calls } = setup();
	const first = session.select({ scenario: 'ssp126' });
	const second = session.select({ scenario: 'ssp585' });
	calls[1]!.resolve(run('ssp585'));
	await second;
	calls[0]!.resolve(run('ssp126'));
	expect(await first).toBeNull();
	expect(session.current.get()).toMatchObject({ status: 'ready', path: { scenario: 'ssp585' }, run: run('ssp585') });
});

test('a failure keeps the previous run and says why', async () => {
	const { session, calls } = setup();
	const good = session.select({ scenario: 'ssp126' });
	calls[0]!.resolve(run('ssp126'));
	await good;
	const bad = session.select({ scenario: 'nope' });
	calls[1]!.reject(new Error('unknown scenario'));
	expect(await bad).toBeNull();
	expect(session.current.get()).toEqual({ path: { scenario: 'nope' }, status: 'failed', run: run('ssp126'), error: 'unknown scenario' });
});

test('ensureRun runs the default path once', async () => {
	const { session, calls } = setup();
	const a = session.ensureRun();
	await session.ensureRun();
	expect(calls).toHaveLength(1);
	expect(calls[0]!.request.scenario).toBe('ssp245');
	calls[0]!.resolve(run('ssp245'));
	await a;
	await session.ensureRun();
	expect(calls).toHaveLength(1);
});
