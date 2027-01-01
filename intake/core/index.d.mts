// Types of the shared intake, for the app and for editors.

import type { CheckResult, Change, Claim, ClaimBasis, Entry, EvidenceBasis, Impact, Locator, Quantity, Source, SourceKind } from '../../knowledge/core/index.mjs';

// --- What a host supplies ---------------------------------------------------

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** A text from the web, or why it was not read. `url` is where redirects ended. */
export type ReadUrl = (url: string) => Promise<{ url?: string; type?: string; bytes: Uint8Array; problem?: undefined } | { problem: string }>;
export interface Host {
	/** For the registries. */
	fetch: Fetch;
	/** For the text of the work. Leave it out if this host cannot fetch texts. */
	readUrl?: ReadUrl;
	pdfToText?: (bytes: Uint8Array) => Promise<string>;
	now?: () => string;
	sleep?: (ms: number) => Promise<void>;
}

// --- Providers --------------------------------------------------------------

export interface Usage {
	input_tokens: number;
	output_tokens: number;
}
/** An IntakeError after an answer began: what it cost so far, and whether another try may help. */
export interface AnswerProblem extends IntakeError {
	usage?: Usage;
	again?: boolean;
}
export interface ModelRequest {
	step?: 'extract' | 'check';
	model: string;
	system: string;
	prompt: string;
	schema: Record<string, unknown>;
	schemaName: string;
	maxTokens: number;
	effort: string;
}
export interface ChosenModels {
	extract: string;
	check: string;
	notes: string[];
}
type ModelStep = 'extract' | 'check';
type WantedModels = Partial<Pick<ChosenModels, ModelStep>>;
type ModelSelection = WantedModels & Pick<ChosenModels, 'notes'>;
/** Anything that turns a request into text. The text is checked, never trusted. */
export interface ModelProvider {
	name: string;
	/** The provider of the check, if it is another one. Set by `crossProvider`. */
	checkName?: string;
	/** Only requested steps are guaranteed a model. Omitting `steps` requests both. */
	chooseModels?(wanted?: WantedModels, steps?: undefined): Promise<ChosenModels>;
	chooseModels?(wanted: WantedModels | undefined, steps: readonly ['extract']): Promise<ModelSelection & Pick<ChosenModels, 'extract'>>;
	chooseModels?(wanted: WantedModels | undefined, steps: readonly ['check']): Promise<ModelSelection & Pick<ChosenModels, 'check'>>;
	chooseModels?(wanted?: WantedModels, steps?: readonly ModelStep[]): Promise<ModelSelection>;
	call(request: ModelRequest): Promise<{ text: string; model: string; usage: Usage }>;
}
export type ProviderName = 'anthropic' | 'openai';
export const MODELS: Record<ProviderName, Record<'extract' | 'check', { family: RegExp; fallback: string }>>;
export function createProvider(options: {
	provider: ProviderName;
	key: string;
	fetch: Fetch;
	browser?: boolean;
	signal?: AbortSignal;
	sleep?: (ms: number) => Promise<void>;
	random?: () => number;
	now?: () => number;
	onWait?: (wait: { seconds: number; reason: string }) => void;
}): Required<Omit<ModelProvider, 'checkName'>> & { name: ProviderName; listModels(): Promise<string[]> };
/**
 * One provider made of two: the first extracts, the second checks. If either fails,
 * the run ends with its stop code. With `check: false` the checking provider receives
 * no requests. Otherwise its models are requested at the start, even for a named model,
 * so that a key it does not accept is noticed before anything is paid for.
 */
export function crossProvider(extracting: ModelProvider, checking: ModelProvider): ModelProvider;

// --- The steps --------------------------------------------------------------

export type StopCode = 'bad-doi' | 'no-metadata' | 'metadata-unavailable' | 'wrong-text' | 'model-output' | 'not-grounded' | 'not-valid' | 'declined' | 'waiting-for-answer' | 'bad-key' | 'no-access' | 'no-model' | 'browser-blocked' | 'context-too-long' | 'rate-limited' | 'spend-limit' | 'overloaded' | 'refused' | 'truncated' | 'bad-request' | 'bad-response' | 'network';
export const STOP_CODES: Record<StopCode, string>;
export class IntakeError extends Error {
	constructor(code: StopCode, message?: string, detail?: Record<string, unknown>);
	code: StopCode;
}

/** What the registries say about a work. */
export interface SourceRecord {
	doi: string;
	registry: string;
	kind: SourceKind;
	title: string;
	authors: string[];
	year: number;
	/** ISO date, as exact as the registry has it. */
	date: string;
	/** The date of the newest version of a preprint, if it is not the first. */
	revised?: string;
	container?: string;
	url?: string;
	version?: string;
	peer_reviewed: Source['peer_reviewed'];
	peer_review_basis?: string;
	licence: string;
	licence_url?: string;
	open_access: Source['open_access'];
	retraction: { by: string; [detail: string]: unknown } | null;
	corrections: { concern?: boolean; [detail: string]: unknown }[];
	relations: { preprints: string[]; newer: string[]; [name: string]: unknown };
	doubts: string[];
	notes: string[];
	[more: string]: unknown;
}
export type Found =
	| { status: 'known'; doi: string; id: string; record?: SourceRecord; preprint?: SourceRecord }
	| { status: 'new' | 'retracted' | 'notice'; doi: string; id?: undefined; record: SourceRecord; preprint?: SourceRecord };

export const REGISTRIES: Record<string, unknown>;
/** The DOI in its normal form. Throws an IntakeError with the code `bad-doi`. */
export function readDoi(input: unknown): string;
export function describe(doi: string, io: { fetch: Fetch; sleep?: (ms: number) => Promise<void>; today: string; known?: Entry[] }): Promise<SourceRecord & { abstract?: string; locations: { url: string }[] }>;
export function resolve(input: unknown, io: { fetch: Fetch; sleep?: (ms: number) => Promise<void>; today: string; known: Entry[] }): Promise<Found>;

export const ASSESSMENT_REPORTS: readonly { doi: string; name: string }[];
export function classify(facts: Record<string, unknown>, known?: Entry[]): { kind: SourceKind; peer_reviewed: Source['peer_reviewed']; peer_review_basis?: string; doubts: string[] };
export function readLicence(from?: { url?: string; id?: string }): { licence: string; licence_url?: string } | null;
export function isOpenLicence(licence?: string): boolean;
export function mayStoreQuote(licence?: string): boolean;

export interface Block extends Locator {
	n: number;
	text: string;
	abstract?: boolean;
}
export type TextFormat = 'html' | 'xml' | 'pdf' | 'plain';
export interface TextDocument {
	format: string;
	title?: string;
	blocks: Block[];
	/** Lines of a PDF or a plain text that look like headings; too unsure to be a place. */
	headings?: string[];
	dropped: { references: number; other: number };
	links: { xml?: string; html?: string; pdf?: string };
}
export function toDocument(text: string, format?: TextFormat): TextDocument;
export function isFullText(document: TextDocument): boolean;
export function isTextOf(document: TextDocument, title: string): boolean;
export function documentText(document: TextDocument): string;
export function isPublicAddress(url: unknown): boolean;
export function robotsAllow(robots: string, path: string, agent?: string): boolean;

/** Whether a supplied text is the article or its preprint; `of: null` if it is a preprint and the article was asked for. */
export function versionOfText(supplied: SuppliedText, record: SourceRecord, preprint?: SourceRecord): { of: 'record' | 'preprint'; sure: boolean } | { of: null; other: string };
export interface SuppliedText {
	text: string;
	format?: TextFormat;
}
export interface ReadText {
	document: TextDocument;
	evidence_basis: EvidenceBasis;
	format: string;
	text_sha256: string;
	retrieved_at: string;
	url?: string;
	supplied?: true;
	from_registry?: string;
	tried: { url: string; problem: string }[];
}
export function findText(record: SourceRecord & { abstract?: string; locations: { url: string }[] }, host: Host & { now: () => string }, supplied?: SuppliedText): Promise<ReadText | { document: null; tried: ReadText['tried'] }>;

export interface Offered {
	subjects: { id: string; type: string; name: string; aliases?: string[]; unit?: string }[];
	claims: { id: string; about: string[]; statement: string; quantity: string }[];
}
export const LIMITS: { claims: number; outputs: number; follow_up: number };
export function offeredEntries(known: Entry[]): Offered;
export function extractionSchema(offered: Offered, options?: { assessment?: boolean }): Record<string, unknown>;
export const checkSchema: Record<string, unknown>;
export const PROMPT_VERSION: string;
export const EXTRACT_SYSTEM: string;
export const CHECK_SYSTEM: string;

/** A claim of a model in the fields of an entry, before it has an id. */
export interface DraftClaim {
	statement: string;
	basis: ClaimBasis;
	quantity?: Quantity;
	about: string[];
	first_about: string;
	same_quantity_as: string[];
	snippet: string;
	paragraph: number;
	context_paragraph?: number;
}
export type Grounding = { ok: true; snippet: string; start: number; block: Block; context?: Block; locator: Locator } | { ok: false; reason: string };
export interface Grounded extends DraftClaim {
	grounding: Extract<Grounding, { ok: true }>;
	check_result?: CheckResult;
}
export interface Removed {
	statement: string;
	reason: string;
	step: 'limit' | 'schema' | 'grounding' | 'check';
}
export interface ModelCall {
	step: 'extract' | 'check';
	model: string;
	/** One per answer that was sent, also of those that could not be used. */
	usage: Usage[];
}
export interface Limits {
	maxChars?: number;
	maxCalls?: number;
}
export interface Progress {
	stage: 'resolve' | 'read' | 'extract' | 'check' | 'assemble';
	message: string;
}
export interface Output {
	kind: 'dataset' | 'software';
	name: string;
	doi?: string;
	url?: string;
	version?: string;
	/** The entry of the graph that already describes it. */
	known_id?: string;
}
export interface FollowUp {
	kind: 'scenario' | 'model' | 'parameter' | 'dataset' | 'concept' | 'other';
	note: string;
	locator?: string;
}
export function planCalls(document: Pick<TextDocument, 'blocks'>, limits?: Limits): { calls: Block[][]; dropped: { section: string; chars: number }[] };
export function groundClaim(claim: Pick<DraftClaim, 'statement' | 'snippet' | 'paragraph' | 'context_paragraph' | 'quantity'>, document: Pick<TextDocument, 'blocks'>): Grounding;
export function extract(input: { record: SourceRecord; text: ReadText; offered: Offered; provider: ModelProvider; model: string; limits?: Limits; calls?: ModelCall[]; onProgress?: (progress: Progress) => void }): Promise<{ claims: Grounded[]; removed: Removed[]; outputs: Output[]; follow_up: { kind: FollowUp['kind']; note: string; paragraph?: number }[]; calls: ModelCall[]; dropped: { section: string; chars: number }[]; sections_read: number }>;
export function check(input: { claims: Grounded[]; provider: ModelProvider; model: string; calls?: ModelCall[]; onProgress?: (progress: Progress) => void }): Promise<{ claims: Grounded[]; removed: Removed[]; calls: ModelCall[] }>;

export interface Relation {
	claim?: string;
	other: string;
	/** The other claim comes from an assessment and is never replaced. */
	protected: boolean;
	relation: 'supports' | 'contrasts_with' | null;
	reason: string;
}
export function relate(claim: Pick<Claim, 'about' | 'quantity'>, other: Pick<Claim, 'about' | 'quantity'>): Pick<Relation, 'relation' | 'reason'>;
export function assemble(input: { record: SourceRecord; preprint?: SourceRecord; claims: Grounded[]; known: Entry[]; retired?: string[]; today: string; evidence_basis: EvidenceBasis; text_of?: 'record' | 'preprint' }): { entries: Entry[]; source_id: string; text_source_id: string; claims: { id: string; entry: Claim; context?: Locator; snippet: string; quote_stored: boolean; check_result: CheckResult }[]; relations: Relation[] };

// --- The whole --------------------------------------------------------------

/** One proposed claim, for a list a person looks through. */
export interface ClaimRow {
	id: string;
	statement: string;
	quantity: string;
	locator: string;
	context?: string;
	snippet: string;
	/** Whether the snippet is kept in the entry, which needs an open licence. */
	quote_stored: boolean;
	check_result: CheckResult;
}
export interface IntakeResult {
	format: 1;
	tool_version: string;
	/** `entries` is the only one with something to add. */
	status: 'entries' | 'dry-run' | 'known' | 'retracted' | 'notice' | 'waiting' | 'failed';
	error?: { code: StopCode; message: string };
	finished_at: string;
	doi_requested?: string;
	doi?: string;
	known_id?: string;
	source?: SourceRecord;
	text?: Omit<Partial<ReadText>, 'document' | 'evidence_basis' | 'tried'> & { evidence_basis: EvidenceBasis | null; of?: string; licence?: string; characters?: number; references_chars?: number; dropped?: { section: string; chars: number }[]; tried: ReadText['tried'] };
	plan?: { calls: number; chars: number };
	/** `check_provider` only if another provider than `provider` checks. */
	models?: { provider: string; check_provider?: string; extract: string; check: string | null; calls: ModelCall[]; notes: string[] };
	removed?: Removed[];
	outputs?: Output[];
	follow_up?: FollowUp[];
	entries?: Entry[];
	source_id?: string;
	claims?: ClaimRow[];
	relations?: Relation[];
	change?: Change;
	impact?: Impact;
	/** For `toLibraryRows`. `provider` is `none` or `file` if neither service was called. */
	provenance?: { imported_at: string; source_id: string; provider: string; model: string; check_provider?: string; check_model?: string; tool_version: string; evidence_basis: EvidenceBasis; text_sha256: string; check_result: CheckResult; user_confirmed: boolean };
	not_done?: string[];
}
export interface IntakeOptions {
	/** Every entry of the graph, and of the local library if there is one. */
	known: Entry[];
	/** Ids that may not be used again. */
	retired?: string[];
	host: Host;
	/** Left out, only the source itself is described. */
	provider?: ModelProvider;
	models?: { extract?: string; check?: string };
	check?: boolean;
	text?: SuppliedText;
	/** A person looks at the source before anything is read or paid for. */
	confirm?: (found: { source: SourceRecord; doubts: string[] }) => Promise<boolean | { kind: SourceKind }>;
	local?: { library: Entry[]; replaces?: string[] };
	dryRun?: boolean;
	limits?: Limits;
	onProgress?: (progress: Progress) => void;
}
export const TOOL_VERSION: string;
export function runIntake(doi: unknown, options: IntakeOptions): Promise<IntakeResult>;
export function reportMarkdown(result: IntakeResult): string;
