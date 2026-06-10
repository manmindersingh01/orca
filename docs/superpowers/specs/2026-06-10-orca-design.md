# Orca — Cross-Subscription AI Coding Orchestrator (Design)

Date: 2026-06-10
Status: Approved (brainstorming complete)

## Problem

The user holds two AI coding subscriptions (Claude Code via Anthropic, Codex via
ChatGPT) and wants to combine them per task: e.g. plan with Claude Opus, execute
with Codex, review with Claude Sonnet — or any other arrangement — with
deterministic rules like "backend code is always executed by Sonnet." Today each
tool is a silo; there is no way to hand work between them, let them talk to each
other, or see one task's lifecycle across both.

## Goals

- Define named **flows** (sequences of steps) that route each step to a chosen
  provider + model.
- Deterministic **routing rules** that override a step's provider/model based on
  step role, file-path globs, or task tags.
- **Cross-provider dialogue**: an executing provider can ask the planning
  provider questions; the exchange is automatic (capped), persisted, and visible.
- A clear **TUI** showing flow progress, live output, the inter-provider Q&A
  thread, and user controls (gates, manual answers, overrides).
- Full **persistence** (SQLite): tasks, steps, messages, engine events; runs are
  crash-resumable and replayable.
- Uses **subscription auth** (the official CLIs), never API keys.

## Non-Goals (v1)

- Providers beyond Claude Code and Codex (adapter interface leaves the door open).
- AI-classifier routing (rules are deterministic; classifier could be a later
  fallback).
- Parallel step execution, web dashboard, cross-subscription cost analytics.

## Architecture (chosen: headless CLI orchestration)

A Node/TypeScript application with an Ink TUI. Provider adapters drive the
official CLIs in headless JSON-streaming mode:

- **claude adapter**: `claude -p <prompt> --output-format stream-json
  --model <opus|sonnet|haiku> --permission-mode acceptEdits`; session continuity
  via `--resume <session-id>`.
- **codex adapter**: `codex exec --json` with sandbox `workspace-write`;
  continuity via `codex exec resume <session-id>`.

Rationale: subscription billing for free, the CLIs own tool
execution/permissions/sandboxing, and the pattern is already proven by the
sibling Tribunal project. Alternatives considered: SDK integration (Claude Agent
SDK + Codex SDK — more control, more effort, weaker subscription-auth story) and
PTY puppeteering of the interactive TUIs (rejected: fragile). The adapter
interface is the seam allowing a per-provider move to SDKs later.

## Core Concepts

- **Provider** — adapter that can run/resume a step (`claude`, `codex`).
- **Flow** — named sequence of steps in config. Global `~/.orca/flows.yaml`,
  overridden by per-project `.orca/flows.yaml`. Each step declares: `role`
  (plan / execute / review / custom), `provider`, `model`, `gate` (pause for
  user approval), `qa` (which prior step it may interrogate, max rounds).
- **Routing rule** — deterministic override evaluated when a step starts.
  Match on: step role, file-path globs, explicit task tags. First matching rule
  wins; otherwise the step's declared provider/model holds. Path globs are
  matched against a known path set, in priority order: paths passed at run time
  (`orca run … --paths "server/**"`), else a `## Files` list in the preceding
  step's artifact (the plan template asks the planner to emit one). If neither
  exists, path-based rules simply don't match — no guessing.
- **Task** — one run of a flow against a repo. Owns workspace dir
  `.orca/tasks/<id>/` (artifacts: `plan.md`, `report.md`, step logs) and rows in
  SQLite.

### Example config

```yaml
flows:
  plan-claude-exec-codex:
    steps:
      - role: plan
        provider: claude
        model: opus
        gate: true
      - role: execute
        provider: codex
        qa: { ask: plan, max_rounds: 3 }
      - role: review
        provider: claude
        model: sonnet

rules:
  - match: { role: execute, paths: ["server/**", "api/**"] }
    use: { provider: claude, model: sonnet }
  - match: { tags: [frontend] }
    use: { provider: codex }
```

Inline overrides at run time:
`orca run plan-claude-exec-codex "task..." --step execute=claude:sonnet`.

## Provider Adapter Interface

```ts
interface Provider {
  startStep(opts: { prompt; model; cwd; permissionMode }): StepHandle
  resume(sessionId: string, prompt: string): StepHandle
}
// StepHandle streams events: text deltas, tool uses, token usage, done/error.
```

## Execution Engine

A per-task state machine: `pending → running(step k) → gated → running(step
k+1) → … → done | failed`. Every transition is persisted to SQLite **before**
acting, so a crash or Ctrl-C resumes cleanly via `orca resume <task>`.

Each role has a prompt template. Handoff is via **artifact files**: e.g. the
execute template says "Read `.orca/tasks/<id>/plan.md`. Implement it. If
anything is ambiguous or contradictory, emit `QUESTION: …` instead of guessing."

## Cross-Provider Q&A Loop

1. The engine watches the executor's stream for the structured `QUESTION:`
   marker (enforced by the prompt template).
2. On a question: executor pauses (its session stays resumable), the question is
   persisted to `messages` and shown live in the TUI.
3. The **planner's session is resumed** with the question ("Answer concretely;
   update plan.md if the plan itself needs amending").
4. The answer is persisted; the executor's session is resumed with it.
5. Loop until the executor proceeds or `max_rounds` (default 3) is hit — then
   the task gates to the user instead of looping.
6. The user can interject at any time: answer the question themselves, edit the
   artifact, or redirect.

Both sides are resumed sessions, so the planner retains full planning context
and the executor retains in-progress work — a genuine conversation, not
stateless prompt-passing.

## Persistence (SQLite via better-sqlite3, `.orca/orca.db`)

- `tasks` — id, flow, prompt, repo path, status, timestamps.
- `steps` — task_id, index, role, provider, model (as resolved by routing),
  session_id, status, artifact paths, token usage.
- `messages` — task_id, step_id, `from` (claude/codex/user/system), `kind`
  (output / question / answer / gate-note), content, timestamp. The Q&A thread
  is `kind IN (question, answer)` ordered by time.
- `events` — low-level engine transitions for crash recovery and debugging.

`orca history` lists past tasks; `orca show <task>` replays a run including the
full inter-provider dialogue; `--json` flags for scripting.

## TUI (Ink)

One screen, three zones:

- **Top — flow progress:** each step with its *resolved* provider/model (so
  routing-rule hits are visible), status, artifacts, token usage.
- **Middle — live transcript:** interleaved provider output with Q&A exchanges
  highlighted; scrollback backed by SQLite.
- **Bottom — controls:** `(a)nswer yourself, (e)dit artifact, (s)kip step,
  (p)ause, (q)uit`. At a gate this zone becomes an input box: approve, open the
  artifact in `$EDITOR`, or type feedback routed to the gated step's provider.

Escape hatches: `orca run --no-ui` (plain streaming logs) and
`orca history --json`.

## Error Handling

- **CLI crash / non-zero exit:** step marked `failed` with stderr captured; task
  gates. User chooses: retry (fresh session), retry rerouted
  (`orca retry --step execute --use claude:sonnet`), or abort. No silent
  automatic retries.
- **Orchestrator crash / Ctrl-C:** transitions persisted-before-acting +
  resumable provider sessions ⇒ `orca resume <task>` continues exactly where it
  stopped, including mid-Q&A.
- **Quota / rate-limit:** detected from CLI output and surfaced explicitly;
  never auto-reroutes between paid subscriptions without user consent.
- **Q&A runaway:** per-step round cap, then gate to user.
- **Headless-flag drift:** `orca doctor` verifies both CLIs exist, are
  authenticated, and emit the expected JSON shape.

## Testing

- **Unit:** routing-rule resolution, flow config parsing/validation, engine
  state machine (fake providers), `QUESTION:` marker parsing.
- **Integration:** a `FakeProvider` replaying scripted JSON event streams —
  full task runs with zero subscription token usage.
- **Smoke (opt-in):** one real-CLI run in a throwaway repo.

## v1 Scope

**In:** claude + codex adapters; flows + rules config; engine with gates and
Q&A loop; SQLite persistence; `run`, `resume`, `retry`, `history`, `show`,
`doctor`; the TUI; `--no-ui` mode.

**Out:** everything in Non-Goals above.

## Open Decisions Resolved During Brainstorming

- Usage model: flows defined in config, executed inside an interactive session
  the user can steer (gates, manual answers, overrides).
- Routing: deterministic rules only (role / globs / tags), no AI classifier.
- Handoff: artifact files (+ optional per-step approval gates).
- Q&A: automatic with a round cap; gates to the user when the cap is hit.
- UI: full Ink TUI.
- Providers: Claude Code + Codex only, behind an adapter interface.
- Architecture: headless CLI orchestration (Approach A).
