import { expect, test, vi } from 'vitest';
import { measureFrames } from './frames';

function controls() {
	return { prepare: vi.fn(async () => {}), frame: vi.fn(async () => 0), slide: vi.fn(), rotate: vi.fn() };
}

test.each([
	'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)',
	'llvmpipe (LLVM 19.1.7, 256 bits)', 'Mesa softpipe', 'lavapipe', 'Software Rasterizer',
	'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)', 'WARP'
])('refuses to time a software rasteriser (%s)', async (renderer) => {
	const map = controls();
	const report = await measureFrames(renderer, map);
	expect(report).toMatchObject({ renderer, status: 'refused', reason: expect.stringMatching(/software rasteriser/) });
	expect(report).not.toHaveProperty('motions');
	expect(map.prepare).not.toHaveBeenCalled();
});

test.each(['', 'WebKit WebGL', 'unknown'])('does not accept a hidden renderer (%s)', async (renderer) => {
	const report = await measureFrames(renderer, controls());
	expect(report.status).toBe('refused');
	expect(report).not.toHaveProperty('motions');
});

test('three independent motions take 600 intervals each, omitting exactly ten warm-ups', async () => {
	const map = controls();
	let t = 0;
	const motions: { slides: number[]; rotations: number[]; frames: number }[] = [];
	map.prepare.mockImplementation(async () => {
		motions.push({ slides: [], rotations: [], frames: 0 });
	});
	map.slide.mockImplementation((level: number) => motions.at(-1)!.slides.push(level));
	map.rotate.mockImplementation((degrees: number) => motions.at(-1)!.rotations.push(degrees));
	map.frame.mockImplementation(async () => {
		const frame = motions.at(-1)!.frames++;
		// Includes a starting timestamp. In reverse order the 301st and 571st
		// of 600 values land exactly on the two steps below.
		const measured = frame - 10;
		const dt = measured <= 0 ? 1000 : measured <= 30 ? 18 : measured <= 300 ? 16.7 : 10;
		t += dt;
		return t;
	});
	const renderer = 'ANGLE (Intel, Intel UHD Graphics)';
	const result = await measureFrames(renderer, map);
	const summary = { frames: 600, minMs: 10, medianMs: 16.7, p95Ms: 18, maxMs: 18, medianBudget: 'met', p95Budget: 'missed' };
	expect(result).toEqual({ renderer, status: 'measured', budgetMs: 16.7, motions: { slider: summary, rotate: summary, both: summary } });
	const slides = Array.from({ length: 610 }, (_, i) => Math.min(i % 100, 100 - i % 100) / 10);
	const rotations = Array.from({ length: 610 }, (_, i) => (i + 1) * 1.5);
	expect(motions).toEqual([
		{ slides, rotations: [], frames: 611 },
		{ slides: [], rotations, frames: 611 },
		{ slides, rotations, frames: 611 }
	]);
});

test('interrupting a motion discards even completed measurements', async () => {
	const map = controls();
	map.rotate.mockImplementation(() => { throw new Error('Lost graphics context'); });
	const result = await measureFrames('Adreno (TM) 650', map);
	expect(result).toMatchObject({ status: 'error', reason: 'Lost graphics context' });
	expect(result).not.toHaveProperty('motions');
	expect(map.prepare).toHaveBeenCalledTimes(2);
});
