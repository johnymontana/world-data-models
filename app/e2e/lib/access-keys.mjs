// Run after the page's initial controls have settled. Keep references in
// Chromium so duplicate labels and controls without ids stay distinguishable.
function traversal() {
	function* contents(root) {
		let children = root.children;
		if (root.shadowRoot) children = root.shadowRoot.children;
		if (root instanceof HTMLSlotElement) children = root.assignedElements({ flatten: true });
		if (root instanceof HTMLDetailsElement && !root.open) children = [root.querySelector(':scope > summary')];
		for (const child of children) {
			if (!child || child.inert) continue;
			yield child;
			yield* contents(child);
		}
	}

	const label = (el) => {
		const name = el.id || el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 48);
		return `<${el.localName}> ${name}`;
	};
	const elements = [...contents(document.body)];
	const position = new Map(elements.map((el, i) => [el, i]));
	const controls = elements.filter((el) => {
		// Native controls and widgets must be reachable even when their author
		// accidentally removes tabindex or sets it to -1.
		if (!(el.tabIndex >= 0 || el.matches('a[href], button, input, select, textarea, summary, [role="slider"], [role="button"], [role="link"], [role="tab"]'))) return false;
		if (el.matches(':disabled') || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') return false;
		// The explorer's arrow-key tab list has a single Tab stop.
		if (el.matches('[role="tab"][aria-selected="false"]') && el.closest('[role="tablist"]')?.querySelector('[role="tab"][aria-selected="true"]')) return false;
		return true;
	});
	const expected = controls.filter((el) => {
		if (!el.matches('input[type="radio"]') || !el.name) return true;
		const group = controls.filter((r) => r.type === 'radio' && r.name === el.name && r.form === el.form && r.getRootNode() === el.getRootNode());
		return (group.find((r) => r.checked) ?? group[0]) === el;
	});

	// A defined starting point even after client-side navigation, and one
	// more real Tab after the last control to catch a trap on that control.
	const start = document.createElement('span');
	start.style.position = 'fixed';
	const end = start.cloneNode();
	start.tabIndex = -1;
	end.tabIndex = 0;
	document.body.prepend(start);
	document.body.append(end);
	start.focus({ preventScroll: true });
	const before = new Map(expected.map((el) => {
		const style = getComputedStyle(el);
		return [el, { outline: style.outline, shadow: style.boxShadow }];
	}));
	let previous = start;
	let next = 0;
	let count = 0;
	return {
		step() {
			let el = document.activeElement;
			while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
			if (el === previous) throw new Error(`Tab could not leave ${label(el)}`);
			if (el === end) {
				if (next < expected.length) throw new Error(`Tab missed ${label(expected[next])} before the end of the page`);
				return count;
			}
			const index = position.get(el);
			if (index === undefined || index <= (position.get(previous) ?? -1))
				throw new Error(`Tab left reading order after ${label(previous)} and reached ${label(el)}`);
			if (el === expected[next]) next++;
			// Chromium can insert extra stops such as overflowing table wrappers.
			// They still need a focus ring and must let focus move on.
			else if (next < expected.length && index > position.get(expected[next]))
				throw new Error(`Tab skipped ${label(expected[next])} and reached ${label(el)}`);

			const style = getComputedStyle(el);
			const visible = (colour) => !/rgba\([^)]*, 0\)/.test(colour);
			const outline = style.outline !== before.get(el)?.outline && parseFloat(style.outlineWidth) >= 2 && visible(style.outlineColor);
			// MapLibre's attribution summary uses a 2px shadow for its focus ring.
			const shadow = style.boxShadow !== before.get(el)?.shadow && visible(style.boxShadow) && / 0px 0px [\d.]+px (?:[2-9]|\d{2,})px$/.test(style.boxShadow);
			const rect = el.getBoundingClientRect();
			if (!el.matches(':focus-visible') || !(outline || shadow) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
				|| rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth)
				throw new Error(`No visible keyboard focus mark on ${label(el)} (outline ${style.outline}, shadow ${style.boxShadow})`);
			previous = el;
			count++;
			return null;
		},
		remove() {
			start.remove();
			end.remove();
		}
	};
}

export async function checkKeys(page) {
	const probe = await page.evaluateHandle(traversal);
	try {
		// Each successful step advances strictly through a finite DOM snapshot.
		for (;;) {
			await page.keyboard.press('Tab');
			const count = await probe.evaluate((probe) => probe.step());
			if (count !== null) return count;
		}
	} finally {
		await probe.evaluate((probe) => probe.remove());
		await probe.dispose();
	}
}
