# Orca — Session-Start Flow Wizard & Custom Step Instructions (Design)

Date: 2026-06-10
Status: Approved (brainstorming complete)
Builds on: `2026-06-10-orca-design.md` (v1, merged)

## Problem

In v1, what a step does is fixed by its role's built-in prompt template
(plan / execute / review), and flows must be authored in `flows.yaml` before
running. The user wants to define everything at the start of a session: build
a flow interactively — steps, providers, models, and each step's instructions
— and run it immediately, without editing YAML.

## Goals

- **Custom step instructions**: a per-step `prompt` field that replaces the
  built-in role template, available both in YAML and in the wizard.
- **Session-start wizard**: a full Ink form UI (`orca new`, also reached by
  `orca run` with no flow name) to define a flow's steps interactively and run
  it immediately.
- **Throwaway flows that still resume**: wizard flows are used for the one run
  and not saved; `resume`/`history`/`show` must still work for them.

## Non-Goals

- Saving wizard output to `flows.yaml` (saving stays a manual YAML edit).
- Custom output artifacts / explicit artifact inputs per step (deferred; the
  built-in role conventions stand).
- Editing an existing named flow in the wizard.

## Design

### 1. Custom instructions (`prompt` field)

`StepDef` gains `prompt?: string`.

- When set, `buildStepPrompt` uses it as the instruction body INSTEAD of the
  role template, and appends what the engine owns regardless:
  - `Original task: <taskPrompt>`
  - `Shared artifacts live in <taskDirRel>/.`
  - the `QUESTION:` protocol block, when the step has `qa` configured.
- The `role` keeps its other jobs unchanged: routing-rule matching, Q&A
  targeting (`qa.ask` names a role), display labels, and artifact enforcement —
  a step whose role is `plan`/`review` must still produce plan.md/review.md
  even with custom instructions.
- Valid in YAML directly (config schema gains the optional string field).

### 2. Flow snapshots (resume for unsaved flows)

- `tasks` table gains a `flow_json TEXT` column: the full `FlowDef` serialized
  at `runTask` time.
- `NewTaskOpts` gains `flowDef?: FlowDef`. When present (wizard), it is used
  directly and `flow` is the display name `(wizard)`. When absent, the flow is
  resolved from config as today — and still snapshotted.
- `resumeTask` reads the snapshot (parsed and validated with the same zod step
  schema as config). Rows without a usable snapshot (legacy, or corrupt JSON)
  fall back to the config lookup; if the flow name is missing there too, a
  clear one-line error names the task id. Consequence: editing `flows.yaml`
  mid-task can no longer corrupt an in-flight run (latent v1 bug, fixed by
  this design).

### 3. Wizard UX (Ink)

Launch: `orca new`, or `orca run` invoked with no flow argument. Three screens
in one Ink app; on completion the wizard unmounts and the standard run TUI
takes over in the same process.

**Screen 1 — Flow hub.** List of defined steps (`role provider:model [gate]
[qa→target ×N] [custom prompt]`), cursor with ↑/↓. Keys: `a` add step,
`e` edit selected, `d` delete selected, `enter` continue (requires ≥1 step),
`q` cancel (exit 0, nothing run).

**Screen 2 — Step editor.** Vertical field list, focus cycled with ↑/↓ or Tab:

| Field | Control | Rules |
|---|---|---|
| role | text input | required, unique within the flow |
| provider | ←/→ toggle claude/codex | required |
| model | text input | empty = provider default |
| instructions | inline one-line preview; `e` opens `$EDITOR` (raw-mode suspend/restore, as the gate UI does) | empty = built-in role template |
| gate | y/n toggle | — |
| ask (Q&A target) | ←/→ cycles none + roles of EARLIER steps only | valid by construction |
| max rounds | number input, shown when ask ≠ none | positive int, default 3 |

`ctrl+s` (or Enter past the last field) saves to the hub; `esc` discards edits.

**Screen 3 — Task & go.** Task prompt text input. Enter → wizard unmounts,
`engine.runTask({ flowDef, flow: '(wizard)', prompt, repo, tags: [],
paths: [] })` runs in the existing run TUI. The flow is not persisted anywhere
except the task's snapshot.

### 4. Architecture

- `src/ui/wizard-state.ts` — pure reducer + types: wizard state (steps, cursor,
  edit buffer, screen), actions (addStep, editStep, deleteStep, setField,
  save, …), field-level validation (duplicate role, provider enum), qa-target
  option derivation (earlier steps only). No React, fully unit-testable.
- `src/ui/wizard.tsx` — Ink shell rendering the reducer state; resolves a
  Promise with `{ flowDef, taskPrompt } | null` (null = cancelled).
- `src/config.ts` — step zod schema gains `prompt`; the step/flow schemas are
  exported for reuse by snapshot parsing (and wizard validation stays aligned
  by construction since the wizard builds `StepDef` objects).
- `src/cli.ts` — `new` command; `run` without a flow argument routes to the
  wizard (only when stdin is a TTY; otherwise a clear error).
- `src/db.ts` — `flow_json` column (added to CREATE TABLE; existing dbs from
  v1 get it via `ALTER TABLE ... ADD COLUMN` guarded by a pragma check).
- `src/engine.ts` — snapshot write in `runTask`, snapshot read in `resumeTask`,
  `flowDef` in `NewTaskOpts`, custom-prompt passthrough (via prompts.ts).

### 5. Error handling

- Wizard: field validation inline (duplicate role, empty role); `enter` on an
  empty flow does nothing but show a hint; `q`/cancel exits cleanly.
- Non-TTY `orca new` → `orca: the wizard needs an interactive terminal` exit 1.
- Corrupt/missing `flow_json` on resume → fall back to config lookup; if that
  also fails, one-line error naming the task id.
- `$EDITOR` failures during instruction editing are non-fatal (gate-UI
  pattern: best-effort, field keeps its previous value).

### 6. Testing

- `wizard-state` reducer: add/edit/delete, role-uniqueness rejection, qa-target
  options derived from earlier steps only, save produces a valid `FlowDef`.
- `prompts`: custom prompt replaces template body; task/artifact context and
  QA protocol still appended; built-in templates unchanged when `prompt`
  absent.
- `config`: `prompt:` field accepted; existing validations intact.
- `db`: `flow_json` round-trip; ALTER-TABLE migration path on a v1-shaped db.
- `engine`: runTask snapshots; resumeTask resumes a task whose flow name is
  absent from config (the throwaway-flow case); legacy row fallback.
- Ink shell: manual smoke run (like v1's TUI verification); no component tests.
