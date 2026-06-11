import type { Provider, ProviderName, RunOpts, StepEvent, StepResult } from '../types.js';

export interface FakeTurn {
  finalText: string;
  fail?: string; // when set, the turn rejects with this message after emitting an error event
  onCall?: (opts: RunOpts) => void; // hook for tests to write artifact files like a real agent would
}

export interface FakeCall {
  type: 'run' | 'resume';
  sessionId?: string;
  prompt: string;
  model?: string;
  cwd: string;
  sandbox?: string;
}

/** Replays scripted turns in order; each run() starts a new session `<name>-s<N>`. */
export class FakeProvider implements Provider {
  readonly calls: FakeCall[] = [];
  private turnIndex = 0;
  private sessionCount = 0;

  constructor(
    readonly name: ProviderName,
    private readonly turns: FakeTurn[],
    private readonly rotateSessions = false,
  ) {}

  run(opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    this.sessionCount += 1;
    const sessionId = `${this.name}-s${this.sessionCount}`;
    this.calls.push({ type: 'run', prompt: opts.prompt, model: opts.model, cwd: opts.cwd, sandbox: opts.sandbox });
    onEvent?.({ kind: 'session', sessionId });
    return this.play(sessionId, opts, onEvent);
  }

  resume(sessionId: string, opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    this.calls.push({ type: 'resume', sessionId, prompt: opts.prompt, model: opts.model, cwd: opts.cwd, sandbox: opts.sandbox });
    if (this.rotateSessions) {
      // mimics claude --resume minting a new session id per resumed turn
      this.sessionCount += 1;
      const fresh = `${this.name}-s${this.sessionCount}`;
      onEvent?.({ kind: 'session', sessionId: fresh });
      return this.play(fresh, opts, onEvent);
    }
    return this.play(sessionId, opts, onEvent);
  }

  private async play(sessionId: string, opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult> {
    const turn = this.turns[this.turnIndex];
    if (!turn) throw new Error(`FakeProvider(${this.name}): no scripted turn for call #${this.turnIndex + 1}`);
    this.turnIndex += 1;
    turn.onCall?.(opts);
    if (turn.fail) {
      onEvent?.({ kind: 'error', message: turn.fail });
      throw new Error(turn.fail);
    }
    onEvent?.({ kind: 'text', text: turn.finalText });
    onEvent?.({ kind: 'usage', inputTokens: 10, outputTokens: 5 });
    return { sessionId, finalText: turn.finalText, inputTokens: 10, outputTokens: 5 };
  }
}
