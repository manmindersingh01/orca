import { describe, expect, it } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Engine } from '../src/engine.js';
import { openDb } from '../src/db.js';
import { FakeProvider } from '../src/adapters/fake.js';
import type { OrcaConfig } from '../src/types.js';
import { makeIO, repoDir } from './helpers.js';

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

  it('rejects a --step override naming a role not in the flow', async () => {
    const db = openDb(':memory:');
    const engine = new Engine({ db, config: CONFIG, providers: { claude: new FakeProvider('claude', []), codex: new FakeProvider('codex', []) }, io: makeIO() });
    await expect(
      engine.runTask({ flow: 'plan-exec', prompt: 'x', repo: repoDir(), tags: [], paths: [], stepOverrides: { exectue: { provider: 'claude' } } }),
    ).rejects.toThrow(/unknown role "exectue"/);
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

describe('inline flows & snapshots', () => {
  const INLINE: import('../src/types.js').FlowDef = {
    steps: [
      { role: 'do-it', provider: 'codex', prompt: 'Custom marching orders. Do exactly this.' },
    ],
  };

  it('runs an inline flowDef, snapshots it, and sends the custom prompt', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const codex = new FakeProvider('codex', [{ finalText: 'did it' }]);
    const claude = new FakeProvider('claude', []);
    const engine = new Engine({ db, config: { flows: {}, rules: [] }, providers: { claude, codex }, io: makeIO() });

    const taskId = await engine.runTask({ flow: '(wizard)', flowDef: INLINE, prompt: 'the task', repo, tags: [], paths: [] });

    expect(db.getTask(taskId).status).toBe('done');
    expect(JSON.parse(db.getTask(taskId).flow_json!)).toEqual(INLINE);
    expect(codex.calls[0].prompt).toContain('Custom marching orders.');
    expect(codex.calls[0].prompt).toContain('Original task: the task');
  });

  it('resumeTask resumes from the snapshot when the flow name is not in config', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const taskId = db.createTask({
      flow: '(wizard)', prompt: 'the task', repo, tags: [], paths: [],
      flowJson: JSON.stringify(INLINE),
    });
    db.createStep({ taskId, idx: 0, role: 'do-it', provider: 'codex' }); // left 'running', no session → fresh run
    const codex = new FakeProvider('codex', [{ finalText: 'finished' }]);
    const claude = new FakeProvider('claude', []);
    const engine = new Engine({ db, config: { flows: {}, rules: [] }, providers: { claude, codex }, io: makeIO() });

    await engine.resumeTask(taskId);

    expect(db.getTask(taskId).status).toBe('done');
    expect(codex.calls[0].prompt).toContain('Custom marching orders.');
  });

  it('named flows are snapshotted too', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [{ finalText: 'planned', onCall: planWriter(repo, 1) }]);
    const codex = new FakeProvider('codex', [{ finalText: 'done' }]);
    const engine = new Engine({ db, config: CONFIG, providers: { claude, codex }, io: makeIO() });

    const taskId = await engine.runTask({ flow: 'plan-exec', prompt: 'x', repo, tags: [], paths: [] });

    expect(JSON.parse(db.getTask(taskId).flow_json!)).toEqual(CONFIG.flows['plan-exec']);
  });

  it('resume of a wizard task with a corrupt snapshot names the task id', async () => {
    const db = openDb(':memory:');
    const taskId = db.createTask({ flow: '(wizard)', prompt: 'x', repo: repoDir(), tags: [], paths: [], flowJson: '{corrupt' });
    const engine = new Engine({ db, config: { flows: {}, rules: [] }, providers: { claude: new FakeProvider('claude', []), codex: new FakeProvider('codex', []) }, io: makeIO() });
    await expect(engine.resumeTask(taskId)).rejects.toThrow(new RegExp(`cannot resume task #${taskId}`));
  });

  it('passes the flow roles into step prompts', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const flowDef: import('../src/types.js').FlowDef = {
      steps: [
        { role: 'backend', provider: 'codex' },
        { role: 'frontend', provider: 'codex' },
      ],
    };
    const codex = new FakeProvider('codex', [{ finalText: 'b done' }, { finalText: 'f done' }]);
    const engine = new Engine({ db, config: { flows: {}, rules: [] }, providers: { claude: new FakeProvider('claude', []), codex }, io: makeIO() });
    await engine.runTask({ flow: '(wizard)', flowDef, prompt: 'x', repo, tags: [], paths: [] });
    expect(codex.calls[0].prompt).toContain('1. backend ← YOU');
    expect(codex.calls[1].prompt).toContain('2. frontend ← YOU');
  });

  it('threads the step sandbox into provider calls', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const flowDef: import('../src/types.js').FlowDef = {
      steps: [{ role: 'go', provider: 'codex', sandbox: 'danger-full-access' }],
    };
    const codex = new FakeProvider('codex', [{ finalText: 'done' }]);
    const engine = new Engine({ db, config: { flows: {}, rules: [] }, providers: { claude: new FakeProvider('claude', []), codex }, io: makeIO() });
    await engine.runTask({ flow: '(wizard)', flowDef, prompt: 'x', repo, tags: [], paths: [] });
    expect(codex.calls[0].sandbox).toBe('danger-full-access');
  });

  it('rejects an inline flow whose qa.ask names a missing/later role', async () => {
    const db = openDb(':memory:');
    const engine = new Engine({ db, config: { flows: {}, rules: [] }, providers: { claude: new FakeProvider('claude', []), codex: new FakeProvider('codex', []) }, io: makeIO() });
    const bad: import('../src/types.js').FlowDef = {
      steps: [{ role: 'exec', provider: 'codex', qa: { ask: 'plan', max_rounds: 2 } }],
    };
    await expect(
      engine.runTask({ flow: '(wizard)', flowDef: bad, prompt: 'x', repo: repoDir(), tags: [], paths: [] }),
    ).rejects.toThrow(/qa.ask "plan"/);
  });
});

describe('continueTask', () => {
  it('resumes the last sessioned step with feedback, persists the note, re-runs QA, ends done', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [
      { finalText: 'planned', onCall: planWriter(repo, 1) },
      { finalText: 'feedback applied' }, // continue resume turn
    ]);
    const codex = new FakeProvider('codex', [{ finalText: 'executed' }]);
    const engine = new Engine({ db, config: CONFIG, providers: { claude, codex }, io: makeIO() });
    const taskId = await engine.runTask({ flow: 'plan-exec', prompt: 'x', repo, tags: [], paths: [] });
    expect(db.getTask(taskId).status).toBe('done');

    await engine.continueTask(taskId, 'use port 5000 instead', 'plan');

    expect(claude.calls.at(-1)).toMatchObject({ type: 'resume', sessionId: 'claude-s1' });
    expect(claude.calls.at(-1)!.prompt).toContain('use port 5000 instead');
    expect(db.getMessages(taskId).some((m) => m.kind === 'gate-note' && m.content === 'use port 5000 instead')).toBe(true);
    expect(db.getTask(taskId).status).toBe('done');
    expect(db.getStep(taskId, 0)!.status).toBe('done');
  });

  it('defaults to the LAST step with a session', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [{ finalText: 'planned', onCall: planWriter(repo, 1) }]);
    const codex = new FakeProvider('codex', [{ finalText: 'executed' }, { finalText: 'tweaked' }]);
    const engine = new Engine({ db, config: CONFIG, providers: { claude, codex }, io: makeIO() });
    const taskId = await engine.runTask({ flow: 'plan-exec', prompt: 'x', repo, tags: [], paths: [] });

    await engine.continueTask(taskId, 'tweak it');

    expect(codex.calls.at(-1)).toMatchObject({ type: 'resume', sessionId: 'codex-s1' });
  });

  it('errors clearly for unknown roles and sessionless tasks', async () => {
    const db = openDb(':memory:');
    const taskId = db.createTask({ flow: 'f', prompt: 'x', repo: repoDir(), tags: [], paths: [], flowJson: '{"steps":[{"role":"a","provider":"codex"}]}' });
    const engine = new Engine({ db, config: { flows: {}, rules: [] }, providers: { claude: new FakeProvider('claude', []), codex: new FakeProvider('codex', []) }, io: makeIO() });
    await expect(engine.continueTask(taskId, 'x', 'nope')).rejects.toThrow(/no step with role "nope"/);
    await expect(engine.continueTask(taskId, 'x')).rejects.toThrow(/no resumable step session/);
  });
});
