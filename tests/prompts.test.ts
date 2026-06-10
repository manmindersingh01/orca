import { describe, expect, it } from 'vitest';
import { buildStepPrompt, requiredArtifact, forwardQuestionPrompt, answerPrompt } from '../src/prompts.js';

describe('prompts', () => {
  it('plan prompt demands plan.md with a ## Files section and forbids implementing', () => {
    const p = buildStepPrompt('plan', { taskPrompt: 'add rate limiting', taskDirRel: '.orca/tasks/1', qaEnabled: false });
    expect(p).toContain('.orca/tasks/1/plan.md');
    expect(p).toContain('## Files');
    expect(p).toMatch(/do not implement/i);
    expect(p).toContain('add rate limiting');
  });

  it('execute prompt points at the plan and teaches the QUESTION protocol when qa is on', () => {
    const p = buildStepPrompt('execute', { taskPrompt: 'add rate limiting', taskDirRel: '.orca/tasks/1', qaEnabled: true });
    expect(p).toContain('.orca/tasks/1/plan.md');
    expect(p).toContain('QUESTION:');
  });

  it('execute prompt omits the QUESTION protocol when qa is off', () => {
    const p = buildStepPrompt('execute', { taskPrompt: 'x', taskDirRel: '.orca/tasks/1', qaEnabled: false });
    expect(p).not.toContain('QUESTION:');
  });

  it('review requires review.md; plan requires plan.md; execute requires nothing', () => {
    expect(requiredArtifact('plan')).toBe('plan.md');
    expect(requiredArtifact('review')).toBe('review.md');
    expect(requiredArtifact('execute')).toBeNull();
    expect(requiredArtifact('custom-thing')).toBeNull();
  });

  it('forward/answer prompts embed the texts', () => {
    expect(forwardQuestionPrompt('execute', 'a or b?', '.orca/tasks/1')).toContain('a or b?');
    expect(answerPrompt('use b')).toContain('use b');
  });
});
