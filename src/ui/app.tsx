import { consoleIO } from '../io/console.js';
import type { EngineIO } from '../engine.js';

/** Placeholder until Task 16: falls back to console IO. */
export async function createTuiIO(): Promise<{ io: EngineIO; done: () => void }> {
  return { io: consoleIO(), done: () => {} };
}
