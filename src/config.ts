import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { FlowDef, OrcaConfig } from './types.js';

const providerSchema = z.enum(['claude', 'codex'], {
  errorMap: () => ({ message: 'provider must be "claude" or "codex"' }),
});

const stepSchema = z.object({
  role: z.string().min(1),
  provider: providerSchema,
  model: z.string().optional(),
  prompt: z.string().optional(),
  gate: z.boolean().optional(),
  qa: z.object({ ask: z.string().min(1), max_rounds: z.number().int().positive() }).optional(),
});

export const flowDefSchema = z.object({ steps: z.array(stepSchema).min(1) });

const configSchema = z.object({
  flows: z.record(flowDefSchema).default({}),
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
  const config = configSchema.parse(parseYaml(yamlText) ?? {});
  for (const [flowName, flow] of Object.entries(config.flows)) {
    for (let i = 0; i < flow.steps.length; i++) {
      const step = flow.steps[i];
      if (!step.qa) continue;
      const ask = step.qa.ask;
      const earlierRoles = flow.steps.slice(0, i).map((s) => s.role);
      if (!earlierRoles.includes(ask)) {
        throw new Error(`flow "${flowName}": step "${step.role}" qa.ask "${ask}" must reference an earlier step's role`);
      }
    }
  }
  return config;
}

/** Parses a task row's flow_json snapshot; null when absent, corrupt, or schema-invalid. */
export function parseFlowSnapshot(json: string | null): FlowDef | null {
  if (!json) return null;
  try {
    return flowDefSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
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
