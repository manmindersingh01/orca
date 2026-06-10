import { describe, expect, it } from 'vitest';
import {
  emptyDraft, editorFields, initialState, qaTargets, reduce, toFlowDef, validateDraft,
} from '../src/ui/wizard-state.js';
import type { StepDraft, WizardState } from '../src/ui/wizard-state.js';

function draft(over: Partial<StepDraft> = {}): StepDraft {
  return { ...emptyDraft(), role: 'plan', ...over };
}

function withSteps(...steps: StepDraft[]): WizardState {
  return { ...initialState(), steps };
}

describe('hub actions', () => {
  it('add opens a fresh editor draft', () => {
    const s = reduce(initialState(), { type: 'hub-add' });
    expect(s.screen).toBe('editor');
    expect(s.editIndex).toBeNull();
    expect(s.draft).toEqual(emptyDraft());
  });

  it('edit copies the selected step into the draft', () => {
    const s = reduce({ ...withSteps(draft(), draft({ role: 'execute', provider: 'codex' })), cursor: 1 }, { type: 'hub-edit' });
    expect(s.screen).toBe('editor');
    expect(s.editIndex).toBe(1);
    expect(s.draft.role).toBe('execute');
  });

  it('delete removes the selected step and clamps the cursor', () => {
    const s = reduce({ ...withSteps(draft(), draft({ role: 'b' })), cursor: 1 }, { type: 'hub-delete' });
    expect(s.steps).toHaveLength(1);
    expect(s.cursor).toBe(0);
  });

  it('continue requires at least one step', () => {
    const s = reduce(initialState(), { type: 'hub-continue' });
    expect(s.screen).toBe('hub');
    expect(s.error).toMatch(/at least one step/);
    expect(reduce(withSteps(draft()), { type: 'hub-continue' }).screen).toBe('task');
  });

  it('continue blocks when a deleted step leaves a stale qa target', () => {
    const steps = [draft(), draft({ role: 'execute', ask: 'plan' })];
    let s = { ...withSteps(...steps), cursor: 0 };
    s = reduce(s, { type: 'hub-delete' }); // removes 'plan'
    s = reduce(s, { type: 'hub-continue' });
    expect(s.screen).toBe('hub');
    expect(s.error).toMatch(/qa.ask "plan"/);
  });

  it('continue blocks when a renamed role leaves a stale qa target', () => {
    let s = { ...withSteps(draft(), draft({ role: 'execute', ask: 'plan' })), cursor: 0 };
    s = reduce(s, { type: 'hub-edit' });
    s = reduce(s, { type: 'set', field: 'role', value: 'research' });
    s = reduce(s, { type: 'editor-save' });
    s = reduce(s, { type: 'hub-continue' });
    expect(s.screen).toBe('hub');
    expect(s.error).toMatch(/qa.ask "plan"/);
  });
});

describe('editor save validation', () => {
  it('rejects empty and duplicate roles', () => {
    expect(validateDraft(draft({ role: '  ' }), [], null)).toMatch(/required/);
    expect(validateDraft(draft({ role: 'plan' }), [draft()], null)).toMatch(/already exists/);
    // editing a step keeps its own role valid
    expect(validateDraft(draft({ role: 'plan' }), [draft()], 0)).toBeNull();
  });

  it('rejects a qa target that is not an earlier step', () => {
    expect(validateDraft(draft({ role: 'execute', ask: 'plan' }), [], null)).toMatch(/not an earlier step/);
    expect(validateDraft(draft({ role: 'execute', ask: 'plan' }), [draft()], null)).toBeNull();
  });

  it('rejects non-positive max rounds when ask is set', () => {
    expect(validateDraft(draft({ role: 'e', ask: 'plan', maxRounds: '0' }), [draft()], null)).toMatch(/positive/);
    expect(validateDraft(draft({ role: 'e', ask: 'plan', maxRounds: 'x' }), [draft()], null)).toMatch(/positive/);
  });

  it('rejects non-numeric junk like "3x" for max rounds', () => {
    expect(validateDraft(draft({ role: 'e', ask: 'plan', maxRounds: '3x' }), [draft()], null)).toMatch(/positive/);
    expect(validateDraft(draft({ role: 'e', ask: 'plan', maxRounds: '1.5' }), [draft()], null)).toMatch(/positive/);
  });

  it('save appends (add) or replaces (edit) and returns to hub', () => {
    const added = reduce({ ...initialState(), screen: 'editor', draft: draft() }, { type: 'editor-save' });
    expect(added.screen).toBe('hub');
    expect(added.steps).toHaveLength(1);

    const base = { ...withSteps(draft(), draft({ role: 'b' })), screen: 'editor' as const, editIndex: 1, draft: draft({ role: 'c' }) };
    const edited = reduce(base, { type: 'editor-save' });
    expect(edited.steps.map((s) => s.role)).toEqual(['plan', 'c']);
  });

  it('save with invalid draft stays in the editor with an error', () => {
    const s = reduce({ ...initialState(), screen: 'editor', draft: draft({ role: '' }) }, { type: 'editor-save' });
    expect(s.screen).toBe('editor');
    expect(s.error).toBeTruthy();
  });
});

describe('qaTargets / editorFields / focus', () => {
  it('qaTargets returns only earlier roles', () => {
    const steps = [draft(), draft({ role: 'execute' }), draft({ role: 'review' })];
    expect(qaTargets(steps, 1)).toEqual(['plan']);     // editing step 1
    expect(qaTargets(steps, null)).toEqual(['plan', 'execute', 'review']); // adding at the end
  });

  it('maxRounds field only appears when ask is set', () => {
    expect(editorFields(draft())).not.toContain('maxRounds');
    expect(editorFields(draft({ ask: 'plan' }))).toContain('maxRounds');
  });

  it('focus-next/prev clamp at the ends', () => {
    let s: WizardState = { ...initialState(), screen: 'editor', draft: draft() };
    expect(s.field).toBe('role');
    s = reduce(s, { type: 'focus-prev' });
    expect(s.field).toBe('role');
    for (let i = 0; i < 10; i++) s = reduce(s, { type: 'focus-next' });
    expect(s.field).toBe('ask'); // last field without maxRounds
  });

  it('clearing ask while focused on maxRounds moves focus to ask', () => {
    let s: WizardState = { ...initialState(), screen: 'editor', draft: draft({ role: 'e', ask: 'plan' }), field: 'maxRounds' };
    s = reduce(s, { type: 'set', field: 'ask', value: '' });
    expect(s.field).toBe('ask');
    s = reduce(s, { type: 'focus-next' });
    expect(s.field).toBe('ask'); // last field; clamped, not snapped to role
  });
});

describe('toFlowDef', () => {
  it('maps drafts to StepDefs, omitting empty optionals', () => {
    const steps = [
      draft({ gate: true, model: ' opus ' }),
      draft({ role: 'execute', provider: 'codex', instructions: ' Do the thing. ', ask: 'plan', maxRounds: '2' }),
    ];
    expect(toFlowDef(steps)).toEqual({
      steps: [
        { role: 'plan', provider: 'claude', model: 'opus', gate: true },
        { role: 'execute', provider: 'codex', prompt: 'Do the thing.', qa: { ask: 'plan', max_rounds: 2 } },
      ],
    });
  });
});
