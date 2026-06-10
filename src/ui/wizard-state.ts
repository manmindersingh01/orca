import { validateFlowQa } from '../config.js';
import type { FlowDef, ProviderName, StepDef } from '../types.js';

export interface StepDraft {
  role: string;
  provider: ProviderName;
  model: string;        // '' = provider default
  instructions: string; // '' = built-in role template
  gate: boolean;
  ask: string;          // '' = no Q&A
  maxRounds: string;    // text field; validated on save
}

export type FieldName = 'role' | 'provider' | 'model' | 'instructions' | 'gate' | 'ask' | 'maxRounds';
export type Screen = 'hub' | 'editor' | 'task';

export interface WizardState {
  screen: Screen;
  steps: StepDraft[];
  cursor: number;            // hub selection
  editIndex: number | null;  // null = adding a new step
  draft: StepDraft;
  field: FieldName;          // editor focus
  error: string | null;
  taskPrompt: string;
}

export function emptyDraft(): StepDraft {
  return { role: '', provider: 'claude', model: '', instructions: '', gate: false, ask: '', maxRounds: '3' };
}

export function initialState(): WizardState {
  return { screen: 'hub', steps: [], cursor: 0, editIndex: null, draft: emptyDraft(), field: 'role', error: null, taskPrompt: '' };
}

/** Roles a step may interrogate: roles of steps strictly EARLIER than the edited position. */
export function qaTargets(steps: StepDraft[], editIndex: number | null): string[] {
  const upto = editIndex === null ? steps.length : editIndex;
  return steps.slice(0, upto).map((s) => s.role);
}

export function editorFields(draft: StepDraft): FieldName[] {
  const base: FieldName[] = ['role', 'provider', 'model', 'instructions', 'gate', 'ask'];
  return draft.ask ? [...base, 'maxRounds'] : base;
}

export function validateDraft(draft: StepDraft, steps: StepDraft[], editIndex: number | null): string | null {
  const role = draft.role.trim();
  if (!role) return 'role is required';
  if (steps.some((s, i) => i !== editIndex && s.role === role)) return `role "${role}" already exists in this flow`;
  if (draft.ask) {
    if (!qaTargets(steps, editIndex).includes(draft.ask)) return `qa target "${draft.ask}" is not an earlier step`;
    const n = Number(draft.maxRounds);
    if (!Number.isInteger(n) || n < 1) return 'max rounds must be a positive integer';
  }
  return null;
}

export type WizardAction =
  | { type: 'hub-up' }
  | { type: 'hub-down' }
  | { type: 'hub-add' }
  | { type: 'hub-edit' }
  | { type: 'hub-delete' }
  | { type: 'hub-continue' }
  | { type: 'set'; field: FieldName; value: string | boolean }
  | { type: 'focus-next' }
  | { type: 'focus-prev' }
  | { type: 'editor-save' }
  | { type: 'editor-cancel' }
  | { type: 'task-set'; value: string };

export function reduce(s: WizardState, a: WizardAction): WizardState {
  switch (a.type) {
    case 'hub-up':
      return { ...s, cursor: Math.max(0, s.cursor - 1) };
    case 'hub-down':
      return { ...s, cursor: Math.min(Math.max(0, s.steps.length - 1), s.cursor + 1) };
    case 'hub-add':
      return { ...s, screen: 'editor', editIndex: null, draft: emptyDraft(), field: 'role', error: null };
    case 'hub-edit':
      if (!s.steps.length) return s;
      return { ...s, screen: 'editor', editIndex: s.cursor, draft: { ...s.steps[s.cursor] }, field: 'role', error: null };
    case 'hub-delete': {
      if (!s.steps.length) return s;
      const steps = s.steps.filter((_, i) => i !== s.cursor);
      return { ...s, steps, cursor: Math.min(s.cursor, Math.max(0, steps.length - 1)) };
    }
    case 'hub-continue': {
      if (!s.steps.length) return { ...s, error: 'define at least one step first' };
      try {
        validateFlowQa('(wizard)', toFlowDef(s.steps));
      } catch (err) {
        return { ...s, error: err instanceof Error ? err.message : String(err) };
      }
      return { ...s, screen: 'task', error: null };
    }
    case 'set': {
      const draft = { ...s.draft, [a.field]: a.value };
      const fields = editorFields(draft);
      const field = fields.includes(s.field) ? s.field : 'ask';
      return { ...s, draft, field, error: null };
    }
    case 'focus-next':
    case 'focus-prev': {
      const fields = editorFields(s.draft);
      const i = fields.indexOf(s.field);
      const next = a.type === 'focus-next' ? Math.min(fields.length - 1, i + 1) : Math.max(0, i - 1);
      return { ...s, field: fields[next] };
    }
    case 'editor-save': {
      const clean = { ...s.draft, role: s.draft.role.trim() };
      const error = validateDraft(clean, s.steps, s.editIndex);
      if (error) return { ...s, error };
      const steps = s.editIndex === null ? [...s.steps, clean] : s.steps.map((st, i) => (i === s.editIndex ? clean : st));
      return { ...s, screen: 'hub', steps, cursor: s.editIndex ?? steps.length - 1, error: null };
    }
    case 'editor-cancel':
      return { ...s, screen: 'hub', error: null };
    case 'task-set':
      return { ...s, taskPrompt: a.value };
  }
}

export function toFlowDef(steps: StepDraft[]): FlowDef {
  return {
    steps: steps.map((d): StepDef => ({
      role: d.role.trim(),
      provider: d.provider,
      ...(d.model.trim() ? { model: d.model.trim() } : {}),
      ...(d.instructions.trim() ? { prompt: d.instructions.trim() } : {}),
      ...(d.gate ? { gate: true } : {}),
      ...(d.ask ? { qa: { ask: d.ask, max_rounds: Number(d.maxRounds) } } : {}),
    })),
  };
}
