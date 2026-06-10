# Orca — Live Streaming TUI (Design)

Date: 2026-06-10
Status: Approved (user: stream everything from BOTH providers, proper coloring/fonts, include thinking)
Builds on: v1 + wizard (merged)

## Problem

The run TUI is static and uninformative: tool calls render as bare names
(`[tool] Bash`, `[tool] command_execution`), there is no indication of live
activity (no spinner, elapsed time, or progress), agent text appears only when
a whole turn finishes, long lines truncate with `…`, and most of the screen is
empty. The user wants a Claude-Code-like experience: everything both agents do
streams live, with thinking visible and clear visual hierarchy.

## Verified CLI capabilities (probed 2026-06-10; fixtures in plan)

- **claude**: `--include-partial-messages` (with stream-json) adds
  `{"type":"stream_event","event":{...}}` records: `content_block_delta` with
  `text_delta`/`thinking_delta` fragments, `content_block_start` (incl.
  tool_use), `message_start`; plus `{"type":"system","subtype":"status"}` and
  `thinking_tokens` estimate events. Full assistant messages still arrive as
  before (dedupe responsibility is the UI's).
- **codex**: `--json` emits `item.started` for command_execution with the full
  command string and `item.completed` with `aggregated_output` + `exit_code`;
  `agent_message` items arrive complete per message (codex narrates between
  actions, so a turn yields several messages). No word-level deltas exist in
  codex's JSON mode — message-level is the best available; `reasoning` items
  (when emitted) carry `text`.

## Design

### 1. Event vocabulary (src/types.ts)

`StepEvent` gains/changes:

```ts
| { kind: 'delta'; channel: 'text' | 'thinking'; text: string }  // streaming fragment
| { kind: 'text'; text: string }                                  // completed message (existing)
| { kind: 'thinking'; text: string }                              // completed reasoning block (codex reasoning items)
| { kind: 'tool'; name: string; detail?: string }                 // tool/command START, human-readable detail
| { kind: 'tool-done'; name: string; detail?: string; ok: boolean } // command finished (codex exit_code)
```

(`session`/`usage`/`error` unchanged.)

### 2. Claude adapter

- Add `--include-partial-messages` to the headless flags.
- Parse `stream_event`: `content_block_delta` → `delta` events
  (`text_delta`→channel text, `thinking_delta`→channel thinking). Other
  stream_event subtypes ignored.
- The existing full `assistant` message handling stays (it is the authoritative
  completed message): `text` events as today; `tool_use` content now emits
  `tool` with detail extracted from input: Bash→`input.command`,
  Edit/Write/Read/NotebookEdit→`input.file_path`, Task→`input.description`,
  otherwise a compact one-line JSON of input (truncated ~120 chars).
- No tool-done events from claude (its stream has no tool-result-with-exit
  shape worth mining in v1).

### 3. Codex adapter

- `item.started` (command_execution) → `tool` `{name:'command', detail: item.command}`.
- `item.completed` command_execution → `tool-done` `{name:'command', detail:
  item.command, ok: item.exit_code === 0}`.
- `item.completed` agent_message → `text` (existing; also still sets finalText).
- `item.completed` reasoning (when present, `item.text`) → `thinking`.
- Other item types → `tool` with `name: item.type` (as today, minus reasoning).

### 4. Engine pass-through & persistence

`stepEventSink` mapping:
- `delta` → forward to io only (`UiEvent {type:'delta', sender, channel, text}`);
  never persisted (noise).
- `tool` → persist message kind 'output' content `⚙ <name>: <detail>` (or bare
  name) + forward; `tool-done` → forward only as a delta-style status update
  plus persist `⚙ <detail> → exit ok|FAIL` line.
- `thinking` → persist kind 'output' content prefixed `(thinking) ` + forward
  as its own UiEvent type so the TUI can dim it.
- `text`/`usage`/`session`/`error` unchanged.

`UiEvent` gains `{ type: 'delta'; sender; channel; text }` and
`{ type: 'thinking'; sender; text }`; the message UiEvent gains optional
`tone: 'tool' | 'tool-fail'` so renderers can style without re-parsing.

### 5. TUI (src/ui/app.tsx) — visual spec

- **Layout**: progress pane (top, auto height) · transcript (flexGrow — fills
  the terminal) · live tail + controls (bottom). Lines wrap (`wrap="wrap"`),
  no truncation.
- **Colors**: claude = yellow sender tag, codex = cyan; tool lines dim with a
  `⚙` glyph (red `✗` suffix on tool-fail); thinking dim italic with `∴` prefix;
  questions yellow / answers green (existing); user messages magenta.
- **Live tail** (the Claude-Code feel): while a step runs, the bottom of the
  transcript shows the in-progress stream — accumulated `delta` text (gray;
  thinking deltas dim italic), capped at the last ~6 wrapped lines. When the
  completed `text`/`thinking` event for that turn arrives, the tail clears and
  the permanent message is appended (no duplication).
- **Spinner/status line**: animated frames (braille ⠋⠙⠹… at ~120ms) with:
  provider, current activity (last tool detail or "thinking…"/"writing…"
  derived from the latest delta channel), elapsed seconds since step start,
  and a live token estimate (chars-of-deltas/4 + last persisted usage):
  `⠹ codex · $ npm install express — 34s · ~2.1k tok`. Hidden when gated/idle.
- **Progress pane**: per-step token counts (from usage events) appended to each
  step row: `✔ plan claude:haiku — done (1.9k tok)`.
- Timer via `useEffect` interval; unmount-safe.

### 6. Console IO (--no-ui)

Tool lines print with detail and `tool-done` prints exit status; deltas and
thinking are NOT printed (logs stay readable); everything else as today.

### 7. Out of scope

- Word-level deltas for codex (CLI doesn't offer them in --json).
- Scrollback/paging, mouse, per-tool result bodies in the TUI (in SQLite via
  `orca show` where persisted).

## Testing

- Adapter tests with REAL captured fixtures (in the plan): claude stream_event
  deltas (text + thinking) → delta events; tool_use detail extraction per tool;
  codex item.started/completed command → tool/tool-done with ok flag; codex
  reasoning → thinking.
- Engine: tool detail persisted as `⚙` output messages; deltas not persisted;
  thinking persisted with prefix.
- TUI: live-tail/spinner logic extracted into a small pure helper module
  (`src/ui/live.ts`: tail accumulation/clear rules, activity-label derivation,
  token estimate) with unit tests; Ink rendering verified by a real-CLI manual
  smoke (claude haiku step — expect visible word-by-word streaming).
