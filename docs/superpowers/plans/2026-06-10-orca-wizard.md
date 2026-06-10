# Orca Wizard + Custom Step Instructions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-step custom instructions (`prompt:` field), flow snapshots so unsaved flows can resume, and an `orca new` Ink wizard that defines a flow interactively at session start and runs it immediately.

**Architecture:** Three core extensions (config schema + prompts custom branch + task-row flow snapshot) make inline flows first-class in the engine; the wizard is a pure state reducer (`wizard-state.ts`, fully unit-tested) under a thin Ink shell (`wizard.tsx`) that resolves `{flowDef, taskPrompt}` and hands off to the existing run TUI in-process. Spec: `docs/superpowers/specs/2026-06-10-orca-wizard-design.md`.

**Tech Stack:** Existing stack (TypeScript ESM, zod, better-sqlite3, ink 5 + ink-text-input, vitest). No new dependencies.

**Conventions (existing codebase):** NodeNext ESM — all relative imports end in `.js`. Tests live in `tests/`, run with `npx vitest run <file>`; full gates are `npm test`, `npm run build`, `npx tsc -p tsconfig.json --noEmit`. Work on branch `build/orca-wizard` (create from `main` first: `git checkout -b build/orca-wizard main`).

## File Structure

```
src/types.ts          # StepDef gains prompt?: string (1 line)
src/config.ts         # stepSchema gains prompt; export flowDefSchema; add parseFlowSnapshot
src/prompts.ts        # PromptCtx gains customPrompt; custom branch in buildStepPrompt
src/db.ts             # tasks.flow_json column (+ ALTER migration); createTask gains flowJson
src/engine.ts         # NewTaskOpts.flowDef; snapshot write in runTask; snapshot read in resumeTask; pass stepDef.prompt
src/ui/wizard-state.ts  # NEW: pure reducer, validation, qa-target derivation, toFlowDef
src/ui/wizard.tsx       # NEW: Ink shell (hub / step editor / task screens), runWizard()
src/cli.ts            # `new` command; run's <flow> arg becomes optional → wizard
README.md             # document `orca new` and the prompt: field
tests/config.test.ts tests/prompts.test.ts tests/db.test.ts tests/engine.test.ts  # extended
tests/wizard-state.test.ts  # NEW
```

---

### Task 1: `prompt` field + flow snapshot parsing (config & types)

**Files:**
- Modify: `src/types.ts` (StepDef)
- Modify: `src/config.ts`
- Test: `tests/config.test.ts` (append)

- [ ] **Step 1: Add the field to `src/types.ts`** — in `StepDef`, after `model?: string;` add:

```ts
  /** Custom instructions replacing the built-in role template (task/artifact context still appended). */
  prompt?: string;
```

- [ ] **Step 2: Write the failing tests** — append to `tests/config.test.ts` (add `parseFlowSnapshot` to the existing import from `../src/config.js`):

```ts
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
```

- [ ] **Step 3: Run to verify FAIL** — `npx vitest run tests/config.test.ts` → fails (`parseFlowSnapshot` not exported; `prompt` stripped by zod).

- [ ] **Step 4: Implement in `src/config.ts`:**
  - In `stepSchema`, after `model: z.string().optional(),` add: `prompt: z.string().optional(),`
  - Hoist the flow object schema so it can be exported (it is currently inline inside `configSchema`):

```ts
export const flowDefSchema = z.object({ steps: z.array(stepSchema).min(1) });
```
  and use it in `configSchema`: `flows: z.record(flowDefSchema).default({}),`
  - Add at the bottom (import `FlowDef` type from `./types.js`):

```ts
/** Parses a task row's flow_json snapshot; null when absent, corrupt, or schema-invalid. */
export function parseFlowSnapshot(json: string | null): FlowDef | null {
  if (!json) return null;
  try {
    return flowDefSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
}
```

- [ ] **Step 5: Run to verify PASS** — `npx vitest run tests/config.test.ts` (10 tests); `npx tsc -p tsconfig.json --noEmit` clean; `npm test` green.

- [ ] **Step 6: Commit**

```bash
git add src/types.ts src/config.ts tests/config.test.ts
git commit -m "feat: per-step prompt field and flow snapshot parsing"
```

---

### Task 2: Custom-prompt branch in prompt building

**Files:**
- Modify: `src/prompts.ts`
- Test: `tests/prompts.test.ts` (append)

- [ ] **Step 1: Write the failing tests** — append to `tests/prompts.test.ts`:

```ts
describe('custom prompt', () => {
  const ctx = {
    taskPrompt: 'add rate limiting',
    taskDirRel: '.orca/tasks/1',
    qaEnabled: false,
    customPrompt: 'Write vitest tests for every criterion. Do not touch src/.',
  };

  it('replaces the role template body but appends task and artifact context', () => {
    const p = buildStepPrompt('write-tests', ctx);
    expect(p).toContain('Do not touch src/.');
    expect(p).toContain('Original task: add rate limiting');
    expect(p).toContain('.orca/tasks/1');
    expect(p).not.toContain('Task (role: write-tests)'); // generic template not used
  });

  it('overrides even built-in role templates', () => {
    const p = buildStepPrompt('plan', { ...ctx, customPrompt: 'My own planning ritual.' });
    expect(p).toContain('My own planning ritual.');
    expect(p).not.toContain('You are the planner');
  });

  it('appends the QUESTION protocol when qa is enabled', () => {
    expect(buildStepPrompt('x', { ...ctx, qaEnabled: true })).toContain('QUESTION:');
    expect(buildStepPrompt('x', ctx)).not.toContain('QUESTION:');
  });
});
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run tests/prompts.test.ts` (customPrompt is not in PromptCtx; TS error or template output).

- [ ] **Step 3: Implement in `src/prompts.ts`:**
  - `PromptCtx` gains: `customPrompt?: string;`
  - At the TOP of `buildStepPrompt` (before the `role === 'plan'` branch), after the `qa` const:

```ts
  if (ctx.customPrompt) {
    return [
      ctx.customPrompt.trim(),
      `Original task: ${ctx.taskPrompt}`,
      `Shared artifacts live in ${ctx.taskDirRel}/.`,
    ].join('\n\n') + qa;
  }
```

- [ ] **Step 4: Run to verify PASS** — `npx vitest run tests/prompts.test.ts` (8 tests); `npm test` green.

- [ ] **Step 5: Commit**

```bash
git add src/prompts.ts tests/prompts.test.ts
git commit -m "feat: custom step instructions replace role template in prompt building"
```

---

### Task 3: `flow_json` column + migration

**Files:**
- Modify: `src/db.ts`
- Test: `tests/db.test.ts` (append)

- [ ] **Step 1: Write the failing tests** — append to `tests/db.test.ts` (add `mkdtempSync`/`tmpdir`/`join` imports from node:fs / node:os / node:path, and `import Database from 'better-sqlite3';` at top):

```ts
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
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run tests/db.test.ts`.

- [ ] **Step 3: Implement in `src/db.ts`:**
  - `TaskRow` gains: `flow_json: string | null;`
  - In SCHEMA, tasks table: after `status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT` add `, flow_json TEXT` (keep it last).
  - In `openDb`, right after `sql.exec(SCHEMA);`:

```ts
  // v1 databases predate flow_json; CREATE TABLE IF NOT EXISTS won't add it.
  const taskCols = sql.pragma('table_info(tasks)') as Array<{ name: string }>;
  if (!taskCols.some((c) => c.name === 'flow_json')) {
    sql.exec('ALTER TABLE tasks ADD COLUMN flow_json TEXT');
  }
```
  - `createTask` parameter type gains `flowJson?: string` and the insert becomes:

```ts
    createTask(t: { flow: string; prompt: string; repo: string; tags: string[]; paths: string[]; flowJson?: string }): number {
      const r = sql
        .prepare('INSERT INTO tasks (flow, prompt, repo, tags, paths, status, created_at, flow_json) VALUES (?,?,?,?,?,?,?,?)')
        .run(t.flow, t.prompt, t.repo, JSON.stringify(t.tags), JSON.stringify(t.paths), 'running', now(), t.flowJson ?? null);
      return Number(r.lastInsertRowid);
    },
```

- [ ] **Step 4: Run to verify PASS** — `npx vitest run tests/db.test.ts` (10 tests); `npm test` green (engine tests pass — flowJson is optional).

- [ ] **Step 5: Commit**

```bash
git add src/db.ts tests/db.test.ts
git commit -m "feat: flow_json snapshot column with v1 migration"
```

---

### Task 4: Engine — inline flows, snapshot write/read, custom prompt passthrough

**Files:**
- Modify: `src/engine.ts`
- Test: `tests/engine.test.ts` (append)

- [ ] **Step 1: Write the failing tests** — append to `tests/engine.test.ts` inside the existing `describe('Engine happy path', ...)` or as a new describe at the bottom:

```ts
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
});
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run tests/engine.test.ts` (flowDef not in NewTaskOpts).

- [ ] **Step 3: Implement in `src/engine.ts`:**
  - Import `parseFlowSnapshot` from `./config.js` and add `FlowDef` to the type imports from `./types.js` (already imported for validateOverrides).
  - `NewTaskOpts` gains: `flowDef?: FlowDef;`
  - `runTask` start becomes:

```ts
  async runTask(opts: NewTaskOpts): Promise<number> {
    const flow = opts.flowDef ?? this.flow(opts.flow);
    this.validateOverrides(flow, opts.stepOverrides ?? {});
    const { db } = this.deps;
    const taskId = db.createTask({ ...opts, flowJson: JSON.stringify(flow) });
    db.addEvent(taskId, 'task-created', { flow: opts.flow });
    ensureTaskDir(opts.repo, taskId);
    await this.runFrom(taskId, flow.steps, 0, opts.stepOverrides ?? {});
    return taskId;
  }
```
  (Note: `db.createTask({ ...opts, ... })` passes extra keys like `flowDef` harmlessly — but be explicit instead to keep the row clean: `db.createTask({ flow: opts.flow, prompt: opts.prompt, repo: opts.repo, tags: opts.tags, paths: opts.paths, flowJson: JSON.stringify(flow) })`.)
  - `resumeTask`: replace `const flow = this.flow(task.flow);` with:

```ts
    const flow = parseFlowSnapshot(task.flow_json) ?? this.flow(task.flow);
```
  (When both snapshot and config miss, `this.flow` already throws `unknown flow "(wizard)" — check .orca/flows.yaml`; that error names the flow, which is sufficient context.)
  - In `runStep`, the `buildStepPrompt` call gains the custom prompt:

```ts
        const prompt = buildStepPrompt(stepDef.role, {
          taskPrompt: task.prompt,
          taskDirRel: taskDirRel(task.id),
          qaEnabled: Boolean(stepDef.qa),
          customPrompt: stepDef.prompt,
        });
```

- [ ] **Step 4: Run to verify PASS** — `npx vitest run tests/engine.test.ts` (7 tests); `npm test` full suite green; `npx tsc -p tsconfig.json --noEmit` clean.

- [ ] **Step 5: Commit**

```bash
git add src/engine.ts tests/engine.test.ts
git commit -m "feat: inline flows with task-row snapshots; resume reads snapshot first"
```

---

### Task 5: Wizard state reducer

**Files:**
- Create: `src/ui/wizard-state.ts`
- Test: `tests/wizard-state.test.ts`

- [ ] **Step 1: Write the failing tests** — `tests/wizard-state.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import {
  emptyDraft, editorFields, initialState, qaTargets, reduce, toFlowDef, validateDraft,
} from '../src/ui/wizard-state.js';
import type { StepDraft, WizardState } from '../src/ui/wizard-state.js';

function draft(over: Partial<StepDraft> = {}): StepDraft {
  return { ...emptyDraft(), role: 'plan', ...over };
}

function withSteps(...steps: StepDraft[]): WizardState {
  return { ...initialState(), steps };
}

describe('hub actions', () => {
  it('add opens a fresh editor draft', () => {
    const s = reduce(initialState(), { type: 'hub-add' });
    expect(s.screen).toBe('editor');
    expect(s.editIndex).toBeNull();
    expect(s.draft).toEqual(emptyDraft());
  });

  it('edit copies the selected step into the draft', () => {
    const s = reduce({ ...withSteps(draft(), draft({ role: 'execute', provider: 'codex' })), cursor: 1 }, { type: 'hub-edit' });
    expect(s.screen).toBe('editor');
    expect(s.editIndex).toBe(1);
    expect(s.draft.role).toBe('execute');
  });

  it('delete removes the selected step and clamps the cursor', () => {
    const s = reduce({ ...withSteps(draft(), draft({ role: 'b' })), cursor: 1 }, { type: 'hub-delete' });
    expect(s.steps).toHaveLength(1);
    expect(s.cursor).toBe(0);
  });

  it('continue requires at least one step', () => {
    const s = reduce(initialState(), { type: 'hub-continue' });
    expect(s.screen).toBe('hub');
    expect(s.error).toMatch(/at least one step/);
    expect(reduce(withSteps(draft()), { type: 'hub-continue' }).screen).toBe('task');
  });
});

describe('editor save validation', () => {
  it('rejects empty and duplicate roles', () => {
    expect(validateDraft(draft({ role: '  ' }), [], null)).toMatch(/required/);
    expect(validateDraft(draft({ role: 'plan' }), [draft()], null)).toMatch(/already exists/);
    // editing a step keeps its own role valid
    expect(validateDraft(draft({ role: 'plan' }), [draft()], 0)).toBeNull();
  });

  it('rejects a qa target that is not an earlier step', () => {
    expect(validateDraft(draft({ role: 'execute', ask: 'plan' }), [], null)).toMatch(/not an earlier step/);
    expect(validateDraft(draft({ role: 'execute', ask: 'plan' }), [draft()], null)).toBeNull();
  });

  it('rejects non-positive max rounds when ask is set', () => {
    expect(validateDraft(draft({ role: 'e', ask: 'plan', maxRounds: '0' }), [draft()], null)).toMatch(/positive/);
    expect(validateDraft(draft({ role: 'e', ask: 'plan', maxRounds: 'x' }), [draft()], null)).toMatch(/positive/);
  });

  it('save appends (add) or replaces (edit) and returns to hub', () => {
    const added = reduce({ ...initialState(), screen: 'editor', draft: draft() }, { type: 'editor-save' });
    expect(added.screen).toBe('hub');
    expect(added.steps).toHaveLength(1);

    const base = { ...withSteps(draft(), draft({ role: 'b' })), screen: 'editor' as const, editIndex: 1, draft: draft({ role: 'c' }) };
    const edited = reduce(base, { type: 'editor-save' });
    expect(edited.steps.map((s) => s.role)).toEqual(['plan', 'c']);
  });

  it('save with invalid draft stays in the editor with an error', () => {
    const s = reduce({ ...initialState(), screen: 'editor', draft: draft({ role: '' }) }, { type: 'editor-save' });
    expect(s.screen).toBe('editor');
    expect(s.error).toBeTruthy();
  });
});

describe('qaTargets / editorFields / focus', () => {
  it('qaTargets returns only earlier roles', () => {
    const steps = [draft(), draft({ role: 'execute' }), draft({ role: 'review' })];
    expect(qaTargets(steps, 1)).toEqual(['plan']);     // editing step 1
    expect(qaTargets(steps, null)).toEqual(['plan', 'execute', 'review']); // adding at the end
  });

  it('maxRounds field only appears when ask is set', () => {
    expect(editorFields(draft())).not.toContain('maxRounds');
    expect(editorFields(draft({ ask: 'plan' }))).toContain('maxRounds');
  });

  it('focus-next/prev clamp at the ends', () => {
    let s: WizardState = { ...initialState(), screen: 'editor', draft: draft() };
    expect(s.field).toBe('role');
    s = reduce(s, { type: 'focus-prev' });
    expect(s.field).toBe('role');
    for (let i = 0; i < 10; i++) s = reduce(s, { type: 'focus-next' });
    expect(s.field).toBe('ask'); // last field without maxRounds
  });
});

describe('toFlowDef', () => {
  it('maps drafts to StepDefs, omitting empty optionals', () => {
    const steps = [
      draft({ gate: true, model: ' opus ' }),
      draft({ role: 'execute', provider: 'codex', instructions: ' Do the thing. ', ask: 'plan', maxRounds: '2' }),
    ];
    expect(toFlowDef(steps)).toEqual({
      steps: [
        { role: 'plan', provider: 'claude', model: 'opus', gate: true },
        { role: 'execute', provider: 'codex', prompt: 'Do the thing.', qa: { ask: 'plan', max_rounds: 2 } },
      ],
    });
  });
});
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run tests/wizard-state.test.ts`.

- [ ] **Step 3: Write `src/ui/wizard-state.ts`:**

```ts
import type { FlowDef, ProviderName, StepDef } from '../types.js';

export interface StepDraft {
  role: string;
  provider: ProviderName;
  model: string;        // '' = provider default
  instructions: string; // '' = built-in role template
  gate: boolean;
  ask: string;          // '' = no Q&A
  maxRounds: string;    // text field; validated on save
}

export type FieldName = 'role' | 'provider' | 'model' | 'instructions' | 'gate' | 'ask' | 'maxRounds';
export type Screen = 'hub' | 'editor' | 'task';

export interface WizardState {
  screen: Screen;
  steps: StepDraft[];
  cursor: number;            // hub selection
  editIndex: number | null;  // null = adding a new step
  draft: StepDraft;
  field: FieldName;          // editor focus
  error: string | null;
  taskPrompt: string;
}

export function emptyDraft(): StepDraft {
  return { role: '', provider: 'claude', model: '', instructions: '', gate: false, ask: '', maxRounds: '3' };
}

export function initialState(): WizardState {
  return { screen: 'hub', steps: [], cursor: 0, editIndex: null, draft: emptyDraft(), field: 'role', error: null, taskPrompt: '' };
}

/** Roles a step may interrogate: roles of steps strictly EARLIER than the edited position. */
export function qaTargets(steps: StepDraft[], editIndex: number | null): string[] {
  const upto = editIndex === null ? steps.length : editIndex;
  return steps.slice(0, upto).map((s) => s.role);
}

export function editorFields(draft: StepDraft): FieldName[] {
  const base: FieldName[] = ['role', 'provider', 'model', 'instructions', 'gate', 'ask'];
  return draft.ask ? [...base, 'maxRounds'] : base;
}

export function validateDraft(draft: StepDraft, steps: StepDraft[], editIndex: number | null): string | null {
  const role = draft.role.trim();
  if (!role) return 'role is required';
  if (steps.some((s, i) => i !== editIndex && s.role === role)) return `role "${role}" already exists in this flow`;
  if (draft.ask) {
    if (!qaTargets(steps, editIndex).includes(draft.ask)) return `qa target "${draft.ask}" is not an earlier step`;
    const n = Number.parseInt(draft.maxRounds, 10);
    if (!Number.isInteger(n) || n < 1) return 'max rounds must be a positive integer';
  }
  return null;
}

export type WizardAction =
  | { type: 'hub-up' }
  | { type: 'hub-down' }
  | { type: 'hub-add' }
  | { type: 'hub-edit' }
  | { type: 'hub-delete' }
  | { type: 'hub-continue' }
  | { type: 'set'; field: FieldName; value: string | boolean }
  | { type: 'focus-next' }
  | { type: 'focus-prev' }
  | { type: 'editor-save' }
  | { type: 'editor-cancel' }
  | { type: 'task-set'; value: string };

export function reduce(s: WizardState, a: WizardAction): WizardState {
  switch (a.type) {
    case 'hub-up':
      return { ...s, cursor: Math.max(0, s.cursor - 1) };
    case 'hub-down':
      return { ...s, cursor: Math.min(Math.max(0, s.steps.length - 1), s.cursor + 1) };
    case 'hub-add':
      return { ...s, screen: 'editor', editIndex: null, draft: emptyDraft(), field: 'role', error: null };
    case 'hub-edit':
      if (!s.steps.length) return s;
      return { ...s, screen: 'editor', editIndex: s.cursor, draft: { ...s.steps[s.cursor] }, field: 'role', error: null };
    case 'hub-delete': {
      if (!s.steps.length) return s;
      const steps = s.steps.filter((_, i) => i !== s.cursor);
      return { ...s, steps, cursor: Math.min(s.cursor, Math.max(0, steps.length - 1)) };
    }
    case 'hub-continue':
      if (!s.steps.length) return { ...s, error: 'define at least one step first' };
      return { ...s, screen: 'task', error: null };
    case 'set':
      return { ...s, draft: { ...s.draft, [a.field]: a.value }, error: null };
    case 'focus-next':
    case 'focus-prev': {
      const fields = editorFields(s.draft);
      const i = fields.indexOf(s.field);
      const next = a.type === 'focus-next' ? Math.min(fields.length - 1, i + 1) : Math.max(0, i - 1);
      return { ...s, field: fields[next] };
    }
    case 'editor-save': {
      const clean = { ...s.draft, role: s.draft.role.trim() };
      const error = validateDraft(clean, s.steps, s.editIndex);
      if (error) return { ...s, error };
      const steps = s.editIndex === null ? [...s.steps, clean] : s.steps.map((st, i) => (i === s.editIndex ? clean : st));
      return { ...s, screen: 'hub', steps, cursor: s.editIndex ?? steps.length - 1, error: null };
    }
    case 'editor-cancel':
      return { ...s, screen: 'hub', error: null };
    case 'task-set':
      return { ...s, taskPrompt: a.value };
  }
}

export function toFlowDef(steps: StepDraft[]): FlowDef {
  return {
    steps: steps.map((d): StepDef => ({
      role: d.role.trim(),
      provider: d.provider,
      ...(d.model.trim() ? { model: d.model.trim() } : {}),
      ...(d.instructions.trim() ? { prompt: d.instructions.trim() } : {}),
      ...(d.gate ? { gate: true } : {}),
      ...(d.ask ? { qa: { ask: d.ask, max_rounds: Number.parseInt(d.maxRounds, 10) } } : {}),
    })),
  };
}
```

- [ ] **Step 4: Run to verify PASS** — `npx vitest run tests/wizard-state.test.ts` (12 tests); `npx tsc -p tsconfig.json --noEmit` clean; `npm test` green.

- [ ] **Step 5: Commit**

```bash
git add src/ui/wizard-state.ts tests/wizard-state.test.ts
git commit -m "feat: wizard state reducer with validation and FlowDef mapping"
```

---

### Task 6: Wizard Ink shell + CLI wiring

**Files:**
- Create: `src/ui/wizard.tsx`
- Modify: `src/cli.ts` (new command; optional run flow arg)

No vitest coverage for the Ink shell (reducer carries the logic); verification is build + a scripted non-interactive guard test + manual smoke.

- [ ] **Step 1: Write `src/ui/wizard.tsx`:**

```tsx
import React, { useReducer } from 'react';
import { Box, Text, render, useInput, useStdin } from 'ink';
import TextInput from 'ink-text-input';
import { execaSync } from 'execa';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FlowDef } from '../types.js';
import { editorFields, initialState, qaTargets, reduce, toFlowDef } from './wizard-state.js';
import type { FieldName, StepDraft, WizardAction, WizardState } from './wizard-state.js';

export interface WizardResult {
  flowDef: FlowDef;
  taskPrompt: string;
}

const TEXT_FIELDS: FieldName[] = ['role', 'model', 'maxRounds'];

/** Opens $EDITOR on a temp file seeded with `current`; returns the edited text. */
function editInstructions(current: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'orca-wiz-')), 'instructions.md');
  writeFileSync(file, current);
  process.stdin.setRawMode?.(false);
  try {
    execaSync(process.env.EDITOR ?? 'vi', [file], { stdio: 'inherit' });
  } catch {
    // best-effort; field keeps whatever the file holds
  }
  process.stdin.setRawMode?.(true);
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return current;
  }
}

function stepSummary(s: StepDraft, i: number): string {
  const bits = [`${i + 1}. ${s.role.padEnd(12)} ${s.provider}${s.model ? ':' + s.model : ''}`];
  if (s.gate) bits.push('[gate]');
  if (s.ask) bits.push(`[qa→${s.ask} ×${s.maxRounds}]`);
  if (s.instructions) bits.push('[custom prompt]');
  return bits.join('  ');
}

function Hub({ s }: { s: WizardState }) {
  return (
    <Box borderStyle="round" flexDirection="column" paddingX={1}>
      <Text bold>orca — new flow</Text>
      {s.steps.length === 0 ? (
        <Text dimColor>no steps yet — press (a) to add one</Text>
      ) : (
        s.steps.map((st, i) => (
          <Text key={i} inverse={i === s.cursor}>
            {i === s.cursor ? '▸ ' : '  '}
            {stepSummary(st, i)}
          </Text>
        ))
      )}
      {s.error && <Text color="red">{s.error}</Text>}
      <Text dimColor>(a)dd (e)dit (d)elete ↑↓ select (enter) run (q)uit</Text>
    </Box>
  );
}

function FieldRow({ s, field, dispatch }: { s: WizardState; field: FieldName; dispatch: (a: WizardAction) => void }) {
  const focused = s.field === field;
  const d = s.draft;
  const label = (
    {
      role: 'role        ',
      provider: 'provider    ',
      model: 'model       ',
      instructions: 'instructions',
      gate: 'gate        ',
      ask: 'ask (Q&A)   ',
      maxRounds: 'max rounds  ',
    } as Record<FieldName, string>
  )[field];

  let control: React.ReactNode;
  if (TEXT_FIELDS.includes(field) && focused) {
    control = (
      <TextInput
        value={String(d[field])}
        onChange={(v) => dispatch({ type: 'set', field, value: v })}
        onSubmit={() => dispatch({ type: 'focus-next' })}
      />
    );
  } else if (field === 'provider') {
    control = <Text>{`◂ ${d.provider} ▸`}</Text>;
  } else if (field === 'gate') {
    control = <Text>{d.gate ? 'yes' : 'no'} ◂▸</Text>;
  } else if (field === 'ask') {
    control = <Text>{d.ask || 'none'} ◂▸</Text>;
  } else if (field === 'instructions') {
    const preview = d.instructions ? d.instructions.split('\n')[0].slice(0, 50) : '(built-in role template)';
    control = <Text>{preview}{focused ? '  — press (e) to edit in $EDITOR' : ''}</Text>;
  } else {
    control = <Text>{String(d[field])}</Text>;
  }

  return (
    <Box>
      <Text color={focused ? 'cyan' : undefined}>{focused ? '▸ ' : '  '}{label} </Text>
      {control}
    </Box>
  );
}

function Editor({ s, dispatch }: { s: WizardState; dispatch: (a: WizardAction) => void }) {
  return (
    <Box borderStyle="round" flexDirection="column" paddingX={1}>
      <Text bold>{s.editIndex === null ? 'add step' : `edit step ${s.editIndex + 1}`}</Text>
      {editorFields(s.draft).map((f) => (
        <FieldRow key={f} s={s} field={f} dispatch={dispatch} />
      ))}
      {s.error && <Text color="red">{s.error}</Text>}
      <Text dimColor>↑↓ field  ◂▸ toggle  (ctrl+s) save  (esc) cancel</Text>
    </Box>
  );
}

function Wizard({ onDone }: { onDone: (r: WizardResult | null) => void }) {
  const [s, dispatch] = useReducer(reduce, undefined, initialState);
  const { isRawModeSupported } = useStdin();

  const cycle = (field: 'provider' | 'gate' | 'ask', dir: 1 | -1) => {
    if (field === 'provider') {
      dispatch({ type: 'set', field, value: s.draft.provider === 'claude' ? 'codex' : 'claude' });
    } else if (field === 'gate') {
      dispatch({ type: 'set', field, value: !s.draft.gate });
    } else {
      const options = ['', ...qaTargets(s.steps, s.editIndex)];
      const i = options.indexOf(s.draft.ask);
      const next = (i + dir + options.length) % options.length;
      dispatch({ type: 'set', field, value: options[next] });
    }
  };

  useInput(
    (ch, key) => {
      if (s.screen === 'hub') {
        if (ch === 'a') dispatch({ type: 'hub-add' });
        else if (ch === 'e') dispatch({ type: 'hub-edit' });
        else if (ch === 'd') dispatch({ type: 'hub-delete' });
        else if (ch === 'q') onDone(null);
        else if (key.upArrow) dispatch({ type: 'hub-up' });
        else if (key.downArrow) dispatch({ type: 'hub-down' });
        else if (key.return) dispatch({ type: 'hub-continue' });
        return;
      }
      if (s.screen === 'editor') {
        if (key.escape) dispatch({ type: 'editor-cancel' });
        else if (key.upArrow) dispatch({ type: 'focus-prev' });
        else if (key.downArrow || key.tab) dispatch({ type: 'focus-next' });
        else if (key.ctrl && ch === 's') dispatch({ type: 'editor-save' });
        else if ((key.leftArrow || key.rightArrow) && (s.field === 'provider' || s.field === 'gate' || s.field === 'ask'))
          cycle(s.field, key.rightArrow ? 1 : -1);
        else if (ch === 'e' && s.field === 'instructions')
          dispatch({ type: 'set', field: 'instructions', value: editInstructions(s.draft.instructions) });
        return;
      }
      // task screen: TextInput handles typing; esc goes back to the hub
      if (key.escape) dispatch({ type: 'hub-continue' }); // no-op transition guard
    },
    { isActive: isRawModeSupported === true },
  );

  return (
    <Box flexDirection="column">
      {s.screen === 'hub' && <Hub s={s} />}
      {s.screen === 'editor' && <Editor s={s} dispatch={dispatch} />}
      {s.screen === 'task' && (
        <Box borderStyle="round" flexDirection="column" paddingX={1}>
          <Text bold>task</Text>
          <Box>
            <Text>what should this flow do? </Text>
            <TextInput
              value={s.taskPrompt}
              onChange={(v) => dispatch({ type: 'task-set', value: v })}
              onSubmit={(t) => {
                if (t.trim()) onDone({ flowDef: toFlowDef(s.steps), taskPrompt: t.trim() });
              }}
            />
          </Box>
        </Box>
      )}
    </Box>
  );
}

export function runWizard(): Promise<WizardResult | null> {
  return new Promise((resolve) => {
    const instance = render(<Wizard onDone={(r) => { instance.unmount(); resolve(r); }} />);
  });
}
```

Known quirk to verify while building: when a TextInput is focused, the parent `useInput` also receives keystrokes — that is fine here because the parent only acts on arrows/escape/tab/ctrl+s in the editor screen, and on nothing-but-escape in the task screen. On the hub there are no text inputs, so letter keys are safe.

- [ ] **Step 2: Wire the CLI** — in `src/cli.ts`:
  - Add a shared helper (after `makeIO`):

```ts
async function wizardRun(repo: string): Promise<void> {
  if (!process.stdin.isTTY) throw new Error('the wizard needs an interactive terminal');
  const { runWizard } = await import('./ui/wizard.js');
  const result = await runWizard();
  if (!result) return; // cancelled at the hub
  const { repoDir, db, config, providers } = setup(repo);
  const { io, done } = await makeIO(false);
  let status = '';
  try {
    const taskId = await new Engine({ db, config, providers, io }).runTask({
      flow: '(wizard)',
      flowDef: result.flowDef,
      prompt: result.taskPrompt,
      repo: repoDir,
      tags: [],
      paths: [],
    });
    status = `task #${taskId}: ${db.getTask(taskId).status}`;
  } finally {
    done();
  }
  console.log(status);
}
```
  - Add the command:

```ts
  program
    .command('new')
    .description('define a flow interactively and run it (not saved)')
    .option('--repo <dir>', 'target repository', '.')
    .action(async (opts) => wizardRun(opts.repo));
```
  - Make `run`'s flow argument optional and route to the wizard when omitted. Change the two arguments to:

```ts
    .argument('[flow]', 'flow name from flows.yaml (omit to launch the wizard)')
    .argument('[prompt...]', 'task prompt')
```
  and at the top of the action:

```ts
      if (!flow) return wizardRun(opts.repo);
      if (!promptParts || promptParts.length === 0) throw new Error('missing task prompt — usage: orca run <flow> "<task>"');
```

- [ ] **Step 3: Build + automated guards**

```bash
npm run build && npm test && npx tsc -p tsconfig.json --noEmit
echo | node dist/bin.js new ; echo "exit=$?"
```
Expected: build clean, 76+ tests green, and the piped (non-TTY) `orca new` prints `orca: the wizard needs an interactive terminal` with exit=1.

- [ ] **Step 4: Manual smoke (interactive — requires a human or skip with a note)**

In a real terminal: `cd /tmp && mkdir -p wiz-demo && cd wiz-demo && node <talk-walk>/dist/bin.js new` → add a step (role `plan`, provider claude, model haiku, gate off), enter, type a trivial task, watch it run in the normal TUI, then `node <talk-walk>/dist/bin.js show 1 --repo /tmp/wiz-demo` shows the run and `history` shows flow `(wizard)`. If running as an agent without a TTY, perform the equivalent non-interactive verification instead: a small script that calls `runWizard`'s underlying pieces — `toFlowDef` + `engine.runTask` with `flowDef` — against the real claude CLI once (haiku), proving the wizard→engine handoff path end to end, and note that the keyboard layer was verified by the reducer tests + build.

- [ ] **Step 5: Commit**

```bash
git add src/ui/wizard.tsx src/cli.ts
git commit -m "feat: orca new — interactive flow wizard wired into run"
```

---

### Task 7: README + finish

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Document the feature** — in README.md:
  - In the **Use** section, add as the first line of the code block:

```
orca new                           # define a flow interactively, run it once
```
  - After the Configure section's YAML example, add:

```markdown
Each step accepts an optional `prompt:` — your own instructions that replace
the built-in role template (the task, artifact directory, and QUESTION
protocol are still appended automatically):

```yaml
      - role: write-tests
        provider: codex
        prompt: |
          Read plan.md and the implemented code. Write vitest tests for every
          acceptance criterion. Do not modify src/.
```

`orca new` builds a one-off flow interactively (steps, providers, models,
instructions, gates, Q&A) and runs it immediately. Wizard flows are not saved
to flows.yaml, but every run snapshots its flow into the task record, so
`orca resume/show/history` work for them like any other run.
```

- [ ] **Step 2: Full gates** — `npm test && npm run build && npx tsc -p tsconfig.json --noEmit` all green.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: orca new wizard and per-step prompt field"
```

---

## Self-Review Notes (already applied)

- **Spec coverage:** §1 custom prompt → Tasks 1–2 + engine passthrough in Task 4; §2 snapshots/resume-fallback chain → Tasks 3–4 (snapshot → config → error from `this.flow`); §3 wizard screens/keys → Task 6 (hub/editor/task, $EDITOR for instructions, earlier-steps-only qa targets via `qaTargets`); §4 architecture (pure reducer + thin shell, shared zod schema) → Tasks 1, 5, 6; §5 errors (non-TTY guard, cancel, editor best-effort) → Task 6; §6 testing matrix → each task's tests, Ink shell manual smoke.
- **Type consistency:** `StepDraft`/`FieldName`/`WizardAction` defined once in Task 5, consumed verbatim in Task 6; `parseFlowSnapshot` (Task 1) used in Task 4; `createTask({...flowJson})` (Task 3) used in Task 4; `customPrompt` in `PromptCtx` (Task 2) passed by Task 4.
- **Known simplification vs spec:** the editor's "Enter past the last field saves" is realized as `ctrl+s` only (Enter on text fields advances focus via onSubmit; making Enter-on-last-field save would conflict with TextInput submit semantics). The spec's intent — keyboard-only save — is preserved.
```
