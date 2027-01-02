export interface SystemModel {
	key: string;
	name: string;
	version: string;
	start: number;
	stop: number;
	step: number;
	method: 'Euler';
	time_unit: 'year';
}

export interface SystemVariable {
	key: string;
	name: string;
	label: string;
	kind: 'stock' | 'flow' | 'auxiliary' | 'constant' | 'table';
	equation: string;
	initial: string;
	unit: string;
	sector: string;
	lever: boolean;
	min?: number;
	max?: number;
	description: string;
	locator: string;
	x?: number[];
	y?: number[];
}

export interface SystemEdge {
	type: 'PART_OF' | 'FILLS' | 'DRAINS' | 'INFLUENCES';
	from: string;
	to: string;
}

export interface SystemGraph {
	model: SystemModel;
	variables: SystemVariable[];
	edges: SystemEdge[];
}
