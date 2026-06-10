import type { UiEvent } from '../engine.js';

export interface LiveState {
  tail: string;                          // in-progress streamed text (end-capped)
  tailChannel: 'text' | 'thinking' | null;
  activity: string;                      // spinner label: tool line or thinking…/writing…
  deltaChars: number;                    // chars streamed since last usage report
  reportedTokens: number;                // output tokens reported by usage events
  estTokens: number;                     // reportedTokens + deltaChars/4
}

const TAIL_CAP = 2000;
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function initialLive(): LiveState {
  return { tail: '', tailChannel: null, activity: 'working…', deltaChars: 0, reportedTokens: 0, estTokens: 0 };
}

function withEstimate(s: LiveState): LiveState {
  return { ...s, estTokens: s.reportedTokens + Math.round(s.deltaChars / 4) };
}

/** Folds a UiEvent into the live view-state. Pure. */
export function applyEvent(s: LiveState, e: UiEvent): LiveState {
  if (e.type === 'delta') {
    const tail = (e.channel === s.tailChannel ? s.tail : '') + e.text;
    return withEstimate({
      ...s,
      tail: tail.length > TAIL_CAP ? tail.slice(-TAIL_CAP) : tail,
      tailChannel: e.channel,
      activity: e.channel === 'thinking' ? 'thinking…' : 'writing…',
      deltaChars: s.deltaChars + e.text.length,
    });
  }
  if (e.type === 'message') {
    if (e.tone === 'tool' || e.tone === 'tool-fail') return { ...s, activity: e.text };
    return { ...s, tail: '', tailChannel: null }; // completed message replaces the live tail
  }
  if (e.type === 'thinking') return { ...s, tail: '', tailChannel: null };
  if (e.type === 'usage') {
    return withEstimate({ ...s, reportedTokens: s.reportedTokens + e.outputTokens, deltaChars: 0 });
  }
  if (e.type === 'step') return { ...initialLive(), reportedTokens: s.reportedTokens };
  return s;
}

/** Estimates how many terminal rows a set of text blocks occupies when wrapped at `width`. */
export function estimateRows(blocks: string[], width: number): number {
  const w = Math.max(20, width);
  return blocks.reduce(
    (rows, block) => rows + block.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / w)), 0),
    0,
  );
}

export function formatTokens(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`;
}

export function spinnerFrame(tick: number): string {
  return FRAMES[tick % FRAMES.length];
}
