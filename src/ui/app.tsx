import React, { useEffect, useState } from 'react';
import { Box, Text, render, useInput, useStdin, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { execaSync } from 'execa';
import type { EngineIO, GateDecision, GateRequest, UiEvent } from '../engine.js';
import { applyEvent, estimateRows, formatTokens, initialLive, spinnerFrame } from './live.js';

interface StepView {
  idx: number;
  role: string;
  provider: string;
  model?: string;
  status: string;
}

interface MsgView {
  sender: string;
  kind: string;
  text: string;
  tone?: string;
}

interface PendingGate {
  request: GateRequest;
  resolve: (d: GateDecision) => void;
}

type Listener = {
  onEvent: (e: UiEvent) => void;
  onGate: (g: PendingGate) => void;
};

function statusIcon(s: string): string {
  return s === 'done' ? '✔' : s === 'running' ? '▶' : s === 'failed' ? '✘' : '○';
}

const SENDER_COLOR: Record<string, string> = { claude: 'yellow', codex: 'cyan', user: 'magenta', system: 'gray' };

function line(m: MsgView, i: number) {
  if (m.kind === 'thinking')
    return (
      <Text key={i} dimColor italic wrap="wrap">
        ∴ {m.text}
      </Text>
    );
  if (m.tone === 'tool' || m.tone === 'tool-fail')
    return (
      <Text key={i} dimColor color={m.tone === 'tool-fail' ? 'red' : undefined} wrap="wrap">
        {m.text}
      </Text>
    );
  return (
    <Text key={i} color={m.kind === 'question' ? 'yellow' : m.kind === 'answer' ? 'green' : undefined} wrap="wrap">
      <Text color={SENDER_COLOR[m.sender]} bold>[{m.sender}]</Text>
      {m.kind !== 'output' ? ` ${m.kind.toUpperCase()}` : ''} {m.text}
    </Text>
  );
}

function App({ subscribe }: { subscribe: (l: Listener) => void }) {
  const [steps, setSteps] = useState<StepView[]>([]);
  const [messages, setMessages] = useState<MsgView[]>([]);
  const [taskStatus, setTaskStatus] = useState('running');
  const [gate, setGate] = useState<PendingGate | null>(null);
  const [answering, setAnswering] = useState(false);
  const [input, setInput] = useState('');
  const [live, setLive] = useState(initialLive());
  const [stepStart, setStepStart] = useState<number | null>(null);
  const [stepTokens, setStepTokens] = useState<Record<number, number>>({});
  const [tick, setTick] = useState(0);
  const { isRawModeSupported } = useStdin();
  const { stdout } = useStdout();
  const running = taskStatus === 'running' && stepStart !== null;

  useEffect(() => {
    subscribe({
      onEvent: (e) => {
        if (e.type === 'task') setTaskStatus(e.status);
        if (e.type === 'step')
          setSteps((prev) => {
            const next = prev.filter((s) => s.idx !== e.idx);
            next.push({ idx: e.idx, role: e.role, provider: e.provider, model: e.model, status: e.status });
            return next.sort((a, b) => a.idx - b.idx);
          });
        if (e.type === 'message')
          setMessages((prev) => [...prev.slice(-200), { sender: e.sender, kind: e.kind, text: e.text, tone: e.tone }]);
        setLive((prev) => applyEvent(prev, e));
        if (e.type === 'step' && e.status === 'running') setStepStart(Date.now());
        if (e.type === 'step' && e.status !== 'running') setStepStart(null);
        if (e.type === 'usage')
          setStepTokens((prev) => ({ ...prev, [e.stepIdx]: (prev[e.stepIdx] ?? 0) + e.inputTokens + e.outputTokens }));
        if (e.type === 'thinking')
          setMessages((prev) => [...prev.slice(-200), { sender: e.sender, kind: 'thinking', text: e.text }]);
      },
      onGate: (g) => setGate(g),
    });
  }, [subscribe]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTick((n) => n + 1), 120);
    return () => clearInterval(t);
  }, [running]);

  const settle = (d: GateDecision) => {
    gate?.resolve(d);
    setGate(null);
    setAnswering(false);
    setInput('');
  };

  useInput(
    (ch) => {
      if (!gate || answering) return;
      if (ch === 'c' || ch === 'y') settle({ action: 'approve' });
      if (ch === 'q' || ch === 'n') settle({ action: 'abort' });
      if (ch === 'r' && gate.request.reason === 'step-failed') settle({ action: 'retry' });
      if (ch === 'a' && gate.request.reason !== 'step-failed') setAnswering(true);
      if (ch === 'e' && gate.request.artifactPath) {
        // suspend raw mode while $EDITOR owns the terminal
        process.stdin.setRawMode?.(false);
        try {
          execaSync(process.env.EDITOR ?? 'vi', [gate.request.artifactPath], { stdio: 'inherit' });
        } catch {
          // editor exit is best-effort; the gate stays open either way
        }
        process.stdin.setRawMode?.(true);
      }
    },
    // ink's useInput only skips raw mode when isActive is strictly false, but
    // isRawModeSupported is stdin.isTTY, which is undefined when piped — coerce.
    { isActive: isRawModeSupported === true },
  );

  const currentProvider = () => steps.find((s) => s.status === 'running')?.provider ?? '';

  const totalRows = stdout?.rows ?? 40;
  const transcriptRows = Math.max(8, totalRows - steps.length - 10);

  const innerWidth = (stdout?.columns ?? 80) - 6; // borders + padding + sender tag slack
  const visible = messages.slice(-Math.max(10, transcriptRows));
  const contentRows = estimateRows(
    [...visible.map((m) => `[${m.sender}] ${m.text}`), ...(live.tail ? [live.tail] : [])],
    innerWidth,
  );
  const transcriptHeight = Math.min(transcriptRows, Math.max(3, contentRows + 2)); // +2 for the border rows

  return (
    <Box flexDirection="column">
      <Box borderStyle="round" flexDirection="column" paddingX={1}>
        <Text bold>orca — task: {taskStatus}</Text>
        {steps.map((s) => (
          <Text key={s.idx}>
            {statusIcon(s.status)} {s.role.padEnd(8)}{' '}
            <Text color={SENDER_COLOR[s.provider]}>
              {s.provider}
              {s.model ? `:${s.model}` : ''}
            </Text>{' '}
            — {s.status}
            {stepTokens[s.idx] !== undefined ? <Text dimColor> ({formatTokens(stepTokens[s.idx])} tok)</Text> : null}
          </Text>
        ))}
      </Box>
      <Box
        borderStyle="round"
        flexDirection="column"
        justifyContent="flex-end"
        paddingX={1}
        height={transcriptHeight}
        overflow="hidden"
      >
        {visible.length === 0 && !live.tail ? (
          <Text dimColor>waiting for output…</Text>
        ) : (
          <>
            {visible.map(line)}
            {live.tail !== '' ? (
              <Text dimColor italic={live.tailChannel === 'thinking'} wrap="wrap">
                {live.tailChannel === 'thinking' ? '∴ ' : ''}
                {live.tail}▌
              </Text>
            ) : null}
          </>
        )}
      </Box>
      <Box borderStyle="round" paddingX={1} flexDirection="column">
        {gate ? (
          answering ? (
            <Box>
              <Text>answer: </Text>
              <TextInput value={input} onChange={setInput} onSubmit={(t) => settle({ action: 'answer', text: t })} />
            </Box>
          ) : (
            <>
              <Text color="yellow">
                ⏸ GATE ({gate.request.reason}) step {gate.request.stepIdx} [{gate.request.role}]: {gate.request.detail.slice(0, 120)}
              </Text>
              <Text dimColor>
                {gate.request.reason === 'step-failed'
                  ? '(c)ontinue=retry (r)etry (q)uit'
                  : `(c)ontinue (a)nswer${gate.request.artifactPath ? ' (e)dit-artifact' : ''} (q)uit`}
              </Text>
            </>
          )
        ) : running ? (
          <Text>
            <Text color="green">{spinnerFrame(tick)}</Text> {currentProvider()} · {live.activity}{' '}
            <Text dimColor>
              ({Math.floor((Date.now() - (stepStart ?? Date.now())) / 1000)}s · ~{formatTokens(live.estTokens)} tok)
            </Text>
          </Text>
        ) : (
          <Text dimColor>idle</Text>
        )}
      </Box>
    </Box>
  );
}

export async function createTuiIO(): Promise<{ io: EngineIO; done: () => void }> {
  let listener: Listener | null = null;
  const buffered: UiEvent[] = [];
  const bufferedGates: PendingGate[] = [];
  const subscribe = (l: Listener) => {
    listener = l;
    for (const e of buffered) l.onEvent(e);
    buffered.length = 0;
    for (const g of bufferedGates) l.onGate(g);
    bufferedGates.length = 0;
  };
  const instance = render(<App subscribe={subscribe} />);
  const io: EngineIO = {
    event(e) {
      if (listener) listener.onEvent(e);
      else buffered.push(e);
    },
    gate(request) {
      return new Promise<GateDecision>((resolve) => {
        if (listener) listener.onGate({ request, resolve });
        else bufferedGates.push({ request, resolve });
      });
    },
  };
  return { io, done: () => instance.unmount() };
}
