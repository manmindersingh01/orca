import { describe, expect, it } from 'vitest';
import { CodexProvider } from '../src/adapters/codex.js';
import type { Spawn } from '../src/adapters/spawn.js';
import type { StepEvent } from '../src/types.js';

const LINES = [
  '{"type":"thread.started","thread_id":"019eb0c7-c222"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"ls"}}',
  '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"done, edited 2 files"}}',
  '{"type":"turn.completed","usage":{"input_tokens":10835,"cached_input_tokens":0,"output_tokens":19}}',
];

function fakeSpawn(captured: { file?: string; args?: string[] }): Spawn {
  return async (file, args, opts) => {
    captured.file = file;
    captured.args = args;
    for (const l of LINES) opts.onOutput?.(l);
  };
}

describe('CodexProvider', () => {
  it('builds exec argv, parses events, returns thread id as session', async () => {
    const captured: any = {};
    const events: StepEvent[] = [];
    const result = await new CodexProvider(fakeSpawn(captured)).run(
      { prompt: 'do it', cwd: '/repo', model: 'gpt-5-codex' },
      (e) => events.push(e),
    );
    expect(captured.file).toBe('codex');
    expect(captured.args).toEqual([
      'exec', 'do it',
      '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check',
      '-m', 'gpt-5-codex',
    ]);
    expect(result).toEqual({ sessionId: '019eb0c7-c222', finalText: 'done, edited 2 files', inputTokens: 10835, outputTokens: 19 });
    expect(events).toContainEqual({ kind: 'tool', name: 'command_execution' });
    expect(events).toContainEqual({ kind: 'text', text: 'done, edited 2 files' });
  });

  it('resume uses the resume subcommand with positional session id and prompt', async () => {
    const captured: any = {};
    await new CodexProvider(fakeSpawn(captured)).resume('019eb0c7-c222', { prompt: 'and then?', cwd: '/r' });
    expect(captured.args.slice(0, 4)).toEqual(['exec', 'resume', '019eb0c7-c222', 'and then?']);
    expect(captured.args).toContain('--json');
  });

  it('emits error and rejects on turn.failed', async () => {
    const spawn: Spawn = async (_f, _a, opts) => {
      opts.onOutput?.('{"type":"thread.started","thread_id":"t1"}');
      opts.onOutput?.('{"type":"turn.failed","error":{"message":"quota exhausted"}}');
    };
    const events: StepEvent[] = [];
    await expect(new CodexProvider(spawn).run({ prompt: 'x', cwd: '/r' }, (e) => events.push(e))).rejects.toThrow(/quota exhausted/);
    expect(events).toContainEqual({ kind: 'error', message: 'quota exhausted' });
  });

  it('prefers the structured error message when the CLI also exits non-zero', async () => {
    const spawn: Spawn = async (_f, _a, opts) => {
      opts.onOutput?.('{"type":"turn.failed","error":{"message":"quota exhausted"}}');
      throw new Error('Command failed with exit code 1');
    };
    await expect(new CodexProvider(spawn).run({ prompt: 'x', cwd: '/r' })).rejects.toThrow(/quota exhausted/);
  });
});
