import { describe, expect, it } from 'vitest';
import { applyEvent, estimateRows, formatTokens, initialLive, spinnerFrame } from '../src/ui/live.js';
import type { UiEvent } from '../src/engine.js';

const delta = (channel: 'text' | 'thinking', text: string): UiEvent => ({ type: 'delta', sender: 'claude', channel, text });

describe('live state', () => {
  it('accumulates deltas into the tail and tracks the channel', () => {
    let s = initialLive();
    s = applyEvent(s, delta('thinking', 'The user '));
    s = applyEvent(s, delta('thinking', 'wants X'));
    expect(s.tail).toBe('The user wants X');
    expect(s.tailChannel).toBe('thinking');
    expect(s.activity).toBe('thinking…');
    s = applyEvent(s, delta('text', 'Here is'));
    expect(s.tail).toBe('Here is'); // channel switch resets the tail
    expect(s.activity).toBe('writing…');
  });

  it('completed messages and thinking clear the tail; tool lines set activity', () => {
    let s = applyEvent(initialLive(), delta('text', 'partial'));
    s = applyEvent(s, { type: 'message', sender: 'claude', kind: 'output', text: 'full message' });
    expect(s.tail).toBe('');
    s = applyEvent(s, { type: 'message', sender: 'codex', kind: 'output', text: '⚙ command: npm install', tone: 'tool' });
    expect(s.activity).toBe('⚙ command: npm install');
    s = applyEvent(s, { type: 'thinking', sender: 'codex', text: 'reasoned' });
    expect(s.tail).toBe('');
  });

  it('estimates tokens from delta chars; reported usage replaces the running estimate', () => {
    let s = initialLive();
    s = applyEvent(s, delta('text', 'x'.repeat(400))); // ~100 tok estimated while streaming
    expect(s.estTokens).toBe(100);
    // the turn's real usage arrives: reported tokens accumulate, delta estimate resets (no double count)
    s = applyEvent(s, { type: 'usage', stepIdx: 0, inputTokens: 0, outputTokens: 900 });
    expect(s.estTokens).toBe(900);
  });

  it('caps the tail length', () => {
    let s = initialLive();
    for (let i = 0; i < 100; i++) s = applyEvent(s, delta('text', 'y'.repeat(100)));
    expect(s.tail.length).toBeLessThanOrEqual(2000);
    expect(s.tail.endsWith('y')).toBe(true); // keeps the END of the stream
  });
});

describe('estimateRows', () => {
  it('counts wrapped lines per block', () => {
    expect(estimateRows(['short'], 80)).toBe(1);
    expect(estimateRows(['x'.repeat(170)], 80)).toBe(3); // ceil(170/80)
    expect(estimateRows(['a\nb', 'c'], 80)).toBe(3);
    expect(estimateRows([], 80)).toBe(0);
  });
  it('clamps pathological widths', () => {
    expect(estimateRows(['x'.repeat(40)], 5)).toBe(2); // width floor 20
  });
});

describe('formatting', () => {
  it('formatTokens', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(2_100)).toBe('2.1k');
    expect(formatTokens(48_944)).toBe('48.9k');
  });
  it('spinnerFrame cycles', () => {
    expect(spinnerFrame(0)).not.toBe(spinnerFrame(1));
    expect(spinnerFrame(0)).toBe(spinnerFrame(10)); // 10 frames
  });
});
