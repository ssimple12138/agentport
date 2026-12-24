import path from 'node:path';
import { stringify as stringifyToml } from 'smol-toml';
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

export class CodexCliAdapter implements TargetAdapter {
  readonly id = 'codex-cli' as const;
  readonly displayName = 'Codex CLI';

  async discover(env: ScanEnvironmentInput): Promise<DiscoveredTargetAssets> {
    const ruleFiles: string[] = [];
    const hookFiles: string[] = [];
    const mcpFiles: string[] = [];
    const skills = [];

    const globalDir = path.join(env.homeDir, '.codex');
    const detected = await pathExists(globalDir);

    if (await pathExists(path.join(globalDir, 'AGENTS.md'))) {
      ruleFiles.push(path.join(globalDir, 'AGENTS.md'));
    }
    if (await pathExists(path.join(globalDir, 'config.toml'))) {
      mcpFiles.push(path.join(globalDir, 'config.toml'));
    }
    skills.push(
      ...(await discoverSkillsInDir(
        path.join(globalDir, 'skills'),
        'codex-global',
      )),
    );

    if (env.workspaceDir) {
      const wsCodex = path.join(env.workspaceDir, '.codex');
      if (await pathExists(path.join(env.workspaceDir, 'AGENTS.md'))) {
        ruleFiles.push(path.join(env.workspaceDir, 'AGENTS.md'));
      }
      if (await pathExists(path.join(wsCodex, 'hooks.json'))) {
        hookFiles.push(path.join(wsCodex, 'hooks.json'));
      }
      if (await pathExists(path.join(wsCodex, 'config.toml'))) {
        mcpFiles.push(path.join(wsCodex, 'config.toml'));
      }
      skills.push(
        ...(await discoverSkillsInDir(
          path.join(wsCodex, 'skills'),
          'workspace-codex',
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

    for (const hijack of checkRuleHijacking(profile.rules, profile.skills)) {
      errors.push({
        code: hijack.code,
        severity: 'error',
        file: hijack.ruleFile,
        message: `Line ${hijack.line}: Always-on rule forces disabled skill "${hijack.skillName}".`,
        recommendation: hijack.suggestion,
      });
    }

    // 1. L0 Rules + L1 On-Demand Pointers -> AGENTS.md + .codex/rules/*.md
    const l0Rules = profile.rules.filter((r) => r.layer === 'L0');
    const l1Rules = profile.rules.filter((r) => r.layer === 'L1');

    const agentsSections: string[] = l0Rules.map((r) => r.content.trim());
    if (l1Rules.length > 0) {
      const pointerLines = [
        '## Scoped Rules (Read On Demand)',
        '',
        ...l1Rules.map(
          (r) =>
            `- When touching \`${(r.paths ?? []).join('`, `')}\`: read \`.codex/rules/${r.id}.md\`.`,
        ),
      ];
      agentsSections.push(pointerLines.join('\n'));

      for (const r of l1Rules) {
        files.push({
          relativePath: `.codex/rules/${r.id}.md`,
          targetPath: path.join(ctx.targetRoot, '.codex', 'rules', `${r.id}.md`),
          content: r.content,
          mode: 'write',
          description: `Codex on-demand scoped rule "${r.id}"`,
        });
      }
    }

    if (agentsSections.length > 0) {
      files.push({
        relativePath: 'AGENTS.md',
        targetPath: path.join(ctx.targetRoot, 'AGENTS.md'),
        content: `${agentsSections.join('\n\n')}\n`,
        mode: 'write',
        description: 'Codex CLI AGENTS.md',
      });
    }

    // 2. Skills -> .agents/skills/<name>/SKILL.md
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
        description: `Codex CLI skill "${skill.name}"`,
      });
      files.push(
        ...(await copySkillSupportFiles(skill, targetSkillDir, targetRelDir)),
      );
    }

    // 3. Hooks -> .codex/hooks.json (with hash-trust reminder!)
    const enabledHooks = profile.hooks.filter(
      (h) => h.enabled && (h.event === 'PreToolUse' || h.event === 'PostToolUse'),
    );
    if (enabledHooks.length > 0) {
      const hooksObj: Record<string, unknown[]> = {};
      for (const hook of enabledHooks) {
        if (!hooksObj[hook.event]) hooksObj[hook.event] = [];
        const matcher =
          hook.matcherOverride?.[this.id] ??
          mapCapabilitiesToMatcher(hook.capabilities, this.id, platform);
        const cmd =
          hook.args && hook.args.length > 0
            ? `${hook.command} ${hook.args.join(' ')}`
            : hook.command;
        hooksObj[hook.event]!.push({
          matcher,
          hooks: [
            {
              type: 'command',
              command: cmd,
              timeout: hook.timeoutSec,
              ...(hook.statusMessage ? { statusMessage: hook.statusMessage } : {}),
            },
          ],
        });
      }

      files.push({
        relativePath: '.codex/hooks.json',
        targetPath: path.join(ctx.targetRoot, '.codex', 'hooks.json'),
        content: `${JSON.stringify(
          {
            description: `Generated by agentport (${profile.config.name})`,
            hooks: hooksObj,
          },
          null,
          2,
        )}\n`,
        mode: 'write',
        description: 'Codex CLI safety hooks',
      });

      warnings.push({
        code: 'CODEX_HOOK_TRUST_REQUIRED',
        severity: 'info',
        file: '.codex/hooks.json',
        message:
          'Codex CLI verifies hook hashes before execution. Run Codex CLI once to approve the updated hook trust hash.',
      });
    }

    // 4. Subagents -> .codex/agents/<name>.toml
    for (const subagent of profile.subagents) {
      const resolved = resolveSubagentModel(subagent, this.id, profile.config);
      if (resolved.error) {
        errors.push(resolved.error);
        continue;
      }

      const tomlContent = stringifyToml({
        name: subagent.name,
        description: subagent.description,
        model: resolved.model!,
        sandbox_mode: subagent.sandbox_mode,
        developer_instructions: subagent.instructions.trim(),
      });

      files.push({
        relativePath: `.codex/agents/${subagent.name}.toml`,
        targetPath: path.join(
          ctx.targetRoot,
          '.codex',
          'agents',
          `${subagent.name}.toml`,
        ),
        content: `${tomlContent}\n`,
        mode: 'write',
        description: `Codex CLI subagent "${subagent.name}" (model=${resolved.model})`,
      });
    }

    // 5. MCP Servers -> .codex/config.toml
    const enabledMcps = profile.mcpServers.filter((m) => m.enabled);
    if (enabledMcps.length > 0) {
      const mcpServersToml: Record<string, Record<string, unknown>> = {};
      for (const server of enabledMcps) {
        const args = [...server.args];
        if (
          server.mode === 'attach_endpoint' &&
          server.endpoint &&
          !args.some((a) => a.includes(server.endpoint!))
        ) {
          args.push('--browserUrl', server.endpoint);
        }
        const entry: Record<string, unknown> = {
          command: server.command ?? 'npx',
          args,
        };
        if (Object.keys(server.env).length > 0) {
          entry.env = server.env;
        }
        mcpServersToml[server.name] = entry;
      }

      const configToml = stringifyToml({
        mcp_servers: mcpServersToml,
      });

      files.push({
        relativePath: '.codex/config.toml',
        targetPath: path.join(ctx.targetRoot, '.codex', 'config.toml'),
        content: `${configToml}\n`,
        mode: 'write',
        description: 'Codex CLI TOML MCP configuration',
      });
    }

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
