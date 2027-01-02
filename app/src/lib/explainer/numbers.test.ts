import { expect, test } from 'vitest';
import { checkNumbers } from './numbers';

test('mark each unsupported occurrence in place, retaining the exact answer spelling', () => {
	const text = '🌐 3.00℃ in 2050, −2.5\u202fK and 2050.';
	expect(checkNumbers(text, ['3 °C'])).toEqual({
		text: '🌐 3.00℃ in 2050 [unsupported], −2.5\u202fK [unsupported] and 2050 [unsupported].',
		unsupported: ['2050', '−2.5\u202fK', '2050']
	});
	expect(checkNumbers('Unknown.', [])).toEqual({ text: 'Unknown.', unsupported: [] });
	expect(checkNumbers('3 ℃', []).unsupported).toEqual(['3 ℃']);
});

test('match whole quantities with the same sign and unit, including compound rates', () => {
	const evidence = ['minus 1.10 W m–2', '+3°C', '0.42 W m⁻² °C⁻¹', '40 GtCO2 per year', '50%', '1 ppm', '841'];
	const text = '−1.1 W/m², 3 degrees Celsius, .42 W m^-2 °C^-1, 40 Gt CO₂/yr, 50 percent, +1 ppm and 841 members.';
	expect(checkNumbers(text, evidence)).toEqual({ text, unsupported: [] });
	for (const phrase of ['1.1 W/m²', '-1.1 W/m³', '−1.1 W', '−1.1', '−3 °C', '3 K', '3 °F', '0.42 W m-2', '40 GtC per year', '40 GtCO₂', '50 ppm', '1 ppb', '841 °C']) {
		expect(checkNumbers(phrase, evidence).unsupported, phrase).toEqual([phrase]);
	}
});

test('a rate needs its full denominator on both sides of the comparison', () => {
	for (const [value, full] of [
		['5 mm', '5 mm/d'], ['3 °C', '3 °C per annum'], ['3 °C', '3 °C/week'],
		['3 °C', '3 °C per 100 years'], ['3 °C', '3 °C/fortnight'], ['3 °C', '3 °C season⁻¹']
	] as const) {
		expect(checkNumbers(full, [value]).unsupported, full).toEqual([full]);
		expect(checkNumbers(value, [full]).unsupported, full).toEqual([value]);
		expect(checkNumbers(full, [full]).unsupported, full).toEqual([]);
	}
	expect(checkNumbers('3 °C/yr, 5 mm per day', ['3 °C per annum', '5 mm/d']).unsupported).toEqual([]);
	expect(checkNumbers('3 °C per 100 years', ['3 °C', '100 years']).unsupported).toEqual(['3 °C per 100 years']);
});

test('keep negated bounds and signs with the value', () => {
	const text = 'negative 3 °C, no greater than 3 °C, not less than 4 °C, 5 °C or less.';
	expect(checkNumbers(text, ['–3 °C', '≤3 °C', '≥4 °C', 'at most 5 °C']).unsupported).toEqual([]);
	for (const [phrase, contrary] of [
		['negative 3 °C', '3 °C'], ['positive 3 °C', 'minus 3 °C'], ['no greater than 3 °C', '>3 °C'],
		['not more than 3 °C', '>3 °C'], ['no  fewer than 3', '<3'], ['not below 3 °C', '<3 °C'],
		['3 °C or more', '3 °C'], ['less than or equal to 3 °C', '3 °C']
	] as const) {
		expect(checkNumbers(phrase, [contrary]).unsupported, phrase).toEqual([phrase]);
		expect(checkNumbers(contrary, [phrase]).unsupported, phrase).toEqual([contrary]);
	}
});

test('a fraction or bracketed range cannot be assembled from independent values', () => {
	for (const fraction of ['½ °C', '1/2 °C', '1 ⁄ 2 °C', '1½ °C']) {
		expect(checkNumbers(fraction, ['1', '2 °C']).unsupported, fraction).toEqual([fraction]);
	}
	expect(checkNumbers('⅓ °C', ['1', '3 °C']).unsupported).toEqual(['⅓ °C']);
	expect(checkNumbers('2.5/3 °C', ['2.5', '3 °C']).unsupported).toEqual(['2.5/3 °C']);
	expect(checkNumbers('1/3 °C, −1/2 °C, 1 1/2 °C', ['⅓ °C', 'negative ½ °C', '1½ °C']).unsupported).toEqual([]);
	expect(checkNumbers('11/2 °C', ['1½ °C']).unsupported).toEqual(['11/2 °C']);
	expect(checkNumbers('3 [2.5, 4] °C', ['3', '2.5', '4']).unsupported).toEqual(['3', '[2.5, 4] °C']);
	expect(checkNumbers('3 [2.5, 4] °C', ['3 °C', '2.5 to 4 °C']).unsupported).toEqual([]);
});

test('bounds, spreads and complete ranges cannot supply individual numbers or unrelated endpoints', () => {
	const evidence = ['less than 5 %', '≥ 0.5 m', '3 ± 0.1 K', '2.5 to 4 °C', '2–5 °C', '1850–1900', '-1.7 to -0.4 W m-2'];
	const text = '<5%, at least .5 m, 3.0 +/- .10 K, 2.5°C–4°C, between 2 and 5 °C, 1850-1900, −1.7–−0.4 W/m².';
	expect(checkNumbers(text, evidence)).toEqual({ text, unsupported: [] });
	for (const phrase of ['5%', '>5%', '≤ 5%', 'above .5 m', '0.1 K', '3 ± 0.2 K', '2.5–5 °C', '2.5 to -4 °C', '4 to 2.5 °C', '2 to 5 K', '-1900', '-1.7 to 0.4 W/m²']) {
		expect(checkNumbers(phrase, evidence).unsupported, phrase).toEqual([phrase]);
	}
	expect(checkNumbers('2–4 K', ['2 K', '4 K']).unsupported).toEqual(['2–4 K']);
});

test('compare exact decimal and exponential values without extracting parts or rounding', () => {
	const evidence = ['12,500', '2.5 × 10⁵ ppm', '10⁻³ K', '−1.02e−3 m', '9007199254740992', '1e-999', '11.263'];
	const text = '12\u2009500, 250000 ppm, 0.001 K, −1.02 x 10^-3 m and 11.2630.';
	expect(checkNumbers(text, evidence)).toEqual({ text, unsupported: [] });
	for (const phrase of ['12', '500', '2.5 ppm', '10', '5', '2.5e-5 ppm', '0.001 m', '9007199254740993', '1e-998', '0', '1.263', '11.26']) {
		expect(checkNumbers(phrase, evidence).unsupported, phrase).toEqual([phrase]);
	}
});

test('share a trailing unit or power across the whole expression', () => {
	const evidence = ['–1.1 [–1.7 to –0.4] W m–2', '(1.2 ± 0.1) × 10³ K', 'above 1850–1900'];
	const text = '−1.1 W/m², −1.7–−0.4 W/m², 1200 ± 100 K, 1850-1900.';
	expect(checkNumbers(text, evidence)).toEqual({ text, unsupported: [] });
	expect(checkNumbers('−1.1, 1.2 ± 0.1, (1.2 ± 0.1) × 10⁴ K', evidence).unsupported)
		.toEqual(['−1.1', '1.2 ± 0.1', '(1.2 ± 0.1) × 10⁴ K']);
	expect(checkNumbers('W m⁻²', ['W m-2']).unsupported).toEqual([]);
	expect(checkNumbers('−2', ['W m⁻²']).unsupported).toEqual(['−2']);
	expect(checkNumbers('1.2e-3 m, 4 s^-1', ['1.2 × 10−3 m', '4 s⁻¹']).unsupported).toEqual([]);
	expect(checkNumbers('1.2, 4 s, -1', ['1.2 × 10−3 m', '4 s⁻¹']).unsupported).toEqual(['1.2', '4 s', '-1']);
});

test('numbers in names and citations support the name alone', () => {
	const evidence = ['CO₂ in SSP1-2.6, CMIP6 and RCP 4.5', 'v1.6.1', 'Table 9, p. 17, A.4.4', 'ar6-erf-2019', 'run-338', '10.5678/123', 'https://example.org/222', '[7]'];
	const text = 'CO2 in SSP1–2.6, CMIP6 and RCP4.5.';
	expect(checkNumbers(text, evidence)).toEqual({ text, unsupported: [] });
	for (const phrase of ['2', '2.6', '6', '4.5', '1.6', '9', '17', '0.4', '2019', '338', '123', '222', '7', 'SSP5-8.5', 'CMIP7']) {
		expect(checkNumbers(phrase, evidence).unsupported, phrase).toEqual([phrase]);
	}
});

test('read the visible graph quantity with the same unit in either graph spelling', () => {
	const json = '{"value":3,"ranges":[{"low":2.5,"high":4,"meaning":"likely range"}],"unit":"°C"}';
	for (const cell of [json, '3 °C; 2.5 to 4 °C (likely range)']) {
		expect(checkNumbers('3°C (2.5–4 °C)', [cell]).unsupported).toEqual([]);
		expect(checkNumbers('3, 2.5 °C and 4 K', [cell]).unsupported).toEqual(['3', '2.5 °C', '4 K']);
	}
	expect(checkNumbers('3', [json.slice(0, 16), '{"id":3}']).unsupported).toEqual(['3']);
	expect(checkNumbers('1125', ['[1,125,3.1]']).unsupported).toEqual(['1125']);
	expect(checkNumbers('9007199254740992 K', ['{"value":9007199254740993,"unit":"K"}']).unsupported).toEqual(['9007199254740992 K']);
});

test('preserve the gas, annual basis, products and spelled-out units', () => {
	for (const [short, full] of [
		['40 GtCO₂', '40 GtCO₂-eq/yr'], ['40 Gt CO₂', '40 Gt CO₂-equivalent'],
		['3 °C', '3 °C·d'], ['3 °C', '3 °C days'], ['3 °C', '3 °C wet-bulb'], ['3', '3 parts per million'],
		['3', '3 millimetres'], ['3', '3 gigatonnes'], ['3', '3 hundred']
	] as const) {
		expect(checkNumbers(full, [full]).unsupported, full).toEqual([]);
		expect(checkNumbers(short, [full]).unsupported, full).toEqual([short]);
		expect(checkNumbers(full, [short]).unsupported, full).toEqual([full]);
	}
	expect(checkNumbers('1125', ['{"value":1,"unit":"125"}']).unsupported).toEqual(['1125']);
});

test('intervals remain whole with and without a centre or units inside the brackets', () => {
	for (const interval of ['[2.5, 4] °C', '(2.5, 4 °C)', '[2.5 °C, 4 °C]', '(2.5–4) °C']) {
		for (const prefix of ['The range is ', '3 °C ']) {
			const text = prefix + interval;
			expect(checkNumbers(text, ['3 °C', '2.5', '4', '2.5 °C', '4 °C']).unsupported, text).toEqual([interval]);
			expect(checkNumbers(text, ['3 °C', '2.5 to 4 °C']).unsupported, text).toEqual([]);
		}
	}
});
