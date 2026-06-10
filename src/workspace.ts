import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function taskDirRel(taskId: number): string {
  return `.orca/tasks/${taskId}`;
}

export function ensureTaskDir(repo: string, taskId: number): string {
  const dir = join(repo, '.orca', 'tasks', String(taskId));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function artifactPath(repo: string, taskId: number, name: string): string {
  return join(repo, '.orca', 'tasks', String(taskId), name);
}

/** Extracts the bullet list under a "## Files" heading; stops at the next heading. */
export function parseFilesList(markdown: string): string[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => /^##\s+Files\b/i.test(l.trim()));
  if (start === -1) return [];
  const files: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const t = line.trim();
    if (/^#{1,6}\s/.test(t)) break;
    const m = t.match(/^[-*]\s+(.+)$/);
    if (m) files.push(m[1].trim().replace(/^`|`$/g, ''));
  }
  return files;
}
