import type { CapProfile, TargetId } from '@agentport/core';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeCodeAdapter } from './claude-code.js';
import { CodexCliAdapter } from './codex-cli.js';
import { GeminiCliAdapter } from './gemini-cli.js';
import type { CompileContext, DegradationEntry, TargetAdapter } from './types.js';

export * from './types.js';
export * from './shared.js';
export * from './agy-wrapper.js';
export * from './claude-code.js';
export * from './codex-cli.js';
export * from './gemini-cli.js';
export * from './antigravity.js';
export * from './scanner.js';

const ADAPTER_FACTORIES: Record<TargetId, () => TargetAdapter> = {
  'claude-code': () => new ClaudeCodeAdapter(),
  'codex-cli': () => new CodexCliAdapter(),
  'gemini-cli': () => new GeminiCliAdapter(),
  antigravity: () => new AntigravityAdapter(),
};

export function getAdapter(target: TargetId): TargetAdapter {
  return ADAPTER_FACTORIES[target]();
}

export function getAllAdapters(): TargetAdapter[] {
  return [
    new ClaudeCodeAdapter(),
    new CodexCliAdapter(),
    new GeminiCliAdapter(),
    new AntigravityAdapter(),
  ];
}

export function buildFullDegradationMatrix(
  profile: CapProfile,
  targets: TargetId[],
  ctx: CompileContext,
): DegradationEntry[] {
  const matrix: DegradationEntry[] = [];
  for (const target of targets) {
    const adapter = getAdapter(target);
    matrix.push(...adapter.checkDegradation(profile, ctx));
  }
  return matrix;
}
