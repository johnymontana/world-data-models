// The report for the person who decides. Everything that came from outside goes
// through `escapeMarkdown`: the report is shown in pull requests and pages.

import { doiUrl, escapeMarkdown, impactMarkdown, locatorText, quantityInContext, sourceLabel } from '../../knowledge/core/index.mjs';

const md = escapeMarkdown;
const cell = (text) => md(text).replace(/\s*\n\s*/g, ' ') || '-';
const bullets = (items) => (items.length > 0 ? [...items.map((item) => `- ${item}`), ''] : []);

const HEADLINES = {
	entries: 'New entries are proposed. Nothing has been added yet.',
	known: 'The graph already has this source. Nothing was read and nothing is proposed.',
	retracted: '**This work has been retracted or withdrawn.** Nothing was read and nothing is proposed.',
	notice: 'This DOI names a notice about another work, not a work of its own. Nothing is proposed.',
	declined: 'The source was declined. Nothing is proposed.',
	'dry-run': 'Dry run: the source was found and its text read. No model was called and nothing is proposed.',
	waiting: 'The run waits for an answer to a prompt. Nothing is proposed yet.',
	failed: '**The run stopped.** Nothing is proposed.'
};

/** The result of `runIntake` as Markdown. */
export function reportMarkdown(result) {
	const out = [`# Intake of ${md(result.doi ?? 'a DOI')}`, '', HEADLINES[result.status], ''];
	if (result.error) out.push(`Reason: ${md(result.error.message)} (\`${result.error.code}\`)`, '');
	if (result.known_id) out.push(`Its entry is \`${result.known_id}\`.`, '');
	const { source, text } = result;
	if (source) {
		out.push('## The source', '');
		out.push(...bullets([
			`**${sourceLabel(source)}**: ${md(source.title)}`,
			`${md(source.authors.slice(0, 3).join(', '))}${source.authors.length > 3 ? ` and ${source.authors.length - 3} more` : ''} (${source.year})${source.container ? `, ${md(source.container)}` : ''}${source.version ? `, version ${md(source.version)}` : ''}`,
			`DOI: [${md(source.doi)}](${doiUrl(source.doi).replace(/[()<>[\]]/g, encodeURIComponent)})`,
			`Peer review: ${source.peer_reviewed}${source.peer_review_basis ? `. ${md(source.peer_review_basis)}` : ''}`,
			`Licence: ${md(source.licence)}. Access: ${source.open_access}.`,
			`Described by ${md(source.registry)}, which calls it "${md(source.registry_type)}".`,
			...(result.doi_requested !== result.doi ? [`The DOI asked for was the preprint ${md(result.doi_requested)}. This is the published version; the preprint is recorded with a link to it.`] : [])
		]));
		const warnings = [
			...(source.retraction ? [`**Retracted or withdrawn** according to ${md(source.retraction.by)}${source.retraction.date ? `, ${source.retraction.date}` : ''}${source.retraction.notice ? `: ${md(source.retraction.notice)}` : ''}.`] : []),
			...source.corrections.map((item) => `${item.concern ? '**' : ''}${md(item.type.replaceAll('_', ' '))}${item.concern ? '**' : ''}${item.doi ? ` ${md(item.doi)}` : ''}${item.date ? `, ${item.date}` : ''}. The text read may be older than it.`),
			...source.doubts.map(md),
			...source.notes.map(md)
		];
		if (warnings.length > 0) out.push('**To look at:**', '', ...bullets(warnings));
	}
	if (text) {
		out.push('## What was read', '');
		const where = text.supplied ? `a text that was supplied${text.of !== source?.doi ? `, that of the preprint ${md(text.of)}` : ''}` : text.url ? `\`${text.url}\`` : text.from_registry ? `the ${md(text.from_registry)} record` : 'nothing';
		out.push(...bullets([
			text.evidence_basis === null ? 'Neither a text nor an abstract could be read. Only the source itself is recorded.' : `Evidence: **${text.evidence_basis === 'full-text' ? 'full text' : 'abstract or registry description only'}**, from ${where}, ${text.retrieved_at}`,
			...(text.text_sha256 ? [`SHA-256 of the text as read: \`${text.text_sha256}\`. The text itself is not kept.`] : []),
			...(text.evidence_basis === 'full-text' && text.references_chars > 0 ? ['The list of references was left out.'] : []),
			...(text.dropped ?? []).map((item) => `**Not read**, because the text is longer than the limit: ${md(item.section)} (${item.chars} characters)`),
			...text.tried.map((item) => `Tried \`${item.url.replaceAll('`', '')}\`: ${md(item.problem)}`)
		]));
	}
	if (result.plan) out.push('## What a run would send', '', ...bullets([`${result.plan.calls} extraction ${result.plan.calls === 1 ? 'call' : 'calls'} with ${result.plan.chars} characters of the source in all, and one call to check the result.`]));
	if (result.models) {
		const uncounted = (usage) => usage.filter((item) => item.input_tokens + item.output_tokens === 0).length;
		out.push('## Models', '');
		out.push(...bullets([
			result.models.provider === 'file' ? 'Answers were read from files. No provider was called.' : result.models.check_provider ? `Provider of the extraction: ${result.models.provider}. Provider of the check: ${result.models.check_provider}` : `Provider: ${result.models.provider}`,
			...result.models.calls.map((call) => `${call.step}: \`${call.model}\`, ${call.usage.reduce((sum, item) => sum + item.input_tokens, 0)} tokens in, ${call.usage.reduce((sum, item) => sum + item.output_tokens, 0)} out${call.usage.length > 1 ? `, in ${call.usage.length} answers` : ''}${result.models.provider !== 'file' && uncounted(call.usage) > 0 ? `; the provider gave no count for ${uncounted(call.usage)} of ${call.usage.length}, and may still bill ${uncounted(call.usage) > 1 ? 'them' : 'it'}` : ''}`),
			`Independent check: **${result.models.check === null ? 'not run' : 'run'}**`,
			...result.models.notes.map(md)
		]));
	}
	if (result.claims?.length > 0) {
		out.push(`## Claims (${result.claims.length})`, '', '| Claim | Statement | Value | Place | Snippet | In the source | Check |', '| --- | --- | --- | --- | --- | --- | --- |');
		for (const claim of result.claims) out.push(`| \`${claim.id}\` | ${cell(claim.statement)} | ${cell(claim.quantity ?? '')} | ${cell(claim.locator)}${claim.context ? ` (context: ${cell(claim.context)})` : ''} | ${cell(claim.snippet)}${claim.quote_stored ? '' : ' (not stored)'} | found | ${claim.check_result} |`);
		out.push('', result.claims.every((claim) => claim.quote_stored) ? 'The snippets are kept in the entries as short quotations: the licence allows it.' : 'Snippets marked "not stored" appear in this report only, because the licence of the source does not clearly allow copying.', '');
	}
	if (result.removed?.length > 0) {
		out.push(`## Removed (${result.removed.length})`, '', 'These were in the model\'s answer and are not proposed.', '', '| Statement | Step | Why |', '| --- | --- | --- |');
		for (const item of result.removed) out.push(`| ${cell(item.statement)} | ${item.step} | ${cell(item.reason)} |`);
		out.push('');
	}
	if (result.status === 'entries') {
		out.push('## How this relates to what the graph has', '');
		const rows = result.relations.map((row) => {
			const other = `\`${row.other}\`${row.protected ? ' (from an assessment report)' : ''}`;
			return row.relation ? `\`${row.claim}\` ${row.relation === 'supports' ? 'supports' : 'contrasts with'} ${other}: ${md(row.reason)}` : `\`${row.claim}\` and ${other} were named as the same quantity, but are not linked: ${md(row.reason)}`;
		});
		out.push(...(rows.length > 0 ? bullets(rows) : ['No claim is linked to an existing value.', '']));
		out.push('No assessed value is changed. Whatever differs from one is recorded beside it.', '');
	}
	if (result.outputs?.length > 0) out.push('## Datasets and software the work publishes', '', ...bullets(result.outputs.map((item) => `${item.kind}: ${md(item.name)}${item.version ? `, version ${md(item.version)}` : ''}${item.doi ? `, ${md(item.doi)}` : ''}${item.url ? `, \`${item.url.replaceAll('`', '')}\`` : ''}. ${item.known_id ? `In the graph as \`${item.known_id}\`.` : item.doi ? 'Not in the graph; run the intake on this DOI to add it.' : 'Not in the graph.'}`)));
	if (result.follow_up?.length > 0) out.push('## Follow-up needed', '', 'Notes of the model for a person. Nothing was done about them.', '', ...bullets(result.follow_up.map((item) => `${item.kind}: ${md(item.note)}${item.locator ? ` (${md(item.locator)})` : ''}`)));
	if (result.impact) out.push(impactMarkdown(result.impact, { title: 'What would change in the graph', change: result.change }).trimEnd(), '');
	if (result.not_done?.length > 0) out.push('## Not done', '', ...bullets(result.not_done.map(md)));
	out.push(`Made by intake ${result.tool_version}${result.finished_at ? `, ${result.finished_at}` : ''}.`);
	return `${out.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

/** A claim as the report and the result show it. */
export const claimRow = ({ id, entry, context, snippet, quote_stored, check_result }) => ({ id, statement: entry.statement, quantity: quantityInContext(entry.quantity), locator: locatorText(entry.supported_by[0].locator), ...(context && { context: locatorText(context) }), snippet, quote_stored, check_result });
