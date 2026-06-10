import Database from 'better-sqlite3';
import type { ProviderName } from './types.js';

export type TaskStatus = 'running' | 'gated' | 'done' | 'failed' | 'aborted';
export type StepStatus = 'running' | 'done' | 'failed';
export type MessageKind = 'output' | 'question' | 'answer' | 'gate-note';
export type Sender = 'claude' | 'codex' | 'user' | 'system';

export interface TaskRow {
  id: number;
  flow: string;
  prompt: string;
  repo: string;
  tags: string[];
  paths: string[];
  status: TaskStatus;
  created_at: string;
  finished_at: string | null;
  flow_json: string | null;
}

export interface StepRow {
  id: number;
  task_id: number;
  idx: number;
  role: string;
  provider: ProviderName;
  model: string | null;
  session_id: string | null;
  status: StepStatus;
  input_tokens: number;
  output_tokens: number;
  error: string | null;
}

export interface MessageRow {
  id: number;
  task_id: number;
  step_id: number | null;
  sender: Sender;
  kind: MessageKind;
  content: string;
  created_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flow TEXT NOT NULL, prompt TEXT NOT NULL, repo TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]', paths TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT, flow_json TEXT
);
CREATE TABLE IF NOT EXISTS steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  idx INTEGER NOT NULL, role TEXT NOT NULL, provider TEXT NOT NULL, model TEXT,
  session_id TEXT, status TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT, UNIQUE(task_id, idx)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  step_id INTEGER REFERENCES steps(id), sender TEXT NOT NULL, kind TEXT NOT NULL,
  content TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  type TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL
);
`;

const now = () => new Date().toISOString();

function rowToTask(r: any): TaskRow {
  return { ...r, tags: JSON.parse(r.tags), paths: JSON.parse(r.paths) };
}

export function openDb(path: string) {
  const sql = new Database(path);
  sql.pragma('journal_mode = WAL');
  sql.exec(SCHEMA);

  // v1 databases predate flow_json; CREATE TABLE IF NOT EXISTS won't add it.
  const taskCols = sql.pragma('table_info(tasks)') as Array<{ name: string }>;
  if (!taskCols.some((c) => c.name === 'flow_json')) {
    sql.exec('ALTER TABLE tasks ADD COLUMN flow_json TEXT');
  }

  return {
    createTask(t: { flow: string; prompt: string; repo: string; tags: string[]; paths: string[]; flowJson?: string }): number {
      const r = sql
        .prepare('INSERT INTO tasks (flow, prompt, repo, tags, paths, status, created_at, flow_json) VALUES (?,?,?,?,?,?,?,?)')
        .run(t.flow, t.prompt, t.repo, JSON.stringify(t.tags), JSON.stringify(t.paths), 'running', now(), t.flowJson ?? null);
      return Number(r.lastInsertRowid);
    },
    getTask(id: number): TaskRow {
      const r = sql.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      if (!r) throw new Error(`no task #${id}`);
      return rowToTask(r);
    },
    listTasks(): TaskRow[] {
      return (sql.prepare('SELECT * FROM tasks ORDER BY id DESC').all() as any[]).map(rowToTask);
    },
    setTaskStatus(id: number, status: TaskStatus): void {
      const finished = status === 'done' || status === 'failed' || status === 'aborted' ? now() : null;
      sql.prepare('UPDATE tasks SET status = ?, finished_at = ? WHERE id = ?').run(status, finished, id);
    },
    createStep(s: { taskId: number; idx: number; role: string; provider: ProviderName; model?: string }): number {
      const r = sql
        .prepare('INSERT INTO steps (task_id, idx, role, provider, model, status) VALUES (?,?,?,?,?,?)')
        .run(s.taskId, s.idx, s.role, s.provider, s.model ?? null, 'running');
      return Number(r.lastInsertRowid);
    },
    getStep(taskId: number, idx: number): StepRow | undefined {
      return sql.prepare('SELECT * FROM steps WHERE task_id = ? AND idx = ?').get(taskId, idx) as StepRow | undefined;
    },
    getSteps(taskId: number): StepRow[] {
      return sql.prepare('SELECT * FROM steps WHERE task_id = ? ORDER BY idx').all(taskId) as StepRow[];
    },
    findStepByRole(taskId: number, role: string): StepRow | undefined {
      return sql.prepare('SELECT * FROM steps WHERE task_id = ? AND role = ? ORDER BY idx').get(taskId, role) as
        | StepRow
        | undefined;
    },
    setStepStatus(id: number, status: StepStatus, error?: string): void {
      sql.prepare('UPDATE steps SET status = ?, error = ? WHERE id = ?').run(status, error ?? null, id);
    },
    setStepSession(id: number, sessionId: string): void {
      sql.prepare('UPDATE steps SET session_id = ? WHERE id = ?').run(sessionId, id);
    },
    addStepTokens(id: number, input: number, output: number): void {
      sql
        .prepare('UPDATE steps SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ? WHERE id = ?')
        .run(input, output, id);
    },
    resetStep(id: number, provider: ProviderName, model?: string): void {
      sql
        .prepare("UPDATE steps SET status = 'running', session_id = NULL, error = NULL, provider = ?, model = ? WHERE id = ?")
        .run(provider, model ?? null, id);
    },
    addMessage(m: { taskId: number; stepId: number | null; sender: Sender; kind: MessageKind; content: string }): void {
      sql
        .prepare('INSERT INTO messages (task_id, step_id, sender, kind, content, created_at) VALUES (?,?,?,?,?,?)')
        .run(m.taskId, m.stepId, m.sender, m.kind, m.content, now());
    },
    getMessages(taskId: number): MessageRow[] {
      return sql.prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY id').all(taskId) as MessageRow[];
    },
    addEvent(taskId: number, type: string, data: unknown): void {
      sql.prepare('INSERT INTO events (task_id, type, data, created_at) VALUES (?,?,?,?)').run(taskId, type, JSON.stringify(data), now());
    },
  };
}

export type Db = ReturnType<typeof openDb>;
