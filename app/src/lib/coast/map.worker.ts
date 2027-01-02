// Keep parsing, stroking the street network and painting the cells off
// the UI thread. A new level reuses the paths and the grid-sized image.
import { appendLine, colour, labelPositions, shade, viewport, type Frame, type Paint, type Picture, type Scene } from './map';

function renderer({ grid, sea, roads }: Scene) {
	const raster = new OffscreenCanvas(grid.nlon, grid.nlat);
	const layer = raster.getContext('2d')!;
	const field = layer.createImageData(grid.nlon, grid.nlat);
	const cells = new Uint32Array(field.data.buffer);
	const canvas = new OffscreenCanvas(1, 1);
	const ctx = canvas.getContext('2d')!;
	const streets = new Path2D();
	const raised = new Path2D();
	// Many directed pieces close at the same surveyed centimetre.
	const byLimit = new Map<number, Path2D>();
	for (const { geom, limit, kind } of roads) {
		const line = new Path2D();
		appendLine(line, grid, geom);
		streets.addPath(line);
		if (kind !== 'street') raised.addPath(line);
		if (!Number.isFinite(limit)) continue;
		if (!byLimit.has(limit)) byLimit.set(limit, new Path2D());
		byLimit.get(limit)!.addPath(line);
	}

	return ({ depth, water, width, ratio, start, hospitals, font }: Frame): Picture => {
		shade(cells, sea, depth);
		layer.putImageData(field, 0, 0);
		const view = viewport(grid, start, width);
		const { x0, y0, dx, dy, height, project } = view;
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(height * ratio);
		ctx.scale(canvas.width / width, canvas.height / height);
		ctx.fillStyle = colour.paper;
		ctx.fillRect(0, 0, width, height);

		ctx.save();
		ctx.translate(x0, y0);
		ctx.scale(dx, dy);
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(raster, 0, 0);
		ctx.lineJoin = 'round';
		const stroke = (path: Path2D, ink: string, size: number) => {
			ctx.strokeStyle = ink;
			ctx.lineWidth = size / dy;
			ctx.stroke(path);
		};
		stroke(streets, colour.street, 0.65);
		const closed = new Path2D();
		for (const [limit, path] of byLimit) if (limit <= water) closed.addPath(path);
		stroke(closed, colour.paper, 3);
		stroke(closed, colour.closed, 1.85);
		// Bridge and tunnel pieces can also have ground-level samples.
		// The narrow dashed marking leaves the edges of a closure visible.
		stroke(raised, colour.paper, 1.2);
		ctx.setLineDash([3 / dy, 2 / dy]);
		stroke(raised, colour.ink, 1.2);
		ctx.restore();

		const origin = project(start);
		const pins = hospitals.map(project);
		const labels = labelPositions(pins, origin, width, height);
		const outline = (size: number) => {
			ctx.strokeStyle = colour.paper;
			ctx.lineWidth = size;
			ctx.stroke();
		};
		ctx.fillStyle = colour.ink;
		for (const [i, pin] of pins.entries()) {
			const label = labels[i]!;
			ctx.beginPath();
			ctx.moveTo(pin.x, pin.y);
			ctx.lineTo(label.x, label.y);
			outline(3);
			ctx.strokeStyle = colour.ink;
			ctx.lineWidth = 1.5;
			ctx.stroke();
			ctx.beginPath();
			ctx.arc(pin.x, pin.y, 3, 0, 2 * Math.PI);
			ctx.fill();
			outline(1.5);
		}
		ctx.font = font;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		for (const [i, label] of labels.entries()) {
			ctx.beginPath();
			ctx.arc(label.x, label.y, 10, 0, 2 * Math.PI);
			ctx.fillStyle = colour.ink;
			ctx.fill();
			outline(2);
			ctx.fillStyle = colour.paper;
			ctx.fillText(String(i + 1), label.x, label.y);
		}
		ctx.beginPath();
		ctx.moveTo(origin.x, origin.y - 10);
		ctx.lineTo(origin.x + 10, origin.y);
		ctx.lineTo(origin.x, origin.y + 10);
		ctx.lineTo(origin.x - 10, origin.y);
		ctx.closePath();
		ctx.fillStyle = colour.ink;
		ctx.fill();
		outline(2);
		return { water, bitmap: canvas.transferToImageBitmap() };
	};
}

const scope = self as unknown as {
	onmessage: (event: MessageEvent<Paint>) => void;
	postMessage: (data: Picture, transfer: Transferable[]) => void;
};
let paint: ReturnType<typeof renderer>;
scope.onmessage = ({ data }) => {
	if ('roads' in data) paint = renderer(data);
	else {
		const result = paint(data);
		scope.postMessage(result, [result.bitmap]);
	}
};
