import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureTaskDir, artifactPath, taskDirRel, parseFilesList } from '../src/workspace.js';

describe('workspace', () => {
  it('creates .orca/tasks/<id> and builds artifact paths', () => {
    const repo = mkdtempSync(join(tmpdir(), 'orca-ws-'));
    const dir = ensureTaskDir(repo, 7);
    expect(existsSync(dir)).toBe(true);
    expect(dir).toBe(join(repo, '.orca', 'tasks', '7'));
    expect(artifactPath(repo, 7, 'plan.md')).toBe(join(dir, 'plan.md'));
    expect(taskDirRel(7)).toBe('.orca/tasks/7');
  });
});

describe('parseFilesList', () => {
  it('extracts list items under ## Files until the next heading', () => {
    const plan = '# Plan\n\n## Files\n- server/api/users.ts\n- `server/db.ts`\n* lib/util.ts\n\n## Steps\n- not a file\n';
    expect(parseFilesList(plan)).toEqual(['server/api/users.ts', 'server/db.ts', 'lib/util.ts']);
  });

  it('returns [] when there is no Files section', () => {
    expect(parseFilesList('# Plan\nno files here')).toEqual([]);
  });
});
