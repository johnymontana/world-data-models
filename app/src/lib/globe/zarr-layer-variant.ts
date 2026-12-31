// The alternative drawing route, kept so the two can be measured side by side:
// `@carbonplan/zarr-layer` reading the same pack, with the pattern scaling in a
// custom fragment and the warming as a custom uniform. Open the page with
// `?impl=zarr-layer`. See docs/spikes/03-globe-field.md for the comparison.

import { ZarrLayer } from '@carbonplan/zarr-layer';
import type { CustomLayerInterface } from 'maplibre-gl';

export interface ZarrLayerVariant {
	layer: CustomLayerInterface;
	setDelta(delta: number): void;
}

export function createZarrLayerVariant(options: {
	id: string;
	storeUrl: string;
	variable: string;
	rampStops: readonly string[];
	domain: [number, number];
	delta: number;
	onLoading?: (loading: boolean) => void;
}): ZarrLayerVariant {
	const layer = new ZarrLayer({
		id: options.id,
		source: options.storeUrl,
		variable: options.variable,
		zarrVersion: 3,
		colormap: [...options.rampStops],
		clim: options.domain,
		renderingMode: '2d',
		// The band is named after the variable; `clim`, `colormap` and `opacity` are the layer's own uniforms.
		customFrag: `
			uniform float u_delta;
			if (isnan(${options.variable})) discard;
			float t = clamp((${options.variable} * u_delta - clim.x) / (clim.y - clim.x), 0.0, 1.0);
			// The layer makes one texel per colour given. Sampling at texel centres puts the first and last
			// colours at the ends of the scale; sampling at t itself, as its default shader does, would not.
			float n = float(textureSize(colormap, 0).x);
			vec4 c = texture(colormap, vec2((t * (n - 1.0) + 0.5) / n, 0.5));
			fragColor = vec4(c.rgb * opacity, opacity);
		`,
		uniforms: { u_delta: options.delta },
		onLoadingStateChange: (state) => options.onLoading?.(state.loading)
	});
	return {
		layer: layer as unknown as CustomLayerInterface,
		setDelta: (delta) => layer.setUniforms({ u_delta: delta })
	};
}
