import { Command } from 'commander';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Engine } from './engine.js';
import type { EngineIO } from './engine.js';
import { ClaudeProvider } from './adapters/claude.js';
import { CodexProvider } from './adapters/codex.js';
import { consoleIO } from './io/console.js';
import { runDoctor } from './doctor.js';
import type { Provider, ProviderName, Route } from './types.js';

function setup(repo: string) {
  const repoDir = resolve(repo);
  mkdirSync(join(repoDir, '.orca'), { recursive: true });
  const db = openDb(join(repoDir, '.orca', 'orca.db'));
  const config = loadConfig(repoDir);
  const providers: Record<ProviderName, Provider> = { claude: new ClaudeProvider(), codex: new CodexProvider() };
  return { repoDir, db, config, providers };
}

function parseStepOverrides(values: string[]): Record<string, Route> {
  const out: Record<string, Route> = {};
  for (const v of values) {
    const m = v.match(/^([^=]+)=(claude|codex)(?::(.+))?$/);
    if (!m) throw new Error(`bad --step "${v}" — expected role=provider[:model]`);
    out[m[1]] = { provider: m[2] as ProviderName, model: m[3] };
  }
  return out;
}

async function makeIO(noUi: boolean): Promise<{ io: EngineIO; done: () => void }> {
  if (noUi) return { io: consoleIO(), done: () => {} };
  const { createTuiIO } = await import('./ui/app.js');
  return createTuiIO();
}

async function wizardRun(repo: string): Promise<void> {
  if (!process.stdin.isTTY) throw new Error('the wizard needs an interactive terminal');
  const { repoDir, db, config, providers } = setup(repo);
  const { runWizard } = await import('./ui/wizard.js');
  const result = await runWizard();
  if (!result) return; // cancelled at the hub
  const { io, done } = await makeIO(false);
  let status = '';
  try {
    const taskId = await new Engine({ db, config, providers, io }).runTask({
      flow: '(wizard)',
      flowDef: result.flowDef,
      prompt: result.taskPrompt,
      repo: repoDir,
      tags: [],
      paths: [],
    });
    status = `task #${taskId}: ${db.getTask(taskId).status}`;
  } finally {
    done();
  }
  console.log(status);
}

export function buildProgram(): Command {
  const program = new Command().name('orca').description('Cross-subscription AI coding orchestrator');

  program
    .command('run')
    .argument('[flow]', 'flow name from flows.yaml (omit to launch the wizard)')
    .argument('[prompt...]', 'task prompt')
    .option('--repo <dir>', 'target repository', '.')
    .option('--tag <tag...>', 'routing tags', [])
    .option('--path <glob...>', 'known path set for routing rules', [])
    .option('--step <override...>', 'role=provider[:model] inline override', [])
    .option('--no-ui', 'plain streaming logs instead of the TUI')
    .action(async (flow: string | undefined, promptParts: string[] | undefined, opts) => {
      if (!flow) return wizardRun(opts.repo);
      if (!promptParts || promptParts.length === 0) throw new Error('missing task prompt — usage: orca run <flow> "<task>"');
      const { repoDir, db, config, providers } = setup(opts.repo);
      const stepOverrides = parseStepOverrides(opts.step);
      const { io, done } = await makeIO(!opts.ui);
      let status: string;
      try {
        const taskId = await new Engine({ db, config, providers, io }).runTask({
          flow,
          prompt: promptParts.join(' '),
          repo: repoDir,
          tags: opts.tag,
          paths: opts.path,
          stepOverrides,
        });
        const finalStatus = db.getTask(taskId).status;
        status = `task #${taskId}: ${finalStatus}`;
        if (finalStatus === 'failed' || finalStatus === 'aborted') process.exitCode = 1;
      } finally {
        done();
      }
      console.log(status!);
    });

  program
    .command('new')
    .description('define a flow interactively and run it (not saved)')
    .option('--repo <dir>', 'target repository', '.')
    .action(async (opts) => wizardRun(opts.repo));

  program
    .command('resume')
    .argument('<taskId>', 'task to resume', (v: string) => Number.parseInt(v, 10))
    .option('--repo <dir>', 'target repository', '.')
    .option('--no-ui', 'plain streaming logs')
    .action(async (taskId: number, opts) => {
      const { db, config, providers } = setup(opts.repo);
      const { io, done } = await makeIO(!opts.ui);
      let status: string;
      try {
        await new Engine({ db, config, providers, io }).resumeTask(taskId);
        const finalStatus = db.getTask(taskId).status;
        status = `task #${taskId}: ${finalStatus}`;
        if (finalStatus === 'failed' || finalStatus === 'aborted') process.exitCode = 1;
      } finally {
        done();
      }
      console.log(status!);
    });

  program
    .command('continue')
    .argument('<taskId>', 'finished task to give feedback to', (v: string) => Number.parseInt(v, 10))
    .argument('<feedback...>', 'what to change')
    .option('--step <role>', 'which step session to continue (default: last step with a session)')
    .option('--repo <dir>', 'target repository', '.')
    .option('--no-ui', 'plain streaming logs')
    .action(async (taskId: number, feedbackParts: string[], opts) => {
      const { db, config, providers } = setup(opts.repo);
      const { io, done } = await makeIO(!opts.ui);
      let status: string;
      try {
        await new Engine({ db, config, providers, io }).continueTask(taskId, feedbackParts.join(' '), opts.step);
        const finalStatus = db.getTask(taskId).status;
        status = `task #${taskId}: ${finalStatus}`;
        if (finalStatus === 'failed' || finalStatus === 'aborted') process.exitCode = 1;
      } finally {
        done();
      }
      console.log(status!);
    });

  program
    .command('retry')
    .argument('<taskId>', 'task with a failed step', (v: string) => Number.parseInt(v, 10))
    .option('--repo <dir>', 'target repository', '.')
    .option('--step <override...>', 'role=provider[:model] reroute for the retried step', [])
    .option('--no-ui', 'plain streaming logs')
    .action(async (taskId: number, opts) => {
      const { db, config, providers } = setup(opts.repo);
      const stepOverrides = parseStepOverrides(opts.step);
      const { io, done } = await makeIO(!opts.ui);
      let status: string;
      try {
        await new Engine({ db, config, providers, io }).resumeTask(taskId, stepOverrides);
        const finalStatus = db.getTask(taskId).status;
        status = `task #${taskId}: ${finalStatus}`;
        if (finalStatus === 'failed' || finalStatus === 'aborted') process.exitCode = 1;
      } finally {
        done();
      }
      console.log(status!);
    });

  program
    .command('history')
    .option('--repo <dir>', 'target repository', '.')
    .option('--json', 'machine-readable output')
    .action((opts) => {
      const { db } = setup(opts.repo);
      const tasks = db.listTasks();
      if (opts.json) return console.log(JSON.stringify(tasks, null, 2));
      for (const t of tasks) console.log(`#${t.id}\t${t.status}\t${t.flow}\t${t.created_at}\t${t.prompt.slice(0, 60)}`);
    });

  program
    .command('show')
    .argument('<taskId>', 'task to replay', (v: string) => Number.parseInt(v, 10))
    .option('--repo <dir>', 'target repository', '.')
    .option('--json', 'machine-readable output')
    .action((taskId: number, opts) => {
      const { db } = setup(opts.repo);
      const task = db.getTask(taskId);
      const steps = db.getSteps(taskId);
      const messages = db.getMessages(taskId);
      if (opts.json) return console.log(JSON.stringify({ task, steps, messages }, null, 2));
      console.log(`task #${task.id} [${task.status}] flow=${task.flow}\n  ${task.prompt}\n`);
      for (const s of steps)
        console.log(`step ${s.idx} [${s.role}] ${s.provider}${s.model ? ':' + s.model : ''} ${s.status} (${s.input_tokens}/${s.output_tokens} tok)${s.error ? ' error: ' + s.error : ''}`);
      console.log('');
      for (const m of messages) console.log(`[${m.sender}]${m.kind === 'output' ? '' : ' ' + m.kind.toUpperCase()} ${m.content}`);
    });

  program
    .command('doctor')
    .option('--live', 'also run a one-prompt probe through each provider (uses a few tokens)')
    .action(async (opts) => {
      const checks = await runDoctor([new ClaudeProvider(), new CodexProvider()], Boolean(opts.live));
      for (const c of checks) console.log(`${c.ok ? '✔' : '✘'} ${c.name}: ${c.detail}`);
      process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
    });

  return program;
}
