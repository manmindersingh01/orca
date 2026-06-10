# Orca Live Streaming TUI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stream everything both providers do — word-by-word for claude, message/command-level for codex — with thinking shown dimmed, real tool detail, an animated spinner with elapsed time and token estimates, and a full-height wrapping transcript.

**Architecture:** Adapters emit a richer `StepEvent` vocabulary (delta/thinking/tool-with-detail/tool-done) parsed from verified CLI streams; the engine persists the human-readable lines (never deltas) and forwards everything as `UiEvent`s; the TUI renders a live tail + spinner driven by a pure helper module (`src/ui/live.ts`). Spec: `docs/superpowers/specs/2026-06-10-orca-live-tui-design.md`.

**Tech Stack:** Existing (TypeScript ESM, ink 5, vitest). No new dependencies. Branch: `build/orca-live-tui` (already created).

**Verified fixtures (captured from real CLIs 2026-06-10 — use verbatim in tests):**
- claude `--include-partial-messages` adds: `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello wor"}},"session_id":"s"}` and `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"The user is asking"}},"session_id":"s"}`. Full `assistant` messages still arrive afterward (existing shape).
- codex: `{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc 'echo hi'","aggregated_output":"","exit_code":null,"status":"in_progress"}}` then `{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc 'echo hi'","aggregated_output":"hi\n","exit_code":0,"status":"completed"}}`; reasoning items (when emitted): `{"type":"item.completed","item":{"id":"item_2","type":"reasoning","text":"..."}}`.

## File Structure

```
src/types.ts            # StepEvent: delta/thinking/tool detail/tool-done
src/adapters/claude.ts  # --include-partial-messages; stream_event parsing; tool detail extraction
src/adapters/codex.ts   # item.started → tool; command completed → tool-done; reasoning → thinking
src/engine.ts           # stepEventSink maps new kinds; UiEvent: delta/thinking/usage + message tone
src/io/console.ts       # tool detail lines; skip deltas/thinking/usage
src/ui/live.ts          # NEW pure helpers: live tail, activity label, token formatting
src/ui/app.tsx          # spinner, live tail, full-height wrapping transcript, colors, per-step tokens
tests/claude.test.ts tests/codex.test.ts tests/engine-events.test.ts tests/live.test.ts
```

---

### Task 1: Event vocabulary + claude streaming adapter

**Files:**
- Modify: `src/types.ts` (StepEvent union)
- Modify: `src/adapters/claude.ts`
- Test: `tests/claude.test.ts` (extend + update argv expectations)

- [ ] **Step 1: Update `src/types.ts`** — replace the `StepEvent` union with:

```ts
export type StepEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'delta'; channel: 'text' | 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; name: string; detail?: string }
  | { kind: 'tool-done'; name: string; detail?: string; ok: boolean }
  | { kind: 'usage'; inputTokens: number; outputTokens: number }
  | { kind: 'error'; message: string };
```

- [ ] **Step 2: Extend `tests/claude.test.ts`** — two changes:
  1. The argv expectations in the existing tests gain `'--include-partial-messages'` immediately after `'--verbose'` (update the `toEqual([...])` array in the first test; the resume `slice(0, 4)` assertion is unaffected).
  2. Append these tests:

```ts
describe('streaming events', () => {
  function run(lines: string[]): Promise<StepEvent[]> {
    const events: StepEvent[] = [];
    const spawn: Spawn = async (_f, _a, opts) => {
      for (const l of lines) opts.onOutput?.(l);
      opts.onOutput?.('{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"s","usage":{"input_tokens":1,"output_tokens":1}}');
    };
    return new ClaudeProvider(spawn).run({ prompt: 'x', cwd: '/r' }, (e) => events.push(e)).then(() => events);
  }

  it('emits text and thinking deltas from stream_event records', async () => {
    const events = await run([
      '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"The user is asking"}},"session_id":"s"}',
      '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello wor"}},"session_id":"s"}',
    ]);
    expect(events).toContainEqual({ kind: 'delta', channel: 'thinking', text: 'The user is asking' });
    expect(events).toContainEqual({ kind: 'delta', channel: 'text', text: 'Hello wor' });
  });

  it('extracts human-readable tool detail from tool_use input', async () => {
    const events = await run([
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm install express"}}]},"session_id":"s"}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"server.js","content":"..."}}]},"session_id":"s"}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Task","input":{"description":"explore repo"}}]},"session_id":"s"}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Mystery","input":{"a":1}}]},"session_id":"s"}',
    ]);
    expect(events).toContainEqual({ kind: 'tool', name: 'Bash', detail: 'npm install express' });
    expect(events).toContainEqual({ kind: 'tool', name: 'Write', detail: 'server.js' });
    expect(events).toContainEqual({ kind: 'tool', name: 'Task', detail: 'explore repo' });
    expect(events).toContainEqual({ kind: 'tool', name: 'Mystery', detail: '{"a":1}' });
  });
});
```

- [ ] **Step 3: Run to verify FAIL** — `npx vitest run tests/claude.test.ts`.

- [ ] **Step 4: Implement in `src/adapters/claude.ts`:**
  - `flags()` gains `'--include-partial-messages'` right after `'--verbose'`.
  - Add above `parseClaudeLine`:

```ts
const PATH_TOOLS = new Set(['Edit', 'Write', 'Read', 'NotebookEdit']);

function toolDetail(name: string, input: unknown): string | undefined {
  const i = (input ?? {}) as Record<string, unknown>;
  if (name === 'Bash' && typeof i.command === 'string') return i.command;
  if (PATH_TOOLS.has(name) && typeof i.file_path === 'string') return i.file_path;
  if (name === 'Task' && typeof i.description === 'string') return i.description;
  const compact = JSON.stringify(i);
  return compact && compact !== '{}' ? compact.slice(0, 120) : undefined;
}
```
  - In `parseClaudeLine`, add stream_event handling (before the `assistant` branch):

```ts
  if (j.type === 'stream_event') {
    const d = j.event?.type === 'content_block_delta' ? j.event.delta : undefined;
    if (d?.type === 'text_delta' && d.text) events.push({ kind: 'delta', channel: 'text', text: d.text });
    if (d?.type === 'thinking_delta' && d.thinking) events.push({ kind: 'delta', channel: 'thinking', text: d.thinking });
  }
```
  - In the `assistant` branch, the tool_use case becomes:

```ts
      if (c.type === 'tool_use' && c.name) events.push({ kind: 'tool', name: c.name, detail: toolDetail(c.name, c.input) });
```

- [ ] **Step 5: Run to verify PASS** — `npx vitest run tests/claude.test.ts` (7 tests); `npx tsc -p tsconfig.json --noEmit` clean. The full suite will FAIL until Tasks 2–3 update codex/engine — that is expected; do NOT run `npm test` as a gate here.

- [ ] **Step 6: Commit**

```bash
git add src/types.ts src/adapters/claude.ts tests/claude.test.ts
git commit -m "feat: claude word-level streaming and tool detail extraction"
```

---

### Task 2: Codex adapter — command lifecycle + reasoning

**Files:**
- Modify: `src/adapters/codex.ts`
- Test: `tests/codex.test.ts` (update fixture to the real lifecycle + extend)

- [ ] **Step 1: Update `tests/codex.test.ts`:**
  - In the `LINES` fixture, replace the bare command_execution line with the real started/completed pair, so LINES becomes:

```ts
const LINES = [
  '{"type":"thread.started","thread_id":"019eb0c7-c222"}',
  '{"type":"turn.started"}',
  '{"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc \'echo hi\'","aggregated_output":"","exit_code":null,"status":"in_progress"}}',
  '{"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc \'echo hi\'","aggregated_output":"hi\\n","exit_code":0,"status":"completed"}}',
  '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"done, edited 2 files"}}',
  '{"type":"turn.completed","usage":{"input_tokens":10835,"cached_input_tokens":0,"output_tokens":19}}',
];
```
  - In the first test, replace the old `toContainEqual({ kind: 'tool', name: 'command_execution' })` assertion with:

```ts
    expect(events).toContainEqual({ kind: 'tool', name: 'command', detail: "/bin/zsh -lc 'echo hi'" });
    expect(events).toContainEqual({ kind: 'tool-done', name: 'command', detail: "/bin/zsh -lc 'echo hi'", ok: true });
```
  - Append a new test:

```ts
  it('maps reasoning items to thinking and failed commands to ok:false', async () => {
    const spawn: Spawn = async (_f, _a, opts) => {
      opts.onOutput?.('{"type":"thread.started","thread_id":"t1"}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i0","type":"reasoning","text":"I should check the plan first"}}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i1","type":"command_execution","command":"npm test","aggregated_output":"boom","exit_code":1,"status":"failed"}}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i2","type":"file_change"}}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i3","type":"agent_message","text":"hit a failure"}}');
      opts.onOutput?.('{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}');
    };
    const events: StepEvent[] = [];
    await new CodexProvider(spawn).run({ prompt: 'x', cwd: '/r' }, (e) => events.push(e));
    expect(events).toContainEqual({ kind: 'thinking', text: 'I should check the plan first' });
    expect(events).toContainEqual({ kind: 'tool-done', name: 'command', detail: 'npm test', ok: false });
    expect(events).toContainEqual({ kind: 'tool', name: 'file_change' });
  });
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run tests/codex.test.ts`.

- [ ] **Step 3: Implement in `src/adapters/codex.ts`** — replace the item handling in `parseCodexLine` with:

```ts
  if (j.type === 'item.started' && j.item?.type === 'command_execution' && j.item.command) {
    events.push({ kind: 'tool', name: 'command', detail: j.item.command });
  }
  if (j.type === 'item.completed' && j.item) {
    if (j.item.type === 'agent_message' && j.item.text) {
      state.finalText = j.item.text;
      events.push({ kind: 'text', text: j.item.text });
    } else if (j.item.type === 'command_execution') {
      events.push({ kind: 'tool-done', name: 'command', detail: j.item.command, ok: j.item.exit_code === 0 });
    } else if (j.item.type === 'reasoning') {
      if (j.item.text) events.push({ kind: 'thinking', text: j.item.text });
    } else if (j.item.type) {
      events.push({ kind: 'tool', name: j.item.type });
    }
  }
```

- [ ] **Step 4: Run to verify PASS** — `npx vitest run tests/codex.test.ts` (5 tests); `npx tsc -p tsconfig.json --noEmit` clean (engine still pending — full suite gate comes in Task 3).

- [ ] **Step 5: Commit**

```bash
git add src/adapters/codex.ts tests/codex.test.ts
git commit -m "feat: codex live command lifecycle, exit status, and reasoning events"
```

---

### Task 3: Engine pass-through + console IO

**Files:**
- Modify: `src/engine.ts` (UiEvent union, stepEventSink)
- Modify: `src/io/console.ts`
- Test: `tests/engine-events.test.ts` (new)

- [ ] **Step 1: Write the failing tests** — `tests/engine-events.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { Engine } from '../src/engine.js';
import { openDb } from '../src/db.js';
import type { Provider, RunOpts, StepEvent, StepResult } from '../src/types.js';
import { makeIO, repoDir } from './helpers.js';

/** A provider that replays an exact event script, then resolves. */
class ScriptedProvider implements Provider {
  constructor(
    readonly name: 'claude' | 'codex',
    private readonly events: StepEvent[],
    private readonly finalText = 'done',
  ) {}
  async run(_opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    onEvent?.({ kind: 'session', sessionId: `${this.name}-s1` });
    for (const e of this.events) onEvent?.(e);
    onEvent?.({ kind: 'text', text: this.finalText });
    return { sessionId: `${this.name}-s1`, finalText: this.finalText, inputTokens: 5, outputTokens: 5 };
  }
  resume(): Promise<StepResult> {
    throw new Error('not scripted');
  }
}

const FLOW = { flows: { f: { steps: [{ role: 'go', provider: 'codex' as const }] } }, rules: [] };

describe('engine event mapping', () => {
  it('persists tool detail and thinking, never deltas; forwards all to the UI', async () => {
    const db = openDb(':memory:');
    const io = makeIO();
    const codex = new ScriptedProvider('codex', [
      { kind: 'delta', channel: 'text', text: 'streaming frag' },
      { kind: 'thinking', text: 'pondering the plan' },
      { kind: 'tool', name: 'command', detail: 'npm install' },
      { kind: 'tool-done', name: 'command', detail: 'npm install', ok: true },
      { kind: 'tool-done', name: 'command', detail: 'npm test', ok: false },
    ]);
    const engine = new Engine({ db, config: FLOW, providers: { claude: new ScriptedProvider('claude', []), codex }, io });

    const taskId = await engine.runTask({ flow: 'f', prompt: 'x', repo: repoDir(), tags: [], paths: [] });

    const contents = db.getMessages(taskId).map((m) => m.content);
    expect(contents).toContain('⚙ command: npm install');
    expect(contents).toContain('⚙ npm install → ok');
    expect(contents).toContain('⚙ npm test → FAIL');
    expect(contents).toContain('(thinking) pondering the plan');
    expect(contents.some((c) => c.includes('streaming frag'))).toBe(false); // deltas never persisted

    expect(io.events).toContainEqual({ type: 'delta', sender: 'codex', channel: 'text', text: 'streaming frag' });
    expect(io.events).toContainEqual({ type: 'thinking', sender: 'codex', text: 'pondering the plan' });
    expect(io.events).toContainEqual({ type: 'message', sender: 'codex', kind: 'output', text: '⚙ command: npm install', tone: 'tool' });
    expect(io.events).toContainEqual({ type: 'message', sender: 'codex', kind: 'output', text: '⚙ npm test → FAIL', tone: 'tool-fail' });
    expect(io.events).toContainEqual({ type: 'usage', stepIdx: 0, inputTokens: 5, outputTokens: 5 });
  });
});
```

Note: `makeIO` in tests/helpers.ts types its events array as `UiEvent[]` — no change needed there. FakeProvider does not need changes (it never emits the new kinds).

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run tests/engine-events.test.ts`.

- [ ] **Step 3: Implement in `src/engine.ts`:**
  - `UiEvent` union gains three members and the message member gains `tone`:

```ts
export type UiEvent =
  | { type: 'task'; taskId: number; status: TaskStatus }
  | { type: 'step'; idx: number; role: string; provider: ProviderName; model?: string; status: StepStatus }
  | { type: 'message'; sender: Sender; kind: MessageKind; text: string; tone?: 'tool' | 'tool-fail' }
  | { type: 'delta'; sender: Sender; channel: 'text' | 'thinking'; text: string }
  | { type: 'thinking'; sender: Sender; text: string }
  | { type: 'usage'; stepIdx: number; inputTokens: number; outputTokens: number };
```
  - `stepEventSink(task, step)` (the existing private helper) becomes:

```ts
  private stepEventSink(task: TaskRow, step: StepRow) {
    const { db, io } = this.deps;
    return (e: StepEvent) => {
      if (e.kind === 'session') db.setStepSession(step.id, e.sessionId);
      if (e.kind === 'usage') {
        db.addStepTokens(step.id, e.inputTokens, e.outputTokens);
        io.event({ type: 'usage', stepIdx: step.idx, inputTokens: e.inputTokens, outputTokens: e.outputTokens });
      }
      if (e.kind === 'delta') io.event({ type: 'delta', sender: step.provider, channel: e.channel, text: e.text });
      if (e.kind === 'text') {
        db.addMessage({ taskId: task.id, stepId: step.id, sender: step.provider, kind: 'output', content: e.text });
        io.event({ type: 'message', sender: step.provider, kind: 'output', text: e.text });
      }
      if (e.kind === 'thinking') {
        db.addMessage({ taskId: task.id, stepId: step.id, sender: step.provider, kind: 'output', content: `(thinking) ${e.text}` });
        io.event({ type: 'thinking', sender: step.provider, text: e.text });
      }
      if (e.kind === 'tool') {
        const line = e.detail ? `⚙ ${e.name}: ${e.detail}` : `⚙ ${e.name}`;
        db.addMessage({ taskId: task.id, stepId: step.id, sender: step.provider, kind: 'output', content: line });
        io.event({ type: 'message', sender: step.provider, kind: 'output', text: line, tone: 'tool' });
      }
      if (e.kind === 'tool-done') {
        const line = `⚙ ${e.detail ?? e.name} → ${e.ok ? 'ok' : 'FAIL'}`;
        db.addMessage({ taskId: task.id, stepId: step.id, sender: step.provider, kind: 'output', content: line });
        io.event({ type: 'message', sender: step.provider, kind: 'output', text: line, tone: e.ok ? 'tool' : 'tool-fail' });
      }
    };
  }
```
  (Adapt to the file's actual current shape — read it first; the old inline `[tool]` formatting goes away.)

- [ ] **Step 4: Update `src/io/console.ts`** — `fmt` must handle the new event types: return `null` for `delta`, `thinking`, and `usage` (and `event()` skips null); tool-toned messages print as-is (they already carry the ⚙ line):

```ts
function fmt(e: UiEvent): string | null {
  if (e.type === 'delta' || e.type === 'thinking' || e.type === 'usage') return null;
  if (e.type === 'task') return `── task #${e.taskId}: ${e.status}`;
  if (e.type === 'step') return `── step ${e.idx} [${e.role}] ${e.provider}${e.model ? ':' + e.model : ''} → ${e.status}`;
  const tag = e.kind === 'output' ? '' : ` ${e.kind.toUpperCase()}`;
  return `[${e.sender}]${tag} ${e.text}`;
}
```
and in `event(e)`: `const line = fmt(e); if (line) console.log(line);`

- [ ] **Step 5: Run to verify PASS** — `npx vitest run tests/engine-events.test.ts`; now run the FULL suite `npm test` → ALL green (93 tests); `npx tsc -p tsconfig.json --noEmit` clean; `npm run build` clean (app.tsx still compiles — UiEvent additions are additive; if the TUI's switch needs a case guard tweak to compile, make the minimal change, the real TUI work is Task 5).

- [ ] **Step 6: Commit**

```bash
git add src/engine.ts src/io/console.ts tests/engine-events.test.ts
git commit -m "feat: engine forwards streaming events; tool detail and thinking persisted"
```

---

### Task 4: Live-state helpers

**Files:**
- Create: `src/ui/live.ts`
- Test: `tests/live.test.ts`

- [ ] **Step 1: Write the failing tests** — `tests/live.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { applyEvent, formatTokens, initialLive, spinnerFrame } from '../src/ui/live.js';
import type { UiEvent } from '../src/engine.js';

const delta = (channel: 'text' | 'thinking', text: string): UiEvent => ({ type: 'delta', sender: 'claude', channel, text });

describe('live state', () => {
  it('accumulates deltas into the tail and tracks the channel', () => {
    let s = initialLive();
    s = applyEvent(s, delta('thinking', 'The user '));
    s = applyEvent(s, delta('thinking', 'wants X'));
    expect(s.tail).toBe('The user wants X');
    expect(s.tailChannel).toBe('thinking');
    expect(s.activity).toBe('thinking…');
    s = applyEvent(s, delta('text', 'Here is'));
    expect(s.tail).toBe('Here is'); // channel switch resets the tail
    expect(s.activity).toBe('writing…');
  });

  it('completed messages and thinking clear the tail; tool lines set activity', () => {
    let s = applyEvent(initialLive(), delta('text', 'partial'));
    s = applyEvent(s, { type: 'message', sender: 'claude', kind: 'output', text: 'full message' });
    expect(s.tail).toBe('');
    s = applyEvent(s, { type: 'message', sender: 'codex', kind: 'output', text: '⚙ command: npm install', tone: 'tool' });
    expect(s.activity).toBe('⚙ command: npm install');
    s = applyEvent(s, { type: 'thinking', sender: 'codex', text: 'reasoned' });
    expect(s.tail).toBe('');
  });

  it('estimates tokens from delta chars; reported usage replaces the running estimate', () => {
    let s = initialLive();
    s = applyEvent(s, delta('text', 'x'.repeat(400))); // ~100 tok estimated while streaming
    expect(s.estTokens).toBe(100);
    // the turn's real usage arrives: reported tokens accumulate, delta estimate resets (no double count)
    s = applyEvent(s, { type: 'usage', stepIdx: 0, inputTokens: 0, outputTokens: 900 });
    expect(s.estTokens).toBe(900);
  });

  it('caps the tail length', () => {
    let s = initialLive();
    for (let i = 0; i < 100; i++) s = applyEvent(s, delta('text', 'y'.repeat(100)));
    expect(s.tail.length).toBeLessThanOrEqual(2000);
    expect(s.tail.endsWith('y')).toBe(true); // keeps the END of the stream
  });
});

describe('formatting', () => {
  it('formatTokens', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(2_100)).toBe('2.1k');
    expect(formatTokens(48_944)).toBe('48.9k');
  });
  it('spinnerFrame cycles', () => {
    expect(spinnerFrame(0)).not.toBe(spinnerFrame(1));
    expect(spinnerFrame(0)).toBe(spinnerFrame(10)); // 10 frames
  });
});
```

- [ ] **Step 2: Run to verify FAIL.**

- [ ] **Step 3: Write `src/ui/live.ts`:**

```ts
import type { UiEvent } from '../engine.js';

export interface LiveState {
  tail: string;                          // in-progress streamed text (end-capped)
  tailChannel: 'text' | 'thinking' | null;
  activity: string;                      // spinner label: tool line or thinking…/writing…
  deltaChars: number;                    // chars streamed since last usage report
  reportedTokens: number;                // output tokens reported by usage events
  estTokens: number;                     // reportedTokens + deltaChars/4
}

const TAIL_CAP = 2000;
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function initialLive(): LiveState {
  return { tail: '', tailChannel: null, activity: 'working…', deltaChars: 0, reportedTokens: 0, estTokens: 0 };
}

function withEstimate(s: LiveState): LiveState {
  return { ...s, estTokens: s.reportedTokens + Math.round(s.deltaChars / 4) };
}

/** Folds a UiEvent into the live view-state. Pure. */
export function applyEvent(s: LiveState, e: UiEvent): LiveState {
  if (e.type === 'delta') {
    const tail = (e.channel === s.tailChannel ? s.tail : '') + e.text;
    return withEstimate({
      ...s,
      tail: tail.length > TAIL_CAP ? tail.slice(-TAIL_CAP) : tail,
      tailChannel: e.channel,
      activity: e.channel === 'thinking' ? 'thinking…' : 'writing…',
      deltaChars: s.deltaChars + e.text.length,
    });
  }
  if (e.type === 'message') {
    if (e.tone === 'tool' || e.tone === 'tool-fail') return { ...s, activity: e.text };
    return { ...s, tail: '', tailChannel: null }; // completed message replaces the live tail
  }
  if (e.type === 'thinking') return { ...s, tail: '', tailChannel: null };
  if (e.type === 'usage') {
    return withEstimate({ ...s, reportedTokens: s.reportedTokens + e.outputTokens, deltaChars: 0 });
  }
  if (e.type === 'step') return { ...initialLive(), reportedTokens: s.reportedTokens };
  return s;
}

export function formatTokens(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`;
}

export function spinnerFrame(tick: number): string {
  return FRAMES[tick % FRAMES.length];
}
```

- [ ] **Step 4: Run to verify PASS** — `npx vitest run tests/live.test.ts` (6 tests); `npm test` green; `npx tsc -p tsconfig.json --noEmit` clean.

- [ ] **Step 5: Commit**

```bash
git add src/ui/live.ts tests/live.test.ts
git commit -m "feat: pure live-state helpers for the streaming TUI"
```

---

### Task 5: TUI overhaul

**Files:**
- Modify: `src/ui/app.tsx` (transcript/status/layout; gate logic unchanged)

- [ ] **Step 1: Rework `src/ui/app.tsx`.** Read the current file first; keep `createTuiIO`, the gate machinery (PendingGate, settle, useInput gate keys, $EDITOR), and the buffering exactly as they are. Replace the view state + rendering with:

```tsx
// New/changed state inside App:
const [live, setLive] = useState(initialLive());
const [stepStart, setStepStart] = useState<number | null>(null);
const [stepTokens, setStepTokens] = useState<Record<number, number>>({});
const [tick, setTick] = useState(0);
const running = taskStatus === 'running' && stepStart !== null;

// In the subscribe onEvent handler, ADD (existing task/step/message handling stays):
setLive((prev) => applyEvent(prev, e));
if (e.type === 'step' && e.status === 'running') setStepStart(Date.now());
if (e.type === 'step' && e.status !== 'running') setStepStart(null);
if (e.type === 'usage')
  setStepTokens((prev) => ({ ...prev, [e.stepIdx]: (prev[e.stepIdx] ?? 0) + e.inputTokens + e.outputTokens }));
if (e.type === 'thinking')
  setMessages((prev) => [...prev.slice(-200), { sender: e.sender, kind: 'thinking', text: e.text }]);
// 'delta' events update only `live` (no messages entry)

// Spinner timer:
useEffect(() => {
  if (!running) return;
  const t = setInterval(() => setTick((n) => n + 1), 120);
  return () => clearInterval(t);
}, [running]);
```

MsgView gains `tone?: string` (set from message events) and kind can be 'thinking'. Render:

```tsx
const SENDER_COLOR: Record<string, string> = { claude: 'yellow', codex: 'cyan', user: 'magenta', system: 'gray' };

function line(m: MsgView, i: number) {
  if (m.kind === 'thinking')
    return (
      <Text key={i} dimColor italic wrap="wrap">
        ∴ {m.text}
      </Text>
    );
  if (m.tone === 'tool' || m.tone === 'tool-fail')
    return (
      <Text key={i} dimColor color={m.tone === 'tool-fail' ? 'red' : undefined} wrap="wrap">
        {m.text}
      </Text>
    );
  return (
    <Text key={i} color={m.kind === 'question' ? 'yellow' : m.kind === 'answer' ? 'green' : undefined} wrap="wrap">
      <Text color={SENDER_COLOR[m.sender]} bold>[{m.sender}]</Text>
      {m.kind !== 'output' ? ` ${m.kind.toUpperCase()}` : ''} {m.text}
    </Text>
  );
}
```

Layout (uses `useStdout` for full height):

```tsx
const { stdout } = useStdout();
const totalRows = stdout?.rows ?? 40;
// progress pane: steps + title + border; controls: ~4; the transcript gets the rest
const transcriptRows = Math.max(8, totalRows - steps.length - 10);

<Box flexDirection="column">
  {/* progress pane: each step row gains tokens */}
  <Box borderStyle="round" flexDirection="column" paddingX={1}>
    <Text bold>orca — task: {taskStatus}</Text>
    {steps.map((s) => (
      <Text key={s.idx}>
        {statusIcon(s.status)} {s.role.padEnd(10)} <Text color={SENDER_COLOR[s.provider]}>{s.provider}{s.model ? `:${s.model}` : ''}</Text> — {s.status}
        {stepTokens[s.idx] ? <Text dimColor> ({formatTokens(stepTokens[s.idx])} tok)</Text> : null}
      </Text>
    ))}
  </Box>

  {/* transcript: bottom-anchored, wrapping, fills the screen */}
  <Box borderStyle="round" flexDirection="column" paddingX={1} height={transcriptRows} overflow="hidden" justifyContent="flex-end">
    {messages.slice(-Math.max(10, transcriptRows)).map(line)}
    {live.tail !== '' && (
      <Text dimColor italic={live.tailChannel === 'thinking'} wrap="wrap">
        {live.tailChannel === 'thinking' ? '∴ ' : ''}{live.tail}▌
      </Text>
    )}
  </Box>

  {/* status / controls */}
  <Box borderStyle="round" paddingX={1} flexDirection="column">
    {gate ? (
      /* existing gate UI unchanged */
    ) : running ? (
      <Text>
        <Text color="green">{spinnerFrame(tick)}</Text> {currentProvider()} · {live.activity}{' '}
        <Text dimColor>
          ({Math.floor((Date.now() - (stepStart ?? Date.now())) / 1000)}s · ~{formatTokens(live.estTokens)} tok)
        </Text>
      </Text>
    ) : (
      <Text dimColor>idle</Text>
    )}
  </Box>
</Box>
```

`currentProvider()` = the provider of the step whose status is 'running' (from `steps`), fallback ''. Import `applyEvent, formatTokens, initialLive, spinnerFrame` from './live.js' and `useStdout` from 'ink'.

- [ ] **Step 2: Gates** — `npm run build && npm test && npx tsc -p tsconfig.json --noEmit` all green.

- [ ] **Step 3: Manual smoke (real CLI, haiku — approved).** Non-gated single-step flow:

```bash
rm -rf /tmp/orca-live-demo && mkdir -p /tmp/orca-live-demo/.orca
printf 'flows:\n  quick:\n    steps:\n      - role: plan\n        provider: claude\n        model: haiku\n' > /tmp/orca-live-demo/.orca/flows.yaml
cd /tmp/orca-live-demo && node /Users/manmindersingh/Desktop/exp-01/talk-walk/dist/bin.js run quick "plan a tiny hello-world script" 2>&1 | tail -30
```
Expected: output shows ∴ thinking fragments and/or streamed text in frames, ⚙ tool lines with file paths, spinner glyphs in captured frames, final `task #1: done`, exit 0. Also verify `orca show 1 --repo /tmp/orca-live-demo` includes `⚙ Write: …plan.md` style lines and `(thinking)` lines.

- [ ] **Step 4: Commit**

```bash
git add src/ui/app.tsx
git commit -m "feat: live streaming TUI — spinner, live tail, colors, full-height transcript"
```

---

### Task 6: README + finish

- [ ] **Step 1:** In README.md's feature intro (first paragraph under `# orca`), append the sentence: `The TUI streams everything live — word-by-word output and thinking from claude, per-action narration and live command activity from codex.`
- [ ] **Step 2:** Full gates green (`npm test && npm run build && npx tsc -p tsconfig.json --noEmit`).
- [ ] **Step 3:** Commit `docs: note live streaming in README`.

---

## Self-Review Notes (already applied)

- **Spec coverage:** §1 events → Task 1 step 1; §2 claude → Task 1; §3 codex → Task 2; §4 engine/persistence → Task 3; §5 TUI visuals (colors/tail/spinner/layout/tokens) → Tasks 4–5; §6 console → Task 3 step 4; testing matrix → per-task tests incl. real fixtures, live.ts pure tests, manual streaming smoke.
- **Type consistency:** `StepEvent` (T1) consumed by T2/T3; `UiEvent` additions (T3) consumed by T4 (`applyEvent`) and T5; `LiveState`/`formatTokens`/`spinnerFrame` (T4) used in T5.
- **Cross-task gating:** full-suite gates intentionally deferred to Task 3 (T1's StepEvent change makes codex/engine type-fail until T2/T3 land); per-file vitest + tsc checks gate T1/T2.
- **Token-estimate test semantics:** the third live test documents that `usage` adds reported output tokens and RESETS deltaChars (so estimates do not double-count streamed text once reported).
```
