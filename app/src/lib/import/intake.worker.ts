import { workerApi, type WorkerIn, type WorkerOut } from './worker-api';

const scope = self as unknown as {
	onmessage: (event: MessageEvent<WorkerIn>) => void;
	postMessage(message: WorkerOut): void;
};

const receive = workerApi((message) => scope.postMessage(message), (url, init) => fetch(url, init));
scope.onmessage = ({ data }) => void receive(data);
