import picomatch from 'picomatch';
import type { Route, RuleDef, StepDef } from './types.js';

export interface RoutingInput {
  role: string;
  paths: string[];
  tags: string[];
}

function ruleMatches(rule: RuleDef, input: RoutingInput): boolean {
  const { role, paths, tags } = rule.match;
  if (role !== undefined && role !== input.role) return false;
  if (tags !== undefined && !tags.some((t) => input.tags.includes(t))) return false;
  if (paths !== undefined) {
    if (input.paths.length === 0) return false;
    if (!paths.some((glob) => input.paths.some((p) => picomatch.isMatch(p, glob)))) return false;
  }
  return true;
}

export function resolveRoute(step: StepDef, rules: RuleDef[], input: RoutingInput): Route {
  const rule = rules.find((r) => ruleMatches(r, input));
  if (!rule) return { provider: step.provider, model: step.model };
  if (rule.use.provider && rule.use.provider !== step.provider) {
    // Provider switch: the step's model name belongs to the old provider.
    return { provider: rule.use.provider, model: rule.use.model };
  }
  return { provider: step.provider, model: rule.use.model ?? step.model };
}
