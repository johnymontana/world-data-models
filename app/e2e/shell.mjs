// The shell: every page is in the navigation, opens, has a title and a heading, and shows keyboard focus.

export default async ({ check, expect, open }) => {
	const page = await open();
	const links = page.getByRole('navigation', { name: 'Pages' }).getByRole('link');

	await check('shell-pages', 'every page in the navigation opens by client-side navigation, with a title and one main heading', async () => {
		// There is no server rendering: the navigation appears once the app has started.
		await links.first().waitFor();
		const names = await links.allTextContents();
		expect(names.length > 0, 'the navigation is empty');
		for (const name of names) {
			await links.filter({ hasText: new RegExp(`^${name}$`) }).click();
			await page.waitForFunction((title) => document.title === `${title} · World data models`, name);
			await page.getByRole('heading', { level: 1 }).waitFor();
			expect((await page.getByRole('heading', { level: 1 }).count()) === 1, `${name}: more than one h1`);
			expect((await links.filter({ hasText: new RegExp(`^${name}$`) }).getAttribute('aria-current')) === 'page', `${name} is not marked current`);
		}
		return names.join(', ');
	});

	await check('shell-stores-stay', 'the stores opened by one page are the same ones on the next: nothing is owned elsewhere', async () => {
		await links.filter({ hasText: 'Stores' }).click();
		await page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 60_000 });
		const stores = await page.evaluate(() => globalThis.__wdm.constellation.snapshot().stores.map((s) => `${s.name} ${s.status}`));
		expect(stores.sort().join() === 'atlas ready,knowledge ready,workspace ready', stores.join());
	});

	await check('shell-focus', 'keyboard focus is visible, in both themes', async () => {
		for (const colorScheme of ['light', 'dark']) {
			await page.emulateMedia({ colorScheme });
			await page.keyboard.press('Tab');
			const outline = await page.evaluate(() => {
				const style = getComputedStyle(document.activeElement);
				return { tag: document.activeElement.tagName, width: parseFloat(style.outlineWidth), style: style.outlineStyle };
			});
			expect(outline.tag !== 'BODY' && outline.style === 'solid' && outline.width >= 2, `${colorScheme}: ${JSON.stringify(outline)}`);
		}
	});
};
