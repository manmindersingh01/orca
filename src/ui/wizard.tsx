import React, { useReducer } from 'react';
import { Box, Text, render, useInput, useStdin } from 'ink';
import TextInput from 'ink-text-input';
import { execaSync } from 'execa';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FlowDef } from '../types.js';
import { editorFields, initialState, qaTargets, reduce, toFlowDef } from './wizard-state.js';
import type { FieldName, StepDraft, WizardAction, WizardState } from './wizard-state.js';

export interface WizardResult {
  flowDef: FlowDef;
  taskPrompt: string;
}

const TEXT_FIELDS: FieldName[] = ['role', 'model', 'maxRounds'];

/** Opens $EDITOR on a temp file seeded with `current`; returns the edited text. */
function editInstructions(current: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'orca-wiz-')), 'instructions.md');
  writeFileSync(file, current);
  process.stdin.setRawMode?.(false);
  try {
    execaSync(process.env.EDITOR ?? 'vi', [file], { stdio: 'inherit' });
  } catch {
    // best-effort; field keeps whatever the file holds
  }
  process.stdin.setRawMode?.(true);
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return current;
  }
}

function stepSummary(s: StepDraft, i: number): string {
  const bits = [`${i + 1}. ${s.role.padEnd(12)} ${s.provider}${s.model ? ':' + s.model : ''}`];
  if (s.gate) bits.push('[gate]');
  if (s.ask) bits.push(`[qa→${s.ask} ×${s.maxRounds}]`);
  if (s.instructions) bits.push('[custom prompt]');
  return bits.join('  ');
}

function Hub({ s }: { s: WizardState }) {
  return (
    <Box borderStyle="round" flexDirection="column" paddingX={1}>
      <Text bold>orca — new flow</Text>
      {s.steps.length === 0 ? (
        <Text dimColor>no steps yet — press (a) to add one</Text>
      ) : (
        s.steps.map((st, i) => (
          <Text key={i} inverse={i === s.cursor}>
            {i === s.cursor ? '▸ ' : '  '}
            {stepSummary(st, i)}
          </Text>
        ))
      )}
      {s.error && <Text color="red">{s.error}</Text>}
      <Text dimColor>(a)dd (e)dit (d)elete ↑↓ select (enter) run (q)uit</Text>
    </Box>
  );
}

function FieldRow({ s, field, dispatch }: { s: WizardState; field: FieldName; dispatch: (a: WizardAction) => void }) {
  const focused = s.field === field;
  const d = s.draft;
  const label = (
    {
      role: 'role        ',
      provider: 'provider    ',
      model: 'model       ',
      instructions: 'instructions',
      gate: 'gate        ',
      ask: 'ask (Q&A)   ',
      maxRounds: 'max rounds  ',
    } as Record<FieldName, string>
  )[field];

  let control: React.ReactNode;
  if (TEXT_FIELDS.includes(field) && focused) {
    const fields = editorFields(s.draft);
    const isLast = fields.indexOf(field) === fields.length - 1;
    control = (
      <TextInput
        value={String(d[field])}
        onChange={(v) => dispatch({ type: 'set', field, value: v })}
        onSubmit={() => dispatch(isLast ? { type: 'editor-save' } : { type: 'focus-next' })}
      />
    );
  } else if (field === 'provider') {
    control = <Text>{`◂ ${d.provider} ▸`}</Text>;
  } else if (field === 'gate') {
    control = <Text>{d.gate ? 'yes' : 'no'} ◂▸</Text>;
  } else if (field === 'ask') {
    control = <Text>{d.ask || 'none'} ◂▸</Text>;
  } else if (field === 'instructions') {
    const preview = d.instructions ? d.instructions.split('\n')[0].slice(0, 50) : '(built-in role template)';
    control = <Text>{preview}{focused ? '  — press (e) to edit in $EDITOR' : ''}</Text>;
  } else {
    control = <Text>{String(d[field])}</Text>;
  }

  return (
    <Box>
      <Text color={focused ? 'cyan' : undefined}>{focused ? '▸ ' : '  '}{label} </Text>
      {control}
    </Box>
  );
}

function Editor({ s, dispatch }: { s: WizardState; dispatch: (a: WizardAction) => void }) {
  return (
    <Box borderStyle="round" flexDirection="column" paddingX={1}>
      <Text bold>{s.editIndex === null ? 'add step' : `edit step ${s.editIndex + 1}`}</Text>
      {editorFields(s.draft).map((f) => (
        <FieldRow key={f} s={s} field={f} dispatch={dispatch} />
      ))}
      {s.error && <Text color="red">{s.error}</Text>}
      <Text dimColor>↑↓ field  ◂▸ toggle  (enter) next / save on last  (esc) cancel</Text>
    </Box>
  );
}

function Wizard({ onDone }: { onDone: (r: WizardResult | null) => void }) {
  const [s, dispatch] = useReducer(reduce, undefined, initialState);
  const { isRawModeSupported } = useStdin();

  const cycle = (field: 'provider' | 'gate' | 'ask', dir: 1 | -1) => {
    if (field === 'provider') {
      dispatch({ type: 'set', field, value: s.draft.provider === 'claude' ? 'codex' : 'claude' });
    } else if (field === 'gate') {
      dispatch({ type: 'set', field, value: !s.draft.gate });
    } else {
      const options = ['', ...qaTargets(s.steps, s.editIndex)];
      const i = options.indexOf(s.draft.ask);
      const next = (i + dir + options.length) % options.length;
      dispatch({ type: 'set', field, value: options[next] });
    }
  };

  useInput(
    (ch, key) => {
      if (s.screen === 'hub') {
        if (ch === 'a') dispatch({ type: 'hub-add' });
        else if (ch === 'e') dispatch({ type: 'hub-edit' });
        else if (ch === 'd') dispatch({ type: 'hub-delete' });
        else if (ch === 'q') onDone(null);
        else if (key.upArrow) dispatch({ type: 'hub-up' });
        else if (key.downArrow) dispatch({ type: 'hub-down' });
        else if (key.return) dispatch({ type: 'hub-continue' });
        return;
      }
      if (s.screen === 'editor') {
        const fields = editorFields(s.draft);
        const isLast = fields.indexOf(s.field) === fields.length - 1;
        if (key.escape) dispatch({ type: 'editor-cancel' });
        else if (key.upArrow) dispatch({ type: 'focus-prev' });
        else if (key.downArrow || key.tab) dispatch({ type: 'focus-next' });
        else if (key.ctrl && ch === 's' && !TEXT_FIELDS.includes(s.field)) dispatch({ type: 'editor-save' });
        else if (key.return && !TEXT_FIELDS.includes(s.field)) dispatch(isLast ? { type: 'editor-save' } : { type: 'focus-next' });
        else if ((key.leftArrow || key.rightArrow) && (s.field === 'provider' || s.field === 'gate' || s.field === 'ask'))
          cycle(s.field, key.rightArrow ? 1 : -1);
        else if (ch === 'e' && s.field === 'instructions')
          dispatch({ type: 'set', field: 'instructions', value: editInstructions(s.draft.instructions) });
        return;
      }
    },
    { isActive: isRawModeSupported === true },
  );

  return (
    <Box flexDirection="column">
      {s.screen === 'hub' && <Hub s={s} />}
      {s.screen === 'editor' && <Editor s={s} dispatch={dispatch} />}
      {s.screen === 'task' && (
        <Box borderStyle="round" flexDirection="column" paddingX={1}>
          <Text bold>task</Text>
          <Box>
            <Text>what should this flow do? </Text>
            <TextInput
              value={s.taskPrompt}
              onChange={(v) => dispatch({ type: 'task-set', value: v })}
              onSubmit={(t) => {
                if (t.trim()) onDone({ flowDef: toFlowDef(s.steps), taskPrompt: t.trim() });
              }}
            />
          </Box>
        </Box>
      )}
    </Box>
  );
}

export function runWizard(): Promise<WizardResult | null> {
  return new Promise((resolve) => {
    const instance = render(<Wizard onDone={(r) => { instance.unmount(); resolve(r); }} />);
  });
}
