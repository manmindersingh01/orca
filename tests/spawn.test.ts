import { describe, expect, it } from 'vitest';
import { makeLineBuffer } from '../src/adapters/spawn.js';

describe('makeLineBuffer', () => {
  it('emits only complete lines across chunk boundaries', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => lines.push(l));
    buf.push('{"a":');
    buf.push('1}\n{"b":2}\n{"c"');
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
    buf.end();
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c"']);
  });

  it('skips blank lines and survives a throwing handler', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => {
      if (l === 'boom') throw new Error('x');
      lines.push(l);
    });
    buf.push('\n\nboom\nok\n');
    expect(lines).toEqual(['ok']);
  });
});
