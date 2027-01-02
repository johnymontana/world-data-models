// Runs in the page for both explorer-latency and npm run perf.
export async function timeEdits() {
	const input = document.querySelector('[data-testid=scale-ch4]');
	const status = document.querySelector('[data-testid=run-status]');
	const until = (want) =>
		new Promise((resolve, reject) => {
			const look = () => {
				if (status.dataset.status === 'failed') {
					observer.disconnect();
					reject(new Error('The FaIR edit failed before reaching ' + want));
				} else if (status.dataset.status === want) {
					observer.disconnect();
					resolve();
				}
			};
			const observer = new MutationObserver(look);
			observer.observe(status, { attributes: true });
			look();
		});
	const times = [];
	for (let i = 0; i < 20; i += 1) {
		const start = performance.now();
		input.value = String(i % 2 ? 1.5 : 0.5);
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await until('running');
		await until('ready');
		// Until the frame with the new numbers and chart has been drawn.
		await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
		times.push(performance.now() - start);
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	return times.sort((a, b) => a - b);
}
