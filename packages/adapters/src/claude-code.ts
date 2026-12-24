import path from 'node:path';
import {
  checkRuleHijacking,
  type CapProfile,
} from '@agentport/core';
import {
  applyCompiledFiles,
  buildTargetDegradationEntries,
  copySkillSupportFiles,
  detectHardcodedHostPaths,
  detectMcpCdpConflicts,
  detectSupersedesConflicts,
  discoverAllInstalledSkills,
  discoverInstalledGlobalPlugins,
  discoverSkillsInDir,
  expandSkillMacros,
  mapCapabilitiesToMatcher,
  normalizePosix,
  pathExists,
  renderSkillMarkdown,
  resolveSubagentModel,
} from './shared.js';
import type {
  ApplyOptions,
  ApplyResult,
  CompileContext,
  CompileResult,
  CompileWarning,
  CompiledFile,
  DegradationEntry,
  DiscoveredTargetAssets,
  ScanEnvironmentInput,
  TargetAdapter,
} from './types.js';

export class ClaudeCodeAdapter implements TargetAdapter {
  readonly id = 'claude-code' as const;
  readonly displayName = 'Claude Code';

  async discover(env: ScanEnvironmentInput): Promise<DiscoveredTargetAssets> {
    const ruleFiles: string[] = [];
    const hookFiles: string[] = [];
    const mcpFiles: string[] = [];
    const skills = [];

    const globalDir = path.join(env.homeDir, '.claude');
    const detected = await pathExists(globalDir);

    if (await pathExists(path.join(globalDir, 'CLAUDE.md'))) {
      ruleFiles.push(path.join(globalDir, 'CLAUDE.md'));
    }
    if (await pathExists(path.join(globalDir, 'settings.json'))) {
      hookFiles.push(path.join(globalDir, 'settings.json'));
    }
    skills.push(
      ...(await discoverSkillsInDir(
        path.join(globalDir, 'skills'),
        'claude-global',
      )),
    );

    if (env.workspaceDir) {
      const wsClaude = path.join(env.workspaceDir, '.claude');
      if (await pathExists(path.join(env.workspaceDir, 'CLAUDE.md'))) {
        ruleFiles.push(path.join(env.workspaceDir, 'CLAUDE.md'));
      }
      if (await pathExists(path.join(wsClaude, 'settings.json'))) {
        hookFiles.push(path.join(wsClaude, 'settings.json'));
      }
      if (await pathExists(path.join(env.workspaceDir, '.mcp.json'))) {
        mcpFiles.push(path.join(env.workspaceDir, '.mcp.json'));
      }
      skills.push(
        ...(await discoverSkillsInDir(
          path.join(wsClaude, 'skills'),
          'workspace-claude',
        )),
      );
    }

    return {
      target: this.id,
      detected,
      ruleFiles,
      skills,
      hookFiles,
      mcpFiles,
      plugins: [],
    };
  }

  checkDegradation(
    profile: CapProfile,
    ctx: CompileContext,
  ): DegradationEntry[] {
    return buildTargetDegradationEntries(profile, this.id, ctx);
  }

  async compile(
    profile: CapProfile,
    ctx: CompileContext,
  ): Promise<CompileResult> {
    const platform = ctx.platform ?? process.platform;
    const files: CompiledFile[] = [];
    const warnings: CompileWarning[] = [];
    const errors: CompileWarning[] = [];

    // Check rule hijacking
    for (const hijack of checkRuleHijacking(profile.rules, profile.skills)) {
      errors.push({
        code: hijack.code,
        severity: 'error',
        file: hijack.ruleFile,
        message: `Line ${hijack.line}: Always-on rule forces disabled skill "${hijack.skillName}" ("${hijack.snippet}").`,
        recommendation: hijack.suggestion,
      });
    }

    // 1. L0 Rules -> CLAUDE.md
    const l0Rules = profile.rules.filter((r) => r.layer === 'L0');
    if (l0Rules.length > 0) {
      const combined = l0Rules.map((r) => r.content.trim()).join('\n\n');
      files.push({
        relativePath: 'CLAUDE.md',
        targetPath: path.join(ctx.targetRoot, 'CLAUDE.md'),
        content: `${combined}\n`,
        mode: 'write',
        description: 'Claude Code L0 core rules',
      });
    }

    // 2. L1 Scoped Rules -> .claude/rules/<id>.md (only rules with explicit paths:)
    const l1Rules = profile.rules.filter((r) => r.layer === 'L1');
    for (const rule of l1Rules) {
      if (!rule.paths || rule.paths.length === 0) {
        warnings.push({
          code: 'SKIPPED_UNSCOPED_CLAUDE_RULE',
          severity: 'warn',
          file: rule.file,
          message: `Skipped writing unscoped rule "${rule.id}" into .claude/rules/ to prevent always-on pollution.`,
        });
        continue;
      }
      files.push({
        relativePath: normalizePosix(`.claude/rules/${rule.id}.md`),
        targetPath: path.join(ctx.targetRoot, '.claude', 'rules', `${rule.id}.md`),
        content: rule.content,
        mode: 'write',
        description: `Claude Code scoped rule (${rule.paths.join(', ')})`,
      });
    }

    // 3. Skills -> .claude/skills/<name>/SKILL.md + support files
    const workspaceRoot = ctx.workspaceDir ?? ctx.targetRoot;
    for (const skill of profile.skills) {
      const targetRelDir = `.claude/skills/${skill.name}`;
      const targetSkillDir = path.join(
        ctx.targetRoot,
        '.claude',
        'skills',
        skill.name,
      );
      const expandedBody = expandSkillMacros(skill.body, {
        skillRoot: targetRelDir,
        workspaceRoot: normalizePosix(workspaceRoot),
      });

      const hardcoded = detectHardcodedHostPaths(expandedBody);
      if (hardcoded.length > 0) {
        warnings.push({
          code: 'HARDCODED_HOST_PATH',
          severity: 'warn',
          file: skill.skillFile,
          message: `Skill "${skill.name}" still contains hardcoded host path(s): ${hardcoded.join(', ')}. Use {{SKILL_ROOT}} instead.`,
        });
      }

      files.push({
        relativePath: `${targetRelDir}/SKILL.md`,
        targetPath: path.join(targetSkillDir, 'SKILL.md'),
        content: renderSkillMarkdown(skill, this.id, expandedBody),
        mode: 'write',
        description: `Claude Code skill "${skill.name}"`,
      });

      files.push(
        ...(await copySkillSupportFiles(skill, targetSkillDir, targetRelDir)),
      );
    }

    // 4. Hooks -> .claude/settings.json (recursive merge, preserving permissions & statusLine!)
    const enabledHooks = profile.hooks.filter((h) => h.enabled);
    if (enabledHooks.length > 0) {
      const hooksPayload: Record<string, unknown[]> = {};
      for (const hook of enabledHooks) {
        const eventKey = hook.event;
        if (!hooksPayload[eventKey]) {
          hooksPayload[eventKey] = [];
        }
        const matcher =
          hook.matcherOverride?.[this.id] ??
          mapCapabilitiesToMatcher(hook.capabilities, this.id, platform);

        const commandStr =
          hook.args && hook.args.length > 0
            ? `${hook.command} ${hook.args.join(' ')}`
            : hook.command;

        const handler: Record<string, unknown> = {
          type: 'command',
          command: commandStr,
          timeout: hook.timeoutSec,
        };
        if (hook.async) {
          handler.async = true;
        }
        if (hook.statusMessage) {
          handler.statusMessage = hook.statusMessage;
        }

        const entry: Record<string, unknown> = {
          'x-agentport-id': hook.id,
          hooks: [handler],
        };
        if (eventKey === 'PreToolUse' || eventKey === 'PostToolUse') {
          entry.matcher = matcher;
        }
        hooksPayload[eventKey]!.push(entry);
      }

      files.push({
        relativePath: '.claude/settings.json',
        targetPath: path.join(ctx.targetRoot, '.claude', 'settings.json'),
        content: `${JSON.stringify({ hooks: hooksPayload }, null, 2)}\n`,
        mode: 'json-merge',
        managedKeys: ['hooks'],
        description:
          'Claude Code settings.json (recursive hook merge; preserves permissions & statusLine)',
      });
    }

    // 5. Subagents -> .claude/agents/<name>.md
    for (const subagent of profile.subagents) {
      const resolved = resolveSubagentModel(subagent, this.id, profile.config);
      if (resolved.error) {
        errors.push(resolved.error);
        continue;
      }
      const fmLines = [
        '---',
        `name: ${subagent.name}`,
        `description: ${JSON.stringify(subagent.description)}`,
        `model: ${resolved.model}`,
      ];
      if (subagent.tools && subagent.tools.length > 0) {
        fmLines.push(`tools: ${subagent.tools.join(', ')}`);
      }
      fmLines.push('---', '', subagent.instructions.trim(), '');

      files.push({
        relativePath: `.claude/agents/${subagent.name}.md`,
        targetPath: path.join(
          ctx.targetRoot,
          '.claude',
          'agents',
          `${subagent.name}.md`,
        ),
        content: fmLines.join('\n'),
        mode: 'write',
        description: `Claude Code subagent "${subagent.name}" (model=${resolved.model})`,
      });
    }

    // 6. MCP Servers -> .mcp.json (json-merge)
    const enabledMcps = profile.mcpServers.filter((m) => m.enabled);
    if (enabledMcps.length > 0) {
      const mcpServersObj: Record<string, unknown> = {};
      for (const server of enabledMcps) {
        if (server.mode === 'attach_endpoint') {
          const args = [...server.args];
          if (
            server.endpoint &&
            !args.some((a) => a.includes(server.endpoint!))
          ) {
            args.push('--browserUrl', server.endpoint);
          }
          mcpServersObj[server.name] = {
            command: server.command ?? 'npx',
            args,
            ...(Object.keys(server.env).length > 0 ? { env: server.env } : {}),
          };
        } else {
          mcpServersObj[server.name] = {
            command: server.command,
            args: server.args,
            ...(Object.keys(server.env).length > 0 ? { env: server.env } : {}),
          };
        }
      }

      files.push({
        relativePath: '.mcp.json',
        targetPath: path.join(ctx.targetRoot, '.mcp.json'),
        content: `${JSON.stringify({ mcpServers: mcpServersObj }, null, 2)}\n`,
        mode: 'json-merge',
        managedKeys: ['mcpServers'],
        description: 'Claude Code workspace .mcp.json',
      });
    }

    // Conflicts: supersedes & MCP CDP
    const installedSkills =
      ctx.discoveredSkills ??
      (await discoverAllInstalledSkills(ctx.homeDir, ctx.workspaceDir));
    const conflicts = detectSupersedesConflicts(
      profile.skills,
      installedSkills,
      this.id,
    );

    const globalPlugins =
      ctx.installedGlobalPlugins ??
      (await discoverInstalledGlobalPlugins(ctx.homeDir));
    warnings.push(...detectMcpCdpConflicts(profile.mcpServers, globalPlugins));

    return {
      target: this.id,
      targetRoot: ctx.targetRoot,
      files,
      degradation: this.checkDegradation(profile, ctx),
      warnings,
      errors,
      conflicts,
    };
  }

  async apply(
    profile: CapProfile,
    result: CompileResult,
    opts?: ApplyOptions,
  ): Promise<ApplyResult> {
    return applyCompiledFiles(profile, result, opts);
  }
}
