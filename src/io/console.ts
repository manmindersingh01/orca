import { createInterface } from 'node:readline/promises';
import type { EngineIO, GateDecision, GateRequest, UiEvent } from '../engine.js';
import type { ProviderName } from '../types.js';

function fmt(e: UiEvent): string | null {
  if (e.type === 'delta' || e.type === 'thinking' || e.type === 'usage') return null;
  if (e.type === 'task') return `── task #${e.taskId}: ${e.status}`;
  if (e.type === 'step') return `── step ${e.idx} [${e.role}] ${e.provider}${e.model ? ':' + e.model : ''} → ${e.status}`;
  const tag = e.kind === 'output' ? '' : ` ${e.kind.toUpperCase()}`;
  return `[${e.sender}]${tag} ${e.text}`;
}

export function consoleIO(): EngineIO {
  return {
    event(e) {
      const line = fmt(e);
      if (line) console.log(line);
    },
    async gate(g: GateRequest): Promise<GateDecision> {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const closed = new Promise<null>((resolve) => rl.once('close', () => resolve(null)));
      const ask = (q: string) => Promise.race([rl.question(q), closed]);
      try {
        console.log(`\n⏸  GATE (${g.reason}) at step ${g.stepIdx} [${g.role}]`);
        console.log(`   ${g.detail}`);
        if (g.reason === 'step-failed') {
          const hint = '(r)etry, retry with provider e.g. "r claude:sonnet", (q)uit';
          // eslint-disable-next-line no-constant-condition
          while (true) {
            const raw = await ask(`   ${hint}\n> `);
            if (raw === null) {
              console.log('   (stdin closed — aborting task)');
              return { action: 'abort' };
            }
            const input = raw.trim();
            if (input === 'q') return { action: 'abort' };
            const m = input.match(/^r(?:\s+(claude|codex)(?::(\S+))?)?$/);
            if (m) return { action: 'retry', provider: m[1] as ProviderName | undefined, model: m[2] };
            console.log('   unrecognized — try again');
          }
        }
        const hint = '(c)ontinue, (q)uit, or type an answer/feedback';
        const raw = await ask(`   ${hint}\n> `);
        if (raw === null) {
          console.log('   (stdin closed — aborting task)');
          return { action: 'abort' };
        }
        const input = raw.trim();
        if (input === 'q') return { action: 'abort' };
        if (input === 'c' || input === '') return { action: 'approve' };
        return { action: 'answer', text: input };
      } finally {
        rl.close();
      }
    },
  };
}
