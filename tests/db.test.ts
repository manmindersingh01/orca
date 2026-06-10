import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';

function db() {
  return openDb(':memory:');
}

describe('db', () => {
  it('creates and reads a task with JSON tags/paths round-tripped', () => {
    const d = db();
    const id = d.createTask({ flow: 'f', prompt: 'do it', repo: '/r', tags: ['backend'], paths: ['server/**'] });
    const t = d.getTask(id);
    expect(t.status).toBe('running');
    expect(t.tags).toEqual(['backend']);
    expect(t.paths).toEqual(['server/**']);
  });

  it('setTaskStatus stamps finished_at only on terminal states', () => {
    const d = db();
    const id = d.createTask({ flow: 'f', prompt: 'p', repo: '/r', tags: [], paths: [] });
    d.setTaskStatus(id, 'gated');
    expect(d.getTask(id).finished_at).toBeNull();
    d.setTaskStatus(id, 'done');
    expect(d.getTask(id).finished_at).not.toBeNull();
  });

  it('creates steps, updates session/status/tokens, finds by role', () => {
    const d = db();
    const tid = d.createTask({ flow: 'f', prompt: 'p', repo: '/r', tags: [], paths: [] });
    const sid = d.createStep({ taskId: tid, idx: 0, role: 'plan', provider: 'claude', model: 'opus' });
    d.setStepSession(sid, 'sess-1');
    d.addStepTokens(sid, 100, 50);
    d.addStepTokens(sid, 10, 5);
    d.setStepStatus(sid, 'done');
    const step = d.findStepByRole(tid, 'plan');
    expect(step?.session_id).toBe('sess-1');
    expect(step?.input_tokens).toBe(110);
    expect(step?.output_tokens).toBe(55);
    expect(step?.status).toBe('done');
    expect(d.getStep(tid, 0)?.id).toBe(sid);
    expect(d.getStep(tid, 9)).toBeUndefined();
  });

  it('resetStep clears session/error and reroutes', () => {
    const d = db();
    const tid = d.createTask({ flow: 'f', prompt: 'p', repo: '/r', tags: [], paths: [] });
    const sid = d.createStep({ taskId: tid, idx: 0, role: 'execute', provider: 'codex' });
    d.setStepSession(sid, 's');
    d.setStepStatus(sid, 'failed', 'boom');
    d.resetStep(sid, 'claude', 'sonnet');
    const step = d.getStep(tid, 0)!;
    expect(step).toMatchObject({ status: 'running', session_id: null, error: null, provider: 'claude', model: 'sonnet' });
  });

  it('stores ordered messages', () => {
    const d = db();
    const tid = d.createTask({ flow: 'f', prompt: 'p', repo: '/r', tags: [], paths: [] });
    d.addMessage({ taskId: tid, stepId: null, sender: 'codex', kind: 'question', content: 'per-IP or per-key?' });
    d.addMessage({ taskId: tid, stepId: null, sender: 'claude', kind: 'answer', content: 'per-key' });
    const msgs = d.getMessages(tid);
    expect(msgs.map((m) => m.kind)).toEqual(['question', 'answer']);
  });

  it('lists tasks newest first', () => {
    const d = db();
    d.createTask({ flow: 'a', prompt: 'p', repo: '/r', tags: [], paths: [] });
    d.createTask({ flow: 'b', prompt: 'p', repo: '/r', tags: [], paths: [] });
    expect(d.listTasks().map((t) => t.flow)).toEqual(['b', 'a']);
  });

  it('getTask throws a clear error for a missing id', () => {
    expect(() => db().getTask(999)).toThrow(/no task #999/);
  });
});

describe('flow_json', () => {
  it('stores and returns the snapshot', () => {
    const d = db();
    const id = d.createTask({ flow: '(wizard)', prompt: 'p', repo: '/r', tags: [], paths: [], flowJson: '{"steps":[]}' });
    expect(d.getTask(id).flow_json).toBe('{"steps":[]}');
  });

  it('is null when not provided', () => {
    const d = db();
    const id = d.createTask({ flow: 'f', prompt: 'p', repo: '/r', tags: [], paths: [] });
    expect(d.getTask(id).flow_json).toBeNull();
  });

  it('migrates a v1 database missing the column', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'orca-mig-')), 'orca.db');
    const legacy = new Database(file);
    legacy.exec(
      `CREATE TABLE tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        flow TEXT NOT NULL, prompt TEXT NOT NULL, repo TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]', paths TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT
      );
      INSERT INTO tasks (flow, prompt, repo, status, created_at) VALUES ('old', 'p', '/r', 'done', 't');`,
    );
    legacy.close();
    const d = openDb(file); // must ALTER TABLE, not crash
    expect(d.getTask(1).flow_json).toBeNull();
    const id = d.createTask({ flow: 'new', prompt: 'p', repo: '/r', tags: [], paths: [], flowJson: '{}' });
    expect(d.getTask(id).flow_json).toBe('{}');
  });
});
