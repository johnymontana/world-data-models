import type { RenderFunction } from '@observablehq/plot';

/**
 * An Observable Plot mark, below the pointer tooltip. PlotArea builds the
 * chart inside an effect. This child effect moves only the rule during play
 * and goes away with the plot on resize, a change of data or unmount.
 */
export function yearRule(year: () => number | undefined): RenderFunction {
	return (_, { x }, _values, { height, marginBottom, marginTop }) => {
		if (!x) return null;
		const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
		line.dataset.testid = 'year-marker-rule';
		line.setAttribute('aria-hidden', 'true');
		line.setAttribute('pointer-events', 'none');
		line.setAttribute('y1', String(marginTop));
		line.setAttribute('y2', String(height - marginBottom));
		line.setAttribute('stroke', 'var(--text)');
		line.setAttribute('stroke-width', '2');
		line.setAttribute('stroke-dasharray', '4 3');
		$effect(() => {
			const at = year();
			line.style.display = at === undefined ? 'none' : '';
			if (at !== undefined) {
				const position = String(x(at));
				line.setAttribute('x1', position);
				line.setAttribute('x2', position);
			}
		});
		return line;
	};
}
