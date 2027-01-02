// Playwright 1.63.0 tests a waitForFunction callback's return value before
// awaiting it. Use evaluate to finish one read before deciding to read again.
export async function waitForState(page, description, read, { arg, timeout = 30_000 } = {}) {
	let timer;
	const deadline = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error(`Timed out after ${timeout} ms waiting for ${description}`)), timeout);
	});
	try {
		while (!(await Promise.race([page.evaluate(read, arg), deadline]))) {
			const frame = page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
			await Promise.race([frame, deadline]);
		}
	} finally {
		clearTimeout(timer);
	}
}
