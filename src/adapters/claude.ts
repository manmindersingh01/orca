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

const PATH_TOOLS = new Set(['Edit', 'Write', 'Read', 'NotebookEdit']);

function toolDetail(name: string, input: unknown): string | undefined {
  const i = (input ?? {}) as Record<string, unknown>;
  if (name === 'Bash' && typeof i.command === 'string') return i.command;
  if (PATH_TOOLS.has(name) && typeof i.file_path === 'string') return i.file_path;
  if (name === 'Task' && typeof i.description === 'string') return i.description;
  const compact = JSON.stringify(i);
  return compact && compact !== '{}' ? compact.slice(0, 120) : undefined;
}

export function parseClaudeLine(line: string, state: ParseState): StepEvent[] {
  let j: any;
  try {
    j = JSON.parse(line);
  } catch {
    return [];
  }
  const events: StepEvent[] = [];
  if (typeof j.session_id === 'string' && !state.sessionId) {
    state.sessionId = j.session_id;
    events.push({ kind: 'session', sessionId: j.session_id });
  }
  if (j.type === 'stream_event') {
    const d = j.event?.type === 'content_block_delta' ? j.event.delta : undefined;
    if (d?.type === 'text_delta' && d.text) events.push({ kind: 'delta', channel: 'text', text: d.text });
    if (d?.type === 'thinking_delta' && d.thinking) events.push({ kind: 'delta', channel: 'thinking', text: d.thinking });
  }
  if (j.type === 'assistant') {
    for (const c of j.message?.content ?? []) {
      if (c.type === 'text' && c.text) events.push({ kind: 'text', text: c.text });
      if (c.type === 'thinking' && c.thinking) events.push({ kind: 'thinking', text: c.thinking });
      if (c.type === 'tool_use' && c.name) events.push({ kind: 'tool', name: c.name, detail: toolDetail(c.name, c.input) });
    }
  }
  if (j.type === 'result') {
    state.finalText = j.result ?? '';
    state.inputTokens += j.usage?.input_tokens ?? 0;
    state.outputTokens += j.usage?.output_tokens ?? 0;
    events.push({ kind: 'usage', inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 });
    if (j.is_error) {
      state.errorMessage = j.result || j.subtype || 'claude reported an error';
      events.push({ kind: 'error', message: state.errorMessage! });
    }
  }
  return events;
}

export class ClaudeProvider implements Provider {
  readonly name = 'claude' as const;
  constructor(
    private readonly spawn: Spawn = realSpawn,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  // --verbose is REQUIRED for stream-json in print mode (verified 2026-06-10).
  // Only danger-full-access maps to a claude flag (bypassPermissions); other sandbox modes are ignored — claude tools are already permission-gated.
  private flags(model?: string, sandbox?: SandboxMode): string[] {
    return [
      '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-mode', sandbox === 'danger-full-access' ? 'bypassPermissions' : 'acceptEdits',
      ...(model ? ['--model', model] : []),
    ];
  }

  run(opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    return this.exec(['-p', opts.prompt, ...this.flags(opts.model, opts.sandbox)], opts.cwd, onEvent);
  }

  resume(sessionId: string, opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    return this.exec(['-p', '--resume', sessionId, opts.prompt, ...this.flags(opts.model, opts.sandbox)], opts.cwd, onEvent);
  }

  private async exec(args: string[], cwd: string, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    const state: ParseState = { sessionId: null, finalText: '', inputTokens: 0, outputTokens: 0, errorMessage: null };
    try {
      await this.spawn('claude', args, {
        cwd,
        timeoutMs: this.timeoutMs,
        onOutput: (line) => {
          for (const e of parseClaudeLine(line, state)) onEvent?.(e);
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
