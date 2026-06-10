import { execa } from 'execa';

export const DEFAULT_TIMEOUT_MS = 600_000;

export type Spawn = (
  file: string,
  args: string[],
  opts: { cwd: string; onOutput?: (line: string) => void; timeoutMs?: number },
) => Promise<unknown>;

/** Buffers stream chunks and emits only complete lines; the trailing remainder flushes on end(). */
export function makeLineBuffer(onLine: (line: string) => void): { push(chunk: Buffer | string): void; end(): void } {
  let pending = '';
  const emit = (line: string) => {
    const l = line.trim();
    if (!l) return;
    try {
      onLine(l);
    } catch {
      // display/parse handlers must never crash the run
    }
  };
  return {
    push(chunk) {
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) emit(line);
    },
    end() {
      if (pending) emit(pending);
      pending = '';
    },
  };
}

// stdin must be 'ignore': codex exec waits for stdin EOF when stdin is a pipe, hanging forever.
// stdout only: both CLIs emit JSONL on stdout; stderr carries vendor diagnostics — we keep a
// short tail of it purely to enrich crash errors (it is far too noisy to display).
export const realSpawn: Spawn = async (file, args, opts) => {
  const child = execa(file, args, {
    cwd: opts.cwd,
    stdin: 'ignore',
    buffer: !opts.onOutput,
    timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  let stderrTail = '';
  child.stderr?.on('data', (c: Buffer) => {
    stderrTail = (stderrTail + c.toString()).slice(-2000);
  });
  if (opts.onOutput) {
    const buf = makeLineBuffer(opts.onOutput);
    child.stdout?.on('data', (c: Buffer) => buf.push(c));
    child.stdout?.on('end', () => buf.end());
  }
  try {
    return await child;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(stderrTail ? `${msg}\nstderr (tail): ${stderrTail.trim()}` : msg);
  }
};
