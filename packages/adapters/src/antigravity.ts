import fs from 'node:fs/promises';
import path from 'node:path';
import {
  checkRuleBudgets,
  checkRuleHijacking,
  type CapProfile,
} from '@agentport/core';
import {
  AGY_HOOK_WRAPPER_FILENAME,
  generateAgyHookWrapperSource,
} from './agy-wrapper.js';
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

export class AntigravityAdapter implements TargetAdapter {
  readonly id = 'antigravity' as const;
  readonly displayName = 'Antigravity';

  async discover(env: ScanEnvironmentInput): Promise<DiscoveredTargetAssets> {
    const ruleFiles: string[] = [];
    const hookFiles: string[] = [];
    const mcpFiles: string[] = [];
    const plugins: string[] = [];
    const skills = [];

    const agyConfigDir = path.join(env.homeDir, '.gemini', 'config');
    const detected = await pathExists(agyConfigDir);

    if (detected) {
      if (await pathExists(path.join(agyConfigDir, 'hooks.json'))) {
        hookFiles.push(path.join(agyConfigDir, 'hooks.json'));
      }
      if (await pathExists(path.join(agyConfigDir, 'mcp_config.json'))) {
        mcpFiles.push(path.join(agyConfigDir, 'mcp_config.json'));
      }

      const pluginsDir = path.join(agyConfigDir, 'plugins');
      if (await pathExists(pluginsDir)) {
        const entries = await fs.readdir(pluginsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          plugins.push(entry.name);
          const pluginDir = path.join(pluginsDir, entry.name);
          const rulesDir = path.join(pluginDir, 'rules');
          if (await pathExists(rulesDir)) {
            const rEntries = await fs.readdir(rulesDir, { withFileTypes: true });
            for (const r of rEntries) {
              if (r.isFile() && r.name.endsWith('.md')) {
                ruleFiles.push(path.join(rulesDir, r.name));
              }
            }
          }
          if (await pathExists(path.join(pluginDir, 'hooks.json'))) {
            hookFiles.push(path.join(pluginDir, 'hooks.json'));
          }
          skills.push(
            ...(await discoverSkillsInDir(
              path.join(pluginDir, 'skills'),
              `antigravity-plugin:${entry.name}`,
            )),
          );
        }
      }
    }

    skills.push(
      ...(await discoverSkillsInDir(
        path.join(env.homeDir, '.agents', 'skills'),
        'agents-global',
      )),
    );

    if (env.workspaceDir) {
      for (const candidate of ['AGENTS.md', 'GEMINI.md']) {
        const p = path.join(env.workspaceDir, candidate);
        if (await pathExists(p)) ruleFiles.push(p);
      }
      for (const dotDir of ['.agents', '.agent', '_agents', '_agent']) {
        const d = path.join(env.workspaceDir, dotDir);
        if (await pathExists(path.join(d, 'hooks.json'))) {
          hookFiles.push(path.join(d, 'hooks.json'));
        }
        const rulesDir = path.join(d, 'rules');
        if (await pathExists(rulesDir)) {
          const rEntries = await fs.readdir(rulesDir, { withFileTypes: true });
          for (const r of rEntries) {
            if (r.isFile() && r.name.endsWith('.md')) {
              ruleFiles.push(path.join(rulesDir, r.name));
            }
          }
        }
        skills.push(
          ...(await discoverSkillsInDir(
            path.join(d, 'skills'),
            `workspace-${dotDir}`,
          )),
        );
      }
    }

    return {
      target: this.id,
      detected,
      ruleFiles,
      skills,
      hookFiles,
      mcpFiles,
      plugins,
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

    // 1. Enforce Antigravity 24,000 B single-file and 20,000-token aggregate rule budgets
    const budgetReport = checkRuleBudgets(
      profile.rules.map((r) => ({
        id: r.id,
        file: r.file,
        content: r.content,
        layer: r.layer,
        alwaysOn: r.alwaysOn,
      })),
      profile.config.budgets,
    );

    for (const fileFinding of budgetReport.files) {
      if (fileFinding.severity === 'error') {
        const suggestionText = fileFinding.splitSuggestions
          .map(
            (s) =>
              `"${s.heading}" (${s.bytes} B -> ${s.recommendedTarget})`,
          )
          .join('; ');
        errors.push({
          code: fileFinding.code,
          severity: 'error',
          file: fileFinding.file,
          message: fileFinding.message,
          recommendation: suggestionText
            ? `Split large sections out of L0: ${suggestionText}`
            : 'Move detailed sections into L2 skills or references/ to stay below 24,000 bytes.',
        });
      } else if (fileFinding.severity === 'warn') {
        warnings.push({
          code: fileFinding.code,
          severity: 'warn',
          file: fileFinding.file,
          message: fileFinding.message,
        });
      }
    }

    if (budgetReport.aggregateSeverity === 'error') {
      errors.push({
        code: 'RULE_TOTAL_TOKEN_BUDGET_EXCEEDED',
        severity: 'error',
        message: budgetReport.aggregateMessage,
        recommendation:
          'Demote secondary rules from always-on L0 to on-demand L2 skills.',
      });
    } else if (budgetReport.aggregateSeverity === 'warn') {
      warnings.push({
        code: 'RULE_TOTAL_TOKEN_BUDGET_WARNING',
        severity: 'warn',
        message: budgetReport.aggregateMessage,
      });
    }

    // 2. Check Rule Hijacking
    for (const hijack of checkRuleHijacking(profile.rules, profile.skills)) {
      errors.push({
        code: hijack.code,
        severity: 'error',
        file: hijack.ruleFile,
        message: `Line ${hijack.line}: Always-on rule forces disabled skill "${hijack.skillName}".`,
        recommendation: hijack.suggestion,
      });
    }

    // 3. Rules -> AGENTS.md (explicitly named AGENTS.md so Antigravity discovers it reliably)
    const l0Rules = profile.rules.filter((r) => r.layer === 'L0');
    const l1Rules = profile.rules.filter((r) => r.layer === 'L1');
    const ruleSections = l0Rules.map((r) => r.content.trim());

    if (l1Rules.length > 0) {
      ruleSections.push(
        [
          '## Scoped Rules (On Demand)',
          '',
          ...l1Rules.map(
            (r) =>
              `- For \`${(r.paths ?? []).join('`, `')}\`, read \`.agents/rules/${r.id}.md\`.`,
          ),
        ].join('\n'),
      );
      for (const r of l1Rules) {
        files.push({
          relativePath: `.agents/rules/${r.id}.md`,
          targetPath: path.join(ctx.targetRoot, '.agents', 'rules', `${r.id}.md`),
          content: r.content,
          mode: 'write',
          description: `Antigravity scoped rule "${r.id}"`,
        });
      }
    }

    if (ruleSections.length > 0) {
      files.push({
        relativePath: 'AGENTS.md',
        targetPath: path.join(ctx.targetRoot, 'AGENTS.md'),
        content: `${ruleSections.join('\n\n')}\n`,
        mode: 'write',
        description: 'Antigravity AGENTS.md (budget-checked)',
      });
    }

    // 4. Skills -> .agents/skills/<name>/SKILL.md + optional .agents/skills.json team bridge
    const workspaceRoot = ctx.workspaceDir ?? ctx.targetRoot;
    for (const skill of profile.skills) {
      const targetRelDir = `.agents/skills/${skill.name}`;
      const targetSkillDir = path.join(
        ctx.targetRoot,
        '.agents',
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
          message: `Skill "${skill.name}" contains hardcoded host path(s): ${hardcoded.join(', ')}.`,
        });
      }

      files.push({
        relativePath: `${targetRelDir}/SKILL.md`,
        targetPath: path.join(targetSkillDir, 'SKILL.md'),
        content: renderSkillMarkdown(skill, this.id, expandedBody),
        mode: 'write',
        description: `Antigravity skill "${skill.name}"`,
      });
      files.push(
        ...(await copySkillSupportFiles(skill, targetSkillDir, targetRelDir)),
      );
    }

    const bridgePaths = [...profile.config.features.teamSkillBridge];
    if (
      ctx.workspaceDir &&
      bridgePaths.length === 0 &&
      (await pathExists(path.join(ctx.workspaceDir, '.codex', 'skills')))
    ) {
      bridgePaths.push('.codex/skills');
    }
    if (bridgePaths.length > 0) {
      files.push({
        relativePath: '.agents/skills.json',
        targetPath: path.join(ctx.targetRoot, '.agents', 'skills.json'),
        content: `${JSON.stringify(
          {
            entries: bridgePaths.map((p) => ({ path: normalizePosix(p) })),
          },
          null,
          2,
        )}\n`,
        mode: 'write',
        description: 'Antigravity skills.json bridge to workspace team skills',
      });
    }

    // 5. Hooks -> .agents/hooks.json (strict camelCase protojson) + .agents/hooks/agy-hook-wrapper.mjs
    const enabledHooks = profile.hooks.filter((h) => h.enabled);
    if (enabledHooks.length > 0) {
      files.push({
        relativePath: `.agents/hooks/${AGY_HOOK_WRAPPER_FILENAME}`,
        targetPath: path.join(
          ctx.targetRoot,
          '.agents',
          'hooks',
          AGY_HOOK_WRAPPER_FILENAME,
        ),
        content: generateAgyHookWrapperSource(),
        mode: 'write',
        executable: true,
        description:
          'Antigravity fail-open closure wrapper (exit 2 -> exit 0 {"decision":"deny"})',
      });

      const hooksJson: Record<string, Record<string, unknown>> = {};

      for (const hook of enabledHooks) {
        const wrapperArgs = [
          `./.agents/hooks/${AGY_HOOK_WRAPPER_FILENAME}`,
          '--event',
          hook.event,
          '--block-exit-code',
          String(hook.blockExitCode),
          '--fail-closed',
          String(hook.failClosed),
          '--',
          hook.command,
          ...(hook.args ?? []),
        ];
        const wrappedCommand = `node ${wrapperArgs
          .map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))
          .join(' ')}`;

        const handlerObj = {
          type: 'command',
          command: wrappedCommand,
          timeout: hook.timeoutSec,
        };

        if (hook.event === 'PreToolUse' || hook.event === 'PostToolUse') {
          const matcher =
            hook.matcherOverride?.[this.id] ??
            mapCapabilitiesToMatcher(hook.capabilities, this.id, platform);
          hooksJson[hook.id] = {
            enabled: true,
            [hook.event]: [
              {
                matcher,
                hooks: [handlerObj],
              },
            ],
          };
        } else {
          // SessionStart, PreInvocation, PostInvocation, Stop use flat handler arrays per AGY protojson spec
          hooksJson[hook.id] = {
            enabled: true,
            [hook.event]: [handlerObj],
          };
          if (hook.event === 'Stop' && hook.async) {
            warnings.push({
              code: 'AGY_ASYNC_STOP_EMULATED',
              severity: 'warn',
              file: '.agents/hooks.json',
              message: `Hook "${hook.id}" uses async Stop, which Antigravity runs synchronously. Ensure the wrapped script completes quickly or detaches a background process.`,
            });
          }
        }
      }

      files.push({
        relativePath: '.agents/hooks.json',
        targetPath: path.join(ctx.targetRoot, '.agents', 'hooks.json'),
        content: `${JSON.stringify(hooksJson, null, 2)}\n`,
        mode: 'write',
        description:
          'Antigravity camelCase protojson hooks.json with fail-open wrapper',
      });
    }

    // 6. Subagents -> role skills with explicit model_tier metadata
    for (const subagent of profile.subagents) {
      const resolved = resolveSubagentModel(subagent, this.id, profile.config);
      if (resolved.error) {
        errors.push(resolved.error);
        continue;
      }
      const roleSkillName = `role-${subagent.name}`;
      const content = [
        '---',
        `name: ${roleSkillName}`,
        `description: ${JSON.stringify(`[Subagent Role | model_tier=${subagent.model_tier} -> ${resolved.model}] ${subagent.description}`)}`,
        '---',
        '',
        `> Recommended Antigravity model: \`${resolved.model}\` (\`model_tier: ${subagent.model_tier}\`).`,
        '',
        subagent.instructions.trim(),
        '',
      ].join('\n');

      files.push({
        relativePath: `.agents/skills/${roleSkillName}/SKILL.md`,
        targetPath: path.join(
          ctx.targetRoot,
          '.agents',
          'skills',
          roleSkillName,
          'SKILL.md',
        ),
        content,
        mode: 'write',
        description: `Antigravity role skill "${roleSkillName}" (model=${resolved.model})`,
      });
    }

    // 7. MCP Servers -> mcp_config.json
    const enabledMcps = profile.mcpServers.filter((m) => m.enabled);
    if (enabledMcps.length > 0) {
      const mcpServersObj: Record<string, unknown> = {};
      for (const server of enabledMcps) {
        const args = [...server.args];
        if (
          server.mode === 'attach_endpoint' &&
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
      }
      files.push({
        relativePath: 'mcp_config.json',
        targetPath: path.join(ctx.targetRoot, 'mcp_config.json'),
        content: `${JSON.stringify({ mcpServers: mcpServersObj }, null, 2)}\n`,
        mode: 'json-merge',
        managedKeys: ['mcpServers'],
        description: 'Antigravity mcp_config.json',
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
