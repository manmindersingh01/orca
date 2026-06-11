<div align="center">

# 🐋 orca

**The cross-subscription AI coding orchestrator.**

Route planning to Claude, execution to Codex — or any arrangement you want.
Let your AI agents talk to each other. Keep every conversation.

[![CI](https://github.com/manmindersingh01/orca/actions/workflows/ci.yml/badge.svg)](https://github.com/manmindersingh01/orca/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](package.json)
[![Tests](https://img.shields.io/badge/tests-117%20passing-success)](tests)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](tsconfig.json)

</div>

---

You pay for **Claude Code** and **Codex**. Each is brilliant alone — but they can't hand work to each other, ask each other questions, or split a task by strength. orca sits above both CLIs and conducts them:

```
╭──────────────────────────────────────────────────────────────╮
│ orca — task: running                                         │
│ ✔ plan      claude:opus   — done   (12.3k tok)               │
│ ▶ execute   codex         — running                          │
╰──────────────────────────────────────────────────────────────╯
  ∴ The plan leaves the rate-limit key strategy open…
  [codex] QUESTION: per-IP or per-API-key?
  [claude] ANSWER: Per API key — see plan §3; IPs rotate behind the LB.
  ⚙ command: npm install express-rate-limit → ok
╭──────────────────────────────────────────────────────────────╮
│ ⠼ codex · writing… (34s · ~2.1k tok)                         │
╰──────────────────────────────────────────────────────────────╯
```

That `QUESTION:` exchange is real: the executor hit an ambiguity, orca woke the planner's **original session** (full context intact), got a decision, and the executor continued — automatically, capped, and fully recorded.

## ✨ Features

- **🔀 Flows** — declare multi-step pipelines (`plan → execute → review`), pin each step to a provider and model
- **🧭 Deterministic routing** — rules like *"anything touching `server/**` executes on Claude Sonnet"* (role / path-glob / tag matching, first match wins)
- **💬 Cross-provider Q&A** — an executing agent can interrogate the planning agent through resumed sessions; capped rounds, then it escalates to you
- **🚦 Approval gates** — pause after any step; approve, send feedback (the agent revises in-session), edit the artifact in `$EDITOR`, or abort
- **📡 Live streaming TUI** — word-by-word output *and thinking* from Claude, per-action narration and live command activity from Codex; spinner with elapsed time and token counts; native terminal scrollback
- **🧙 Session-start wizard** — `orca new` builds a one-off flow interactively: steps, providers, models, your own instructions per step
- **🔁 Iterate forever** — `orca continue <task> "actually, change X"` re-opens a finished task's agent session with full context
- **💾 Crash-proof** — every transition persists to SQLite *before* it happens; `orca resume` picks up mid-task, even mid-conversation
- **🔐 Subscription auth** — drives the official `claude` and `codex` CLIs; your existing logins, no API keys

## 🏗️ How it works

```mermaid
flowchart LR
    subgraph You
        CLI["orca run / new / continue"]
        TUI["Live TUI<br/>gates · spinner · stream"]
    end

    subgraph orca
        W["Wizard"] --> E
        E["Engine<br/>state machine"]
        R["Router<br/>role / paths / tags"]
        P["Prompt builder<br/>role templates · scoping"]
        DB[("SQLite<br/>tasks · steps · messages")]
        E <--> R
        E <--> P
        E <--> DB
    end

    subgraph Providers
        CA["Claude adapter<br/>claude -p · stream-json"]
        CX["Codex adapter<br/>codex exec · JSONL"]
    end

    CLI --> E
    E <--> TUI
    E <--> CA
    E <--> CX
    CA <--> CC(("Claude Code CLI<br/>your subscription"))
    CX <--> XC(("Codex CLI<br/>your subscription"))
```

Every step is **persist-first**: the engine writes its intent to SQLite before spawning anything, so a crash at any point resumes exactly where it stopped. Handoffs between steps go through **artifact files** (`plan.md`, `review.md`) that you can read and edit at gates.

### The cross-provider conversation

```mermaid
sequenceDiagram
    actor U as You
    participant O as orca engine
    participant C as Claude (plan)
    participant X as Codex (execute)

    U->>O: orca run plan-exec "add rate limiting"
    O->>C: plan prompt
    C-->>O: writes plan.md
    O->>U: 🚦 gate — approve the plan?
    U-->>O: approve (or feedback → Claude revises)
    O->>X: execute (reads plan.md)
    X-->>O: QUESTION: per-IP or per-key?
    Note over O: round 1 of N (capped)
    O->>C: resume planning session + question
    C-->>O: answer (updates plan.md if needed)
    O->>X: resume executor session + answer
    X-->>O: implemented ✅
    O->>U: task done — full transcript in SQLite
```

### Task lifecycle

```mermaid
stateDiagram-v2
    [*] --> running
    running --> gated: gate / question cap / failure
    gated --> running: approve · answer · retry (reroute)
    running --> done: all steps complete
    gated --> aborted: quit
    gated --> failed: give up
    done --> running: orca continue "feedback"
    failed --> running: orca resume / retry
```

## 🚀 Quickstart

**Prerequisites:** Node ≥ 20, plus the [`claude`](https://claude.com/claude-code) and [`codex`](https://github.com/openai/codex) CLIs installed and logged in.

```bash
git clone https://github.com/manmindersingh01/orca.git
cd orca && npm install && npm run build && npm link

orca doctor          # ✔ claude binary · ✔ codex binary
orca doctor --live   # optional: one tiny prompt through each provider
```

Drop a flow into your project:

```yaml
# <your-repo>/.orca/flows.yaml   (or ~/.orca/flows.yaml for global flows)
flows:
  plan-claude-exec-codex:
    steps:
      - role: plan
        provider: claude
        model: opus
        gate: true                          # pause for your approval
      - role: execute
        provider: codex
        qa: { ask: plan, max_rounds: 3 }    # may interrogate the planner

rules:
  - match: { role: execute, paths: ["server/**", "api/**"] }
    use: { provider: claude, model: sonnet }   # backend code → Sonnet
  - match: { tags: [frontend] }
    use: { provider: codex }
```

Run it:

```bash
orca run plan-claude-exec-codex "add rate limiting to the API"
```

Or skip the YAML entirely and define a flow at session start:

```bash
orca new
```

## 🛠️ Commands

| Command | What it does |
|---|---|
| `orca run <flow> "<task>"` | Run a named flow (`--tag`, `--path`, `--step role=provider:model`, `--no-ui`) |
| `orca new` | Interactive wizard: define steps, providers, instructions — then run |
| `orca continue <id> "<feedback>"` | Re-open a finished task's agent session with feedback (`--step <role>`) |
| `orca resume <id>` | Pick up a crashed/interrupted task exactly where it stopped |
| `orca retry <id> --step execute=claude:sonnet` | Re-run a failed step, optionally rerouted |
| `orca history` | All tasks, newest first (`--json`) |
| `orca show <id>` | Full replay: steps, tokens, and the inter-agent dialogue (`--json`) |
| `orca doctor [--live]` | Verify both CLIs are installed, authed, and speaking the expected JSON |

## ⚙️ Step configuration

Every step accepts:

| Key | Purpose |
|---|---|
| `role` | Names the step. `plan` / `execute` / `review` get built-in templates and artifact contracts (`plan.md`, `review.md`); any custom role works too |
| `provider` | `claude` or `codex` |
| `model` | Provider model (e.g. `opus`, `sonnet`, `haiku`); empty = provider default |
| `prompt` | **Your own instructions**, replacing the built-in template — orca still appends the task, artifact paths, scoping, and the QUESTION protocol |
| `gate` | Pause for approval after the step |
| `qa` | `{ ask: <earlier-role>, max_rounds: N }` — who this step may interrogate |
| `sandbox` | Codex sandbox: `read-only` · `workspace-write` (default) · `danger-full-access` (lets Codex `npm install` and bind ports — trusted repos only) |

Multi-step flows are **role-scoped automatically**: each agent is told which slice of the task is its own, and that project files belong at the repository root (never inside `.orca/`, which holds only orca's artifacts and database).

> 💡 Add `.orca/` to your project's `.gitignore` unless you want task artifacts committed.

## 🧩 Architecture

| Module | Responsibility |
|---|---|
| `src/engine.ts` | Task state machine: steps, gates, Q&A loop, resume/retry/continue — persist-before-act |
| `src/adapters/claude.ts` | `claude -p` headless driver: stream-json parsing, partial-message deltas, session resume |
| `src/adapters/codex.ts` | `codex exec` driver: JSONL lifecycle, command start/exit events, session resume |
| `src/routing.ts` | First-match-wins rule resolution (role / path globs / tags) |
| `src/prompts.ts` | Role templates, custom instructions, scoping, the `QUESTION:` protocol |
| `src/config.ts` | zod-validated YAML flows + rules; flow snapshot parsing |
| `src/db.ts` | SQLite (better-sqlite3): tasks, steps, messages, events — with migrations |
| `src/ui/app.tsx` | Ink TUI: Static scrollback transcript, live tail, spinner, gates |
| `src/ui/wizard.tsx` + `wizard-state.ts` | The `orca new` form, driven by a pure tested reducer |
| `src/io/console.ts` | `--no-ui` mode: plain logs, readline gates, EOF-safe |

Design notes live in [`docs/superpowers/specs/`](docs/superpowers/specs) — every feature shipped with a written spec and an implementation plan.

## 🧪 Development

```bash
npm test            # 117 tests, zero tokens (scripted fake providers)
npm run dev         # run from source (tsx)
npx tsc --noEmit    # typecheck
```

The entire engine is testable without touching either subscription: adapters are exercised against **real captured CLI fixtures**, and the engine runs against scripted providers that replay exact event streams.

## 📄 License

[MIT](LICENSE) © 2026 Manminder Singh
