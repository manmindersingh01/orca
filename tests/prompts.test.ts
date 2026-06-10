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

describe('role scoping and project layout', () => {
  const base = { taskPrompt: 'build an api and a frontend', taskDirRel: '.orca/tasks/1', qaEnabled: false };

  it('generic roles are scoped to their step when the flow has multiple steps', () => {
    const p = buildStepPrompt('backend-writer', { ...base, flowRoles: ['backend-writer', 'frontend-engineer'] });
    expect(p).toContain('1. backend-writer ← YOU');
    expect(p).toContain('2. frontend-engineer');
    expect(p).toMatch(/ONLY the work that belongs to your step/);
  });

  it('single-step flows get no scope lines', () => {
    const p = buildStepPrompt('solo', { ...base, flowRoles: ['solo'] });
    expect(p).not.toContain('← YOU');
  });

  it('every template demands repo-root layout and forbids code in .orca', () => {
    for (const role of ['plan', 'execute', 'whatever-custom']) {
      const p = buildStepPrompt(role, { ...base, flowRoles: ['plan', 'execute', 'whatever-custom'] });
      expect(p).toMatch(/REPOSITORY ROOT/);
      expect(p).toMatch(/NEVER create application code inside \.orca/);
    }
  });

  it('custom prompts also get scope and layout appended', () => {
    const p = buildStepPrompt('frontend', { ...base, customPrompt: 'Build a beautiful UI.', flowRoles: ['backend', 'frontend'] });
    expect(p).toContain('Build a beautiful UI.');
    expect(p).toContain('2. frontend ← YOU');
    expect(p).toMatch(/REPOSITORY ROOT/);
  });
});
