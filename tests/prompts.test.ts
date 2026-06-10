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

describe('custom prompt', () => {
  const ctx = {
    taskPrompt: 'add rate limiting',
    taskDirRel: '.orca/tasks/1',
    qaEnabled: false,
    customPrompt: 'Write vitest tests for every criterion. Do not touch src/.',
  };

  it('replaces the role template body but appends task and artifact context', () => {
    const p = buildStepPrompt('write-tests', ctx);
    expect(p).toContain('Do not touch src/.');
    expect(p).toContain('Original task: add rate limiting');
    expect(p).toContain('.orca/tasks/1');
    expect(p).not.toContain('Task (role: write-tests)'); // generic template not used
  });

  it('overrides even built-in role templates', () => {
    const p = buildStepPrompt('plan', { ...ctx, customPrompt: 'My own planning ritual.' });
    expect(p).toContain('My own planning ritual.');
    expect(p).not.toContain('You are the planner');
  });

  it('appends the QUESTION protocol when qa is enabled', () => {
    expect(buildStepPrompt('x', { ...ctx, qaEnabled: true })).toContain('QUESTION:');
    expect(buildStepPrompt('x', ctx)).not.toContain('QUESTION:');
  });

  it('reminds custom-prompt plan/review steps of their required artifact', () => {
    const p = buildStepPrompt('plan', { ...ctx, customPrompt: 'My own planning ritual.' });
    expect(p).toContain('MUST write .orca/tasks/1/plan.md');
    expect(buildStepPrompt('free-role', ctx)).not.toContain('Required output');
  });
});
