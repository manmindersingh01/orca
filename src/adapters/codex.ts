import { DEFAULT_TIMEOUT_MS, realSpawn } from './spawn.js';
import type { Spawn } from './spawn.js';
import type { Provider, RunOpts, SandboxMode, StepEvent, StepResult } from '../types.js';

interface ParseState {
  sessionId: string | null;
  finalText: string;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
}

export function parseCodexLine(line: string, state: ParseState): StepEvent[] {
  let j: any;
  try {
    j = JSON.parse(line);
  } catch {
    return [];
  }
  const events: StepEvent[] = [];
  if (j.type === 'thread.started' && j.thread_id && !state.sessionId) {
    state.sessionId = j.thread_id;
    events.push({ kind: 'session', sessionId: j.thread_id });
  }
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
  if (j.type === 'turn.completed' && j.usage) {
    state.inputTokens += j.usage.input_tokens ?? 0;
    state.outputTokens += j.usage.output_tokens ?? 0;
    events.push({ kind: 'usage', inputTokens: j.usage.input_tokens ?? 0, outputTokens: j.usage.output_tokens ?? 0 });
  }
  if (j.type === 'turn.failed') {
    state.errorMessage = j.error?.message ?? 'codex turn failed';
    events.push({ kind: 'error', message: state.errorMessage! });
  }
  return events;
}

export class CodexProvider implements Provider {
  readonly name = 'codex' as const;
  constructor(
    private readonly spawn: Spawn = realSpawn,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  private flags(model?: string, sandbox: SandboxMode = 'workspace-write'): string[] {
    return ['--json', '--sandbox', sandbox, '--skip-git-repo-check', ...(model ? ['-m', model] : [])];
  }

  // `codex exec resume` rejects --sandbox (verified live 2026-06-11); sandbox_mode goes via -c.
  private resumeFlags(model?: string, sandbox: SandboxMode = 'workspace-write'): string[] {
    return ['--json', '-c', `sandbox_mode="${sandbox}"`, '--skip-git-repo-check', ...(model ? ['-m', model] : [])];
  }

  run(opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    return this.exec(['exec', opts.prompt, ...this.flags(opts.model, opts.sandbox)], opts.cwd, onEvent);
  }

  resume(sessionId: string, opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    return this.exec(['exec', 'resume', sessionId, opts.prompt, ...this.resumeFlags(opts.model, opts.sandbox)], opts.cwd, onEvent);
  }

  private async exec(args: string[], cwd: string, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    const state: ParseState = { sessionId: null, finalText: '', inputTokens: 0, outputTokens: 0, errorMessage: null };
    try {
      await this.spawn('codex', args, {
        cwd,
        timeoutMs: this.timeoutMs,
        onOutput: (line) => {
          for (const e of parseCodexLine(line, state)) onEvent?.(e);
        },
      });
    } catch (err) {
      throw new Error(state.errorMessage ?? (err instanceof Error ? err.message : String(err)));
    }
    if (state.errorMessage) throw new Error(state.errorMessage);
    return {
      sessionId: state.sessionId,
      finalText: state.finalText,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
    };
  }
}
