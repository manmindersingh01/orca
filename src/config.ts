import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { OrcaConfig } from './types.js';

const providerSchema = z.enum(['claude', 'codex'], {
  errorMap: () => ({ message: 'provider must be "claude" or "codex"' }),
});

const stepSchema = z.object({
  role: z.string().min(1),
  provider: providerSchema,
  model: z.string().optional(),
  gate: z.boolean().optional(),
  qa: z.object({ ask: z.string().min(1), max_rounds: z.number().int().positive() }).optional(),
});

const configSchema = z.object({
  flows: z.record(z.object({ steps: z.array(stepSchema).min(1) })).default({}),
  rules: z
    .array(
      z.object({
        match: z.object({
          role: z.string().optional(),
          paths: z.array(z.string()).optional(),
          tags: z.array(z.string()).optional(),
        }),
        use: z.object({ provider: providerSchema.optional(), model: z.string().optional() }),
      }),
    )
    .default([]),
});

export function parseConfig(yamlText: string): OrcaConfig {
  return configSchema.parse(parseYaml(yamlText) ?? {});
}

function readIfExists(filePath: string): OrcaConfig | null {
  try {
    return parseConfig(readFileSync(filePath, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Project flows override global flows by name; project rules are evaluated first. */
export function loadConfig(repoDir: string, home: string = homedir()): OrcaConfig {
  const global = readIfExists(join(home, '.orca', 'flows.yaml')) ?? { flows: {}, rules: [] };
  const project = readIfExists(join(repoDir, '.orca', 'flows.yaml')) ?? { flows: {}, rules: [] };
  return {
    flows: { ...global.flows, ...project.flows },
    rules: [...project.rules, ...global.rules],
  };
}
