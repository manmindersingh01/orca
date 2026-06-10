import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineIO, GateDecision, GateRequest, UiEvent } from '../src/engine.js';

export function makeIO(decisions: GateDecision[] = []): EngineIO & { gates: GateRequest[]; events: UiEvent[] } {
  const gates: GateRequest[] = [];
  const events: UiEvent[] = [];
  return {
    gates,
    events,
    event: (e) => events.push(e),
    gate: async (g) => {
      gates.push(g);
      const d = decisions.shift();
      if (!d) throw new Error('unexpected gate with no scripted decision');
      return d;
    },
  };
}

export function repoDir(): string {
  return mkdtempSync(join(tmpdir(), 'orca-engine-'));
}
