// Follow the same tab through three calendar views. Count worker calls as
// well as retaining the object identity of the session run.
import assert from 'node:assert/strict';

export default async ({ open, newContext, check }) => {
	const context = await newContext({ reducedMotion: 'reduce' });
	await context.addInitScript(() => {
		window.fairCalls = 0;
		const send = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...rest) {
			if (message?.type === 'call' && message.op === 'run') window.fairCalls++;
			return send.call(this, message, ...rest);
		};
	});
	const p = await open('globe', { context });
	const timeout = 120_000;
	const slider = p.getByTestId('year');
	const typed = p.getByTestId('year-number');
	const go = async (name) => {
		await p.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name, exact: true }).click();
		await p.waitForFunction((name) => document.title.startsWith(name + ' ·'), name);
	};
	const enter = async (year) => {
		await typed.fill(String(year));
		await typed.press('Enter');
	};
	const shown = async (year) => {
		assert.equal(await slider.inputValue(), String(year));
		assert.equal(await typed.inputValue(), String(year));
		assert.equal(await p.getByTestId('year-value').innerText(), String(year));
	};
	const globeReady = async () => {
		await p.locator('[data-testid=region-table] tr[data-key=MED] button').waitFor({ timeout });
		await p.waitForFunction(() => window.__wdm?.globe?.session.current.get().status === 'ready', null, { timeout });
	};
	const fairReady = () => p.locator('[data-testid=run-status][data-status=ready]').waitFor({ timeout });

	await check('year-no-rerun', 'scrubbing every year from 2025 to 2100 uses one existing run', async () => {
		await globeReady();
		await shown(2050);
		const before = await p.evaluateHandle(() => {
			const session = window.__wdm.globe.session;
			return { run: session.current.get().run, count: window.fairCalls };
		});
		await slider.evaluate(async (el) => {
			for (let y = 2025; y <= 2100; y++) {
				el.value = String(y);
				el.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise(requestAnimationFrame);
			}
		});
		await shown(2100);
		const stats = await before.evaluate(({ run, count }) => {
			const session = window.__wdm.globe.session;
			return [Boolean(run), count > 0, session.current.get().run === run, window.fairCalls - count, session.year.get()];
		});
		await before.dispose();
		assert.deepEqual(stats, [true, true, true, 0, 2100]);
	});

	await check('year-keys', 'year and unit, arrows, tens, endpoints, play and pause are available by keyboard', async () => {
		for (const [key, value] of [['Home', 1850], ['ArrowRight', 1851], ['PageUp', 1861], ['PageDown', 1851], ['End', 2100], ['ArrowLeft', 2099]]) {
			await slider.press(key);
			await shown(value);
		}
		assert.match(await slider.getAttribute('aria-valuetext'), /2099, .* °C global warming/);
		await enter(2060);
		await p.getByTestId('year-forward-ten').press('Enter');
		await shown(2070);
		const play = p.getByTestId('play');
		await p.evaluate(() => {
			window.playedYears = [];
			window.stopFollowing = window.__wdm.globe.session.year.subscribe((value) => window.playedYears.push(value));
		});
		await play.press('Space');
		assert.equal(await play.innerText(), 'Pause');
		assert(await play.evaluate((button) => document.activeElement === button));
		await p.waitForFunction(() => Number(document.querySelector('[data-testid=year]').value) > 2070);
		await play.press('Space');
		assert.equal(await play.innerText(), 'Play');
		const years = await p.evaluate(() => { window.stopFollowing(); return window.playedYears; });
		assert.deepEqual(years, Array.from(years, (_, i) => 2070 + i));
		await enter(2080);
		await shown(2080);
	});

	const plot = p.getByRole('tabpanel').locator('figure').filter({ hasText: 'Global surface warming' });
	async function marker(year) {
		const point = plot.locator('[data-testid=year-marker][data-year="' + year + '"]');
		await point.waitFor({ timeout });
		const median = await p.evaluate((y) => {
			const run = window.__wdm.session.current.get().run;
			const { bands, percentiles } = run.series.warming;
			return bands[percentiles.indexOf(50)][run.years.indexOf(y)];
		}, year);
		const value = point.getByTestId('year-marker-value').first();
		assert.equal(Number(await value.getAttribute('data-value')), median);
		assert.equal(Number((await value.innerText()).replace('−', '-')), Number(median.toFixed(2)));
		const rule = plot.getByTestId('year-marker-rule');
		await rule.waitFor({ state: 'attached', timeout });
		assert(await rule.evaluate((line, y) => {
			const x = line.ownerSVGElement.scale('x').apply(y);
			return Number.isFinite(x) && Number(line.getAttribute('x1')) === x && Number(line.getAttribute('x2')) === x;
		}, year), 'the rule does not mark the selected year');
		return median;
	}

	await check('year-marker', 'the marked value on FaIR is the median for the year selected on the globe', async () => {
		await p.locator('[data-testid=region-table] tr[data-key=MED] button').click();
		await go('FaIR');
		await fairReady();
		await shown(2080);
		const value = await marker(2080);
		await slider.press('ArrowRight');
		await marker(2081);
		await slider.press('ArrowLeft');
		await marker(2080);
		await p.getByTestId('tab-forcing').click();
		await p.locator('[data-testid=forcing][data-stale=false]').waitFor({ timeout });
		await p.getByTestId('forcing').getByText('Forcing by cause at the start of 2080', { exact: true }).waitFor();
		const series = p.getByTestId('forcing').getByTestId('year-marker');
		assert.equal(await series.getAttribute('data-year'), '2080');
		await go('Warming map');
		await globeReady();
		await shown(2080);
		await p.locator('[data-testid=region][data-selected=true][data-key=MED]').waitFor();
		assert.equal(await p.evaluate(() => window.__wdm.globe.session.place.get().key), 'MED');
		return '2080, ' + value.toFixed(3) + ' °C, Mediterranean';
	});

	await check('year-limits', 'a narrower horizon shows its last year without changing the shared year or pinned point', async () => {
		await p.getByTestId('lat').fill('40');
		await p.getByTestId('lon').fill('15');
		await p.getByTestId('lon').press('Enter');
		await p.getByTestId('unpin').waitFor();
		await go('FaIR');
		await fairReady();
		await enter(2150);
		await p.getByRole('alert').filter({ hasText: 'Choose a year from 1850 to 2100' }).waitFor();
		await p.getByTestId('horizon').selectOption('2300');
		assert.equal(await p.getByText('Choose a year from 1850 to 2100.').count(), 0);
		await enter(2150);
		await marker(2150);
		// Change the horizon while playing, before the next timer tick.
		await p.evaluate(async () => {
			document.querySelector('[data-testid=play]').click();
			await Promise.resolve();
			const select = document.querySelector('[data-testid=horizon]');
			select.value = '2100';
			select.dispatchEvent(new Event('change', { bubbles: true }));
		});
		assert.equal(await p.getByTestId('play').innerText(), 'Play');
		await shown(2100);
		assert.match(await p.getByTestId('year-limit').innerText(), /2100.*2150/);
		await marker(2100);
		await go('Warming map');
		await globeReady();
		await shown(2100);
		assert.match(await p.getByTestId('year-limit').innerText(), /2100.*2150/);
		// Page Up cannot move the control past its end. It must not move
		// the session backwards to that end either.
		await slider.press('PageUp');
		assert.equal(await p.evaluate(() => window.__wdm.globe.session.year.get()), 2150);
		await p.getByTestId('unpin').waitFor();
		assert.equal(await p.getByTestId('lat').inputValue(), '40');
		assert.equal(await p.getByTestId('lon').inputValue(), '15');
		await go('Two-layer');
		await p.getByTestId('scenario-fair').check();
		await p.getByTestId('fair-line').waitFor({ timeout });
		assert.equal(await p.getByTestId('inspect').inputValue(), '2150');
	});
};
