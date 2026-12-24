import path from 'node:path';
import {
  checkRuleHijacking,
  type CapProfile,
  type HookEvent,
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

const GEMINI_EVENT_MAP: Record<HookEvent, string> = {
  SessionStart: 'SessionStart',
  PreToolUse: 'BeforeTool',
  PostToolUse: 'AfterTool',
  PreInvocation: 'BeforeModel',
  PostInvocation: 'AfterModel',
  Stop: 'AfterAgent',
};

export class GeminiCliAdapter implements TargetAdapter {
  readonly id = 'gemini-cli' as const;
  readonly displayName = 'Gemini CLI';

  async discover(env: ScanEnvironmentInput): Promise<DiscoveredTargetAssets> {
    const ruleFiles: string[] = [];
    const hookFiles: string[] = [];
    const mcpFiles: string[] = [];
    const skills = [];

    const globalDir = path.join(env.homeDir, '.gemini');
    const detected =
      (await pathExists(path.join(globalDir, 'GEMINI.md'))) ||
      (await pathExists(path.join(globalDir, 'settings.json'))) ||
      (await pathExists(path.join(globalDir, 'skills')));

    if (await pathExists(path.join(globalDir, 'GEMINI.md'))) {
      ruleFiles.push(path.join(globalDir, 'GEMINI.md'));
    }
    if (await pathExists(path.join(globalDir, 'settings.json'))) {
      hookFiles.push(path.join(globalDir, 'settings.json'));
      mcpFiles.push(path.join(globalDir, 'settings.json'));
    }
    skills.push(
      ...(await discoverSkillsInDir(
        path.join(globalDir, 'skills'),
        'gemini-global',
      )),
    );

    if (env.workspaceDir) {
      if (await pathExists(path.join(env.workspaceDir, 'GEMINI.md'))) {
        ruleFiles.push(path.join(env.workspaceDir, 'GEMINI.md'));
      }
      const wsGemini = path.join(env.workspaceDir, '.gemini');
      if (await pathExists(path.join(wsGemini, 'settings.json'))) {
        hookFiles.push(path.join(wsGemini, 'settings.json'));
        mcpFiles.push(path.join(wsGemini, 'settings.json'));
      }
      skills.push(
        ...(await discoverSkillsInDir(
          path.join(wsGemini, 'skills'),
          'workspace-gemini',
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

    // 1. L0 + Emulated L1 guidance -> GEMINI.md
    const l0Rules = profile.rules.filter((r) => r.layer === 'L0');
    const l1Rules = profile.rules.filter((r) => r.layer === 'L1');
    const sections = l0Rules.map((r) => r.content.trim());

    if (l1Rules.length > 0) {
      sections.push(
        [
          '## Path-Scoped Rules (Emulated)',
          '',
          ...l1Rules.map(
            (r) =>
              `- Scope \`${(r.paths ?? []).join('`, `')}\`: consult \`.gemini/rules/${r.id}.md\` before editing matching files.`,
          ),
        ].join('\n'),
      );
      for (const r of l1Rules) {
        files.push({
          relativePath: `.gemini/rules/${r.id}.md`,
          targetPath: path.join(ctx.targetRoot, '.gemini', 'rules', `${r.id}.md`),
          content: r.content,
          mode: 'write',
          description: `Gemini CLI referenced scoped rule "${r.id}"`,
        });
      }
    }

    if (sections.length > 0) {
      files.push({
        relativePath: 'GEMINI.md',
        targetPath: path.join(ctx.targetRoot, 'GEMINI.md'),
        content: `${sections.join('\n\n')}\n`,
        mode: 'write',
        description: 'Gemini CLI GEMINI.md',
      });
    }

    // 2. Skills -> .gemini/skills/<name>/SKILL.md
    const workspaceRoot = ctx.workspaceDir ?? ctx.targetRoot;
    for (const skill of profile.skills) {
      const targetRelDir = `.gemini/skills/${skill.name}`;
      const targetSkillDir = path.join(
        ctx.targetRoot,
        '.gemini',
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
        description: `Gemini CLI skill "${skill.name}"`,
      });
      files.push(
        ...(await copySkillSupportFiles(skill, targetSkillDir, targetRelDir)),
      );
    }

    // 3. Subagents -> Emulated role skills (.gemini/skills/role-<name>/SKILL.md)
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
        `description: ${JSON.stringify(`[Emulated Role Subagent | recommended model: ${resolved.model}] ${subagent.description}`)}`,
        '---',
        '',
        `> Emulated subagent role (recommended model tier: \`${subagent.model_tier}\` -> \`${resolved.model}\`).`,
        '',
        subagent.instructions.trim(),
        '',
      ].join('\n');

      files.push({
        relativePath: `.gemini/skills/${roleSkillName}/SKILL.md`,
        targetPath: path.join(
          ctx.targetRoot,
          '.gemini',
          'skills',
          roleSkillName,
          'SKILL.md',
        ),
        content,
        mode: 'write',
        description: `Gemini CLI emulated subagent role skill "${roleSkillName}"`,
      });
    }

    // 4. Hooks + MCP -> .gemini/settings.json (json-merge)
    const settingsOverlay: Record<string, unknown> = {};
    const managedKeys: string[] = [];

    const enabledHooks = profile.hooks.filter((h) => h.enabled);
    if (enabledHooks.length > 0) {
      const hooksObj: Record<string, unknown[]> = {};
      for (const hook of enabledHooks) {
        const geminiEvent = GEMINI_EVENT_MAP[hook.event];
        if (!hooksObj[geminiEvent]) hooksObj[geminiEvent] = [];
        const cmd =
          hook.args && hook.args.length > 0
            ? `${hook.command} ${hook.args.join(' ')}`
            : hook.command;
        const entry: Record<string, unknown> = {
          'x-agentport-id': hook.id,
          hooks: [
            {
              type: 'command',
              command: cmd,
              timeout: hook.timeoutSec * 1000,
            },
          ],
        };
        if (geminiEvent === 'BeforeTool' || geminiEvent === 'AfterTool') {
          entry.matcher =
            hook.matcherOverride?.[this.id] ??
            mapCapabilitiesToMatcher(hook.capabilities, this.id, platform);
        }
        hooksObj[geminiEvent]!.push(entry);
      }
      settingsOverlay.hooks = hooksObj;
      managedKeys.push('hooks');
    }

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
      settingsOverlay.mcpServers = mcpServersObj;
      managedKeys.push('mcpServers');
    }

    if (managedKeys.length > 0) {
      files.push({
        relativePath: '.gemini/settings.json',
        targetPath: path.join(ctx.targetRoot, '.gemini', 'settings.json'),
        content: `${JSON.stringify(settingsOverlay, null, 2)}\n`,
        mode: 'json-merge',
        managedKeys,
        description: 'Gemini CLI settings.json (hooks & mcpServers merge)',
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
