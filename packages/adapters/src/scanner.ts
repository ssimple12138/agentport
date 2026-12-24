import fs from 'node:fs/promises';
import path from 'node:path';
import {
  checkRuleBudgets,
  checkRuleHijacking,
  parseMarkdownFrontmatter,
  type TargetId,
} from '@agentport/core';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeCodeAdapter } from './claude-code.js';
import { CodexCliAdapter } from './codex-cli.js';
import { GeminiCliAdapter } from './gemini-cli.js';
import {
  detectHardcodedHostPaths,
  discoverInstalledGlobalPlugins,
  pathExists,
  redactHomePath,
} from './shared.js';
import type {
  DiscoveredSkillInfo,
  ScanEnvironmentInput,
  ScanFinding,
  ScanReport,
} from './types.js';

const ENGLISH_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'when',
  'that',
  'this',
  'from',
  'into',
  'use',
  'used',
  'using',
  'only',
  'skill',
  'agent',
  'user',
  'users',
  'help',
  'tool',
  'tools',
  'file',
  'files',
  'code',
  'task',
  'tasks',
]);

function extractDescriptionFeatures(description: string): Set<string> {
  const features = new Set<string>();
  const lower = description.toLowerCase();

  // English word tokens (len >= 4)
  const words = lower.match(/[a-z][a-z0-9-]{3,}/g) ?? [];
  for (const w of words) {
    if (!ENGLISH_STOPWORDS.has(w)) {
      features.add(`en:${w}`);
    }
  }

  // CJK contiguous runs -> bigrams (strong signal for Chinese skill descriptions)
  const cjkRuns = description.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) {
      features.add(`zh:${run.slice(i, i + 2)}`);
    }
  }

  return features;
}

function computeFeatureOverlap(
  a: Set<string>,
  b: Set<string>,
): { sharedCount: number; dice: number; containment: number } {
  if (a.size === 0 || b.size === 0) {
    return { sharedCount: 0, dice: 0, containment: 0 };
  }
  let sharedCount = 0;
  for (const item of a) {
    if (b.has(item)) sharedCount += 1;
  }
  const dice = (2 * sharedCount) / (a.size + b.size);
  const containment = sharedCount / Math.min(a.size, b.size);
  return { sharedCount, dice, containment };
}

async function readJsonSafe(
  filePath: string,
): Promise<Record<string, unknown> | null> {
  if (!(await pathExists(filePath))) return null;
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function formatDisplayPath(
  filePath: string,
  homeDir: string,
  workspaceDir?: string,
): string {
  if (workspaceDir) {
    const resolvedWs = path.resolve(workspaceDir);
    const resolvedFile = path.resolve(filePath);
    const lowerWs =
      process.platform === 'win32' ? resolvedWs.toLowerCase() : resolvedWs;
    const lowerFile =
      process.platform === 'win32' ? resolvedFile.toLowerCase() : resolvedFile;
    if (lowerFile === lowerWs) return '<workspace>';
    if (
      lowerFile.startsWith(`${lowerWs}${path.sep}`) ||
      lowerFile.startsWith(`${lowerWs}/`)
    ) {
      return `<workspace>${resolvedFile.slice(resolvedWs.length).replace(/\\/g, '/')}`;
    }
  }
  return redactHomePath(filePath, homeDir);
}

/**
 * 30-second read-only diagnostic scanner across Claude Code, Codex CLI,
 * Gemini CLI, Antigravity, and an optional workspace directory.
 * Never writes or modifies any file on disk.
 */
export async function scanEnvironment(
  input: ScanEnvironmentInput,
): Promise<ScanReport> {
  const startMs = Date.now();
  const homeDir = path.resolve(input.homeDir);
  const workspaceDir = input.workspaceDir
    ? path.resolve(input.workspaceDir)
    : undefined;
  const platform = input.platform ?? process.platform;

  const adapters = [
    new ClaudeCodeAdapter(),
    new CodexCliAdapter(),
    new GeminiCliAdapter(),
    new AntigravityAdapter(),
  ];

  const discoveredList = await Promise.all(
    adapters.map((a) => a.discover({ homeDir, workspaceDir, platform })),
  );
  const detectedClients: TargetId[] = discoveredList
    .filter((d) => d.detected)
    .map((d) => d.target);

  const findings: ScanFinding[] = [];
  let findingSeq = 1;
  const pushFinding = (f: Omit<ScanFinding, 'id'>): void => {
    findings.push({
      id: `AP-${String(findingSeq).padStart(3, '0')}`,
      ...f,
    });
    findingSeq += 1;
  };

  // Deduplicate discovered skills & rules across adapters
  const ruleFileSet = new Set<string>();
  const skillByPath = new Map<string, DiscoveredSkillInfo>();
  for (const d of discoveredList) {
    for (const rf of d.ruleFiles) ruleFileSet.add(path.resolve(rf));
    for (const sk of d.skills) {
      const key = path.resolve(sk.skillFile);
      if (!skillByPath.has(key)) {
        skillByPath.set(key, sk);
      }
    }
  }
  const allSkills = [...skillByPath.values()];

  // =========================================================================
  // FAULT 1: Rule 24 KB truncation / 20k token budget & Rule Hijacking
  // =========================================================================
  const loadedRules: Array<{
    id: string;
    file: string;
    absPath: string;
    content: string;
    layer: 'L0';
    alwaysOn: boolean;
  }> = [];

  for (const absRulePath of ruleFileSet) {
    if (!(await pathExists(absRulePath))) continue;
    const content = await fs.readFile(absRulePath, 'utf8');
    const displayPath = formatDisplayPath(absRulePath, homeDir, workspaceDir);
    loadedRules.push({
      id: displayPath,
      file: displayPath,
      absPath: absRulePath,
      content,
      layer: 'L0',
      alwaysOn: true,
    });
  }

  if (loadedRules.length > 0) {
    const budgetReport = checkRuleBudgets(loadedRules);
    for (const bf of budgetReport.files) {
      if (bf.severity === 'error') {
        pushFinding({
          category: 'rule-budget-overflow',
          severity: 'critical',
          target: 'antigravity',
          title: `Rule file exceeds Antigravity 24,000 B cap (${bf.bytes.toLocaleString()} B, +${bf.overflowBytes.toLocaleString()} B truncated)`,
          path: bf.file,
          detail: bf.message,
          recommendation:
            bf.splitSuggestions.length > 0
              ? `Split oversized sections into L2 skills or references/: ${bf.splitSuggestions
                  .slice(0, 3)
                  .map((s) => `"${s.heading}" (${s.bytes} B -> ${s.recommendedTarget})`)
                  .join(', ')}.`
              : 'Keep L0 core rules <= 12 KB and offload details into on-demand SKILL.md or references/.',
          evidence: {
            bytes: bf.bytes,
            overflowBytes: bf.overflowBytes,
            limitBytes: budgetReport.limits.maxSingleRuleBytes,
            estimatedTokens: bf.estimatedTokens,
          },
        });
      } else if (bf.severity === 'warn' && bf.code === 'RULE_SINGLE_FILE_WARNING') {
        pushFinding({
          category: 'rule-budget-overflow',
          severity: 'warn',
          target: 'antigravity',
          title: `Rule file approaching 24,000 B limit (${bf.bytes.toLocaleString()} B)`,
          path: bf.file,
          detail: bf.message,
          recommendation:
            'Trim or demote low-frequency sections to L1-scoped or L2 skills before hitting silent truncation.',
          evidence: { bytes: bf.bytes, estimatedTokens: bf.estimatedTokens },
        });
      }
    }

    if (budgetReport.aggregateSeverity === 'error') {
      pushFinding({
        category: 'rule-budget-overflow',
        severity: 'error',
        target: 'antigravity',
        title: `Aggregate always-on rules exceed 20,000-token budget (~${budgetReport.totalAlwaysOnTokens.toLocaleString()} tokens)`,
        detail: budgetReport.aggregateMessage,
        recommendation:
          'Convert secondary global rules into path-scoped L1 rules or progressive L2 skills.',
        evidence: {
          totalAlwaysOnTokens: budgetReport.totalAlwaysOnTokens,
          totalAlwaysOnBytes: budgetReport.totalAlwaysOnBytes,
        },
      });
    }

    // Rule hijacking check against discovered skills
    const hijacks = checkRuleHijacking(
      loadedRules,
      allSkills.map((s) => ({
        name: s.name,
        frontmatter: {
          name: s.name,
          description: s.description,
          disableModelInvocation: s.disableModelInvocation,
          supersedes: s.supersedes,
          tags: [],
          layer: 'L2',
          overrides: undefined,
        },
      })),
    );
    for (const h of hijacks) {
      pushFinding({
        category: 'rule-hijacking',
        severity: 'error',
        target: 'cross-target',
        title: `Always-on rule hijacks disable-model-invocation skill "${h.skillName}"`,
        path: h.ruleFile,
        detail: `Line ${h.line}: "${h.snippet}"`,
        recommendation: h.suggestion,
        evidence: { line: h.line, skillName: h.skillName },
      });
    }
  }

  // =========================================================================
  // FAULT 2: Hardcoded host paths & non-standard plugin rule filenames
  // =========================================================================
  for (const sk of allSkills) {
    const hardcoded = detectHardcodedHostPaths(sk.rawContent);
    if (hardcoded.length > 0) {
      // Flag when a skill outside ~/.claude hardcodes ~/.claude, or uses absolute personal paths
      const isOutsideClaude = !sk.source.startsWith('claude');
      const hasForeignHostRef = hardcoded.some(
        (h) =>
          (isOutsideClaude && /\.claude/i.test(h)) ||
          (!sk.source.includes('codex') && /\.codex/i.test(h)) ||
          /^[A-Za-z]:[\\/]Users[\\/]|^\/(?:Users|home)\//i.test(h),
      );
      if (hasForeignHostRef) {
        pushFinding({
          category: 'hardcoded-host-path',
          severity: 'error',
          target: sk.source.startsWith('antigravity')
            ? 'antigravity'
            : 'cross-target',
          title: `Skill "${sk.name}" hardcodes host-specific path(s)`,
          path: formatDisplayPath(sk.skillFile, homeDir, workspaceDir),
          detail: `Found ${hardcoded.length} hardcoded path reference(s) (${hardcoded.map((p) => redactHomePath(p, homeDir)).join(', ')}) inside skill "${sk.name}" (${sk.source}).`,
          recommendation:
            'Replace host paths with {{SKILL_ROOT}} or relative ./scripts/ paths so the skill remains portable across clients and machines.',
          evidence: { skillName: sk.name, source: sk.source, count: hardcoded.length },
        });
      }
    }
  }

  // Check Antigravity plugins/*/rules/*.md for non-standard filenames (not AGENTS.md / GEMINI.md)
  const agyPluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  if (await pathExists(agyPluginsDir)) {
    const pluginEntries = await fs.readdir(agyPluginsDir, { withFileTypes: true });
    for (const pEntry of pluginEntries) {
      if (!pEntry.isDirectory()) continue;
      const rulesDir = path.join(agyPluginsDir, pEntry.name, 'rules');
      if (!(await pathExists(rulesDir))) continue;
      const ruleEntries = await fs.readdir(rulesDir, { withFileTypes: true });
      const mdFiles = ruleEntries
        .filter((r) => r.isFile() && r.name.endsWith('.md'))
        .map((r) => r.name);
      const hasStandardName = mdFiles.some(
        (f) => f === 'AGENTS.md' || f === 'GEMINI.md',
      );
      for (const mdFile of mdFiles) {
        if (mdFile !== 'AGENTS.md' && mdFile !== 'GEMINI.md' && !hasStandardName) {
          const ruleFullPath = path.join(rulesDir, mdFile);
          const rawRule = await fs.readFile(ruleFullPath, 'utf8');
          const fm = parseMarkdownFrontmatter(rawRule);
          const triggerVal =
            typeof fm.data.trigger === 'string' ? fm.data.trigger : undefined;
          const hasValidTrigger =
            triggerVal === 'always_on' || triggerVal === 'model_decision';
          if (hasValidTrigger) {
            continue;
          }
          pushFinding({
            category: 'nonstandard-plugin-rule',
            severity: 'info',
            target: 'antigravity',
            title: `Antigravity plugin rule "${mdFile}" uses custom name without explicit trigger frontmatter`,
            path: formatDisplayPath(ruleFullPath, homeDir, workspaceDir),
            detail: `Plugin "${pEntry.name}" stores rules in "${mdFile}" (rules/*.md is supported, while rules/AGENTS.md or explicit "trigger: always_on|model_decision" frontmatter is recommended for clarity).`,
            recommendation: `Consider adding explicit YAML frontmatter "trigger: always_on" or renaming "${mdFile}" to "AGENTS.md" inside plugin "${pEntry.name}/rules/".`,
            evidence: { plugin: pEntry.name, file: mdFile },
          });
        }
      }
    }
  }

  // =========================================================================
  // FAULT 3: Duplicate / competing skill triggers (supersedes, name shadowing, description overlap)
  // =========================================================================
  const reportedPairs = new Set<string>();
  const addPairKey = (a: string, b: string): boolean => {
    const key = [a, b].sort().join('::');
    if (reportedPairs.has(key)) return false;
    reportedPairs.add(key);
    return true;
  };

  // 3a. Explicit supersedes conflicts
  for (const sk of allSkills) {
    for (const oldName of sk.supersedes) {
      const oldMatches = allSkills.filter(
        (other) =>
          other.name.toLowerCase() === oldName.toLowerCase() &&
          other.skillFile !== sk.skillFile,
      );
      for (const old of oldMatches) {
        if (!addPairKey(sk.skillFile, old.skillFile)) continue;
        pushFinding({
          category: 'duplicate-or-competing-skill',
          severity: 'error',
          target: 'cross-target',
          title: `Active skill "${old.name}" conflicts with superseding skill "${sk.name}"`,
          path: formatDisplayPath(old.skillFile, homeDir, workspaceDir),
          detail: `"${sk.name}" (${sk.source}) declares supersedes:["${old.name}"], but "${old.name}" is still active in ${old.source}.`,
          recommendation: `Archive or disable "${old.name}" at ${formatDisplayPath(old.dir, homeDir, workspaceDir)}.`,
        });
      }
    }
  }

  // 3b. Competing trigger descriptions across user/global & plugin skills
  const globalAndPluginSkills = allSkills.filter(
    (s) =>
      s.source === 'agents-global' ||
      s.source.startsWith('antigravity-plugin:') ||
      s.source === 'claude-global' ||
      s.source === 'codex-global' ||
      s.source === 'gemini-global',
  );
  const featureCache = new Map<string, Set<string>>();
  for (const sk of globalAndPluginSkills) {
    featureCache.set(sk.skillFile, extractDescriptionFeatures(sk.description));
  }

  for (let i = 0; i < globalAndPluginSkills.length; i += 1) {
    for (let j = i + 1; j < globalAndPluginSkills.length; j += 1) {
      const a = globalAndPluginSkills[i]!;
      const b = globalAndPluginSkills[j]!;
      // Skip identical skill mirrored intentionally across different global client homes unless same client ecosystem (e.g. agents-global vs antigravity-plugin)
      const sameAgyEcosystem =
        (a.source === 'agents-global' && b.source.startsWith('antigravity-plugin:')) ||
        (b.source === 'agents-global' && a.source.startsWith('antigravity-plugin:')) ||
        a.source === b.source;

      if (a.name === b.name && sameAgyEcosystem) {
        if (!addPairKey(a.skillFile, b.skillFile)) continue;
        pushFinding({
          category: 'duplicate-or-competing-skill',
          severity: 'warn',
          target: 'antigravity',
          title: `Duplicate skill "${a.name}" active in both ${a.source} and ${b.source}`,
          path: formatDisplayPath(a.skillFile, homeDir, workspaceDir),
          detail: `Two copies of "${a.name}" compete in the same discovery chain (${formatDisplayPath(a.dir, homeDir, workspaceDir)} vs ${formatDisplayPath(b.dir, homeDir, workspaceDir)}).`,
          recommendation:
            'Keep one canonical source and remove or archive the shadowed duplicate.',
        });
        continue;
      }

      if (a.name !== b.name && sameAgyEcosystem) {
        const fa = featureCache.get(a.skillFile)!;
        const fb = featureCache.get(b.skillFile)!;
        const overlap = computeFeatureOverlap(fa, fb);
        if (
          overlap.sharedCount >= 6 &&
          (overlap.dice >= 0.22 || overlap.containment >= 0.3)
        ) {
          if (!addPairKey(a.skillFile, b.skillFile)) continue;
          pushFinding({
            category: 'duplicate-or-competing-skill',
            severity: 'warn',
            target: 'antigravity',
            title: `Competing skill triggers: "${a.name}" (${a.source}) vs "${b.name}" (${b.source})`,
            path: formatDisplayPath(a.skillFile, homeDir, workspaceDir),
            detail: `High description overlap (shared=${overlap.sharedCount}, dice=${overlap.dice.toFixed(2)}, containment=${overlap.containment.toFixed(2)}) between "${a.name}" and "${b.name}" can cause non-deterministic trigger routing.`,
            recommendation: `Declare "supersedes: [${a.name}]" (or vice versa) in CAP and disable the legacy skill.`,
            evidence: {
              skillA: a.name,
              sourceA: a.source,
              skillB: b.name,
              sourceB: b.source,
              sharedCount: overlap.sharedCount,
              dice: Number(overlap.dice.toFixed(3)),
            },
          });
        }
      }
    }
  }

  // =========================================================================
  // FAULT 4: Windows PowerShell Hook Matcher Missing + Hook Fail-Open Check
  // =========================================================================
  const globalClaudeSettings = await readJsonSafe(
    path.join(homeDir, '.claude', 'settings.json'),
  );
  const psToolEnabled =
    platform === 'win32' ||
    Boolean(
      globalClaudeSettings?.env &&
        typeof globalClaudeSettings.env === 'object' &&
        (globalClaudeSettings.env as Record<string, unknown>)
          .CLAUDE_CODE_USE_POWERSHELL_TOOL,
    );

  const hookConfigsToInspect: Array<{
    filePath: string;
    target: TargetId;
    rootObj: Record<string, unknown> | null;
  }> = [
    {
      filePath: path.join(homeDir, '.claude', 'settings.json'),
      target: 'claude-code',
      rootObj: globalClaudeSettings,
    },
  ];

  if (workspaceDir) {
    hookConfigsToInspect.push(
      {
        filePath: path.join(workspaceDir, '.claude', 'settings.json'),
        target: 'claude-code',
        rootObj: await readJsonSafe(
          path.join(workspaceDir, '.claude', 'settings.json'),
        ),
      },
      {
        filePath: path.join(workspaceDir, '.codex', 'hooks.json'),
        target: 'codex-cli',
        rootObj: await readJsonSafe(
          path.join(workspaceDir, '.codex', 'hooks.json'),
        ),
      },
    );
  }

  if (psToolEnabled) {
    for (const cfg of hookConfigsToInspect) {
      if (!cfg.rootObj) continue;
      const hooksNode = cfg.rootObj.hooks as Record<string, unknown> | undefined;
      if (!hooksNode || typeof hooksNode !== 'object') continue;
      const preTool = hooksNode.PreToolUse;
      if (!Array.isArray(preTool)) continue;

      for (const entry of preTool) {
        if (!entry || typeof entry !== 'object') continue;
        const matcher = String((entry as Record<string, unknown>).matcher ?? '');
        if (/\bBash\b/i.test(matcher) && !/PowerShell/i.test(matcher)) {
          pushFinding({
            category: 'windows-matcher-missing',
            severity: 'error',
            target: cfg.target,
            title: `Windows hook matcher "${matcher}" omits PowerShell`,
            path: formatDisplayPath(cfg.filePath, homeDir, workspaceDir),
            detail: `PreToolUse matcher "${matcher}" only matches Bash; on Windows with PowerShell tool execution, commands bypass this guard silently.`,
            recommendation:
              'Expand matcher to "Bash|PowerShell" (or compile via agentport unified shell.exec hook).',
            evidence: { matcher },
          });
        }
      }
    }
  }

  // Check Antigravity hooks.json (global, plugins root, and all 4 workspace discovery dirs)
  const AGY_WORKSPACE_DIRS = ['.agents', '.agent', '_agents', '_agent'] as const;
  const agyPluginHookPaths: string[] = [];
  if (await pathExists(agyPluginsDir)) {
    const pEntries = await fs.readdir(agyPluginsDir, { withFileTypes: true });
    for (const pe of pEntries) {
      if (!pe.isDirectory()) continue;
      const ph = path.join(agyPluginsDir, pe.name, 'hooks.json');
      if (await pathExists(ph)) agyPluginHookPaths.push(ph);
      // Native plugins must place hooks.json at plugin root, not hooks/hooks.json
      const misplacedPluginHook = path.join(
        agyPluginsDir,
        pe.name,
        'hooks',
        'hooks.json',
      );
      if (await pathExists(misplacedPluginHook)) {
        pushFinding({
          category: 'hook-fail-open-risk',
          severity: 'error',
          target: 'antigravity',
          title: `Antigravity plugin "${pe.name}" placed hooks.json under hooks/ subdirectory (will not be loaded)`,
          path: formatDisplayPath(misplacedPluginHook, homeDir, workspaceDir),
          detail:
            'Native Antigravity plugins only load hooks.json from the plugin root directory, not hooks/hooks.json.',
          recommendation: `Move hooks.json to the root of plugin "${pe.name}".`,
        });
      }
    }
  }
  const agyHookPaths = [
    path.join(homeDir, '.gemini', 'config', 'hooks.json'),
    ...agyPluginHookPaths,
    ...(workspaceDir
      ? AGY_WORKSPACE_DIRS.map((d) => path.join(workspaceDir, d, 'hooks.json'))
      : []),
  ];
  let agyHasSafetyHooks = false;

  for (const hp of agyHookPaths) {
    const parsed = await readJsonSafe(hp);
    if (!parsed) continue;
    const rawStr = await fs.readFile(hp, 'utf8');
    if (Object.keys(parsed).length > 0 && /"PreToolUse"/.test(rawStr)) {
      agyHasSafetyHooks = true;
    }
    const usesSnakeCase = /"(?:tool_call|conversation_id|hook_event_name|pre_tool_use)"/.test(
      rawStr,
    );
    const hasPreToolUse = /"PreToolUse"/.test(rawStr);
    const usesWrapper = /agy-hook-wrapper\.mjs/.test(rawStr);

    if (usesSnakeCase || (hasPreToolUse && !usesWrapper)) {
      pushFinding({
        category: 'hook-fail-open-risk',
        severity: 'error',
        target: 'antigravity',
        title: `Antigravity hooks.json risks fail-open or protojson rejection`,
        path: formatDisplayPath(hp, homeDir, workspaceDir),
        detail: usesSnakeCase
          ? 'Antigravity hooks.json contains snake_case keys rejected by strict protojson parsing.'
          : 'PreToolUse hook does not invoke agy-hook-wrapper.mjs; non-zero exit codes fail open in Antigravity.',
        recommendation:
          'Compile hooks with `agentport sync --targets antigravity` to emit strict camelCase protojson and wrap scripts with agy-hook-wrapper.mjs.',
      });
    }
  }

  // =========================================================================
  // FAULT 5 & 6: Unbridged Team Skills, Missing AGY Safety Hooks, Stale Mirrors, Unscoped Rules
  // =========================================================================
  if (workspaceDir) {
    const codexSkillsDir = path.join(workspaceDir, '.codex', 'skills');
    const claudeSkillsDir = path.join(workspaceDir, '.claude', 'skills');
    const codexHooksDir = path.join(workspaceDir, '.codex', 'hooks');
    const codexHooksJson = path.join(workspaceDir, '.codex', 'hooks.json');

    const codexSkills = (await pathExists(codexSkillsDir))
      ? (await fs.readdir(codexSkillsDir, { withFileTypes: true }))
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort()
      : [];

    const claudeSkills = (await pathExists(claudeSkillsDir))
      ? (await fs.readdir(claudeSkillsDir, { withFileTypes: true }))
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort()
      : [];

    // 5. Unbridged team skills to Antigravity (checks all 4 workspace dirs + global skills.json)
    if (codexSkills.length > 0) {
      const agySkillsJsonCandidates = [
        ...AGY_WORKSPACE_DIRS.map((d) =>
          path.join(workspaceDir, d, 'skills.json'),
        ),
        path.join(homeDir, '.gemini', 'config', 'skills.json'),
      ];
      let bridged = false;
      for (const candidate of agySkillsJsonCandidates) {
        const parsed = await readJsonSafe(candidate);
        if (!parsed) continue;
        const serialized = JSON.stringify(parsed).replace(/\\\\/g, '/');
        if (serialized.includes('.codex/skills')) {
          bridged = true;
          break;
        }
      }
      if (!bridged) {
        pushFinding({
          category: 'unbridged-team-skills',
          severity: 'error',
          target: 'antigravity',
          title: `${codexSkills.length} workspace team skills in .codex/skills/ are invisible to Antigravity`,
          path: formatDisplayPath(codexSkillsDir, homeDir, workspaceDir),
          detail: `Found ${codexSkills.length} team skill(s) under <workspace>/.codex/skills/, but no .agents/skills.json or global skills.json bridges them to Antigravity.`,
          recommendation:
            'Create .agents/skills.json with {"entries":[{"path":".codex/skills"}]} (via `agentport sync --targets antigravity`) instead of copying team skills.',
          evidence: { codexSkillCount: codexSkills.length },
        });
      }
    }

    // 6a. Missing workspace safety hooks in Antigravity
    const hasWorkspaceSafetyHooks =
      (await pathExists(codexHooksJson)) ||
      ((await pathExists(codexHooksDir)) &&
        (await fs.readdir(codexHooksDir)).length > 0);
    if (hasWorkspaceSafetyHooks && !agyHasSafetyHooks) {
      pushFinding({
        category: 'missing-safety-hooks',
        severity: 'critical',
        target: 'antigravity',
        title: 'Workspace safety hooks (.codex/hooks) have zero coverage in Antigravity',
        path: formatDisplayPath(
          (await pathExists(codexHooksJson)) ? codexHooksJson : codexHooksDir,
          homeDir,
          workspaceDir,
        ),
        detail:
          'Workspace defines Codex/Claude safety hooks, but neither <workspace>/.agents/hooks.json nor <workspace>/.agent/hooks.json configures equivalent Antigravity PreToolUse guards.',
        recommendation:
          'Generate .agents/hooks.json + agy-hook-wrapper.mjs via `agentport sync --targets antigravity`.',
      });
    }

    // 6b. Stale mirror drift (.codex/skills vs .claude/skills)
    if (codexSkills.length > 0 && claudeSkills.length > 0) {
      const codexSet = new Set(codexSkills);
      const claudeSet = new Set(claudeSkills);
      const missingInClaude = codexSkills.filter((s) => !claudeSet.has(s));
      const extraInClaude = claudeSkills.filter((s) => !codexSet.has(s));
      if (missingInClaude.length > 0 || extraInClaude.length > 0) {
        pushFinding({
          category: 'stale-skill-mirror',
          severity: 'warn',
          target: 'claude-code',
          title: `Skill mirror drift: .codex/skills (${codexSkills.length}) vs .claude/skills (${claudeSkills.length})`,
          path: formatDisplayPath(claudeSkillsDir, homeDir, workspaceDir),
          detail: `Missing in .claude/skills: ${missingInClaude.length} (${missingInClaude.slice(0, 5).join(', ') || 'none'}); extra/zombie in .claude/skills: ${extraInClaude.length} (${extraInClaude.slice(0, 5).join(', ') || 'none'}).`,
          recommendation:
            'Re-sync from canonical source with manifest tracking to update missing skills and prune retired projections safely.',
          evidence: {
            codexCount: codexSkills.length,
            claudeCount: claudeSkills.length,
            missingInClaude,
            extraInClaude,
          },
        });
      }
    }

    // 6c. Unscoped rules dumped into .claude/rules/
    const claudeRulesDir = path.join(workspaceDir, '.claude', 'rules');
    if (await pathExists(claudeRulesDir)) {
      const ruleEntries = await fs.readdir(claudeRulesDir, {
        withFileTypes: true,
      });
      const unscopedFiles: string[] = [];
      for (const re of ruleEntries) {
        if (!re.isFile() || !re.name.endsWith('.md')) continue;
        const content = await fs.readFile(
          path.join(claudeRulesDir, re.name),
          'utf8',
        );
        const fm = parseMarkdownFrontmatter(content);
        if (!fm.data.paths) {
          unscopedFiles.push(re.name);
        }
      }
      if (unscopedFiles.length > 0) {
        pushFinding({
          category: 'unscoped-rule-pollution',
          severity: 'warn',
          target: 'claude-code',
          title: `${unscopedFiles.length} file(s) in .claude/rules/ lack paths: frontmatter (loaded unconditionally every session)`,
          path: formatDisplayPath(claudeRulesDir, homeDir, workspaceDir),
          detail: `Unscoped files in .claude/rules/ are injected into every Claude session: ${unscopedFiles.slice(0, 6).join(', ')}.`,
          recommendation:
            'Add YAML `paths:` globs to conditional rules or keep on-demand pointers in AGENTS.md / .codex/rules/.',
          evidence: { unscopedFiles },
        });
      }
    }

    // =========================================================================
    // FAULT 7a: MCP CDP Attach Port vs Global Browser Launch Plugin Conflict
    // =========================================================================
    const wsMcpJson = await readJsonSafe(path.join(workspaceDir, '.mcp.json'));
    const globalPlugins = await discoverInstalledGlobalPlugins(homeDir);
    if (wsMcpJson && globalPlugins.length > 0) {
      const mcpStr = JSON.stringify(wsMcpJson);
      const browserUrlMatch = /--browserUrl["',\s]+(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)/i.exec(
        mcpStr,
      );
      const conflictingPlugins = globalPlugins.filter((p) =>
        /chrome-devtools|playwright|puppeteer|browser/i.test(p),
      );
      if (browserUrlMatch && conflictingPlugins.length > 0) {
        pushFinding({
          category: 'mcp-cdp-conflict',
          severity: 'error',
          target: 'antigravity',
          title: `Workspace CDP attach (${browserUrlMatch[1]}) conflicts with global browser plugin (${conflictingPlugins.join(', ')})`,
          path: formatDisplayPath(
            path.join(workspaceDir, '.mcp.json'),
            homeDir,
            workspaceDir,
          ),
          detail: `Workspace .mcp.json attaches chrome-devtools to ${browserUrlMatch[1]}, while Antigravity has global browser plugin(s) [${conflictingPlugins.join(', ')}] installed that default to launch/navigate mode.`,
          recommendation:
            'Attach explicit cdp.navigate PreToolUse guards in Antigravity or isolate the global browser plugin for this workspace.',
          evidence: {
            endpoint: browserUrlMatch[1],
            conflictingPlugins,
          },
        });
      }
    }
  }

  // =========================================================================
  // FAULT 7b: Unportable platform-specific capabilities in ~/.claude/settings.json
  // =========================================================================
  if (globalClaudeSettings) {
    if (globalClaudeSettings.statusLine) {
      pushFinding({
        category: 'unportable-capability',
        severity: 'info',
        target: 'cross-target',
        title: 'Claude Code statusLine is Unsupported on Codex CLI, Gemini CLI, and Antigravity',
        path: '~/.claude/settings.json',
        detail:
          'Custom statusLine script relies on Claude Code stdin JSON protocol (cache hit/TTL/quota/cost) and cannot be translated natively to other clients.',
        recommendation:
          'Accept explicit Unsupported status on non-Claude targets and track offline token/cost summaries via agentport eval.',
      });
    }

    const hooksNode = globalClaudeSettings.hooks as
      | Record<string, unknown>
      | undefined;
    if (hooksNode && Array.isArray(hooksNode.Stop)) {
      const stopRaw = JSON.stringify(hooksNode.Stop);
      if (/"async"\s*:\s*true/.test(stopRaw)) {
        pushFinding({
          category: 'unportable-capability',
          severity: 'warn',
          target: 'antigravity',
          title: 'Claude Code async Stop hook degrades to synchronous/emulated on other clients',
          path: '~/.claude/settings.json',
          detail:
            'Detected an asynchronous Stop hook in ~/.claude/settings.json. Antigravity and Gemini CLI execute Stop/AfterAgent hooks synchronously.',
          recommendation:
            'Decouple background logging into a detached child process or disable on synchronous targets to avoid blocking turn completion.',
        });
      }
    }
  }

  const summary = {
    total: findings.length,
    critical: findings.filter((f) => f.severity === 'critical').length,
    error: findings.filter((f) => f.severity === 'error').length,
    warn: findings.filter((f) => f.severity === 'warn').length,
    info: findings.filter((f) => f.severity === 'info').length,
    detectedClients,
  };

  return {
    scannedAt: new Date().toISOString(),
    durationMs: Date.now() - startMs,
    platform,
    homeDirRedacted: '~',
    workspaceDirRedacted: workspaceDir ? path.basename(workspaceDir) : undefined,
    summary,
    findings,
  };
}
