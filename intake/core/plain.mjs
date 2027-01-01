// Strangers' text as plain text.

import { textProblem } from '../../knowledge/core/index.mjs';
import { decodeEntities } from './entities.mjs';
import { parseMarkup, textOf } from './markup.mjs';

const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\ufff9-\ufffb\u2800]/gu;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** One line, without invisible characters, in normal form C. Markup is left alone. */
export function oneLine(text) {
	return String(text).replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().normalize('NFC');
}

/**
 * A field of a registry record as text an entry may hold, or null if it cannot
 * be one. Registries hold titles with tags and with references encoded twice.
 */
export function fieldText(value, max) {
	if (typeof value !== 'string' || value.length > 20000) return null;
	let text = value;
	if (/<[a-z/]/i.test(text)) text = textOf(parseMarkup(text));
	for (let i = 0; i < 2 && /&[#a-z0-9]+;/i.test(text); i++) text = decodeEntities(text);
	if (/<\/?(?:i|b|em|strong|sub|sup|scp|jats:[a-z]+)>/i.test(text)) text = textOf(parseMarkup(text));
	text = oneLine(text);
	return textProblem(text, max) === null ? text : null;
}

/** Text cut to a length at a word, with no mark that something is missing from a quotation. */
export function shorten(text, max) {
	if (text.length <= max) return text;
	const cut = text.slice(0, max - 1);
	return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd()}…`;
}

/** Lower-case words of a title, to recognise it in another spelling. */
export const titleWords = (text) => oneLine(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
