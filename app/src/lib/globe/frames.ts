// The animation-frame part of the original globe spike (2faa6df). These are
// browser frame intervals, not measurements of when pixels reach the panel.
export const BUDGET_MS = 16.7;
const FRAMES = 600;
const WARMUP = 10;

export const motions = ['slider', 'rotate', 'both'] as const;
type Motion = (typeof motions)[number];

interface Controls {
	/** Reset to the same view for each motion and wait for the field to draw. */
	prepare(): Promise<void>;
	frame(): Promise<number>;
	slide(level: number): void;
	rotate(degrees: number): void;
}

type Summary = ReturnType<typeof summary>;
export type FrameReport = { renderer: string; budgetMs: number } & (
	| { status: 'measured'; motions: Record<Motion, Summary> }
	| { status: 'refused' | 'error'; reason: string }
);

function summary(intervals: number[]) {
	// As in the spike, use the upper middle and sorted index floor(p × n).
	// Remove binary subtraction noise at the boundary without rounding to tenths.
	const sorted = intervals.map((ms) => Number(ms.toFixed(3))).sort((a, b) => a - b);
	const medianMs = sorted[Math.floor(0.5 * FRAMES)]!;
	const p95Ms = sorted[Math.floor(0.95 * FRAMES)]!;
	const budget = (ms: number) => ms <= BUDGET_MS ? 'met' : 'missed';
	return {
		frames: sorted.length,
		minMs: sorted[0]!, medianMs, p95Ms, maxMs: sorted.at(-1)!,
		medianBudget: budget(medianMs), p95Budget: budget(p95Ms)
	};
}

async function timeMotion(motion: Motion, controls: Controls) {
	await controls.prepare();
	const intervals: number[] = [];
	let last = await controls.frame();
	for (let i = 0; i < WARMUP + FRAMES; i++) {
		// One step of the page's actual range input each frame. Its range
		// is 0–5 °C, so each return trip takes 100 frames.
		if (motion !== 'rotate') controls.slide((50 - Math.abs((i % 100) - 50)) / 10);
		if (motion !== 'slider') controls.rotate((i + 1) * 1.5);
		const now = await controls.frame();
		if (i >= WARMUP) intervals.push(now - last);
		last = now;
	}
	return summary(intervals);
}

export async function measureFrames(renderer: string, controls: Controls): Promise<FrameReport> {
	const header = { renderer, budgetMs: BUDGET_MS };
	if (!renderer.trim() || /^(?:webkit webgl|unknown|webgl renderer)$/i.test(renderer))
		return { ...header, status: 'refused', reason: 'The browser hides the graphics renderer. Hardware acceleration could not be verified.' };
	if (/swiftshader|(?:llvm|lava|soft)pipe|swrast|software|microsoft basic render|\bwarp\b|gdi generic|mesa offscreen|osmesa/i.test(renderer))
		return { ...header, status: 'refused', reason: 'A software rasteriser is drawing the map. Its frame intervals cannot establish the graphics hardware budget.' };
	try {
		const slider = await timeMotion('slider', controls);
		const rotate = await timeMotion('rotate', controls);
		const both = await timeMotion('both', controls);
		return { ...header, status: 'measured', motions: { slider, rotate, both } };
	} catch (error) {
		return { ...header, status: 'error', reason: error instanceof Error ? error.message : String(error) };
	}
}
