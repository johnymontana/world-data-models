// Only the manual command selects this file. Never part of the CI test glob.
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['scripts/explainer.trial.ts'], environment: 'node' } });
