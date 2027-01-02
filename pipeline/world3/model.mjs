// WorldDynamics.jl, World3 historicalrun (MIT, see LICENSE). Equation
// numbers refer to src/World3/*/subsystems.jl and docs/src/world3.md.
// The pack README explains the initial pass and the choice of delay units.
export const model = {
	key: 'world3', name: 'World3', version: '1974',
	start: 1900, stop: 2100, step: 0.5, method: 'Euler', time_unit: 'year'
};

// These bounds define experiments in the lab, not confidence intervals.
const levers = {
	nri: [1e12, 2e12],
	pyear: [1900, 2100],
	alic2: [12, 18],
	fioac2: [0.4, 0.45],
	lyf2: [1, 1.25],
	nruf2: [0.5, 1],
	ppgf2: [0.5, 1]
};

export const variables = [];
function sectorOf(n) {
	if (n <= 48) return 'population';
	if (n <= 83 || n >= 147) return 'capital';
	if (n <= 128) return 'agriculture';
	if (n <= 136) return 'resources';
	return 'pollution';
}

function add(kind, number, name, label, unit, equation, initial = '') {
	const sector = sectorOf(number);
	let folder = sector;
	if (sector === 'resources') folder = 'nonrenewable';
	if (sector === 'population') folder = 'population/' +
		(number <= 17 || number === 30 ? 'pop4' : 'common_pop');
	const file = kind === 'constant' ? 'parameters' : 'subsystems';
	let locator = `src/World3/${folder}/${file}.jl, Appendix A ${number}`;
	if (number >= 147) locator = `docs/src/world3.md, equation ${number}`;
	if (name === 'pyear') locator = 'src/World3/world3/scenarios.jl, historicalrun';
	if (initial) locator += ' and initial conditions in the pack README';
	const bounds = levers[name];
	variables.push({
		name, kind, label, sector, unit, equation: String(equation), initial: String(initial),
		description: label, locator, lever: !!bounds,
		...(bounds && { min: bounds[0], max: bounds[1] })
	});
}
const constant = (...fields) => add('constant', ...fields);
const aux = (...fields) => add('auxiliary', ...fields);
const flow = (...fields) => add('flow', ...fields);
const stock = (...fields) => add('stock', ...fields);

function smooth(n, name, label, unit, input, duration, stages = 1) {
	let previous = input;
	for (let i = 1; i <= stages; i++) {
		const id = i === stages ? name : name + i;
		const title = i === stages ? label : `${label}, stage ${i}`;
		const initial = name === 'ppapr' ? '3 * ppgr / pptd' : input;
		stock(n, id, title, unit, id + '_change', initial);
		const scale = stages === 1 ? '' : '3 * ';
		flow(n, id + '_change', 'Change in ' + title.toLowerCase(), unit + '/year',
			`${scale}(${previous} - ${id}) / ${duration}`);
		previous = id;
	}
}

// Population, including delays in the perception of living conditions.
constant(19, 'len', 'Normal life expectancy', 'year', 28);
constant(22, 'hsid', 'Time to implement health services', 'year', 20);
constant(23, 'iphst', 'Year health services become more effective', 'year', 1940);
constant(30, 'rlt', 'Reproductive lifetime', 'year', 30);
constant(30, 'pet', 'Population equilibrium year', 'year', 4000);
constant(33, 'mtfn', 'Normal maximum fertility', 'children/woman', 12);
constant(37, 'lpd', 'Time to perceive changes in life expectancy', 'year', 20);
constant(38, 'zpgt', 'Zero population growth target year', 'year', 4000);
constant(38, 'dcfsn', 'Normal desired family size', 'children/woman', 4);
constant(40, 'sad', 'Time for social adjustment', 'year', 20);
constant(43, 'ieat', 'Time to average income expectations', 'year', 3);
constant(45, 'fcest', 'Year fertility control becomes fully effective', 'year', 4000);

aux(1, 'pop', 'Population', 'people', 'p1 + p2 + p3 + p4');
const ages = ['0–14', '15–44', '45–64', '65+'];
const initialPeople = [650e6, 700e6, 190e6, 60e6];
const durations = [15, 30, 20];
for (let i = 0; i < ages.length; i++) {
	const cohort = i + 1;
	const n = 2 + 4 * i;
	const inflow = i ? 'mat' + i : 'b';
	const outflow = i < 3 ? ' - mat' + cohort : '';
	stock(n, 'p' + cohort, 'Population aged ' + ages[i], 'people',
		`${inflow} - d${cohort}${outflow}`, initialPeople[i]);
	flow(n + 1, 'd' + cohort, 'Deaths at ages ' + ages[i], 'people/year', `p${cohort} * m${cohort}`);
	aux(n + 2, 'm' + cohort, 'Mortality at ages ' + ages[i], '1/year', `lookup(m${cohort}_table, le)`);
	if (i < 3) flow(n + 3, 'mat' + cohort, 'Ageing out of ages ' + ages[i], 'people/year',
		`p${cohort} * (1 - m${cohort}) / ${durations[i]}`);
}
aux(17, 'd', 'Deaths', 'people/year', 'd1 + d2 + d3 + d4');
aux(18, 'cdr', 'Crude death rate', 'deaths/1000 people/year', '1000 * d / pop');
aux(19, 'le', 'Life expectancy', 'year', 'len * lmf * lmhs * lmp * lmc');
aux(20, 'lmf', 'Effect of food on life expectancy', '1', 'lookup(lmf_table, fpc / sfpc)');
aux(21, 'hsapc', 'Health spending per person', '$/person/year', 'lookup(hsapc_table, sopc)');
smooth(22, 'ehspc', 'Effective health services per person', '$/person/year', 'hsapc', 'hsid');
aux(23, 'lmhs', 'Effect of health services on life expectancy', '1', 'switch(lmhs1, lmhs2, iphst)');
aux(24, 'lmhs1', 'Earlier health multiplier', '1', 'lookup(lmhs1_table, ehspc)');
aux(25, 'lmhs2', 'Later health multiplier', '1', 'lookup(lmhs2_table, ehspc)');
aux(26, 'fpu', 'Urban share of population', '1', 'lookup(fpu_table, pop)');
aux(27, 'cmi', 'Crowding from industrialization', '1', 'lookup(cmi_table, iopc)');
aux(28, 'lmc', 'Effect of crowding on life expectancy', '1', '1 - cmi * fpu');
aux(29, 'lmp', 'Effect of pollution on life expectancy', '1', 'lookup(lmp_table, ppolx)');
flow(30, 'b', 'Births', 'people/year', 'switch(tf * p2 * 0.5 / rlt, d, pet)');
aux(31, 'cbr', 'Crude birth rate', 'births/1000 people/year', '1000 * b / pop');
aux(32, 'tf', 'Total fertility', 'children/woman', 'min(mtf, mtf * (1 - fce) + dtf * fce)');
aux(33, 'mtf', 'Maximum fertility', 'children/woman', 'mtfn * fm');
aux(34, 'fm', 'Fecundity multiplier', '1', 'lookup(fm_table, le)');
aux(35, 'dtf', 'Desired fertility', 'children/woman', 'dcfs * cmple');
aux(36, 'cmple', 'Compensation for perceived mortality', '1', 'lookup(cmple_table, ple)');
smooth(37, 'ple', 'Perceived life expectancy', 'year', 'le', 'lpd', 3);
aux(38, 'dcfs', 'Desired family size', 'children/woman', 'switch(dcfsn * frsn * sfsn, 2, zpgt)');
aux(39, 'sfsn', 'Family size norm', '1', 'lookup(sfsn_table, diopc)');
smooth(40, 'diopc', 'Delayed output per person', '$/person/year', 'iopc', 'sad', 3);
aux(41, 'frsn', 'Family response to the social norm', '1', 'lookup(frsn_table, fie)');
aux(42, 'fie', 'Family income expectation', '1', '(iopc - aiopc) / aiopc');
smooth(43, 'aiopc', 'Average output per person', '$/person/year', 'iopc', 'ieat');
aux(44, 'nfc', 'Need for fertility control', '1', 'mtf / dtf - 1');
aux(45, 'fce', 'Effectiveness of fertility control', '1', 'switch(lookup(fce_table, fcfpc), 1, fcest)');
smooth(46, 'fcfpc', 'Fertility control facilities per person', '$/person/year', 'fcapc', 'hsid', 3);
aux(47, 'fcapc', 'Spending on fertility control per person', '$/person/year', 'fsafc * sopc');
aux(48, 'fsafc', 'Service share for fertility control', '1', 'lookup(fsafc_table, nfc)');

// Capital. Policy constants in pairs share an effective date.
constant(150, 'pyear', 'Last year before the policy change', 'year', 1975);
function pair(n, name, label, unit, value) {
	constant(n, name + '1', label + ' before policy', unit, value);
	constant(n, name + '2', label + ' after policy', unit, value);
	aux(n, name, label, unit, `switch(${name}1, ${name}2, pyear)`);
}
function lookupPair(n, name, label, unit, input) {
	aux(n, name, label, unit, `switch(${name}1, ${name}2, pyear)`);
	for (const i of [1, 2]) aux(n + i, name + i, label + (i === 1 ? ' before policy' : ' after policy'),
		unit, `lookup(${name}${i}_table, ${input})`);
}

constant(57, 'iet', 'Industrial equilibrium year', 'year', 4000);
constant(59, 'iopcd', 'Desired industrial output per person', '$/person/year', 400);
constant(80, 'lfpf', 'Workforce participation fraction', '1', 0.75);
constant(82, 'lufdt', 'Time to perceive labour utilization', 'year', 2);
aux(49, 'iopc', 'Industrial output per person', '$/person/year', 'io / pop');
aux(50, 'io', 'Industrial output', '$/year', 'ic * (1 - fcaor) * cuf / icor', 'ic * (1 - fcaor) / icor');
pair(51, 'icor', 'Industrial capital to output ratio', 'year', 3);
stock(52, 'ic', 'Industrial capital', '$', 'icir - icdr', 210e9);
flow(53, 'icdr', 'Industrial depreciation', '$/year', 'ic / alic');
pair(54, 'alic', 'Industrial capital lifetime', 'year', 14);
flow(55, 'icir', 'Industrial investment', '$/year', 'io * fioai');
aux(56, 'fioai', 'Industrial output reinvested in industry', '1', '1 - fioaa - fioas - fioac');
aux(57, 'fioac', 'Industrial share for consumption', '1', 'switch(fioacc, fioacv, iet)');
constant(58, 'fioac1', 'Consumption share before policy', '1', 0.43);
constant(58, 'fioac2', 'Consumption share after policy', '1', 0.43);
aux(58, 'fioacc', 'Fixed consumption share', '1', 'switch(fioac1, fioac2, pyear)');
aux(59, 'fioacv', 'Variable consumption share', '1', 'lookup(fioacv_table, iopc / iopcd)');
lookupPair(60, 'isopc', 'Indicated service output per person', '$/person/year', 'iopc');
lookupPair(63, 'fioas', 'Industrial share for services', '1', 'sopc / isopc');
flow(66, 'scir', 'Service investment', '$/year', 'io * fioas');
stock(67, 'sc', 'Service capital', '$', 'scir - scdr', 144e9);
flow(68, 'scdr', 'Service depreciation', '$/year', 'sc / alsc');
pair(69, 'alsc', 'Service capital lifetime', 'year', 20);
aux(70, 'so', 'Service output', '$/year', 'sc * cuf / scor', 'sc / scor');
aux(71, 'sopc', 'Service output per person', '$/person/year', 'so / pop');
pair(72, 'scor', 'Service capital to output ratio', 'year', 1);
aux(73, 'j', 'Total jobs', 'jobs', 'pjis + pjas + pjss');
aux(74, 'pjis', 'Potential industrial jobs', 'jobs', 'ic * jpicu');
aux(75, 'jpicu', 'Jobs per unit of industrial capital', 'jobs/$', 'lookup(jpicu_table, iopc) * 0.001');
aux(76, 'pjss', 'Potential service jobs', 'jobs', 'sc * jpscu');
aux(77, 'jpscu', 'Jobs per unit of service capital', 'jobs/$', 'lookup(jpscu_table, sopc) * 0.001');
aux(78, 'pjas', 'Potential agricultural jobs', 'jobs', 'jph * al');
aux(79, 'jph', 'Jobs per hectare', 'jobs/ha', 'lookup(jph_table, aiph)');
aux(80, 'lf', 'Labour force', 'people', '(p2 + p3) * lfpf');
aux(81, 'luf', 'Labour utilization', '1', 'j / lf');
smooth(82, 'lufd', 'Delayed labour utilization', '1', 'luf', 'lufdt');
aux(83, 'cuf', 'Capital utilization', '1', 'lookup(cuf_table, lufd)');

// Agriculture. The first pass uses the initial investment and food ratio
// before the two smoothing stocks have been assigned.
constant(84, 'palt', 'Total potential arable area', 'ha', 3.2e9);
constant(87, 'lfh', 'Share of land harvested', '1', 0.7);
constant(87, 'pl', 'Processing loss', '1', 0.1);
constant(107, 'io70', '1970 industrial output', '$/year', 7.9e11);
constant(109, 'sd', 'Social discount rate', '1/year', 0.07);
constant(112, 'alln', 'Normal land lifetime', 'year', 6000);
constant(119, 'uildt', 'Time to develop urban and industrial land', 'year', 10);
constant(124, 'ilf', 'Inherent fertility', 'kg/ha/year', 600);
constant(127, 'sfpc', 'Subsistence food per person', 'kg/person/year', 230);
constant(128, 'fspd', 'Time to perceive food shortages', 'year', 2);
aux(84, 'lfc', 'Cultivated fraction of land', '1', 'al / palt');
stock(85, 'al', 'Arable land', 'ha', 'ldr - ler - lrui', 9e8);
stock(86, 'pal', 'Undeveloped potentially arable land', 'ha', '-ldr', 2.3e9);
aux(87, 'f', 'Food production', 'kg/year', 'ly * al * lfh * (1 - pl)');
aux(88, 'fpc', 'Food per person', 'kg/person/year', 'f / pop');
lookupPair(89, 'ifpc', 'Indicated food per person', 'kg/person/year', 'iopc');
aux(92, 'tai', 'Total agricultural investment', '$/year', 'io * fioaa');
lookupPair(93, 'fioaa', 'Industrial share for agriculture', '1', 'fpc / ifpc');
flow(96, 'ldr', 'Land development', 'ha/year', 'tai * fiald / dcph');
aux(97, 'dcph', 'Development cost per hectare', '$/ha', 'lookup(dcph_table, pal / palt)');
aux(98, 'cai', 'Current agricultural inputs', '$/year', 'tai * (1 - fiald)');
smooth(99, 'ai', 'Agricultural inputs', '$/year', 'cai', 'alai');
pair(100, 'alai', 'Lifetime of agricultural inputs', 'year', 2);
aux(101, 'aiph', 'Inputs per hectare', '$/ha/year', 'ai * (1 - falm) / al', '5000000000 * (1 - falm) / al');
aux(102, 'lymc', 'Yield multiplier from capital', '1', 'lookup(lymc_table, aiph)');
aux(103, 'ly', 'Land yield', 'kg/ha/year', 'lyf * lfert * lymc * lymap');
pair(104, 'lyf', 'Yield factor', '1', 1);
lookupPair(105, 'lymap', 'Yield multiplier from air pollution', '1', 'io / io70');
aux(108, 'fiald', 'Share of inputs for land development', '1', 'lookup(fiald_table, mpld / mpai)');
aux(109, 'mpld', 'Marginal productivity of land development', 'kg/$', 'ly / (dcph * sd)');
aux(110, 'mpai', 'Marginal productivity of agricultural inputs', 'kg/$', 'alai * ly * mlymc / lymc');
aux(111, 'mlymc', 'Marginal yield multiplier from capital', 'ha/$', 'lookup(mlymc_table, aiph)');
aux(112, 'all', 'Land lifetime', 'year', 'alln * llmy');
lookupPair(113, 'llmy', 'Land lifetime multiplier from yield', '1', 'ly / ilf');
flow(116, 'ler', 'Land erosion', 'ha/year', 'al / all');
aux(117, 'uilpc', 'Urban and industrial land per person', 'ha/person', 'lookup(uilpc_table, iopc)');
aux(118, 'uilr', 'Required urban and industrial land', 'ha', 'uilpc * pop');
flow(119, 'lrui', 'Land converted to urban and industrial use', 'ha/year', 'max(0, (uilr - uil) / uildt)');
stock(120, 'uil', 'Urban and industrial land', 'ha', 'lrui', 8.2e6);
stock(121, 'lfert', 'Land fertility', 'kg/ha/year', 'lfr - lfd', 600);
aux(122, 'lfdr', 'Fertility degradation rate', '1/year', 'lookup(lfdr_table, ppolx)');
flow(123, 'lfd', 'Fertility loss', 'kg/ha/year²', 'lfert * lfdr');
flow(124, 'lfr', 'Fertility regeneration', 'kg/ha/year²', '(ilf - lfert) / lfrt');
aux(125, 'lfrt', 'Time to regenerate fertility', 'year', 'lookup(lfrt_table, falm)');
aux(126, 'falm', 'Share of inputs for land maintenance', '1', 'lookup(falm_table, pfr)', 'lookup(falm_table, 1)');
aux(127, 'fr', 'Food relative to subsistence', '1', 'fpc / sfpc');
smooth(128, 'pfr', 'Perceived food ratio', '1', 'fr', 'fspd');

// Non-renewable resources.
constant(129, 'nri', 'Initial non-renewable resources', 'resource units', 1e12);
stock(129, 'nr', 'Remaining resources', 'resource units', '-nrur', 'nri');
flow(130, 'nrur', 'Resource use', 'resource units/year', 'pop * pcrum * nruf');
pair(131, 'nruf', 'Resource use factor', '1', 1);
aux(132, 'pcrum', 'Resource use per person before policy scaling', 'resource units/person/year',
	'lookup(pcrum_table, iopc)');
aux(133, 'nrfr', 'Fraction of resources remaining', '1', 'nr / nri');
lookupPair(134, 'fcaor', 'Capital share for resource extraction', '1', 'nrfr');

// Pollution. For a fixed transmission time, each stage of the material
// delay can be stored in units of its outflow (3 * amount / pptd).
constant(139, 'frpm', 'Persistent share of resources used', '1', 0.02);
constant(139, 'imef', 'Industrial emissions factor', '1', 0.1);
constant(139, 'imti', 'Industrial toxicity index', 'pollution units/resource unit', 10);
constant(140, 'fipm', 'Persistent share of agricultural inputs', '1', 0.001);
constant(140, 'amti', 'Agricultural toxicity index', 'pollution units/$', 1);
constant(143, 'ppol70', '1970 persistent pollution', 'pollution units', 1.36e8);
constant(146, 'ahl70', '1970 assimilation half-life', 'year', 1.5);
aux(137, 'ppgr', 'Pollution generated', 'pollution units/year', '(ppgio + ppgao) * ppgf');
pair(138, 'ppgf', 'Pollution generation factor', '1', 1);
aux(139, 'ppgio', 'Industrial pollution', 'pollution units/year', 'pcrum * pop * frpm * imef * imti');
aux(140, 'ppgao', 'Agricultural pollution', 'pollution units/year', 'aiph * al * fipm * amti');
pair(141, 'pptd', 'Time for pollution to appear', 'year', 20);
smooth(141, 'ppapr', 'Pollution appearance rate', 'pollution units/year', 'ppgr', 'pptd', 3);
flow(141, 'appearance', 'Pollution entering the environment', 'pollution units/year', 'ppapr');
stock(142, 'ppol', 'Persistent pollution', 'pollution units', 'appearance - ppasr', 2.5e7);
aux(143, 'ppolx', 'Pollution relative to 1970', '1', 'ppol / ppol70');
flow(144, 'ppasr', 'Pollution assimilated', 'pollution units/year', 'ppol / (1.4 * ahl)');
aux(145, 'ahlm', 'Assimilation half-life multiplier', '1', 'lookup(ahlm_table, ppolx)');
aux(146, 'ahl', 'Assimilation half-life', 'year', 'ahl70 * ahlm');

// Output shares from the supplementary equations.
aux(147, 'foa', 'Agricultural share of output', '1', '0.22 * f / (0.22 * f + so + io)');
aux(148, 'foi', 'Industrial share of output', '1', 'io / (0.22 * f + so + io)');
aux(149, 'fos', 'Service share of output', '1', 'so / (0.22 * f + so + io)');
