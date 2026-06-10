import { describe, expect, it } from 'vitest';
import { extractQuestion } from '../src/qa.js';

describe('extractQuestion', () => {
  it('finds a QUESTION line', () => {
    expect(extractQuestion('thinking...\nQUESTION: per-IP or per-key?')).toBe('per-IP or per-key?');
  });
  it('takes the LAST question when several appear', () => {
    expect(extractQuestion('QUESTION: a?\nmore work\nQUESTION: b?')).toBe('b?');
  });
  it('ignores an echoed protocol placeholder', () => {
    expect(extractQuestion('QUESTION: <your question>')).toBeNull();
  });
  it('returns null when absent or not at line start', () => {
    expect(extractQuestion('I had a QUESTION: but answered it myself inline')).toBeNull();
    expect(extractQuestion('all done')).toBeNull();
    expect(extractQuestion('')).toBeNull();
  });
});
