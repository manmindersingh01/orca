import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig, loadConfig, parseFlowSnapshot } from '../src/config.js';

const VALID = `
flows:
  plan-exec:
    steps:
      - role: plan
        provider: claude
        model: opus
        gate: true
      - role: execute
        provider: codex
        qa: { ask: plan, max_rounds: 3 }
rules:
  - match: { role: execute, paths: ["server/**"] }
    use: { provider: claude, model: sonnet }
`;

describe('parseConfig', () => {
  it('parses a valid config', () => {
    const cfg = parseConfig(VALID);
    expect(cfg.flows['plan-exec'].steps).toHaveLength(2);
    expect(cfg.flows['plan-exec'].steps[0].gate).toBe(true);
    expect(cfg.flows['plan-exec'].steps[1].qa).toEqual({ ask: 'plan', max_rounds: 3 });
    expect(cfg.rules[0].use.model).toBe('sonnet');
  });

  it('rejects unknown providers', () => {
    expect(() => parseConfig('flows:\n  f:\n    steps:\n      - role: plan\n        provider: gemini\n')).toThrow(/provider/i);
  });

  it('defaults rules to empty array', () => {
    const cfg = parseConfig('flows:\n  f:\n    steps:\n      - role: plan\n        provider: claude\n');
    expect(cfg.rules).toEqual([]);
  });

  it('accepts a per-step sandbox mode and rejects unknown values', () => {
    const ok = parseConfig('flows:\n  f:\n    steps:\n      - { role: x, provider: codex, sandbox: danger-full-access }\n');
    expect(ok.flows['f'].steps[0].sandbox).toBe('danger-full-access');
    expect(() => parseConfig('flows:\n  f:\n    steps:\n      - { role: x, provider: codex, sandbox: yolo }\n')).toThrow();
  });

  it('rejects qa.ask naming a missing role', () => {
    expect(() => parseConfig('flows:\n  f:\n    steps:\n      - { role: execute, provider: codex, qa: { ask: plan, max_rounds: 2 } }\n')).toThrow(/qa.ask "plan"/);
  });

  it('rejects qa.ask naming a LATER step', () => {
    const y = 'flows:\n  f:\n    steps:\n      - { role: execute, provider: codex, qa: { ask: review, max_rounds: 2 } }\n      - { role: review, provider: claude }\n';
    expect(() => parseConfig(y)).toThrow(/earlier step/);
  });
});

describe('loadConfig', () => {
  it('merges project config over global (flows by name, project rules first)', () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-home-'));
    const repo = mkdtempSync(join(tmpdir(), 'orca-repo-'));
    mkdirSync(join(home, '.orca'), { recursive: true });
    mkdirSync(join(repo, '.orca'), { recursive: true });
    writeFileSync(
      join(home, '.orca', 'flows.yaml'),
      'flows:\n  a:\n    steps:\n      - { role: plan, provider: claude }\nrules:\n  - match: { role: plan }\n    use: { model: opus }\n',
    );
    writeFileSync(
      join(repo, '.orca', 'flows.yaml'),
      'flows:\n  a:\n    steps:\n      - { role: plan, provider: codex }\nrules:\n  - match: { role: plan }\n    use: { model: sonnet }\n',
    );
    const cfg = loadConfig(repo, home);
    expect(cfg.flows['a'].steps[0].provider).toBe('codex');
    expect(cfg.rules[0].use.model).toBe('sonnet'); // project rule has priority
    expect(cfg.rules).toHaveLength(2);
  });

  it('works when neither file exists', () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-home-'));
    const repo = mkdtempSync(join(tmpdir(), 'orca-repo-'));
    expect(loadConfig(repo, home)).toEqual({ flows: {}, rules: [] });
  });
});

describe('prompt field', () => {
  it('accepts a per-step custom prompt', () => {
    const cfg = parseConfig(
      'flows:\n  f:\n    steps:\n      - role: write-tests\n        provider: codex\n        prompt: |\n          Write vitest tests for every acceptance criterion.\n',
    );
    expect(cfg.flows['f'].steps[0].prompt).toContain('vitest tests');
  });
});

describe('parseFlowSnapshot', () => {
  it('round-trips a valid flow', () => {
    const flow = { steps: [{ role: 'plan', provider: 'claude', prompt: 'custom', gate: true }] };
    expect(parseFlowSnapshot(JSON.stringify(flow))).toEqual(flow);
  });

  it('returns null for null, corrupt JSON, and schema-invalid shapes', () => {
    expect(parseFlowSnapshot(null)).toBeNull();
    expect(parseFlowSnapshot('{not json')).toBeNull();
    expect(parseFlowSnapshot('{"steps":[]}')).toBeNull(); // min 1 step
    expect(parseFlowSnapshot('{"steps":[{"role":"x","provider":"gemini"}]}')).toBeNull();
  });
});
