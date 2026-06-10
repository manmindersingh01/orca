import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine } from '../src/engine.js';
import { openDb } from '../src/db.js';
import { FakeProvider } from '../src/adapters/fake.js';
import type { EngineIO, GateDecision, GateRequest, UiEvent } from '../src/engine.js';
import type { OrcaConfig } from '../src/types.js';

export function makeIO(decisions: GateDecision[] = []): EngineIO & { gates: GateRequest[]; events: UiEvent[] } {
  const gates: GateRequest[] = [];
  const events: UiEvent[] = [];
  return {
    gates,
    events,
    event: (e) => events.push(e),
    gate: async (g) => {
      gates.push(g);
      const d = decisions.shift();
      if (!d) throw new Error('unexpected gate with no scripted decision');
      return d;
    },
  };
}

export function repoDir(): string {
  return mkdtempSync(join(tmpdir(), 'orca-engine-'));
}

const CONFIG: OrcaConfig = {
  flows: {
    'plan-exec': {
      steps: [
        { role: 'plan', provider: 'claude', model: 'opus' },
        { role: 'execute', provider: 'codex' },
      ],
    },
  },
  rules: [],
};

// FakeProvider writes plan.md the way a real planner agent would (via its file tools).
function planWriter(repo: string, taskId: number, body = '# plan\n\n## Files\n- server/x.ts\n') {
  return () => {
    mkdirSync(join(repo, '.orca', 'tasks', String(taskId)), { recursive: true });
    writeFileSync(join(repo, '.orca', 'tasks', String(taskId), 'plan.md'), body);
  };
}

describe('Engine happy path', () => {
  it('runs both steps, persists everything, finishes done', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [{ finalText: 'plan written', onCall: planWriter(repo, 1) }]);
    const codex = new FakeProvider('codex', [{ finalText: 'implemented it all' }]);
    const io = makeIO();
    const engine = new Engine({ db, config: CONFIG, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'plan-exec', prompt: 'add rate limiting', repo, tags: [], paths: [] });

    expect(db.getTask(taskId).status).toBe('done');
    const steps = db.getSteps(taskId);
    expect(steps.map((s) => [s.role, s.provider, s.status])).toEqual([
      ['plan', 'claude', 'done'],
      ['execute', 'codex', 'done'],
    ]);
    expect(steps[0].session_id).toBe('claude-s1');
    expect(steps[0].input_tokens).toBe(10);
    // executor prompt points at the plan artifact
    expect(codex.calls[0].prompt).toContain('.orca/tasks/' + taskId + '/plan.md');
    // provider output persisted as messages
    expect(db.getMessages(taskId).some((m) => m.kind === 'output' && m.content === 'implemented it all')).toBe(true);
    expect(io.events.some((e) => e.type === 'task' && e.status === 'done')).toBe(true);
  });

  it('applies routing rules and records the resolved provider/model', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const cfg: OrcaConfig = {
      ...CONFIG,
      rules: [{ match: { role: 'execute', paths: ['server/**'] }, use: { provider: 'claude', model: 'sonnet' } }],
    };
    // plan's ## Files lists server/x.ts → the execute step must route to claude:sonnet
    const claude = new FakeProvider('claude', [
      { finalText: 'plan written', onCall: planWriter(repo, 1) },
      { finalText: 'executed by sonnet' },
    ]);
    const codex = new FakeProvider('codex', []);
    const engine = new Engine({ db, config: cfg, providers: { claude, codex }, io: makeIO() });

    const taskId = await engine.runTask({ flow: 'plan-exec', prompt: 'x', repo, tags: [], paths: [] });

    const exec = db.getStep(taskId, 1)!;
    expect(exec.provider).toBe('claude');
    expect(exec.model).toBe('sonnet');
    expect(codex.calls).toHaveLength(0);
  });

  it('fails the plan step when plan.md is missing (gate offered, user aborts)', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [{ finalText: 'said it planned but wrote nothing' }]);
    const codex = new FakeProvider('codex', []);
    const io = makeIO([{ action: 'abort' }]);
    const engine = new Engine({ db, config: CONFIG, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'plan-exec', prompt: 'x', repo, tags: [], paths: [] });

    expect(io.gates[0].reason).toBe('step-failed');
    expect(db.getTask(taskId).status).toBe('failed');
    expect(db.getStep(taskId, 0)!.status).toBe('failed');
  });
});
