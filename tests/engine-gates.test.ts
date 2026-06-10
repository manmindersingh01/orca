import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Engine } from '../src/engine.js';
import { openDb } from '../src/db.js';
import { FakeProvider } from '../src/adapters/fake.js';
import type { OrcaConfig } from '../src/types.js';
import { makeIO, repoDir } from './engine.test.js';

const GATED: OrcaConfig = {
  flows: {
    f: {
      steps: [
        { role: 'plan', provider: 'claude', gate: true },
        { role: 'execute', provider: 'codex' },
      ],
    },
  },
  rules: [],
};

function planWriter(repo: string) {
  return () => {
    mkdirSync(join(repo, '.orca', 'tasks', '1'), { recursive: true });
    writeFileSync(join(repo, '.orca', 'tasks', '1', 'plan.md'), '# plan\n');
  };
}

describe('gates', () => {
  it('pauses after a gated step; approve continues to the next step', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [{ finalText: 'planned', onCall: planWriter(repo) }]);
    const codex = new FakeProvider('codex', [{ finalText: 'done' }]);
    const io = makeIO([{ action: 'approve' }]);
    const engine = new Engine({ db, config: GATED, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    expect(io.gates).toHaveLength(1);
    expect(io.gates[0]).toMatchObject({ reason: 'step-gate', role: 'plan' });
    expect(io.gates[0].detail).toContain('plan.md'); // gate points the user at the artifact
    expect(db.getTask(taskId).status).toBe('done');
  });

  it('gate feedback resumes the step session, then re-gates', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [
      { finalText: 'planned', onCall: planWriter(repo) },
      { finalText: 'plan revised per your note' }, // resume turn
    ]);
    const codex = new FakeProvider('codex', [{ finalText: 'done' }]);
    const io = makeIO([{ action: 'answer', text: 'also cover the admin API' }, { action: 'approve' }]);
    const engine = new Engine({ db, config: GATED, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    expect(claude.calls[1]).toMatchObject({ type: 'resume', sessionId: 'claude-s1' });
    expect(claude.calls[1].prompt).toContain('also cover the admin API');
    expect(db.getMessages(taskId).some((m) => m.kind === 'gate-note' && m.sender === 'user')).toBe(true);
    expect(db.getTask(taskId).status).toBe('done');
  });

  it('abort at a gate ends the task as aborted and skips later steps', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [{ finalText: 'planned', onCall: planWriter(repo) }]);
    const codex = new FakeProvider('codex', []);
    const io = makeIO([{ action: 'abort' }]);
    const engine = new Engine({ db, config: GATED, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    expect(db.getTask(taskId).status).toBe('aborted');
    expect(codex.calls).toHaveLength(0);
    expect(db.getStep(taskId, 0)!.status).toBe('done'); // the step itself completed; the task stopped at the gate
  });
});
