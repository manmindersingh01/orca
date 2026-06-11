import { describe, expect, it } from 'vitest';
import { CodexProvider } from '../src/adapters/codex.js';
import type { Spawn } from '../src/adapters/spawn.js';
import type { StepEvent } from '../src/types.js';

const LINES = [
  '{"type":"thread.started","thread_id":"019eb0c7-c222"}',
  '{"type":"turn.started"}',
  '{"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc \'echo hi\'","aggregated_output":"","exit_code":null,"status":"in_progress"}}',
  '{"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc \'echo hi\'","aggregated_output":"hi\\n","exit_code":0,"status":"completed"}}',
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
    expect(events).toContainEqual({ kind: 'tool', name: 'command', detail: "/bin/zsh -lc 'echo hi'" });
    expect(events).toContainEqual({ kind: 'tool-done', name: 'command', detail: "/bin/zsh -lc 'echo hi'", ok: true });
    expect(events).toContainEqual({ kind: 'text', text: 'done, edited 2 files' });
  });

  it('resume uses the resume subcommand with positional session id and prompt', async () => {
    const captured: any = {};
    await new CodexProvider(fakeSpawn(captured)).resume('019eb0c7-c222', { prompt: 'and then?', cwd: '/r' });
    expect(captured.args.slice(0, 4)).toEqual(['exec', 'resume', '019eb0c7-c222', 'and then?']);
    expect(captured.args).toContain('--json');
    expect(captured.args).not.toContain('--sandbox'); // resume rejects it (live failure 2026-06-11)
    expect(captured.args).toContain('-c');
    expect(captured.args).toContain('sandbox_mode="workspace-write"');
  });

  it('passes the sandbox mode through run and resume', async () => {
    const captured: any = {};
    await new CodexProvider(fakeSpawn(captured)).run({ prompt: 'x', cwd: '/r', sandbox: 'danger-full-access' });
    expect(captured.args).toContain('danger-full-access');
    const captured2: any = {};
    await new CodexProvider(fakeSpawn(captured2)).resume('id', { prompt: 'y', cwd: '/r', sandbox: 'danger-full-access' });
    expect(captured2.args).toContain('sandbox_mode="danger-full-access"');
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

  it('maps reasoning items to thinking and failed commands to ok:false', async () => {
    const spawn: Spawn = async (_f, _a, opts) => {
      opts.onOutput?.('{"type":"thread.started","thread_id":"t1"}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i0","type":"reasoning","text":"I should check the plan first"}}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i1","type":"command_execution","command":"npm test","aggregated_output":"boom","exit_code":1,"status":"failed"}}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i2","type":"file_change"}}');
      opts.onOutput?.('{"type":"item.completed","item":{"id":"i3","type":"agent_message","text":"hit a failure"}}');
      opts.onOutput?.('{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}');
    };
    const events: StepEvent[] = [];
    await new CodexProvider(spawn).run({ prompt: 'x', cwd: '/r' }, (e) => events.push(e));
    expect(events).toContainEqual({ kind: 'thinking', text: 'I should check the plan first' });
    expect(events).toContainEqual({ kind: 'tool-done', name: 'command', detail: 'npm test', ok: false });
    expect(events).toContainEqual({ kind: 'tool', name: 'file_change' });
  });
});
