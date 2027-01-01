declare global {
	namespace App {
		interface PageData {
			/** For a page below a listed one: what the layout puts in `<title>` and the meta description instead of the listed page's. */
			title?: string;
			description?: string;
		}
	}
}

export {};
