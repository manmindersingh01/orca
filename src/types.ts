export type ProviderName = 'claude' | 'codex';

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export interface StepDef {
  role: string;
  provider: ProviderName;
  model?: string;
  /** Custom instructions replacing the built-in role template (task/artifact context still appended). */
  prompt?: string;
  gate?: boolean;
  qa?: { ask: string; max_rounds: number };
  sandbox?: SandboxMode;
}

export interface FlowDef {
  steps: StepDef[];
}

export interface RuleDef {
  match: { role?: string; paths?: string[]; tags?: string[] };
  use: { provider?: ProviderName; model?: string };
}

export interface OrcaConfig {
  flows: Record<string, FlowDef>;
  rules: RuleDef[];
}

export interface Route {
  provider: ProviderName;
  model?: string;
}

export type StepEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'delta'; channel: 'text' | 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; name: string; detail?: string }
  | { kind: 'tool-done'; name: string; detail?: string; ok: boolean }
  | { kind: 'usage'; inputTokens: number; outputTokens: number }
  | { kind: 'error'; message: string };

export interface StepResult {
  sessionId: string | null;
  finalText: string;
  inputTokens: number;
  outputTokens: number;
}

export interface RunOpts {
  prompt: string;
  cwd: string;
  model?: string;
  sandbox?: SandboxMode;
}

export interface Provider {
  readonly name: ProviderName;
  run(opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult>;
  resume(sessionId: string, opts: RunOpts, onEvent?: (e: StepEvent) => void): Promise<StepResult>;
}
