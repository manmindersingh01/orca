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
  sandbox: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional(),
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

/** Each step's qa.ask must name the role of an EARLIER step in the same flow. */
export function validateFlowQa(flowName: string, flow: FlowDef): void {
  const seen = new Set<string>();
  for (const step of flow.steps) {
    if (step.qa && !seen.has(step.qa.ask)) {
      throw new Error(`flow "${flowName}": step "${step.role}" qa.ask "${step.qa.ask}" must reference an earlier step's role`);
    }
    seen.add(step.role);
  }
}

export function parseConfig(yamlText: string): OrcaConfig {
  const config = configSchema.parse(parseYaml(yamlText) ?? {});
  for (const [flowName, flow] of Object.entries(config.flows)) {
    validateFlowQa(flowName, flow);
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
