import { describe, expect, it } from 'vitest';
import { ClaudeProvider } from '../src/adapters/claude.js';
import type { Spawn } from '../src/adapters/spawn.js';
import type { StepEvent } from '../src/types.js';

const LINES = [
  '{"type":"system","subtype":"init","session_id":"sess-abc"}',
  '{"type":"assistant","message":{"content":[{"type":"text","text":"working on it"}]},"session_id":"sess-abc"}',
  '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{}}]},"session_id":"sess-abc"}',
  'not json — must be ignored',
  '{"type":"result","subtype":"success","is_error":false,"result":"all done","session_id":"sess-abc","usage":{"input_tokens":100,"output_tokens":40}}',
];

function fakeSpawn(captured: { file?: string; args?: string[]; cwd?: string }): Spawn {
  return async (file, args, opts) => {
    captured.file = file;
    captured.args = args;
    captured.cwd = opts.cwd;
    for (const l of LINES) opts.onOutput?.(l);
  };
}

describe('ClaudeProvider', () => {
  it('builds headless argv, parses events, returns session/finalText/usage', async () => {
    const captured: any = {};
    const events: StepEvent[] = [];
    const p = new ClaudeProvider(fakeSpawn(captured));
    const result = await p.run({ prompt: 'do it', cwd: '/repo', model: 'opus' }, (e) => events.push(e));

    expect(captured.file).toBe('claude');
    expect(captured.cwd).toBe('/repo');
    expect(captured.args).toEqual([
      '-p', 'do it',
      '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-mode', 'acceptEdits',
      '--model', 'opus',
    ]);
    expect(result).toEqual({ sessionId: 'sess-abc', finalText: 'all done', inputTokens: 100, outputTokens: 40 });
    expect(events).toContainEqual({ kind: 'session', sessionId: 'sess-abc' });
    expect(events).toContainEqual({ kind: 'text', text: 'working on it' });
    expect(events).toContainEqual({ kind: 'tool', name: 'Edit' });
  });

  it('omits --model when not given', async () => {
    const captured: any = {};
    await new ClaudeProvider(fakeSpawn(captured)).run({ prompt: 'x', cwd: '/r' });
    expect(captured.args).not.toContain('--model');
  });

  it('maps danger-full-access to bypassPermissions; otherwise acceptEdits', async () => {
    const captured: any = {};
    await new ClaudeProvider(fakeSpawn(captured)).run({ prompt: 'x', cwd: '/r', sandbox: 'danger-full-access' });
    expect(captured.args).toContain('bypassPermissions');
    const captured2: any = {};
    await new ClaudeProvider(fakeSpawn(captured2)).run({ prompt: 'x', cwd: '/r' });
    expect(captured2.args).toContain('acceptEdits');
  });

  it('resume prepends --resume <id>', async () => {
    const captured: any = {};
    await new ClaudeProvider(fakeSpawn(captured)).resume('sess-abc', { prompt: 'and then?', cwd: '/r' });
    expect(captured.args.slice(0, 4)).toEqual(['-p', '--resume', 'sess-abc', 'and then?']);
  });

  it('emits error and rejects when the result is an error', async () => {
    const errLines = ['{"type":"result","subtype":"error_during_execution","is_error":true,"result":"limit reached","session_id":"s"}'];
    const spawn: Spawn = async (_f, _a, opts) => {
      for (const l of errLines) opts.onOutput?.(l);
    };
    const events: StepEvent[] = [];
    await expect(new ClaudeProvider(spawn).run({ prompt: 'x', cwd: '/r' }, (e) => events.push(e))).rejects.toThrow(/limit reached/);
    expect(events).toContainEqual({ kind: 'error', message: 'limit reached' });
  });

  it('prefers the structured error message when the CLI also exits non-zero', async () => {
    const spawn: Spawn = async (_f, _a, opts) => {
      opts.onOutput?.('{"type":"result","subtype":"error_during_execution","is_error":true,"result":"limit reached","session_id":"s"}');
      throw new Error('Command failed with exit code 1');
    };
    await expect(new ClaudeProvider(spawn).run({ prompt: 'x', cwd: '/r' })).rejects.toThrow(/limit reached/);
  });
});

describe('streaming events', () => {
  function run(lines: string[]): Promise<StepEvent[]> {
    const events: StepEvent[] = [];
    const spawn: Spawn = async (_f, _a, opts) => {
      for (const l of lines) opts.onOutput?.(l);
      opts.onOutput?.('{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"s","usage":{"input_tokens":1,"output_tokens":1}}');
    };
    return new ClaudeProvider(spawn).run({ prompt: 'x', cwd: '/r' }, (e) => events.push(e)).then(() => events);
  }

  it('emits text and thinking deltas from stream_event records', async () => {
    const events = await run([
      '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"The user is asking"}},"session_id":"s"}',
      '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello wor"}},"session_id":"s"}',
    ]);
    expect(events).toContainEqual({ kind: 'delta', channel: 'thinking', text: 'The user is asking' });
    expect(events).toContainEqual({ kind: 'delta', channel: 'text', text: 'Hello wor' });
  });

  it('emits completed thinking blocks from assistant messages', async () => {
    const events = await run([
      '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"The user is asking for X","signature":"sig"}]},"session_id":"s"}',
    ]);
    expect(events).toContainEqual({ kind: 'thinking', text: 'The user is asking for X' });
  });

  it('extracts human-readable tool detail from tool_use input', async () => {
    const events = await run([
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm install express"}}]},"session_id":"s"}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"server.js","content":"..."}}]},"session_id":"s"}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Task","input":{"description":"explore repo"}}]},"session_id":"s"}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Mystery","input":{"a":1}}]},"session_id":"s"}',
    ]);
    expect(events).toContainEqual({ kind: 'tool', name: 'Bash', detail: 'npm install express' });
    expect(events).toContainEqual({ kind: 'tool', name: 'Write', detail: 'server.js' });
    expect(events).toContainEqual({ kind: 'tool', name: 'Task', detail: 'explore repo' });
    expect(events).toContainEqual({ kind: 'tool', name: 'Mystery', detail: '{"a":1}' });
  });
});
