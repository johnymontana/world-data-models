// Types of the shared core, for the app and for editors.

export type SourceKind = 'journal-article' | 'preprint' | 'assessment-report' | 'report' | 'working-paper' | 'technical-note' | 'dataset' | 'software' | 'book' | 'other';
export type ClaimBasis = 'assessed' | 'single-study' | 'synthesis' | 'observation' | 'model-result' | 'definition';
export type EvidenceBasis = 'full-text' | 'abstract';
export type ClaimStatus = 'current' | 'superseded' | 'contested';
export type EntryType = 'Source' | 'Claim' | 'Concept' | 'Variable' | 'ModelFamily' | 'Model' | 'ScenarioSet' | 'Scenario' | 'Dataset' | 'OpenQuestion' | 'Experiment';

interface Base<T extends EntryType> {
	format: 1;
	type: T;
	id: string;
}
interface Described {
	described_in?: string[];
	placeholder?: true;
}
export interface Source extends Base<'Source'> {
	kind: SourceKind;
	title: string;
	authors: string[];
	year: number;
	container?: string;
	doi?: string;
	url?: string;
	version?: string;
	peer_reviewed: 'yes' | 'no' | 'unknown';
	peer_review_basis?: string;
	licence: string;
	licence_url?: string;
	open_access: 'open' | 'free-to-read' | 'closed' | 'unknown';
	as_of: string;
	is_version_of?: string[];
	is_preprint_of?: string[];
	supersedes?: string[];
}
export interface Range {
	low?: number;
	high?: number;
	meaning: string;
	confidence?: string[];
}
export interface Quantity {
	value?: number;
	ranges?: Range[];
	unit: string;
	baseline?: string;
	period?: string;
	conditions?: string;
}
export interface Locator {
	section?: string;
	table?: string;
	figure?: string;
	page?: string;
}
export interface Support {
	source: string;
	locator: Locator;
	evidence_basis: EvidenceBasis;
	quote?: string;
}
export interface Claim extends Base<'Claim'> {
	statement: string;
	basis: ClaimBasis;
	quantity?: Quantity;
	confidence?: string[];
	status: ClaimStatus;
	as_of: string;
	verification: 'checked' | 'to-verify';
	supported_by: Support[];
	about: string[];
	updates?: string[];
	contrasts_with?: string[];
	supports?: string[];
}
export interface Concept extends Base<'Concept'>, Described {
	name: string;
	aliases?: string[];
	definition?: string;
}
export interface Variable extends Base<'Variable'>, Described {
	name: string;
	aliases?: string[];
	unit?: string;
	definition?: string;
}
export interface ModelFamily extends Base<'ModelFamily'>, Described {
	name: string;
	definition?: string;
}
export interface Model extends Base<'Model'>, Described {
	name: string;
	family: string;
	aliases?: string[];
	summary?: string;
	structure?: string;
	licence?: string;
	url?: string;
	takes?: string[];
	computes?: string[];
}
export interface ScenarioSet extends Base<'ScenarioSet'>, Described {
	name: string;
	summary?: string;
	as_of: string;
	succeeds?: string[];
}
export interface Scenario extends Base<'Scenario'>, Described {
	code: string;
	name: string;
	design?: string;
	framing?: string;
	in_set: string;
}
export interface Dataset extends Base<'Dataset'>, Described {
	name: string;
	summary?: string;
	manifest: string;
	version: string;
	licences: string[];
	provides?: string[];
	described_in: string[];
}
export interface OpenQuestion extends Base<'OpenQuestion'>, Described {
	question: string;
	summary?: string;
	about: string[];
}
export interface Experiment extends Base<'Experiment'> {
	name: string;
	summary: string;
	/** The open question. */
	addresses: string;
	uses_models: string[];
	uses_scenarios?: string[];
	uses_datasets?: string[];
	/** Claims. */
	shows: string[];
	/** What the experiment's model does not have, one sentence each. */
	leaves_out: string[];
}
export type Entry = Source | Claim | Concept | Variable | ModelFamily | Model | ScenarioSet | Scenario | Dataset | OpenQuestion | Experiment;

/** A file that was read: its entry, or the reason it could not be parsed. Entries here are not validated yet. */
export interface Item {
	path?: string;
	text?: string;
	entry?: unknown;
	error?: string;
}
export interface Problem {
	rule: string;
	id: string;
	path: string;
	field: string;
	message: string;
}

export function isDoi(value: unknown): value is string;
export function normaliseDoi(input: unknown): string | null;
export function doiUrl(doi: string): string;

export function compareText(a: string, b: string): number;
export function textProblem(value: unknown, maxLength: number): string | null;
export function urlProblem(value: unknown): string | null;

export const FORMAT: 1;
export const ID_PATTERN: RegExp;
export const SOURCE_KINDS: readonly SourceKind[];
export const CLAIM_BASES: readonly ClaimBasis[];
export const CLAIM_STATUSES: readonly ClaimStatus[];
export const EVIDENCE_BASES: readonly EvidenceBasis[];
export const CONFIDENCE_TERMS: readonly string[];
export const RESERVED_TYPES: readonly string[];
export interface FieldSpec {
	kind: string;
	required?: boolean;
	max?: number;
	maxItems?: number;
	values?: readonly string[];
	to?: readonly string[];
	rel?: string;
	fields?: Record<string, FieldSpec>;
}
export const TYPES: Record<EntryType, { dir: string; title: string; fields: Record<string, FieldSpec> }>;
export function isDate(value: unknown, full?: boolean): boolean;
export function jsonSchema(): Record<string, unknown>;
export function linksOf(entry: Entry): { field: string; rel: string; to: readonly string[]; id: string; detail?: Support }[];
export function shapeProblems(entry: unknown): { rule: string; field: string; message: string }[];

export const ENTRIES_DIR: string;
export const RETIRED_DIR: string;
export const MAX_ENTRY_BYTES: number;
export function entryPath(entry: { type: string; id: string }): string;
export function canonicalEntry<T>(entry: T): T;
export function formatEntry(entry: unknown): string;
export function parseEntry(text: string): unknown;

export function sourceLabel(source: Pick<Source, 'kind' | 'peer_reviewed'>): string;
export function basisLabel(claim: Pick<Claim, 'basis'>): string;
export function claimEvidenceBasis(claim: Pick<Claim, 'supported_by'>): EvidenceBasis;
export function evidenceLabel(claim: Pick<Claim, 'supported_by'>): string;
export function locatorText(locator: Locator): string;
export function rangeText(range: Range): string;
export function quantityText(quantity?: Quantity): string;
export function quantityContext(quantity?: Quantity): string;
export function quantityInContext(quantity?: Quantity): string;
export function entryTitle(entry: Entry): string;

export const RULES: Record<string, string>;
export function readFiles(files: { path: string; text: string }[]): Item[];
export function isAssessmentBacked(claim: Claim, lookup: (id: string) => Entry | undefined): boolean;
export function isProtectedClaim(claim: Claim, lookup: (id: string) => Entry | undefined): boolean;
export function validateEntries(items: Item[], options?: { reference?: Entry[]; retired?: Item[]; manifests?: Map<string, unknown>; today?: string; local?: { source: string; library: Entry[]; replaces?: string[] } }): Problem[];
export function manifestFacts(manifest: object): { version?: string; licences: string[]; sources: { doi?: string; url?: string; version?: string }[] };

export type Properties = Record<string, string | number | boolean | string[]>;
export type NodeRow = Properties & { key: string };
export interface RelRow {
	a: string;
	b: string;
	p: Properties;
}
export interface RelGroup {
	from: string;
	type: string;
	to: string;
	rows: RelRow[];
}
export function updatedClaims(entries: Entry[]): Map<string, string[]>;
export function shownStatus(claim: Claim, updated: Map<string, string[]>): ClaimStatus;
export function toGraph(entries: Entry[], options?: { reference?: Entry[]; stored?: Entry[] }): { nodes: Record<string, NodeRow[]>; relationships: RelGroup[]; external: (RelRow & { from: string; type: string; to: string })[] };

export const PACK_META: { name: string; title: string; licence: string };
export function attribution(source: Source): string;
export function sha256Hex(data: string | Uint8Array): Promise<string>;
/** `manifest` is a format-1 manifest: `PackManifest` in app/src/lib/runtime/pack.ts. */
export function buildPack(entries: Entry[], meta?: typeof PACK_META): Promise<{ files: { file: string; text: string }[]; manifest: Record<string, unknown> & { sha256: string; nodes: number; relationships: number } }>;

export type ChangeClass = 'none' | 'additive' | 'editing' | 'protected';
export interface Change {
	class: ChangeClass;
	added: string[];
	changed: string[];
	removed: string[];
	reasons: string[];
	/** Changed files of the format or its tools, and any other changed file. Set by a host that compared the files too. */
	format_files?: string[];
	other_files?: string[];
}
export const CHANGE_CLASSES: readonly ChangeClass[];
export function classifyChange(before: Item[], after: Item[]): Change;
export function unretiredIds(before: Item[], after: Item[]): string[];

export interface EntrySummary {
	id: string;
	type: EntryType;
	title: string;
	label?: string;
}
export interface ClaimImpact extends EntrySummary {
	change: 'added' | 'changed';
	value: string;
	status: ClaimStatus;
	evidence: string;
	verification: Claim['verification'];
	sources: (Partial<EntrySummary> & { id: string; locator: string })[];
	reaches: Partial<Record<'Concept' | 'Variable' | 'Model' | 'Scenario' | 'OpenQuestion' | 'Experiment', EntrySummary[]>>;
	updates: (EntrySummary & { value: string })[];
	contrasts_with: (EntrySummary & { value: string })[];
	supports: (EntrySummary & { value: string })[];
}
export interface Impact {
	added: EntrySummary[];
	changed: (EntrySummary & { fields: string[] })[];
	removed: EntrySummary[];
	claims: ClaimImpact[];
	quantities: { id: string; title: string; basis: ClaimBasis; reason: 'edited' | 'superseded' | 'removed'; by: string[]; before: string; after: string }[];
}
export function compareEntries(before: Entry[], after: Entry[]): Impact;
export function impactMarkdown(impact: Impact, options?: { title?: string; change?: Change }): string;
export function escapeMarkdown(text: string): string;
export function within(id: string, neighbours: Map<string, Set<string>>, depth: number): string[];

export type Provider = 'anthropic' | 'openai';
export type CheckResult = 'passed' | 'failed' | 'not-run';
export interface Provenance {
	imported_at: string;
	provider: Provider;
	model: string;
	/**
	 * Both are absent when no claim passed another provider's check. One provider
	 * did both steps, nothing was checked, or the other provider rejected every claim.
	 */
	check_provider?: Provider;
	check_model?: string;
	tool_version: string;
	evidence_basis: EvidenceBasis;
	source_id: string;
	text_sha256: string;
	check_result: CheckResult;
	user_confirmed: boolean;
}
export const LIBRARY_STORE: 'library';
export const LIBRARY_ORIGIN: 'local-import';
export const LIBRARY_LABEL: string;
export const PROVIDERS: readonly Provider[];
export const CHECK_RESULTS: readonly CheckResult[];
export function provenanceProblems(provenance: unknown): string[];
export function libraryLabel(entry: Entry, lookup?: (id: string) => Entry | undefined): string;
export function toLibraryRows(entries: Entry[], provenance: Provenance, options: { reference: Entry[]; library: Entry[]; replaces?: string[]; each?: Record<string, Partial<Pick<Provenance, 'check_result' | 'user_confirmed' | 'evidence_basis'>>> }): { nodes: Record<string, NodeRow[]>; relationships: RelGroup[]; statuses: { key: string; status: ClaimStatus }[]; remove: string[] };

export function knownItems(entries: Entry[]): {
	ids: string[];
	dois: Record<string, string>;
	sources: Pick<Source, 'id' | 'kind' | 'doi' | 'url' | 'version' | 'title' | 'year'>[];
	terms: { id: string; type: EntryType; terms: string[] }[];
};
