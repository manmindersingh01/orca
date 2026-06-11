# orca

Cross-subscription AI coding orchestrator: route plan/execute/review steps
across Claude Code and Codex, let them ask each other questions, keep the
whole conversation in SQLite. The TUI streams everything live — word-by-word output and thinking from claude, per-action narration and live command activity from codex.

Spec: `docs/superpowers/specs/2026-06-10-orca-design.md`.

## Install (dev)

```bash
npm install
npm run build
npm link   # gives you the `orca` command
```

## Configure

`~/.orca/flows.yaml` (global) and/or `<repo>/.orca/flows.yaml` (project, wins):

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
```

> orca stores its state in `<repo>/.orca/` (SQLite db + per-task artifacts).
> Add `.orca/` to the target repo's `.gitignore` unless you want task
> artifacts committed.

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

A codex step can opt into a different sandbox with `sandbox:` — `read-only`,
`workspace-write` (default), or `danger-full-access` (lets codex install
packages and bind ports; only for repos you trust). On claude steps,
`danger-full-access` maps to `--permission-mode bypassPermissions`.

`orca new` builds a one-off flow interactively (steps, providers, models,
instructions, gates, Q&A) and runs it immediately. Wizard flows are not saved
to flows.yaml, but every run snapshots its flow into the task record, so
`orca resume/show/history` work for them like any other run.

## Use

```bash
orca new                           # define a flow interactively, run it once
orca doctor --live                 # verify both CLIs are installed + authed
orca run plan-claude-exec-codex "add rate limiting to the API" --repo .
orca run plan-claude-exec-codex "fix the navbar" --tag frontend --no-ui
orca resume 3                      # continue after a crash/Ctrl-C
orca retry 3 --step execute=claude:sonnet
orca history
orca show 3                        # full replay incl. the codex↔claude Q&A
```

## Tests (no tokens needed)

```bash
npm test
```

## Smoke test (real CLIs, costs tokens)

```bash
mkdir /tmp/demo && cd /tmp/demo && git init -q && echo "# demo" > README.md && git add -A && git commit -qm init
mkdir .orca && cat > .orca/flows.yaml <<'EOF'
flows:
  pe:
    steps:
      - { role: plan, provider: claude, model: haiku, gate: true }
      - { role: execute, provider: codex, qa: { ask: plan, max_rounds: 2 } }
EOF
orca run pe "add a hello.js that prints hi" --repo .
```
Expected: claude writes `.orca/tasks/1/plan.md`, the gate pauses for your
approval, codex implements it (asking claude first if the plan is unclear),
task ends `done`. `orca show 1` replays everything.
