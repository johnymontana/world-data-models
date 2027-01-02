import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { checkKeys } from './access-keys.mjs';
import { loadPlaywright } from './harness.mjs';

let browser;
before(async () => {
	browser = await loadPlaywright().chromium.launch();
});
after(async () => browser?.close());

async function fixture(t, html) {
	const page = await browser.newPage();
	t.after(() => page.close());
	await page.setContent(`<style>:focus-visible { outline: 3px solid blue }</style>${html}`);
	return page;
}

test('walks the composed order including a disclosure, radio group, tab list, SVG slider and slotted button', async (t) => {
	const page = await fixture(t, `
		<a href="#main">Skip to content</a>
		<main id="main" tabindex="-1">
			<details><summary>Show more</summary><button>Closed</button></details>
			<input type="radio" name="group"><input type="radio" name="group" checked>
			<button hidden>Hidden</button><button disabled>Disabled</button>
			<div role="tablist"><button role="tab" aria-selected="true">A</button><button role="tab" aria-selected="false" tabindex="-1">B</button></div>
			<svg><g role="slider" tabindex="0"><circle cx="25" cy="25" r="20"/></g></svg>
			<div id="host"><button>Slotted</button></div>
		</main>
		<script>
			const host = document.querySelector('#host').attachShadow({mode:'open'});
			host.innerHTML = '<style>:focus-visible {outline: 3px solid blue}</style><button>In shadow</button><slot></slot>';
		</script>
	`);
	assert.equal(await checkKeys(page), 7);
	assert.equal(await page.locator('body > span').count(), 0);
});

test('accepts independent radios, Chromium scroll stops and a focus-only shadow on a summary', async (t) => {
	const page = await fixture(t, `
		<style>
			summary { outline: none !important }
			summary:focus { box-shadow: 0 0 2px 2px #0096ff }
		</style>
		<input type="radio" checked><input type="radio">
		<div style="height: 10px; overflow: auto"><p style="height: 100px">Scrollable</p></div>
		<details><summary>Attribution</summary></details>
	`);
	assert.equal(await checkKeys(page), 4);
});

for (const [name, html, error] of [
	['an unreachable button', '<button id="missing" tabindex="-1">Go</button>', /Tab missed .*missing/],
	['a trap on the last control', '<button>First</button><button id="trap" onkeydown="event.preventDefault()">Last</button>', /Tab could not leave .*trap/],
	['a cycle', '<button id="one">First</button><button onkeydown="event.preventDefault(); document.getElementById(\'one\').focus()">Last</button>', /Tab left reading order .*one/],
	['a control with an invisible focus outline', '<button id="clear" style="outline: 3px solid transparent">Go</button>', /No visible keyboard focus mark .*clear/]
]) {
	test(`detects ${name} and restores the page`, async (t) => {
		const page = await fixture(t, html);
		await assert.rejects(checkKeys(page), error);
		assert.equal(await page.locator('body > span').count(), 0);
	});
}
