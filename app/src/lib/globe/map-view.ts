// The map: MapLibre's globe with the basemap, the field and the region
// outlines. Holds what is on show, so that all of it can be put back after
// the browser takes the WebGL context away.

import type { Feature, GeoJSON } from 'geojson';
import { Map as MapLibreMap, setWorkerUrl, type GeoJSONSource, type MapMouseEvent } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { ABOVE_FIELD, BASEMAP_CREDIT, mapStyle, type Basemap } from './basemap';
import { FieldLayer, MAX_ZOOM } from './field-layer';
import type { LonLatGrid } from './grid';
import type { Ramp } from './ramp';

export interface FieldView {
	grid: LonLatGrid;
	data: Float32Array;
	ramp: Ramp;
	hatched: Uint8Array | undefined;
}

export interface Look {
	/** What the field is multiplied by; NaN draws nothing. */
	delta: number;
	hatching: boolean;
	/** One colour per cell instead of blending between centres. */
	rawCells: boolean;
}

export interface MapEvents {
	/** The pointer moved to a point of the globe, or off it. */
	hover(point: { lon: number; lat: number } | null): void;
	click(point: { lon: number; lat: number }): void;
	/** False while the browser has taken the graphics context away. */
	drawing(ok: boolean): void;
}

type SourceId = 'land' | 'coastline' | 'regions' | 'region';

export class MapView {
	readonly map: MapLibreMap;
	/** A new one after each lost context. */
	layer: FieldLayer | undefined;

	private ready = false;
	private field: FieldView | undefined;
	private look: Look = { delta: NaN, hatching: false, rawCells: false };
	private readonly shapes = new Map<SourceId, GeoJSON>();

	/** Throws if the browser cannot give a WebGL2 context. */
	constructor(container: HTMLElement, events: MapEvents) {
		setWorkerUrl(workerUrl);
		this.map = new MapLibreMap({
			container,
			style: mapStyle(),
			center: [10, 25],
			zoom: container.clientWidth > 700 ? 2 : 1,
			maxZoom: MAX_ZOOM,
			attributionControl: { compact: true, customAttribution: BASEMAP_CREDIT },
			locale: { 'Map.Title': 'Globe of local change. Arrow keys move it, plus and minus zoom.' }
		});
		// Fires for the first style and again for the one MapLibre rebuilds after a lost context.
		this.map.on('style.load', () => {
			this.ready = true;
			for (const [id, data] of this.shapes) this.source(id).setData(data);
			this.layer = undefined;
			this.draw();
			events.drawing(true);
		});
		this.map.on('webglcontextlost', () => {
			this.ready = false;
			this.layer = undefined;
			events.drawing(false);
		});
		const pointAt = (event: MapMouseEvent) => {
			// Off the globe's disc MapLibre answers with the nearest point on the horizon; that is not under the pointer.
			const back = this.map.project(event.lngLat);
			const on = Math.hypot(back.x - event.point.x, back.y - event.point.y) < 1.5;
			return on ? { lon: event.lngLat.lng, lat: event.lngLat.lat } : null;
		};
		this.map.on('mousemove', (event) => events.hover(pointAt(event)));
		this.map.on('mouseout', () => events.hover(null));
		this.map.on('click', (event) => {
			const point = pointAt(event);
			if (point) events.click(point);
		});
	}

	setBasemap({ land, coastline }: Basemap): void {
		this.setShape('land', land);
		this.setShape('coastline', coastline);
	}

	setRegions(outlines: Feature[]): void {
		this.setShape('regions', { type: 'FeatureCollection', features: outlines });
	}

	/** Mark one region, or none. */
	setRegion(outline: Feature | null): void {
		this.setShape('region', { type: 'FeatureCollection', features: outline ? [outline] : [] });
	}

	setField(field: FieldView): void {
		this.field = field;
		this.layer?.setData(field.data, field.hatched);
		this.layer?.setRamp(field.ramp);
		this.draw();
	}

	setLook(look: Look): void {
		this.look = look;
		this.draw();
	}

	remove(): void {
		// The basemap and outlines may still be on their way when the page closes.
		this.ready = false;
		this.layer = undefined;
		this.map.remove();
	}

	private draw(): void {
		if (!this.ready || !this.field) return;
		if (!this.layer) {
			this.layer = new FieldLayer({ id: 'field', ...this.field });
			this.map.addLayer(this.layer, ABOVE_FIELD);
		}
		this.layer.setDelta(this.look.delta);
		this.layer.setHatching(this.look.hatching);
		this.layer.setNearest(this.look.rawCells);
	}

	private setShape(id: SourceId, data: GeoJSON): void {
		this.shapes.set(id, data);
		if (this.ready) this.source(id).setData(data);
	}

	private source(id: SourceId): GeoJSONSource {
		return this.map.getSource(id) as GeoJSONSource;
	}
}
