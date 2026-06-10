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
    onEvent?.({ kind: 'usage', inputTokens: 5, outputTokens: 5 });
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
