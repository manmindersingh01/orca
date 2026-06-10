import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Engine } from '../src/engine.js';
import { openDb } from '../src/db.js';
import { FakeProvider } from '../src/adapters/fake.js';
import type { OrcaConfig } from '../src/types.js';
import { makeIO, repoDir } from './helpers.js';

const FLOW: OrcaConfig = {
  flows: {
    f: {
      steps: [
        { role: 'plan', provider: 'claude' },
        { role: 'execute', provider: 'codex' },
      ],
    },
  },
  rules: [],
};

function planWriter(repo: string, taskId = 1) {
  return () => {
    mkdirSync(join(repo, '.orca', 'tasks', String(taskId)), { recursive: true });
    writeFileSync(join(repo, '.orca', 'tasks', String(taskId), 'plan.md'), '# plan\n');
  };
}

describe('failure & retry', () => {
  it('a crashing provider gates; retry with a different provider reroutes and succeeds', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [
      { finalText: 'planned', onCall: planWriter(repo) },
      { finalText: 'executed by claude instead' }, // retry lands here
    ]);
    const codex = new FakeProvider('codex', [{ finalText: '', fail: 'codex exploded' }]);
    const io = makeIO([{ action: 'retry', provider: 'claude', model: 'sonnet' }]);
    const engine = new Engine({ db, config: FLOW, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    expect(io.gates[0]).toMatchObject({ reason: 'step-failed', detail: 'codex exploded' });
    const exec = db.getStep(taskId, 1)!;
    expect(exec).toMatchObject({ provider: 'claude', model: 'sonnet', status: 'done' });
    expect(db.getTask(taskId).status).toBe('done');
  });
});

describe('resume', () => {
  it('resumeTask skips done steps and resumes an interrupted step via its session', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    // Simulate a prior crashed run: plan done, execute left 'running' with a session id.
    const taskId = db.createTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });
    const planId = db.createStep({ taskId, idx: 0, role: 'plan', provider: 'claude' });
    db.setStepSession(planId, 'claude-old');
    db.setStepStatus(planId, 'done');
    const execId = db.createStep({ taskId, idx: 1, role: 'execute', provider: 'codex' });
    db.setStepSession(execId, 'codex-old');
    mkdirSync(join(repo, '.orca', 'tasks', String(taskId)), { recursive: true });
    writeFileSync(join(repo, '.orca', 'tasks', String(taskId), 'plan.md'), '# plan\n');

    const claude = new FakeProvider('claude', []);
    const codex = new FakeProvider('codex', [{ finalText: 'finished what I started' }]);
    const engine = new Engine({ db, config: FLOW, providers: { claude, codex }, io: makeIO() });

    await engine.resumeTask(taskId);

    expect(claude.calls).toHaveLength(0); // done step untouched
    expect(codex.calls[0]).toMatchObject({ type: 'resume', sessionId: 'codex-old' });
    expect(codex.calls[0].prompt).toMatch(/interrupted/i);
    expect(db.getTask(taskId).status).toBe('done');
  });

  it('resumeTask on a task whose failed step the user retries fresh', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const taskId = db.createTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });
    const planId = db.createStep({ taskId, idx: 0, role: 'plan', provider: 'claude' });
    db.setStepStatus(planId, 'failed', 'earlier explosion');
    db.setTaskStatus(taskId, 'failed');

    const claude = new FakeProvider('claude', [{ finalText: 'planned', onCall: planWriter(repo, taskId) }]);
    const codex = new FakeProvider('codex', [{ finalText: 'executed' }]);
    const io = makeIO([{ action: 'retry' }]);
    const engine = new Engine({ db, config: FLOW, providers: { claude, codex }, io });

    await engine.resumeTask(taskId);

    expect(io.gates[0]).toMatchObject({ reason: 'step-failed', detail: 'earlier explosion' });
    expect(claude.calls[0].type).toBe('run'); // fresh start, not resume (session was cleared)
    expect(db.getTask(taskId).status).toBe('done');
  });
});
