// A single snapshot per visit. Keep the graph and search queues off the UI thread.
import { network, type NetworkInput } from './network';

let loaded: ReturnType<typeof network> | undefined;
self.onmessage = ({ data }: MessageEvent<NetworkInput | { start: number; water: number }>) => {
	try {
		if ('arcs' in data) {
			loaded = network(data);
			self.postMessage(loaded.endpoints);
		} else {
			if (!loaded) throw new Error('The street network has not opened.');
			self.postMessage(loaded.access(data.start, data.water));
		}
	} catch (error) {
		self.postMessage({ error: error instanceof Error ? error.message : String(error) });
	}
};
