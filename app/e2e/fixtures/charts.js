// The shared charts on their own, for e2e/charts.mjs to mount with any props.
// Not part of the app's build.

import { mount } from 'svelte';
import { PlumeChart, SeriesChart } from '../../src/lib/charts';

const components = { PlumeChart, SeriesChart };

/** Replace the page's content with one chart. */
globalThis.__mountChart = (name, props) => {
	const main = document.createElement('main');
	document.body.replaceChildren(main);
	mount(components[name], { target: main, props });
};
