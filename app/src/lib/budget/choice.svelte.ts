// The limit and likelihood chosen, shared by the budget and Kaya pages so that
// both compare with the same budget.

import type { Limit } from './packs';

export const choice = $state<{ limit: Limit; likelihood: number }>({ limit: '1.5', likelihood: 50 });
