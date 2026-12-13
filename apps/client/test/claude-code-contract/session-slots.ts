import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    claudeCodeSessionSlots: string;
  }
}

export default function setup(project: TestProject): () => void {
  const slots = mkdtempSync(join(tmpdir(), 'loom-claude-code-sessions-'));
  project.provide('claudeCodeSessionSlots', slots);
  return () => rmSync(slots, { recursive: true, force: true });
}
