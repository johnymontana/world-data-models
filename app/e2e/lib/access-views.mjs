// What a page must show when it opens, and the charts it draws only after a
// choice. The audit opens each view in turn and repeats its checks there.
// Each step starts from the one before.
import { answer, SERVICE } from '../degree-days.mjs';

const slow = { timeout: 120_000 };

/** Figures on a page when `ready` returns. A page not listed here must show at least one. */
export const figures = {
	'/': 0, '/stores': 0, '/knowledge': 0, '/runs': 0, '/import': 0, '/experiments': 0, '/degree-days': 0,
	// Maps, which have a check of their own.
	'/globe': 0, '/coast': 0,
	'/fair': 2, '/observations': 11, '/carbon-budget': 3, '/kaya': 3, '/energy-balance': 4, '/two-layer': 2, '/stock-turnover': 4,
	'/experiments/how-much-warming-do-aerosols-hide': 3, '/experiments/how-sensitive-is-the-climate': 2, '/experiments/what-happens-after-net-zero': 3
};

/** Answers for the live service of a page, before it opens. */
export async function prepare(context, path) {
	if (path !== '/degree-days') return;
	await context.route(`${SERVICE}/**`, (route) => route.fulfill({
		contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(answer(route.request().url()))
	}));
}

const fairRun = (page) => page.locator('[data-testid=run-status][data-status=ready]').waitFor(slow);
const fairTab = (id, count, ready) => ({
	name: id, figures: count,
	async open(page) {
		await page.getByTestId(`tab-${id}`).click();
		await ready(page.getByRole('tabpanel')).waitFor(slow);
	}
});

/** [{ name, figures, open }]: what to open, and the least number of figures there. */
export const views = {
	'/fair': [
		{
			name: 'all scenarios', figures: 3,
			async open(page) {
				await page.getByTestId('run-all').click();
				await page.getByTestId('all-status').filter({ hasText: '8 scenarios run' }).waitFor(slow);
			}
		},
		{
			// Two pinned runs, so that Compare has a difference to draw.
			name: 'edited gas', figures: 3,
			async open(page) {
				await page.getByTestId('pin').click();
				await page.getByText('Pinned: SSP2-4.5.').waitFor(slow);
				await page.getByTestId('scale-ch4').fill('0.5');
				await page.getByTestId('path-ch4').getByRole('img').waitFor(slow);
				await page.locator('[data-testid=headline][data-edited=true]').waitFor(slow);
				await fairRun(page);
				await page.getByTestId('pin').click();
				await page.getByText(/Pinned: SSP2-4\.5, [^.]+\./).waitFor(slow);
			}
		},
		fairTab('concentrations', 5, (panel) => panel.locator('[data-testid=concentrations][data-stale=false]')),
		fairTab('forcing', 3, (panel) => panel.locator('[data-testid=forcing][data-stale=false]')),
		fairTab('sensitivity', 5, (panel) => panel.getByRole('img', { name: /Warming against aerosol forcing/ })),
		fairTab('compare', 3, (panel) => panel.locator('[data-testid=differences] tr[data-difference]'))
	],
	'/energy-balance': [{
		name: 'sweep', figures: 6,
		async open(page) {
			await page.getByTestId('sweep-run').click();
			await page.locator('[data-testid=sweep-status][data-state=ready]').waitFor(slow);
		}
	}],
	'/two-layer': [{
		name: 'against FaIR', figures: 3,
		async open(page) {
			await page.getByTestId('scenario-fair').check();
			await page.getByTestId('fair-line').waitFor(slow);
		}
	}],
	'/carbon-budget': [{
		name: 'FaIR', figures: 4,
		open: (page) => page.locator('[data-testid=fair-status][data-status=ready]').waitFor(slow)
	}],
	'/stock-turnover': [{
		name: 'comparison', figures: 5,
		async open(page) {
			await page.getByTestId('compare').click();
			await page.locator('[data-testid=fair-status][data-status=ready]').waitFor(slow);
		}
	}],
	'/kaya': [{
		name: 'gases', figures: 4,
		async open(page) {
			await page.getByTestId('gases').locator('summary').first().click();
			await page.getByTestId('gas-table').waitFor(slow);
		}
	}],
	'/degree-days': [{
		name: 'answer', figures: 2,
		async open(page) {
			await page.getByTestId('city').selectOption({ index: 1 });
			await page.getByTestId('get').click();
			await page.locator('[data-testid=status][data-state=ready]').waitFor(slow);
		}
	}]
};
