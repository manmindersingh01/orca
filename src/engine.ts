import { existsSync, readFileSync } from 'node:fs';
import type { Db, StepRow, TaskRow, MessageKind, Sender, TaskStatus, StepStatus } from './db.js';
import type { FlowDef, OrcaConfig, Provider, ProviderName, Route, StepDef, StepEvent, StepResult } from './types.js';
import { parseFlowSnapshot, validateFlowQa } from './config.js';
import { resolveRoute } from './routing.js';
import { extractQuestion } from './qa.js';
import {
  answerPrompt, buildStepPrompt, continuePrompt, feedbackPrompt, forwardQuestionPrompt, requiredArtifact,
} from './prompts.js';
import { artifactPath, ensureTaskDir, parseFilesList, taskDirRel } from './workspace.js';

export interface GateRequest {
  taskId: number;
  stepIdx: number;
  role: string;
  // step-failed gates expect retry/approve (both retry the step) or abort; 'answer' has no defined semantic and terminates.
  reason: 'step-gate' | 'qa-exhausted' | 'step-failed';
  detail: string;
  /** Absolute path of the step's artifact, when one exists — UIs use this for "edit artifact". */
  artifactPath?: string;
}

export type GateDecision =
  | { action: 'approve' }
  | { action: 'abort' }
  | { action: 'answer'; text: string }
  | { action: 'retry'; provider?: ProviderName; model?: string };

export type UiEvent =
  | { type: 'task'; taskId: number; status: TaskStatus }
  | { type: 'step'; idx: number; role: string; provider: ProviderName; model?: string; status: StepStatus }
  | { type: 'message'; sender: Sender; kind: MessageKind; text: string; tone?: 'tool' | 'tool-fail' }
  | { type: 'delta'; sender: Sender; channel: 'text' | 'thinking'; text: string }
  | { type: 'thinking'; sender: Sender; text: string }
  | { type: 'usage'; stepIdx: number; inputTokens: number; outputTokens: number };

export interface EngineIO {
  event(e: UiEvent): void;
  gate(g: GateRequest): Promise<GateDecision>;
}

export interface EngineDeps {
  db: Db;
  config: OrcaConfig;
  providers: Record<ProviderName, Provider>;
  io: EngineIO;
}

export interface NewTaskOpts {
  flow: string;
  flowDef?: FlowDef;
  prompt: string;
  repo: string;
  tags: string[];
  paths: string[];
  stepOverrides?: Record<string, Route>;
}

const QA_DEFAULT_MAX_ROUNDS = 3;

export class Engine {
  constructor(private readonly deps: EngineDeps) {}

  private flow(name: string) {
    const flow = this.deps.config.flows[name];
    if (!flow) throw new Error(`unknown flow "${name}" — check .orca/flows.yaml`);
    return flow;
  }

  private validateOverrides(flow: FlowDef, overrides: Record<string, Route>): void {
    const roles = new Set(flow.steps.map((s) => s.role));
    for (const role of Object.keys(overrides)) {
      if (!roles.has(role)) throw new Error(`--step override names unknown role "${role}" — flow roles: ${[...roles].join(', ')}`);
    }
  }

  async runTask(opts: NewTaskOpts): Promise<number> {
    const flow = opts.flowDef ?? this.flow(opts.flow);
    if (opts.flowDef) validateFlowQa(opts.flow, flow);
    this.validateOverrides(flow, opts.stepOverrides ?? {});
    const { db } = this.deps;
    const taskId = db.createTask({
      flow: opts.flow,
      prompt: opts.prompt,
      repo: opts.repo,
      tags: opts.tags,
      paths: opts.paths,
      flowJson: JSON.stringify(flow),
    });
    db.addEvent(taskId, 'task-created', { flow: opts.flow });
    ensureTaskDir(opts.repo, taskId);
    await this.runFrom(taskId, flow.steps, 0, opts.stepOverrides ?? {});
    return taskId;
  }

  async resumeTask(taskId: number, stepOverrides: Record<string, Route> = {}): Promise<void> {
    const { db } = this.deps;
    const task = db.getTask(taskId);
    let flow: FlowDef;
    try {
      flow = parseFlowSnapshot(task.flow_json) ?? this.flow(task.flow);
    } catch {
      throw new Error(`cannot resume task #${taskId}: its flow snapshot is unusable and flow "${task.flow}" is not in the config`);
    }
    this.validateOverrides(flow, stepOverrides);
    ensureTaskDir(task.repo, taskId); // covers a crash between createTask and ensureTaskDir
    const steps = db.getSteps(taskId);
    const firstIncomplete = steps.find((s) => s.status !== 'done')?.idx ?? steps.length;
    if (firstIncomplete >= flow.steps.length) {
      db.setTaskStatus(taskId, 'done');
      return;
    }
    // A gated step completed but the process died while the gate awaited the user:
    // re-offer the gate instead of silently advancing past the approval.
    if (task.status === 'gated' && firstIncomplete > 0 && flow.steps[firstIncomplete - 1].gate) {
      const prevDef = flow.steps[firstIncomplete - 1];
      const prevRow = db.getStep(taskId, firstIncomplete - 1)!;
      const lastOutput = db.getMessages(taskId).filter((m) => m.step_id === prevRow.id && m.kind === 'output').at(-1);
      const proceed = await this.userGate(task, prevDef, firstIncomplete - 1, prevRow, {
        sessionId: prevRow.session_id,
        finalText: lastOutput?.content ?? '',
        inputTokens: 0,
        outputTokens: 0,
      }, this.stepEventSink(task, prevRow));
      if (!proceed) return;
    }
    db.setTaskStatus(taskId, 'running');
    db.addEvent(taskId, 'task-resumed', { from: firstIncomplete });
    await this.runFrom(taskId, flow.steps, firstIncomplete, stepOverrides);
  }

  /** Sends user feedback into a finished (or failed) task's persisted step session. */
  async continueTask(taskId: number, feedback: string, role?: string): Promise<void> {
    const { db, io, providers } = this.deps;
    const task = db.getTask(taskId);
    const flow = parseFlowSnapshot(task.flow_json) ?? this.flow(task.flow);
    const steps = db.getSteps(taskId);
    const step = role
      ? steps.find((s) => s.role === role)
      : [...steps].reverse().find((s) => s.session_id != null);
    if (!step) throw new Error(role ? `task #${taskId} has no step with role "${role}"` : `task #${taskId} has no resumable step session`);
    if (!step.session_id) throw new Error(`step "${step.role}" of task #${taskId} has no saved session`);
    const stepDef: StepDef = flow.steps[step.idx] ?? { role: step.role, provider: step.provider };

    db.addMessage({ taskId, stepId: step.id, sender: 'user', kind: 'gate-note', content: feedback });
    io.event({ type: 'message', sender: 'user', kind: 'gate-note', text: feedback });
    db.setTaskStatus(taskId, 'running');
    io.event({ type: 'task', taskId, status: 'running' });
    db.setStepStatus(step.id, 'running');
    io.event({ type: 'step', idx: step.idx, role: step.role, provider: step.provider, model: step.model ?? undefined, status: 'running' });

    const sink = this.stepEventSink(task, step);
    try {
      const result = await providers[step.provider].resume(
        step.session_id,
        { prompt: feedbackPrompt(feedback), cwd: task.repo, model: step.model ?? undefined, sandbox: stepDef.sandbox },
        sink,
      );
      const qaResult = await this.qaLoop(task, stepDef, step, result, sink);
      if (!qaResult) return; // aborted at a qa gate; status already set
      db.setStepStatus(step.id, 'done');
      io.event({ type: 'step', idx: step.idx, role: step.role, provider: step.provider, model: step.model ?? undefined, status: 'done' });
      db.setTaskStatus(taskId, 'done');
      io.event({ type: 'task', taskId, status: 'done' });
    } catch (err) {
      db.setStepStatus(step.id, 'failed', err instanceof Error ? err.message : String(err));
      db.setTaskStatus(taskId, 'failed');
      io.event({ type: 'task', taskId, status: 'failed' });
      throw err;
    }
  }

  private async runFrom(taskId: number, steps: StepDef[], startIdx: number, overrides: Record<string, Route>): Promise<void> {
    const { db, io } = this.deps;
    const flowRoles = steps.map((s) => s.role);
    for (let i = startIdx; i < steps.length; i++) {
      const ok = await this.runStep(db.getTask(taskId), steps[i], i, flowRoles, overrides[steps[i].role]);
      if (!ok) return; // terminal status already persisted
    }
    db.setTaskStatus(taskId, 'done');
    io.event({ type: 'task', taskId, status: 'done' });
  }

  /** Returns true to continue the flow; false when the task reached a terminal state. */
  private async runStep(task: TaskRow, stepDef: StepDef, idx: number, flowRoles: string[], override?: Route): Promise<boolean> {
    const { db, io, providers } = this.deps;
    const route = override ?? resolveRoute(stepDef, this.deps.config.rules, {
      role: stepDef.role,
      paths: this.pathSet(task),
      tags: task.tags,
    });

    // Persist before acting (crash safety); reuse the row when resuming.
    let step = db.getStep(task.id, idx);
    const interrupted = step?.status === 'running' && step.session_id != null;
    if (step && step.status === 'failed') {
      const d = await io.gate({ taskId: task.id, stepIdx: idx, role: stepDef.role, reason: 'step-failed', detail: step.error ?? 'failed in a previous run' });
      if (d.action !== 'retry' && d.action !== 'approve') return !this.terminate(task.id, 'failed');
      const r = d.action === 'retry' && d.provider ? { provider: d.provider, model: d.model } : route;
      db.resetStep(step.id, r.provider, r.model);
      step = db.getStep(task.id, idx)!;
    } else if (!step) {
      const id = db.createStep({ taskId: task.id, idx, role: stepDef.role, provider: route.provider, model: route.model });
      step = db.getStep(task.id, idx)!;
      db.addEvent(task.id, 'step-started', { idx, id });
    }
    io.event({ type: 'step', idx, role: stepDef.role, provider: step.provider, model: step.model ?? undefined, status: 'running' });

    const provider = providers[step.provider];
    const stepId = step.id;
    const onEvent = this.stepEventSink(task, step);

    try {
      const runOpts = { cwd: task.repo, model: step.model ?? undefined, sandbox: stepDef.sandbox };
      let result: StepResult;
      if (interrupted) {
        result = await provider.resume(step.session_id!, { ...runOpts, prompt: continuePrompt() }, onEvent);
      } else {
        const prompt = buildStepPrompt(stepDef.role, {
          taskPrompt: task.prompt,
          taskDirRel: taskDirRel(task.id),
          qaEnabled: Boolean(stepDef.qa),
          customPrompt: stepDef.prompt,
          flowRoles,
        });
        result = await provider.run({ ...runOpts, prompt }, onEvent);
      }

      const qaResult = await this.qaLoop(task, stepDef, step, result, onEvent);
      if (!qaResult) return false; // aborted inside qaLoop
      result = qaResult;

      const artifact = requiredArtifact(stepDef.role);
      if (artifact && !existsSync(artifactPath(task.repo, task.id, artifact))) {
        return await this.failStep(task, stepDef, idx, flowRoles, step, `expected artifact ${artifact} was not written`);
      }

      db.setStepStatus(stepId, 'done');
      io.event({ type: 'step', idx, role: stepDef.role, provider: step.provider, model: step.model ?? undefined, status: 'done' });

      if (stepDef.gate) {
        const proceed = await this.userGate(task, stepDef, idx, step, result, onEvent);
        if (!proceed) return false;
      }
      return true;
    } catch (err) {
      return await this.failStep(task, stepDef, idx, flowRoles, step, err instanceof Error ? err.message : String(err));
    }
  }

  /** Persists session/usage/output events for a step and forwards them to the UI.
   *  `skipText` drops final-text events for turns whose text is persisted elsewhere
   *  (qa answer turns store it as kind 'answer'; a full sink would duplicate it). */
  private stepEventSink(task: TaskRow, step: StepRow, opts: { skipText?: boolean } = {}): (e: StepEvent) => void {
    const { db, io } = this.deps;
    return (e) => {
      if (e.kind === 'session') db.setStepSession(step.id, e.sessionId);
      if (e.kind === 'usage') {
        db.addStepTokens(step.id, e.inputTokens, e.outputTokens);
        io.event({ type: 'usage', stepIdx: step.idx, inputTokens: e.inputTokens, outputTokens: e.outputTokens });
      }
      if (e.kind === 'delta') io.event({ type: 'delta', sender: step.provider, channel: e.channel, text: e.text });
      if (e.kind === 'text' && !opts.skipText) {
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

  /** Routes QUESTION: markers to the qa-target step's session; gates when rounds run out. Returns null on abort. */
  private async qaLoop(
    task: TaskRow,
    stepDef: StepDef,
    step: StepRow,
    result: StepResult,
    onEvent: (e: StepEvent) => void,
  ): Promise<StepResult | null> {
    const { db, io, providers } = this.deps;
    let rounds = 0;
    let question = extractQuestion(result.finalText);
    while (question) {
      db.addMessage({ taskId: task.id, stepId: step.id, sender: step.provider, kind: 'question', content: question });
      io.event({ type: 'message', sender: step.provider, kind: 'question', text: question });

      const maxRounds = stepDef.qa?.max_rounds ?? QA_DEFAULT_MAX_ROUNDS;
      const target = stepDef.qa ? db.findStepByRole(task.id, stepDef.qa.ask) : undefined;

      let answer: string;
      let answerSender: Sender;
      if (stepDef.qa && rounds < maxRounds && target?.session_id) {
        const targetProvider = providers[target.provider];
        // Full sink keyed to the TARGET step: persists the rotated session id
        // (claude --resume mints a NEW session id per resumed turn; losing it forks
        // the next round from a stale session) and streams/persists the target's
        // tool/thinking/usage activity. skipText: the answer text is stored below
        // as kind 'answer'; a text row here would duplicate it.
        // The target's own StepDef (and thus its sandbox) isn't at hand here — only
        // its row — so target resumes use the default sandbox (acceptable v1).
        const ans = await targetProvider.resume(
          target.session_id,
          { prompt: forwardQuestionPrompt(stepDef.role, question, taskDirRel(task.id)), cwd: task.repo, model: target.model ?? undefined },
          this.stepEventSink(task, target, { skipText: true }),
        );
        answer = ans.finalText;
        answerSender = target.provider;
        rounds += 1;
      } else {
        db.setTaskStatus(task.id, 'gated');
        io.event({ type: 'task', taskId: task.id, status: 'gated' });
        const d = await io.gate({
          taskId: task.id, stepIdx: step.idx, role: stepDef.role,
          reason: 'qa-exhausted', detail: question,
        });
        if (d.action === 'answer') {
          answer = d.text;
          answerSender = 'user';
          db.setTaskStatus(task.id, 'running');
          io.event({ type: 'task', taskId: task.id, status: 'running' });
        } else {
          this.terminate(task.id, 'aborted');
          return null;
        }
      }

      db.addMessage({ taskId: task.id, stepId: step.id, sender: answerSender, kind: 'answer', content: answer });
      io.event({ type: 'message', sender: answerSender, kind: 'answer', text: answer });

      if (!result.sessionId) throw new Error(`${step.provider} returned no session id; cannot continue the Q&A loop`);
      result = await providers[step.provider].resume(
        result.sessionId,
        { prompt: answerPrompt(answer), cwd: task.repo, model: step.model ?? undefined, sandbox: stepDef.sandbox },
        onEvent,
      );
      question = extractQuestion(result.finalText);
    }
    return result;
  }

  /** Post-step user gate: approve continues, answer sends feedback to the step's session, abort stops. */
  private async userGate(
    task: TaskRow,
    stepDef: StepDef,
    idx: number,
    step: StepRow,
    result: StepResult,
    onEvent: (e: StepEvent) => void,
  ): Promise<boolean> {
    const { db, io, providers } = this.deps;
    db.setTaskStatus(task.id, 'gated');
    io.event({ type: 'task', taskId: task.id, status: 'gated' });
    const artifact = requiredArtifact(stepDef.role);
    const artifactAbsPath = artifact ? artifactPath(task.repo, task.id, artifact) : undefined;
    for (;;) {
      const d = await io.gate({
        taskId: task.id, stepIdx: idx, role: stepDef.role,
        reason: 'step-gate',
        detail: artifactAbsPath ?? result.finalText,
        artifactPath: artifactAbsPath,
      });
      if (d.action === 'abort') return !this.terminate(task.id, 'aborted');
      if (d.action === 'answer') {
        db.addMessage({ taskId: task.id, stepId: step.id, sender: 'user', kind: 'gate-note', content: d.text });
        if (!result.sessionId) throw new Error('no session to send feedback to');
        // UI-only: the step row is already 'done', but the revision streams now —
        // without these the TUI spinner is off and the status line reads "idle".
        io.event({ type: 'step', idx, role: stepDef.role, provider: step.provider, model: step.model ?? undefined, status: 'running' });
        result = await providers[step.provider].resume(
          result.sessionId,
          { prompt: feedbackPrompt(d.text), cwd: task.repo, model: step.model ?? undefined, sandbox: stepDef.sandbox },
          onEvent,
        );
        io.event({ type: 'step', idx, role: stepDef.role, provider: step.provider, model: step.model ?? undefined, status: 'done' });
        continue;
      }
      db.setTaskStatus(task.id, 'running');
      return true;
    }
  }

  private async failStep(task: TaskRow, stepDef: StepDef, idx: number, flowRoles: string[], step: StepRow, message: string): Promise<boolean> {
    const { db, io } = this.deps;
    db.setStepStatus(step.id, 'failed', message);
    db.addEvent(task.id, 'step-failed', { idx, message });
    io.event({ type: 'step', idx, role: stepDef.role, provider: step.provider, model: step.model ?? undefined, status: 'failed' });
    db.setTaskStatus(task.id, 'gated');
    io.event({ type: 'task', taskId: task.id, status: 'gated' });
    const d = await io.gate({ taskId: task.id, stepIdx: idx, role: stepDef.role, reason: 'step-failed', detail: message });
    if (d.action === 'retry' || d.action === 'approve') {
      const route: Route = d.action === 'retry' && d.provider
        ? { provider: d.provider, model: d.model }
        : { provider: step.provider, model: step.model ?? undefined };
      db.resetStep(step.id, route.provider, route.model);
      db.setTaskStatus(task.id, 'running');
      io.event({ type: 'task', taskId: task.id, status: 'running' });
      return this.runStep(db.getTask(task.id), stepDef, idx, flowRoles, route);
    }
    return !this.terminate(task.id, 'failed');
  }

  /** Marks the task terminal; returns true (handy for `return !this.terminate(...)`). */
  private terminate(taskId: number, status: TaskStatus): boolean {
    this.deps.db.setTaskStatus(taskId, status);
    this.deps.io.event({ type: 'task', taskId, status });
    return true;
  }

  private pathSet(task: TaskRow): string[] {
    if (task.paths.length > 0) return task.paths;
    const plan = artifactPath(task.repo, task.id, 'plan.md');
    if (existsSync(plan)) return parseFilesList(readFileSync(plan, 'utf8'));
    return [];
  }
}
