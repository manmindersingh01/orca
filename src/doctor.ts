import { execa } from 'execa';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Provider } from './types.js';

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

async function binaryCheck(bin: string): Promise<DoctorCheck> {
  try {
    const r = await execa(bin, ['--version'], { timeout: 15_000 });
    return { name: `${bin} binary`, ok: true, detail: r.stdout.trim().split('\n')[0] };
  } catch (err) {
    return { name: `${bin} binary`, ok: false, detail: `not found or not runnable: ${err instanceof Error ? err.message : err}` };
  }
}

/** --live: one trivial prompt per provider; verifies auth + JSONL shape end to end. Costs a few tokens. */
async function liveCheck(provider: Provider): Promise<DoctorCheck> {
  const cwd = mkdtempSync(join(tmpdir(), 'orca-doctor-'));
  try {
    const r = await provider.run({ prompt: 'Reply with exactly: ok', cwd });
    const ok = r.sessionId !== null && r.finalText.length > 0;
    return { name: `${provider.name} live probe`, ok, detail: ok ? `session ${r.sessionId}, replied "${r.finalText.slice(0, 40)}"` : 'no session id or empty reply — check auth/JSON shape' };
  } catch (err) {
    return { name: `${provider.name} live probe`, ok: false, detail: err instanceof Error ? err.message : String(err) };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export async function runDoctor(providers: Provider[], live: boolean): Promise<DoctorCheck[]> {
  const checks = await Promise.all(['claude', 'codex'].map(binaryCheck));
  if (live) for (const p of providers) checks.push(await liveCheck(p));
  return checks;
}
