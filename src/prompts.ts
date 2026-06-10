export interface PromptCtx {
  taskPrompt: string;
  taskDirRel: string;
  qaEnabled: boolean;
  customPrompt?: string;
}

export function requiredArtifact(role: string): string | null {
  if (role === 'plan') return 'plan.md';
  if (role === 'review') return 'review.md';
  return null;
}

const QA_PROTOCOL = [
  'If anything is ambiguous, contradictory, or underspecified, do NOT guess.',
  'Instead, reply with a single line in exactly this format and then stop:',
  'QUESTION: <your question>',
].join('\n');

export function buildStepPrompt(role: string, ctx: PromptCtx): string {
  const qa = ctx.qaEnabled ? `\n\n${QA_PROTOCOL}` : '';
  if (ctx.customPrompt) {
    const artifact = requiredArtifact(role);
    return [
      ctx.customPrompt.trim(),
      `Original task: ${ctx.taskPrompt}`,
      `Shared artifacts live in ${ctx.taskDirRel}/.`,
      ...(artifact ? [`Required output: you MUST write ${ctx.taskDirRel}/${artifact}.`] : []),
    ].join('\n\n') + qa;
  }
  if (role === 'plan') {
    return [
      `You are the planner. Task: ${ctx.taskPrompt}`,
      `Write a complete implementation plan to ${ctx.taskDirRel}/plan.md in this repository.`,
      'The plan MUST include a "## Files" section: a bullet list of the file paths the implementation will create or modify.',
      'Do NOT implement anything; only write the plan file.',
    ].join('\n') + qa;
  }
  if (role === 'execute') {
    return [
      `Read the plan at ${ctx.taskDirRel}/plan.md and implement it by editing files in this repository.`,
      `Original task for reference: ${ctx.taskPrompt}`,
      'When finished, summarize what you changed in your final message.',
    ].join('\n') + qa;
  }
  if (role === 'review') {
    return [
      `Review this repository's current changes against the plan at ${ctx.taskDirRel}/plan.md.`,
      `Original task: ${ctx.taskPrompt}`,
      `Write your findings to ${ctx.taskDirRel}/review.md: what matches, what deviates, any bugs or risks.`,
    ].join('\n') + qa;
  }
  return [`Task (role: ${role}): ${ctx.taskPrompt}`, `Shared artifacts live in ${ctx.taskDirRel}/.`].join('\n') + qa;
}

export function forwardQuestionPrompt(fromRole: string, question: string, taskDirRel: string): string {
  return [
    `The ${fromRole} agent working from your plan asks:`,
    question,
    `Answer concretely and decisively. If the plan itself needs amending, also update ${taskDirRel}/plan.md.`,
  ].join('\n');
}

export function answerPrompt(answer: string): string {
  return [
    'Answer to your question:',
    answer,
    'Continue the task. Only ask another QUESTION if you are still blocked.',
  ].join('\n');
}

export function continuePrompt(): string {
  return 'You were interrupted. Continue the task from where you left off. If you had already finished, restate your final summary.';
}

export function feedbackPrompt(text: string): string {
  return `The user reviewed your output and says:\n${text}\nApply this feedback, updating any artifact files you own, then summarize.`;
}
