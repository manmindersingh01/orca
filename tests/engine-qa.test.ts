import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Engine } from '../src/engine.js';
import { openDb } from '../src/db.js';
import { FakeProvider } from '../src/adapters/fake.js';
import type { OrcaConfig } from '../src/types.js';
import { makeIO, repoDir } from './helpers.js';

const QA_FLOW: OrcaConfig = {
  flows: {
    f: {
      steps: [
        { role: 'plan', provider: 'claude' },
        { role: 'execute', provider: 'codex', qa: { ask: 'plan', max_rounds: 2 } },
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

describe('Q&A loop', () => {
  it('routes an executor QUESTION to the planner session and resumes the executor with the answer', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [
      { finalText: 'planned', onCall: planWriter(repo) },
      { finalText: 'Use per-key limits; see plan §3.' }, // answer turn (resumed planner session)
    ]);
    const codex = new FakeProvider('codex', [
      { finalText: 'QUESTION: per-IP or per-key?' },
      { finalText: 'implemented with per-key limits' }, // resumed executor
    ]);
    const io = makeIO();
    const engine = new Engine({ db, config: QA_FLOW, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    // planner was resumed (not started fresh) with the forwarded question
    expect(claude.calls[1]).toMatchObject({ type: 'resume', sessionId: 'claude-s1' });
    expect(claude.calls[1].prompt).toContain('per-IP or per-key?');
    // executor was resumed with the answer
    expect(codex.calls[1]).toMatchObject({ type: 'resume', sessionId: 'codex-s1' });
    expect(codex.calls[1].prompt).toContain('per-key limits');
    // dialogue persisted in order
    const kinds = db.getMessages(taskId).filter((m) => m.kind !== 'output').map((m) => [m.sender, m.kind]);
    expect(kinds).toEqual([
      ['codex', 'question'],
      ['claude', 'answer'],
    ]);
    expect(db.getTask(taskId).status).toBe('done');
    expect(io.gates).toHaveLength(0);
  });

  it('gates to the user when max_rounds is exhausted; user answer unblocks', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    const claude = new FakeProvider('claude', [
      { finalText: 'planned', onCall: planWriter(repo) },
      { finalText: 'answer 1' },
      { finalText: 'answer 2' },
    ]);
    const codex = new FakeProvider('codex', [
      { finalText: 'QUESTION: q1?' },
      { finalText: 'QUESTION: q2?' },
      { finalText: 'QUESTION: q3?' }, // third question exceeds max_rounds: 2 → gate
      { finalText: 'done after user answer' },
    ]);
    const io = makeIO([{ action: 'answer', text: 'the user decides: option B' }]);
    const engine = new Engine({ db, config: QA_FLOW, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    expect(io.gates).toHaveLength(1);
    expect(io.gates[0]).toMatchObject({ reason: 'qa-exhausted', detail: 'q3?' });
    expect(codex.calls.at(-1)!.prompt).toContain('option B');
    const answers = db.getMessages(taskId).filter((m) => m.kind === 'answer');
    expect(answers.map((a) => a.sender)).toEqual(['claude', 'claude', 'user']);
    expect(db.getTask(taskId).status).toBe('done');
  });

  it('uses the planner session id rotated by resume for the second Q&A round', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    // rotateSessions mimics claude --resume minting a new session id per resumed turn
    const claude = new FakeProvider('claude', [
      { finalText: 'planned', onCall: planWriter(repo) },
      { finalText: 'answer 1' },
      { finalText: 'answer 2' },
    ], true);
    const codex = new FakeProvider('codex', [
      { finalText: 'QUESTION: q1?' },
      { finalText: 'QUESTION: q2?' },
      { finalText: 'done' },
    ]);
    const engine = new Engine({ db, config: QA_FLOW, providers: { claude, codex }, io: makeIO() });

    await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    // round 1 resumed the original planning session; answering minted claude-s2
    expect(claude.calls[1]).toMatchObject({ type: 'resume', sessionId: 'claude-s1' });
    // round 2 must resume the ROTATED session, not the stale claude-s1
    expect(claude.calls[2]).toMatchObject({ type: 'resume', sessionId: 'claude-s2' });
  });

  it('aborting at a qa-exhausted gate terminates the task', async () => {
    const repo = repoDir();
    const db = openDb(':memory:');
    // qa target session missing (plan step has no session in db) → immediate gate
    const cfgNoPlan: OrcaConfig = {
      flows: { f: { steps: [{ role: 'execute', provider: 'codex', qa: { ask: 'plan', max_rounds: 2 } }] } },
      rules: [],
    };
    const codex = new FakeProvider('codex', [{ finalText: 'QUESTION: anyone there?' }]);
    const claude = new FakeProvider('claude', []);
    const io = makeIO([{ action: 'abort' }]);
    const engine = new Engine({ db, config: cfgNoPlan, providers: { claude, codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo, tags: [], paths: [] });

    expect(io.gates[0].reason).toBe('qa-exhausted');
    expect(db.getTask(taskId).status).toBe('aborted');
  });
});
