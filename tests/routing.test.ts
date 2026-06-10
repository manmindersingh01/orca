import { describe, expect, it } from 'vitest';
import { resolveRoute } from '../src/routing.js';
import type { RuleDef, StepDef } from '../src/types.js';

const step: StepDef = { role: 'execute', provider: 'codex' };

describe('resolveRoute', () => {
  it('returns step defaults when no rule matches', () => {
    expect(resolveRoute(step, [], { role: 'execute', paths: [], tags: [] })).toEqual({
      provider: 'codex',
      model: undefined,
    });
  });

  it('matches on role', () => {
    const rules: RuleDef[] = [{ match: { role: 'execute' }, use: { provider: 'claude', model: 'sonnet' } }];
    expect(resolveRoute(step, rules, { role: 'execute', paths: [], tags: [] })).toEqual({
      provider: 'claude',
      model: 'sonnet',
    });
  });

  it('matches path globs against the known path set', () => {
    const rules: RuleDef[] = [{ match: { paths: ['server/**'] }, use: { model: 'gpt-5-codex-high' } }];
    const route = resolveRoute(step, rules, { role: 'execute', paths: ['server/api/users.ts'], tags: [] });
    expect(route).toEqual({ provider: 'codex', model: 'gpt-5-codex-high' });
  });

  it('path rules do not match when the path set is empty (no guessing)', () => {
    const rules: RuleDef[] = [{ match: { paths: ['server/**'] }, use: { provider: 'claude' } }];
    expect(resolveRoute(step, rules, { role: 'execute', paths: [], tags: [] }).provider).toBe('codex');
  });

  it('matches on tags', () => {
    const rules: RuleDef[] = [{ match: { tags: ['frontend'] }, use: { provider: 'claude' } }];
    expect(resolveRoute(step, rules, { role: 'execute', paths: [], tags: ['frontend'] }).provider).toBe('claude');
  });

  it('requires ALL present match keys to match', () => {
    const rules: RuleDef[] = [{ match: { role: 'plan', tags: ['frontend'] }, use: { provider: 'claude' } }];
    expect(resolveRoute(step, rules, { role: 'execute', paths: [], tags: ['frontend'] }).provider).toBe('codex');
  });

  it('first matching rule wins', () => {
    const rules: RuleDef[] = [
      { match: { role: 'execute' }, use: { model: 'first' } },
      { match: { role: 'execute' }, use: { model: 'second' } },
    ];
    expect(resolveRoute(step, rules, { role: 'execute', paths: [], tags: [] }).model).toBe('first');
  });

  it('drops the step model when a rule switches provider without naming a model', () => {
    const opusStep: StepDef = { role: 'plan', provider: 'claude', model: 'opus' };
    const rules: RuleDef[] = [{ match: { role: 'plan' }, use: { provider: 'codex' } }];
    // 'opus' is meaningless to codex — model must fall back to provider default
    expect(resolveRoute(opusStep, rules, { role: 'plan', paths: [], tags: [] })).toEqual({
      provider: 'codex',
      model: undefined,
    });
  });
});
