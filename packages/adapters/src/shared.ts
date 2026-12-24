import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import {
  DEFAULT_MODEL_REGISTRY,
  applyManifestReconcile,
  parseMarkdownFrontmatter,
  type CapConfig,
  type CapProfile,
  type DesiredWrite,
  type HookCapability,
  type McpServerDefinition,
  type SkillDefinition,
  type SubagentDefinition,
  type TargetId,
} from '@agentport/core';
import type {
  ApplyOptions,
  ApplyResult,
  CompileContext,
  CompileResult,
  CompileWarning,
  DegradationEntry,
  DiscoveredSkillInfo,
  SupersedesConflict,
} from './types.js';

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

export function normalizePosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function redactHomePath(
  fullPath: string,
  homeDir?: string,
): string {
  if (!homeDir) return fullPath;
  const resolvedHome = path.resolve(homeDir);
  const resolvedPath = path.resolve(fullPath);
  const lowerHome =
    process.platform === 'win32' ? resolvedHome.toLowerCase() : resolvedHome;
  const lowerPath =
    process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
  if (lowerPath === lowerHome) return '~';
  if (
    lowerPath.startsWith(`${lowerHome}${path.sep}`) ||
    lowerPath.startsWith(`${lowerHome}/`)
  ) {
    return `~${resolvedPath.slice(resolvedHome.length).replace(/\\/g, '/')}`;
  }
  return fullPath;
}

export function expandSkillMacros(
  content: string,
  vars: { skillRoot: string; workspaceRoot: string },
): string {
  return content
    .replace(/\{\{\s*SKILL_ROOT\s*\}\}/g, vars.skillRoot)
    .replace(/\{\{\s*WORKSPACE_ROOT\s*\}\}/g, vars.workspaceRoot);
}

const HARDCODED_HOST_PATH_REGEX =
  /(?:~[\\/]\.(?:claude|codex|gemini)[\\/][^\s"'`)]+|[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]+[\\/]\.(?:claude|codex|gemini)[\\/][^\s"'`)]+|\/(?:Users|home)\/[A-Za-z0-9._-]+\/\.(?:claude|codex|gemini)\/[^\s"'`)]+)/g;

export function detectHardcodedHostPaths(content: string): string[] {
  const matches = content.match(HARDCODED_HOST_PATH_REGEX);
  if (!matches) return [];
  return [...new Set(matches)];
}

export function renderSkillMarkdown(
  skill: SkillDefinition,
  target: TargetId,
  expandedBody: string,
): string {
  const overrideDesc = skill.frontmatter.overrides?.[target]?.description;
  const fmObj: Record<string, unknown> = {
    name: skill.frontmatter.name,
    description: overrideDesc ?? skill.frontmatter.description,
  };
  if (skill.frontmatter.disableModelInvocation) {
    fmObj['disable-model-invocation'] = true;
  }
  if (skill.frontmatter.supersedes.length > 0) {
    fmObj.supersedes = skill.frontmatter.supersedes;
  }
  const yamlBlock = YAML.stringify(fmObj).trimEnd();
  return `---\n${yamlBlock}\n---\n${expandedBody.startsWith('\n') ? expandedBody : `\n${expandedBody}`}`;
}

export async function discoverSkillsInDir(
  skillsRootDir: string,
  sourceLabel: string,
): Promise<DiscoveredSkillInfo[]> {
  if (!(await pathExists(skillsRootDir))) return [];
  const entries = await fs.readdir(skillsRootDir, { withFileTypes: true });
  const results: DiscoveredSkillInfo[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(skillsRootDir, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!(await pathExists(skillFile))) continue;
    const rawContent = await fs.readFile(skillFile, 'utf8');
    const parsed = parseMarkdownFrontmatter(rawContent);
    const name =
      typeof parsed.data.name === 'string' && parsed.data.name.trim()
        ? parsed.data.name.trim()
        : entry.name;
    const description =
      typeof parsed.data.description === 'string'
        ? parsed.data.description.trim()
        : '';
    const disableModelInvocation = Boolean(
      parsed.data['disable-model-invocation'] ??
        parsed.data.disableModelInvocation ??
        false,
    );
    const supersedes = Array.isArray(parsed.data.supersedes)
      ? parsed.data.supersedes.map(String)
      : [];

    results.push({
      name,
      skillFile,
      dir: skillDir,
      source: sourceLabel,
      description,
      disableModelInvocation,
      supersedes,
      rawContent,
    });
  }

  return results;
}

export async function discoverAllInstalledSkills(
  homeDir?: string,
  workspaceDir?: string,
): Promise<DiscoveredSkillInfo[]> {
  const roots: Array<{ dir: string; label: string }> = [];
  if (homeDir) {
    roots.push(
      { dir: path.join(homeDir, '.claude', 'skills'), label: 'claude-global' },
      { dir: path.join(homeDir, '.codex', 'skills'), label: 'codex-global' },
      { dir: path.join(homeDir, '.gemini', 'skills'), label: 'gemini-global' },
      { dir: path.join(homeDir, '.agents', 'skills'), label: 'agents-global' },
    );
    const agyPluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
    if (await pathExists(agyPluginsDir)) {
      const plugins = await fs.readdir(agyPluginsDir, { withFileTypes: true });
      for (const p of plugins) {
        if (!p.isDirectory()) continue;
        roots.push({
          dir: path.join(agyPluginsDir, p.name, 'skills'),
          label: `antigravity-plugin:${p.name}`,
        });
      }
    }
  }
  if (workspaceDir) {
    roots.push(
      {
        dir: path.join(workspaceDir, '.codex', 'skills'),
        label: 'workspace-codex',
      },
      {
        dir: path.join(workspaceDir, '.claude', 'skills'),
        label: 'workspace-claude',
      },
      {
        dir: path.join(workspaceDir, '.agents', 'skills'),
        label: 'workspace-agents',
      },
      {
        dir: path.join(workspaceDir, '.agent', 'skills'),
        label: 'workspace-agent',
      },
      {
        dir: path.join(workspaceDir, '_agents', 'skills'),
        label: 'workspace-_agents',
      },
      {
        dir: path.join(workspaceDir, '_agent', 'skills'),
        label: 'workspace-_agent',
      },
      {
        dir: path.join(workspaceDir, '.gemini', 'skills'),
        label: 'workspace-gemini',
      },
    );
  }

  const all: DiscoveredSkillInfo[] = [];
  for (const r of roots) {
    all.push(...(await discoverSkillsInDir(r.dir, r.label)));
  }
  return all;
}

export function detectSupersedesConflicts(
  profileSkills: SkillDefinition[],
  discoveredSkills: DiscoveredSkillInfo[],
  target: TargetId,
): SupersedesConflict[] {
  const conflicts: SupersedesConflict[] = [];
  for (const skill of profileSkills) {
    for (const oldName of skill.frontmatter.supersedes) {
      const matches = discoveredSkills.filter(
        (installed) => installed.name.toLowerCase() === oldName.toLowerCase(),
      );
      for (const hit of matches) {
        conflicts.push({
          newSkill: skill.name,
          supersededSkill: oldName,
          conflictingPath: hit.dir,
          target,
          action: `Archive or disable superseded skill "${oldName}" at ${hit.dir} so it does not compete with "${skill.name}".`,
        });
      }
    }
  }
  return conflicts;
}

/**
 * Resolves a subagent's explicit target model from `model_tier` / `model_overrides`.
 * Fails explicitly on unregistered model names instead of silently downgrading.
 */
export function resolveSubagentModel(
  subagent: SubagentDefinition,
  target: TargetId,
  config: CapConfig,
): { model?: string; error?: CompileWarning } {
  const targetRegistry =
    config.model_registry[target] ?? DEFAULT_MODEL_REGISTRY[target];
  const explicitOverride = subagent.model_overrides?.[target];
  const candidate = explicitOverride ?? targetRegistry?.[subagent.model_tier];

  if (!candidate) {
    return {
      error: {
        code: 'UNREGISTERED_MODEL',
        severity: 'error',
        message: `Subagent "${subagent.name}" could not resolve model_tier "${subagent.model_tier}" for target "${target}". Configure model_registry.${target}.${subagent.model_tier} explicitly.`,
        recommendation: `Define model_registry.${target}.${subagent.model_tier} in cap.yaml.`,
      },
    };
  }

  const allowedForTarget = config.allowed_models?.[target];
  if (
    allowedForTarget &&
    allowedForTarget.length > 0 &&
    !allowedForTarget.includes(candidate)
  ) {
    return {
      error: {
        code: 'UNREGISTERED_MODEL',
        severity: 'error',
        message: `Subagent "${subagent.name}" specifies unregistered model "${candidate}" for target "${target}" (allowed: ${allowedForTarget.join(', ')}). Compilation blocked to prevent silent model downgrade.`,
        recommendation: `Add "${candidate}" to allowed_models.${target} or choose a registered model.`,
      },
    };
  }

  // Also reject obviously unknown overrides if custom registry doesn't include them and allowed_models isn't set
  const knownTierModels = new Set(Object.values(targetRegistry));
  if (
    explicitOverride &&
    !allowedForTarget &&
    !knownTierModels.has(explicitOverride)
  ) {
    return {
      error: {
        code: 'UNREGISTERED_MODEL',
        severity: 'error',
        message: `Subagent "${subagent.name}" model_override "${explicitOverride}" is not registered in model_registry.${target} or allowed_models.${target}. Compilation blocked instead of silently downgrading.`,
        recommendation: `Register "${explicitOverride}" in cap.yaml allowed_models.${target} or model_registry.${target}.`,
      },
    };
  }

  return { model: candidate };
}

export async function discoverInstalledGlobalPlugins(
  homeDir?: string,
): Promise<string[]> {
  if (!homeDir) return [];
  const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  if (!(await pathExists(pluginsDir))) return [];
  const entries = await fs.readdir(pluginsDir, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name);
}

export function detectMcpCdpConflicts(
  mcpServers: McpServerDefinition[],
  installedGlobalPlugins: string[],
): CompileWarning[] {
  const warnings: CompileWarning[] = [];
  const hasGlobalBrowserPlugin = installedGlobalPlugins.some((p) =>
    /chrome-devtools|playwright|puppeteer|browser/i.test(p),
  );
  const launchBrowserServers = mcpServers.filter(
    (s) =>
      s.enabled &&
      s.mode === 'launch' &&
      /chrome|devtools|browser/i.test(
        `${s.name} ${s.command ?? ''} ${s.args.join(' ')}`,
      ),
  );

  for (const server of mcpServers) {
    if (!server.enabled || server.mode !== 'attach_endpoint') continue;
    const isLocalCdp =
      server.browserConflictCheck ||
      /127\.0\.0\.1|localhost/.test(server.endpoint ?? '') ||
      /chrome|devtools|cdp/i.test(server.name);
    if (!isLocalCdp) continue;

    if (hasGlobalBrowserPlugin) {
      warnings.push({
        code: 'MCP_CDP_CONFLICT',
        severity: 'warn',
        message: `MCP "${server.name}" attaches to local CDP endpoint (${server.endpoint}) while a global browser launch plugin (${installedGlobalPlugins.filter((p) => /chrome|browser|devtools/i.test(p)).join(', ')}) is installed. Invoking default browser navigation may hijack the attached app window.`,
        recommendation: `Disable conflicting global browser plugin or keep a PreToolUse cdp.navigate safety hook active.`,
      });
    }

    if (launchBrowserServers.length > 0) {
      warnings.push({
        code: 'MCP_CDP_CONFLICT',
        severity: 'warn',
        message: `MCP "${server.name}" (attach_endpoint ${server.endpoint}) conflicts with launch-mode browser MCP server(s): ${launchBrowserServers.map((s) => s.name).join(', ')}.`,
        recommendation: `Use either attach_endpoint or launch mode for a given browser debugging workflow, not both simultaneously.`,
      });
    }
  }

  return warnings;
}

export function mapCapabilitiesToMatcher(
  capabilities: HookCapability[],
  target: TargetId,
  platform: NodeJS.Platform,
): string {
  const tokens = new Set<string>();

  for (const cap of capabilities) {
    if (cap === 'any') {
      return target === 'antigravity' ? '*' : '.*';
    }
    switch (target) {
      case 'claude-code':
        if (cap === 'shell.exec') {
          tokens.add('Bash');
          if (platform === 'win32') {
            tokens.add('PowerShell');
          }
        } else if (cap === 'worktree.create') {
          tokens.add('Bash');
          if (platform === 'win32') {
            tokens.add('PowerShell');
          }
          tokens.add('EnterWorktree');
        } else if (cap === 'file.edit') {
          tokens.add('Edit');
        } else if (cap === 'file.write') {
          tokens.add('Write');
        } else if (cap === 'file.read') {
          tokens.add('Read');
        } else if (cap === 'cdp.navigate') {
          tokens.add('mcp__chrome-devtools__navigate_page');
          tokens.add('mcp__chrome-devtools__new_page');
          tokens.add('mcp__chrome-devtools__close_page');
        } else if (cap === 'mcp.call') {
          tokens.add('mcp__.*');
        }
        break;
      case 'codex-cli':
        if (cap === 'shell.exec' || cap === 'worktree.create') {
          tokens.add('Bash');
          if (platform === 'win32') {
            tokens.add('PowerShell');
          }
        } else if (cap === 'file.edit' || cap === 'file.write') {
          tokens.add('apply_patch');
        } else if (cap === 'file.read') {
          tokens.add('read_file');
        } else if (cap === 'cdp.navigate') {
          tokens.add('mcp__chrome-devtools__navigate_page');
          tokens.add('mcp__chrome-devtools__new_page');
          tokens.add('mcp__chrome-devtools__close_page');
        } else if (cap === 'mcp.call') {
          tokens.add('mcp__.*');
        }
        break;
      case 'gemini-cli':
        if (cap === 'shell.exec' || cap === 'worktree.create') {
          tokens.add('run_shell_command');
        } else if (cap === 'file.edit') {
          tokens.add('replace');
        } else if (cap === 'file.write') {
          tokens.add('write_file');
        } else if (cap === 'file.read') {
          tokens.add('read_file');
        } else if (cap === 'cdp.navigate') {
          tokens.add('mcp__chrome-devtools__navigate_page');
          tokens.add('mcp__chrome-devtools__new_page');
          tokens.add('mcp__chrome-devtools__close_page');
        } else if (cap === 'mcp.call') {
          tokens.add('mcp__.*');
        }
        break;
      case 'antigravity':
        if (cap === 'shell.exec' || cap === 'worktree.create') {
          tokens.add('run_command');
        } else if (cap === 'file.edit') {
          tokens.add('edit_file');
        } else if (cap === 'file.write') {
          tokens.add('write_file');
        } else if (cap === 'file.read') {
          tokens.add('read_file');
        } else if (cap === 'cdp.navigate') {
          tokens.add('browser_.*');
          tokens.add('mcp__chrome-devtools__navigate_page');
          tokens.add('mcp__chrome-devtools__new_page');
          tokens.add('mcp__chrome-devtools__close_page');
        } else if (cap === 'mcp.call') {
          tokens.add('mcp__.*');
        }
        break;
    }
  }

  return [...tokens].join('|');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Recursively merges incoming agentport-managed settings into an existing
 * settings.json object while strictly preserving user-owned keys such as
 * `permissions`, `statusLine`, `env`, `theme`, `enabledPlugins`, and unrelated hooks.
 */
export function deepMergeSettingsJson(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...existing };

  for (const [key, value] of Object.entries(incoming)) {
    const prev = result[key];

    if (key === 'hooks' && isPlainObject(prev) && isPlainObject(value)) {
      const mergedHooks: Record<string, unknown> = { ...prev };
      for (const [eventName, incomingList] of Object.entries(value)) {
        const existingList = Array.isArray(prev[eventName])
          ? (prev[eventName] as unknown[])
          : [];
        const newList = Array.isArray(incomingList)
          ? (incomingList as unknown[])
          : [];

        // Preserve non-agentport user hooks, replace previously managed entries with same agentport marker
        const retained = existingList.filter((item) => {
          if (!isPlainObject(item)) return true;
          return !item['x-agentport-id'];
        });
        mergedHooks[eventName] = [...retained, ...newList];
      }
      result[key] = mergedHooks;
      continue;
    }

    if (isPlainObject(prev) && isPlainObject(value)) {
      result[key] = deepMergeSettingsJson(prev, value);
    } else {
      result[key] = value;
    }
  }

  return result;
}

export function buildTargetDegradationEntries(
  profile: CapProfile,
  target: TargetId,
  ctx: CompileContext,
): DegradationEntry[] {
  const entries: DegradationEntry[] = [];
  const platform = ctx.platform ?? process.platform;

  // 1. Always-on Core Rules (L0)
  entries.push(
    target === 'antigravity'
      ? {
          capability: 'L0 Core Rules',
          target,
          level: 'Adapted',
          severity: 'info',
          summary: 'Compiled to AGENTS.md with 24,000 B per-file / 20,000-token budget enforcement.',
        }
      : {
          capability: 'L0 Core Rules',
          target,
          level: 'Native',
          severity: 'ok',
          summary:
            target === 'claude-code'
              ? 'Native CLAUDE.md support.'
              : target === 'codex-cli'
                ? 'Native hierarchical AGENTS.md support.'
                : 'Native GEMINI.md support.',
        },
  );

  // 2. Scoped Rules (L1 paths:)
  const hasL1 = profile.rules.some((r) => r.layer === 'L1');
  if (hasL1) {
    if (target === 'claude-code') {
      entries.push({
        capability: 'L1 Scoped Rules (paths:)',
        target,
        level: 'Native',
        severity: 'ok',
        summary: 'Native .claude/rules/*.md with paths: frontmatter.',
      });
    } else if (target === 'gemini-cli') {
      entries.push({
        capability: 'L1 Scoped Rules (paths:)',
        target,
        level: 'Emulated',
        severity: 'warn',
        summary:
          'Gemini CLI lacks native paths: glob scoping; emitted as conditional path guidance pointers in GEMINI.md.',
        recommendation: 'Promote complex scoped rules into on-demand SKILL.md files.',
      });
    } else {
      entries.push({
        capability: 'L1 Scoped Rules (paths:)',
        target,
        level: 'Adapted',
        severity: 'info',
        summary:
          target === 'codex-cli'
            ? 'Referenced as on-demand pointers from AGENTS.md to prevent always-on pollution.'
            : 'Compiled into scoped rules with path pointers under Antigravity discovery.',
      });
    }
  }

  // 3. Skills (SKILL.md)
  entries.push({
    capability: 'Progressive Skills (SKILL.md)',
    target,
    level: 'Native',
    severity: 'ok',
    summary:
      target === 'antigravity'
        ? 'Native .agents/skills/ + explicit skills.json bridge for team skills.'
        : 'Native agentskills.io SKILL.md discovery with {{SKILL_ROOT}} expansion.',
  });

  // 4. Sync Safety Hooks (PreToolUse)
  const syncHooks = profile.hooks.filter(
    (h) => h.enabled && h.event === 'PreToolUse',
  );
  if (syncHooks.length > 0) {
    if (target === 'claude-code') {
      entries.push({
        capability: 'Sync PreToolUse Hooks',
        target,
        level: 'Native',
        severity: 'ok',
        summary:
          platform === 'win32'
            ? 'Native exit-2 blocking with automatic Windows Bash|PowerShell matcher expansion.'
            : 'Native exit-2 blocking merged into settings.json.',
      });
    } else if (target === 'gemini-cli') {
      entries.push({
        capability: 'Sync PreToolUse Hooks',
        target,
        level: 'Native',
        severity: 'ok',
        summary: 'Mapped to Gemini CLI BeforeTool event with exit-2 blocking.',
      });
    } else if (target === 'codex-cli') {
      entries.push({
        capability: 'Sync PreToolUse Hooks',
        target,
        level: 'Adapted',
        severity: 'info',
        summary:
          'Compiled to .codex/hooks.json; requires Codex CLI hash trust confirmation before activation.',
        recommendation: 'Approve updated hook hashes in Codex CLI after sync.',
      });
    } else {
      entries.push({
        capability: 'Sync PreToolUse Hooks',
        target,
        level: 'Adapted',
        severity: 'info',
        summary:
          'Compiled to strict camelCase protojson hooks.json wrapped via agy-hook-wrapper.mjs (exit 2 -> exit 0 {"decision":"deny"}) to prevent fail-open.',
      });
    }
  }

  // 5. Async Stop Hooks
  const asyncStopHooks = profile.hooks.filter(
    (h) => h.enabled && h.event === 'Stop' && h.async,
  );
  if (asyncStopHooks.length > 0) {
    if (target === 'claude-code') {
      entries.push({
        capability: 'Async Stop Hooks',
        target,
        level: 'Native',
        severity: 'ok',
        summary: 'Native async:true Stop hook execution in Claude Code.',
      });
    } else {
      entries.push({
        capability: 'Async Stop Hooks',
        target,
        level: 'Emulated',
        severity: 'warn',
        summary:
          target === 'antigravity'
            ? 'Antigravity Stop hooks run synchronously and block the turn loop; emulated via detached wrapper / optional disable.'
            : `${target} lacks native async Stop hooks; emulated synchronously or via detached child process.`,
        recommendation:
          'Keep Stop hook logic fast or spawn a detached background process to avoid stalling turn completion.',
      });
    }
  }

  // 6. Subagents & model_tier
  if (profile.subagents.length > 0) {
    if (target === 'claude-code') {
      entries.push({
        capability: 'Subagents & model_tier',
        target,
        level: 'Native',
        severity: 'ok',
        summary: 'Native .claude/agents/*.md with explicit model and tools whitelist.',
      });
    } else if (target === 'codex-cli') {
      entries.push({
        capability: 'Subagents & model_tier',
        target,
        level: 'Adapted',
        severity: 'info',
        summary: 'Compiled to .codex/agents/*.toml with sandbox_mode and explicit model.',
      });
    } else if (target === 'gemini-cli') {
      entries.push({
        capability: 'Subagents & model_tier',
        target,
        level: 'Emulated',
        severity: 'warn',
        summary:
          'Gemini CLI lacks declarative subagent files; emulated as role skills under .gemini/skills/role-*.',
      });
    } else {
      entries.push({
        capability: 'Subagents & model_tier',
        target,
        level: 'Adapted',
        severity: 'info',
        summary:
          'Adapted as role skills with explicit model_tier metadata for swarm/subagent dispatch.',
      });
    }
  }

  // 7. MCP Servers
  if (profile.mcpServers.length > 0) {
    entries.push({
      capability: 'MCP Servers (launch / attach_endpoint)',
      target,
      level: target === 'codex-cli' ? 'Adapted' : 'Native',
      severity: target === 'codex-cli' ? 'info' : 'ok',
      summary:
        target === 'codex-cli'
          ? 'Compiled to TOML [mcp_servers.*] in .codex/config.toml.'
          : 'Compiled to native JSON MCP configuration.',
    });
  }

  // 8. Live statusLine (explicit Unsupported on non-Claude!)
  if (profile.config.features.statusLine?.enabled) {
    if (target === 'claude-code') {
      entries.push({
        capability: 'Live StatusLine (Cache/Quota/Cost)',
        target,
        level: 'Native',
        severity: 'ok',
        summary: 'Native Claude Code statusLine stdin JSON protocol.',
      });
    } else {
      entries.push({
        capability: 'Live StatusLine (Cache/Quota/Cost)',
        target,
        level: 'Unsupported',
        severity: 'error',
        summary: `statusLine is Unsupported on ${target}; cannot be ported natively.`,
        recommendation:
          'Use offline token/cost summaries in agentport eval reports instead of a live status bar.',
      });
    }
  }

  return entries;
}

export async function copySkillSupportFiles(
  skill: SkillDefinition,
  targetSkillRoot: string,
  targetRelSkillRoot: string,
): Promise<
  Array<{
    relativePath: string;
    targetPath: string;
    content: string;
    mode: 'write';
    description: string;
  }>
> {
  const results: Array<{
    relativePath: string;
    targetPath: string;
    content: string;
    mode: 'write';
    description: string;
  }> = [];

  for (const subdir of ['scripts', 'references'] as const) {
    const files = subdir === 'scripts' ? skill.scripts : skill.references;
    for (const rel of files) {
      const srcPath = path.join(skill.dir, subdir, rel);
      const content = await fs.readFile(srcPath, 'utf8');
      const relativePath = normalizePosix(
        path.posix.join(targetRelSkillRoot, subdir, rel),
      );
      results.push({
        relativePath,
        targetPath: path.join(targetSkillRoot, subdir, rel),
        content,
        mode: 'write',
        description: `Skill "${skill.name}" ${subdir} asset`,
      });
    }
  }

  return results;
}

export async function applyCompiledFiles(
  profile: CapProfile,
  result: CompileResult,
  opts?: ApplyOptions,
): Promise<ApplyResult> {
  if (result.errors.length > 0) {
    const details = result.errors.map((e) => `[${e.code}] ${e.message}`).join('\n');
    throw new Error(
      `Refusing to apply "${result.target}" compilation with ${result.errors.length} blocking error(s):\n${details}`,
    );
  }

  const desiredWrites: DesiredWrite[] = [];

  for (const file of result.files) {
    let finalContent = file.content;

    if (file.mode === 'json-merge') {
      const incomingObj = JSON.parse(file.content) as Record<string, unknown>;
      let existingObj: Record<string, unknown> = {};
      if (await pathExists(file.targetPath)) {
        const raw = await fs.readFile(file.targetPath, 'utf8');
        if (raw.trim().length > 0) {
          existingObj = JSON.parse(raw) as Record<string, unknown>;
        }
      }
      const merged = deepMergeSettingsJson(existingObj, incomingObj);
      finalContent = `${JSON.stringify(merged, null, 2)}\n`;
    }

    desiredWrites.push({
      targetPath: file.targetPath,
      manifestKey: normalizePosix(file.relativePath),
      content: finalContent,
      kind: file.mode === 'json-merge' ? 'json-merge' : 'file',
      managedKeys: file.managedKeys,
      executable: file.executable,
    });
  }

  const reconcile = await applyManifestReconcile({
    targetRoot: result.targetRoot,
    manifestPath: opts?.manifestPath,
    profileName: profile.config.name,
    target: result.target,
    desiredWrites,
  });

  return {
    target: result.target,
    reconcile,
  };
}
