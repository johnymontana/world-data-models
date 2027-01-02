// The shell: every page is in the navigation, opens, has a title and a heading, and shows keyboard focus.

export default async ({ check, expect, open }) => {
	const page = await open();
	const links = page.getByRole('navigation', { name: 'Pages' }).getByRole('link');

	// Open a page other than the current one. After a click SvelteKit first waits for a frame, up to 100 ms, then blurs
	// whatever has focus, then draws the new page and its title: so once the title has changed, a Tab keeps its focus.
	// A click on the current page's own link blurs as late, with nothing on the page to wait for.
	const goTo = async (name) => {
		const title = `${name} · World data models`;
		expect((await page.title()) !== title, `already on ${name}`);
		await links.filter({ hasText: new RegExp(`^${name}$`) }).click();
		await page.waitForFunction((t) => document.title === t, title);
	};

	await check('shell-pages', 'every page in the navigation opens by client-side navigation, with a title and one main heading', async () => {
		// There is no server rendering: the navigation appears once the app has started.
		await links.first().waitFor();
		const names = await links.allTextContents();
		expect(names.length > 0, 'the navigation is empty');
		// Visit the page we opened last, so every click changes the title.
		const current = await links.and(page.locator('[aria-current=page]')).textContent();
		for (const name of [...names.filter((n) => n !== current), current]) {
			await goTo(name);
			await page.getByRole('heading', { level: 1 }).waitFor();
			expect((await page.getByRole('heading', { level: 1 }).count()) === 1, `${name}: more than one h1`);
			expect((await links.filter({ hasText: new RegExp(`^${name}$`) }).getAttribute('aria-current')) === 'page', `${name} is not marked current`);
		}
		return names.join(', ');
	});

	await check('shell-stores-stay', 'the stores opened by one page are the same ones on the next: nothing is owned elsewhere', async () => {
		await goTo('Warming map');
		await goTo('Stores');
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
