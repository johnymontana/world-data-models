// Pattern scaling: local change = pattern x global warming.
//
// The pattern P of a model is its local change per degree of its own
// global-mean change, so for a global warming G the local estimate is G P.
// It assumes that P does not depend on how large the warming is or how it came
// about. See Tebaldi & Arblaster (2014), https://doi.org/10.1007/s10584-013-1032-9,
// for how well that holds and where it fails.

import type { PackFacts } from '../lineage/pack-facts';
import { licenceLabel } from '../packs/licence';
import type { PatternManifest } from './pattern-pack';
import type { Variable } from './quantity';

export interface Spread {
	sd: number;
	min: number;
	max: number;
}

/** Every model counts once. Average the unlimited patterns before applying the −100% floor to the scaled mean. */
export const mean = (values: ArrayLike<number>): number => Array.from(values).reduce((a, b) => a + b, 0) / values.length;

/** Pattern x global warming, but never below `floor`: rain cannot fall by more than 100%. */
export const scale = (pattern: number, globalWarming: number, floor = -Infinity): number => Math.max(pattern * globalWarming, floor);

/**
 * Local change of each model at a global warming, summarised. The deviation divides by n, as the pack's does, and is
 * that of the unlimited values, so that it is the map's spread layer times the warming.
 */
export function spreadAt(patterns: ArrayLike<number>, globalWarming: number, floor = -Infinity): Spread {
	const local = Array.from(patterns, (p) => p * globalWarming);
	const centre = mean(local);
	return { sd: Math.sqrt(mean(local.map((v) => (v - centre) ** 2))), min: Math.max(Math.min(...local), floor), max: Math.max(...local, floor) };
}

/**
 * The download includes every model. Rainfall patterns also use temperature.
 * Both variables often have the same citation and terms, so list those once.
 */
export function patternCredits(manifest: PatternManifest, variable: Variable): string {
	const sources = manifest.sources.filter((s) => s.model ? s.variable === 'tas' || s.variable === variable : s.bundle_sha256);
	return [...new Set(sources.map((s) => `${s.attribution} (${licenceLabel(s)})`))].join(' | ');
}

/** Facts narrowed to the inputs of one run. A fixed level has no FaIR inputs. */
export function scenarioCredits(pack: PackFacts | null): string[] {
	if (!pack) return ['', '', '', ''];
	return [
		pack.sha256,
		pack.files.map((f) => `${f.path}: ${f.sources.map((s) => s.url || s.doi).join(' ')}`).join(' | '),
		pack.files.map((f) => `${f.path}: ${f.licence ? licenceLabel(f.licence) : 'No licence stated'}`).join(' | '),
		pack.files.map((f) => `${f.path}: ${f.attribution}`).join(' | ')
	];
}

/** Comma-separated text with a header line (RFC 4180). */
export function csv(header: string[], rows: (string | number)[][]): string {
	const cell = (value: string | number) => (typeof value === 'string' && /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : String(value));
	return [header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** A change with its sign, `+1.50` or `−0.20`; a dash if there is none. */
export function signed(value: number, digits = 2): string {
	if (!Number.isFinite(value)) return '–';
	const text = Math.abs(value).toFixed(digits);
	return `${Number(text) === 0 ? '' : value > 0 ? '+' : '−'}${text}`;
}

/** A spread, `0.35`; a dash if there is none. */
export const size = (value: number, digits = 2): string => (Number.isFinite(value) ? value.toFixed(digits) : '–');

/** `12.34° S` */
export const latitude = (value: number): string => `${Math.abs(value).toFixed(2)}° ${value < 0 ? 'S' : 'N'}`;
/** `45.60° W`, from either longitude convention. */
export function longitude(value: number): string {
	const wrapped = (((value + 180) % 360) + 360) % 360 - 180;
	return `${Math.abs(wrapped).toFixed(2)}° ${wrapped < 0 ? 'W' : 'E'}`;
}

/** A grid step without floating-point noise: `1.25`, not `1.2500000000000142`. */
export const step = (value: number): string => String(Number(Math.abs(value).toFixed(4)));
