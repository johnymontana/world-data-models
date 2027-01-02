import { afterAll, beforeAll, expect, test } from 'vitest';
import { graph } from './graph.fixture';
import { ask } from './loop';
import { questions } from './questions';

let db: Awaited<ReturnType<typeof graph>>;
beforeAll(async () => { db = await graph(); }, 90_000);
afterAll(() => db?.dispose());

test.each(questions)('$question', async ({ question, cypher, rows, answer, citations }) => {
	expect((await db.query('knowledge', cypher)).rows).toEqual(rows);
	const prompts: string[] = [];
	const model = {
		name: 'scripted',
		async complete(prompt: string) {
			prompts.push(prompt);
			return prompts.length === 1
				? { action: { tool: 'query', store: 'knowledge', cypher } }
				: { action: { tool: 'answer', text: answer, citations } };
		}
	};
	const result = await ask({ model, question, db });
	expect(prompts).toHaveLength(2);
	expect(prompts[0]).toContain(question);
	for (const row of rows) for (const value of Object.values(row)) expect(prompts[1]).toContain(value);
	expect(result.text).toBe(answer);
	expect(result.unsupported).toEqual([]);
	expect(result.citations).toEqual(citations.map((citation) => ({ ...citation, supported: true })));
});
