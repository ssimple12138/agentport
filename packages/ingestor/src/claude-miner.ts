import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseMarkdownFrontmatter } from '@agentport/core';
import type {
  ClaudeMemorySummary,
  ClaudeMinerResult,
  CrossClientDiffSummary,
  RawEvidenceSnippet,
} from './types.js';

export interface MineClaudeOptions {
  homeDir?: string;
  workspaceDir?: string;
  maxHistoryEntries?: number;
  platform?: NodeJS.Platform;
}

interface ParsedHistoryEntry {
  display: string;
  timestampMs: number | null;
  sessionId: string;
  project?: string;
}

const RAPID_CORRECTION_WINDOW_MS = 30_000;
const SHORT_STEER_MAX_CHARS = 15;
const MAX_SNIPPETS_PER_TOPIC = 8;

const THEME_MATCHERS: Array<{ topic: string; regex: RegExp }> = [
  {
    topic: 'verification-anti-fake-green',
    regex:
      /双端|真机|回归测试|regression\.test|假绿|未验证|截图|screenshot|查源码|查日志|backend log|verify/i,
  },
  {
    topic: 'existing-test-protection',
    regex:
      /既有测试|不要改测试|不要删测试|禁改测试|existing test|don't modify.*test|never edit.*test/i,
  },
  {
    topic: 'windows-encoding-shell',
    regex:
      /powershell|ps5\.1|utf-8|bom|乱码|set-content|&&|windows.*编码|编码.*安全/i,
  },
  {
    topic: 'reuse-existing-cli',
    regex:
      /复用.*cli|不要写.*脚本|一次性脚本|已有.*cli|use existing cli|throwaway script/i,
  },
  {
    topic: 'multi-worktree-cross-tool',
    regex:
      /worktree|codex|antigravity|gemini|跨端|同步|sync|harness|skill/i,
  },
  {
    topic: 'explicit-correction',
    regex:
      /^(?:不对|错了|漏了|别|不要|禁止|停|等等|重新|stop|no,|don't|never|wrong|wait)/i,
  },
];

const PRIVATE_MEMORY_SIGNAL_REGEX =
  /(?:https?:\/\/(?:www\.)?(?:notion\.so|docs\.google\.com)|(?:\.internal|\.corp|\.intranet|\.lan)\b|\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b|内网|工号|企业签名|私服|内部\s*cli|api[_-]?key|token)/i;

const PROJECT_SPECIFIC_MEMORY_REGEX =
  /(?:sprint|迭代|里程碑|milestone|release\s*note|单号|branch|分支|pr\s*#\d+|issue\s*#\d+|worktree)/i;

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

async function readJsonOptional(
  filePath: string,
  warnings: string[],
): Promise<Record<string, unknown> | null> {
  if (!(await pathExists(filePath))) return null;
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    warnings.push(`Ignored non-object JSON file: ${path.basename(filePath)}`);
    return null;
  } catch (err) {
    warnings.push(
      `Failed to parse JSON file ${path.basename(filePath)}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Handle seconds vs milliseconds
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
    const asNum = Number(raw);
    if (Number.isFinite(asNum)) {
      return asNum < 1e12 ? Math.round(asNum * 1000) : Math.round(asNum);
    }
  }
  return null;
}

function extractUsageCount(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    const count = rec.usageCount ?? rec.count ?? rec.uses;
    if (typeof count === 'number' && Number.isFinite(count)) {
      return Math.max(0, Math.round(count));
    }
  }
  return 0;
}

function normalizeSkillSlug(rawName: string): string {
  const trimmed = rawName.trim().replace(/^\/+/, '');
  // Strip namespace prefix like "pstack:in-your-own-words" -> "in-your-own-words"
  const colonIdx = trimmed.lastIndexOf(':');
  return (colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : trimmed).toLowerCase();
}

async function listSkillDirNames(dirPath: string): Promise<string[]> {
  if (!(await pathExists(dirPath))) return [];
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMd = path.join(dirPath, entry.name, 'SKILL.md');
    if (await pathExists(skillMd)) {
      names.push(entry.name);
    }
  }
  return names.sort();
}

async function collectAntigravityPluginSkills(homeDir: string): Promise<string[]> {
  const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  if (!(await pathExists(pluginsDir))) return [];
  const names = new Set<string>();
  const plugins = await fs.readdir(pluginsDir, { withFileTypes: true });
  for (const plugin of plugins) {
    if (!plugin.isDirectory()) continue;
    const subSkills = await listSkillDirNames(
      path.join(pluginsDir, plugin.name, 'skills'),
    );
    for (const s of subSkills) names.add(s);
  }
  return [...names].sort();
}

function classifyMemory(
  type: string,
  body: string,
  name?: string,
  description?: string,
): ClaudeMemorySummary['classification'] {
  const combined = `${name ?? ''}\n${description ?? ''}\n${body}`;
  if (PRIVATE_MEMORY_SIGNAL_REGEX.test(combined)) {
    return 'private-or-internal';
  }
  const lowerType = type.toLowerCase();
  if (lowerType === 'project') {
    return 'project-specific';
  }
  if (
    lowerType === 'feedback' ||
    lowerType === 'user' ||
    lowerType === 'preference'
  ) {
    return 'portable';
  }
  if (PROJECT_SPECIFIC_MEMORY_REGEX.test(combined)) {
    return 'project-specific';
  }
  return 'portable';
}

function addSnippetBounded(
  snippets: RawEvidenceSnippet[],
  topicCounters: Map<string, number>,
  snippet: Omit<RawEvidenceSnippet, 'id'>,
): void {
  const count = topicCounters.get(snippet.topic) ?? 0;
  if (count >= MAX_SNIPPETS_PER_TOPIC) return;
  topicCounters.set(snippet.topic, count + 1);
  snippets.push({
    id: `snip-${snippet.source}-${snippet.topic}-${count + 1}`,
    ...snippet,
  });
}

/**
 * Pure read-only miner for local Claude Code history, ~/.claude.json usage stats,
 * Auto-Memory files, ~/.claude/settings.json, and cross-client .codex/.gemini/.agents diffs.
 * Never modifies or creates any files in homeDir or workspaceDir.
 */
export async function mineClaudeLocal(
  options: MineClaudeOptions = {},
): Promise<ClaudeMinerResult> {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const workspaceDir = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : undefined;
  const maxHistoryEntries = options.maxHistoryEntries ?? 20_000;
  const platform = options.platform ?? process.platform;

  const warnings: string[] = [];
  const rawSnippets: RawEvidenceSnippet[] = [];
  const topicSnippetCounters = new Map<string, number>();
  const themeCounts: Record<string, number> = {};

  // =========================================================================
  // 1. Parse ~/.claude/history.jsonl (read-only)
  // =========================================================================
  const historyPath = path.join(homeDir, '.claude', 'history.jsonl');
  const historyEntries: ParsedHistoryEntry[] = [];
  let parseErrors = 0;

  if (await pathExists(historyPath)) {
    const rawHistory = await fs.readFile(historyPath, 'utf8');
    const lines = rawHistory.split(/\r?\n/);
    for (const line of lines) {
      if (historyEntries.length >= maxHistoryEntries) break;
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const display =
          typeof parsed.display === 'string'
            ? parsed.display
            : typeof parsed.prompt === 'string'
              ? parsed.prompt
              : '';
        if (!display.trim()) continue;
        const sessionId =
          typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
            ? parsed.sessionId.trim()
            : 'default-session';
        historyEntries.push({
          display: display.trim(),
          timestampMs: parseTimestampMs(parsed.timestamp),
          sessionId,
          project:
            typeof parsed.project === 'string' ? parsed.project : undefined,
        });
      } catch {
        parseErrors += 1;
      }
    }
    if (parseErrors > 0) {
      warnings.push(
        `Skipped ${parseErrors} malformed line(s) in ~/.claude/history.jsonl.`,
      );
    }
  }

  const sessionIds = new Set<string>();
  const activeDaySet = new Set<string>();
  const bySession = new Map<string, ParsedHistoryEntry[]>();
  const slashCommandCounts = new Map<string, number>();
  let shortSteerCount = 0;

  for (const entry of historyEntries) {
    sessionIds.add(entry.sessionId);
    if (entry.timestampMs !== null) {
      activeDaySet.add(new Date(entry.timestampMs).toISOString().slice(0, 10));
    }
    const list = bySession.get(entry.sessionId) ?? [];
    list.push(entry);
    bySession.set(entry.sessionId, list);

    // Track slash command / skill invocations in history
    const slashMatch = /^\/([a-zA-Z0-9_:-]{2,64})(?:\s|$)/.exec(entry.display);
    if (slashMatch) {
      const cmd = slashMatch[1]!;
      const ignoredBuiltins = new Set([
        'clear',
        'exit',
        'help',
        'compact',
        'cost',
        'status',
        'model',
        'config',
        'login',
        'logout',
        'doctor',
        'resume',
        'memory',
        'permissions',
      ]);
      if (!ignoredBuiltins.has(cmd.toLowerCase())) {
        slashCommandCounts.set(cmd, (slashCommandCounts.get(cmd) ?? 0) + 1);
      }
    } else if (entry.display.length <= SHORT_STEER_MAX_CHARS) {
      shortSteerCount += 1;
      addSnippetBounded(rawSnippets, topicSnippetCounters, {
        source: 'claude-history',
        topic: 'short-steer',
        text: entry.display.slice(0, 160),
        timestampMs: entry.timestampMs ?? undefined,
      });
    }

    // Theme detection
    for (const matcher of THEME_MATCHERS) {
      if (matcher.regex.test(entry.display)) {
        themeCounts[matcher.topic] = (themeCounts[matcher.topic] ?? 0) + 1;
        addSnippetBounded(rawSnippets, topicSnippetCounters, {
          source: 'claude-history',
          topic: matcher.topic,
          text: entry.display.slice(0, 280),
          timestampMs: entry.timestampMs ?? undefined,
        });
      }
    }
  }

  // Detect <=30s rapid consecutive follow-ups inside the same session
  let rapidCorrectionCount = 0;
  for (const sessionEntries of bySession.values()) {
    const dated = sessionEntries
      .filter((e) => e.timestampMs !== null)
      .sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
    for (let i = 1; i < dated.length; i += 1) {
      const prev = dated[i - 1]!;
      const curr = dated[i]!;
      const delta = (curr.timestampMs ?? 0) - (prev.timestampMs ?? 0);
      if (delta >= 0 && delta <= RAPID_CORRECTION_WINDOW_MS) {
        rapidCorrectionCount += 1;
        addSnippetBounded(rawSnippets, topicSnippetCounters, {
          source: 'claude-history',
          topic: 'rapid-correction',
          text: `[+${Math.round(delta / 1000)}s follow-up] ${curr.display.slice(0, 220)}`,
          timestampMs: curr.timestampMs ?? undefined,
        });
      }
    }
  }

  // =========================================================================
  // 2. Parse ~/.claude.json (promptQueueUseCount, numStartups, skillUsage, pluginUsage)
  // =========================================================================
  const claudeJson = await readJsonOptional(
    path.join(homeDir, '.claude.json'),
    warnings,
  );
  const promptQueueUseCount =
    typeof claudeJson?.promptQueueUseCount === 'number'
      ? claudeJson.promptQueueUseCount
      : 0;
  const numStartups =
    typeof claudeJson?.numStartups === 'number' ? claudeJson.numStartups : 0;

  const skillCounts = new Map<string, number>();
  if (
    claudeJson?.skillUsage &&
    typeof claudeJson.skillUsage === 'object' &&
    !Array.isArray(claudeJson.skillUsage)
  ) {
    for (const [name, val] of Object.entries(
      claudeJson.skillUsage as Record<string, unknown>,
    )) {
      const count = extractUsageCount(val);
      if (count > 0) {
        skillCounts.set(name, (skillCounts.get(name) ?? 0) + count);
      }
    }
  }
  // Supplement with slash invocations discovered in history.jsonl when not already counted
  for (const [cmd, count] of slashCommandCounts.entries()) {
    if (!skillCounts.has(cmd)) {
      skillCounts.set(cmd, count);
    }
  }

  const topSkills = [...skillCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 20);

  const pluginCounts = new Map<string, number>();
  if (
    claudeJson?.pluginUsage &&
    typeof claudeJson.pluginUsage === 'object' &&
    !Array.isArray(claudeJson.pluginUsage)
  ) {
    for (const [name, val] of Object.entries(
      claudeJson.pluginUsage as Record<string, unknown>,
    )) {
      const count = extractUsageCount(val);
      if (count > 0) {
        pluginCounts.set(name, count);
      }
    }
  }
  const topPlugins = [...pluginCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 15);

  // =========================================================================
  // 3. Parse ~/.claude/projects/*/memory/*.md (and optional ~/.codex/memories_v2/)
  // =========================================================================
  const memories: ClaudeMemorySummary[] = [];
  const projectsDir = path.join(homeDir, '.claude', 'projects');
  if (await pathExists(projectsDir)) {
    const projectDirs = await fs.readdir(projectsDir, { withFileTypes: true });
    for (const pd of projectDirs) {
      if (!pd.isDirectory()) continue;
      const memDir = path.join(projectsDir, pd.name, 'memory');
      if (!(await pathExists(memDir))) continue;
      const memEntries = await fs.readdir(memDir, { withFileTypes: true });
      for (const me of memEntries) {
        if (!me.isFile() || !me.name.endsWith('.md')) continue;
        const fullPath = path.join(memDir, me.name);
        const raw = await fs.readFile(fullPath, 'utf8');
        const fm = parseMarkdownFrontmatter(raw);
        const memType =
          typeof fm.data.type === 'string'
            ? fm.data.type
            : me.name.toLowerCase() === 'memory.md'
              ? 'index'
              : 'unknown';
        const memName =
          typeof fm.data.name === 'string'
            ? fm.data.name
            : path.basename(me.name, '.md');
        const memDesc =
          typeof fm.data.description === 'string'
            ? fm.data.description
            : undefined;
        const classification =
          memType === 'index'
            ? 'project-specific'
            : classifyMemory(memType, fm.body, memName, memDesc);
        const summary: ClaudeMemorySummary = {
          file: `memory/${me.name}`,
          projectSlug: pd.name,
          type: memType,
          name: memName,
          description: memDesc,
          classification,
          body: fm.body.trim(),
          bytes: Buffer.byteLength(raw, 'utf8'),
        };
        memories.push(summary);

        if (memType !== 'index' && fm.body.trim().length > 0) {
          addSnippetBounded(rawSnippets, topicSnippetCounters, {
            source: 'claude-memory',
            topic: `memory-${classification}`,
            text: `${memName}: ${(memDesc ?? fm.body).slice(0, 320)}`,
            file: summary.file,
            containsPrivateSignal: classification === 'private-or-internal',
          });
        }
      }
    }
  }

  // Also scan optional ~/.codex/memories_v2/*.md for read-only cross-client memory visibility
  const codexMemDir = path.join(homeDir, '.codex', 'memories_v2');
  if (await pathExists(codexMemDir)) {
    const entries = await fs.readdir(codexMemDir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.md')) continue;
      const raw = await fs.readFile(path.join(codexMemDir, e.name), 'utf8');
      if (raw.trim().length > 0) {
        addSnippetBounded(rawSnippets, topicSnippetCounters, {
          source: 'codex-memory',
          topic: 'codex-memory',
          text: `${e.name}: ${raw.trim().slice(0, 260)}`,
          file: `codex-memories/${e.name}`,
          containsPrivateSignal: PRIVATE_MEMORY_SIGNAL_REGEX.test(raw),
        });
      }
    }
  }

  // =========================================================================
  // 4. Parse ~/.claude/settings.json (Hooks / Plugins / statusLine)
  //    NEVER read or emit secret env values!
  // =========================================================================
  const settingsJson = await readJsonOptional(
    path.join(homeDir, '.claude', 'settings.json'),
    warnings,
  );
  const hasStatusLine = Boolean(settingsJson?.statusLine);
  let hasAsyncStopHook = false;
  const windowsBashOnlyMatchers: string[] = [];
  const enabledPlugins: string[] = [];

  if (settingsJson) {
    if (
      settingsJson.enabledPlugins &&
      typeof settingsJson.enabledPlugins === 'object' &&
      !Array.isArray(settingsJson.enabledPlugins)
    ) {
      for (const [pluginKey, enabled] of Object.entries(
        settingsJson.enabledPlugins as Record<string, unknown>,
      )) {
        if (enabled === true) {
          enabledPlugins.push(pluginKey);
        }
      }
    }

    const envObj =
      settingsJson.env &&
      typeof settingsJson.env === 'object' &&
      !Array.isArray(settingsJson.env)
        ? (settingsJson.env as Record<string, unknown>)
        : undefined;
    const isWindowsPsEnv =
      platform === 'win32' || Boolean(envObj?.CLAUDE_CODE_USE_POWERSHELL_TOOL);

    const hooksObj =
      settingsJson.hooks &&
      typeof settingsJson.hooks === 'object' &&
      !Array.isArray(settingsJson.hooks)
        ? (settingsJson.hooks as Record<string, unknown>)
        : undefined;

    if (hooksObj) {
      const stopList = Array.isArray(hooksObj.Stop) ? hooksObj.Stop : [];
      for (const entry of stopList) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        if (rec.async === true) {
          hasAsyncStopHook = true;
        }
        const nestedHooks = Array.isArray(rec.hooks) ? rec.hooks : [];
        for (const nh of nestedHooks) {
          if (nh && typeof nh === 'object' && (nh as Record<string, unknown>).async === true) {
            hasAsyncStopHook = true;
          }
        }
      }

      if (isWindowsPsEnv) {
        const preTool = Array.isArray(hooksObj.PreToolUse)
          ? hooksObj.PreToolUse
          : [];
        for (const entry of preTool) {
          if (!entry || typeof entry !== 'object') continue;
          const matcher = String((entry as Record<string, unknown>).matcher ?? '');
          if (/\bBash\b/i.test(matcher) && !/PowerShell/i.test(matcher)) {
            windowsBashOnlyMatchers.push(matcher);
          }
        }
      }
    }

    if (hasStatusLine) {
      addSnippetBounded(rawSnippets, topicSnippetCounters, {
        source: 'static-config',
        topic: 'unportable-statusline',
        text: 'Claude Code settings.json configures statusLine, which is Unsupported on Codex, Gemini, and Antigravity.',
        file: '~/.claude/settings.json',
      });
    }
    if (hasAsyncStopHook) {
      addSnippetBounded(rawSnippets, topicSnippetCounters, {
        source: 'static-config',
        topic: 'async-stop-hook',
        text: 'Claude Code settings.json uses an async Stop hook, which blocks synchronously in Antigravity unless decoupled.',
        file: '~/.claude/settings.json',
      });
    }
    if (windowsBashOnlyMatchers.length > 0) {
      addSnippetBounded(rawSnippets, topicSnippetCounters, {
        source: 'static-config',
        topic: 'windows-matcher-gap',
        text: `PreToolUse matcher(s) [${windowsBashOnlyMatchers.join(', ')}] omit PowerShell on Windows.`,
        file: '~/.claude/settings.json',
      });
    }
  }

  // =========================================================================
  // 5. Cross-client diff (.claude vs .codex vs .gemini vs .agents)
  // =========================================================================
  const claudeDiskSkills = await listSkillDirNames(
    path.join(homeDir, '.claude', 'skills'),
  );
  const codexSkills = await listSkillDirNames(
    path.join(homeDir, '.codex', 'skills'),
  );
  const geminiDirectSkills = await listSkillDirNames(
    path.join(homeDir, '.gemini', 'skills'),
  );
  const agyPluginSkills = await collectAntigravityPluginSkills(homeDir);
  const geminiSkills = [...new Set([...geminiDirectSkills, ...agyPluginSkills])].sort();
  const agentsSkills = await listSkillDirNames(
    path.join(homeDir, '.agents', 'skills'),
  );

  const codexSet = new Set(codexSkills.map((s) => s.toLowerCase()));
  const geminiSet = new Set(geminiSkills.map((s) => s.toLowerCase()));
  const agySet = new Set([
    ...geminiSkills.map((s) => s.toLowerCase()),
    ...agentsSkills.map((s) => s.toLowerCase()),
  ]);

  // Combine on-disk Claude skills + top used skills for gap detection
  const claudeActiveSkills = new Set<string>([
    ...claudeDiskSkills.map((s) => s.toLowerCase()),
    ...topSkills.filter((s) => s.count >= 3).map((s) => normalizeSkillSlug(s.name)),
  ]);

  const missingInCodex = [...claudeActiveSkills]
    .filter((s) => s && !codexSet.has(s))
    .sort();
  const missingInGemini = [...claudeActiveSkills]
    .filter((s) => s && !geminiSet.has(s))
    .sort();
  const missingInAntigravity = [...claudeActiveSkills]
    .filter((s) => s && !agySet.has(s))
    .sort();

  const workspaceCodexSkills = workspaceDir
    ? await listSkillDirNames(path.join(workspaceDir, '.codex', 'skills'))
    : [];
  const workspaceClaudeSkills = workspaceDir
    ? await listSkillDirNames(path.join(workspaceDir, '.claude', 'skills'))
    : [];
  const workspaceSkills = [
    ...new Set([...workspaceCodexSkills, ...workspaceClaudeSkills]),
  ].sort();

  const crossClientDiff: CrossClientDiffSummary = {
    claudeSkills: claudeDiskSkills,
    codexSkills,
    geminiSkills,
    agentsSkills,
    workspaceSkills,
    missingInCodex,
    missingInGemini,
    missingInAntigravity,
    workspaceCodexCount: workspaceCodexSkills.length,
    workspaceClaudeCount: workspaceClaudeSkills.length,
    ruleFilesPresent: {
      claude: await pathExists(path.join(homeDir, '.claude', 'CLAUDE.md')),
      codex: await pathExists(path.join(homeDir, '.codex', 'AGENTS.md')),
      gemini: await pathExists(path.join(homeDir, '.gemini', 'GEMINI.md')),
      workspaceAgents: workspaceDir
        ? await pathExists(path.join(workspaceDir, 'AGENTS.md'))
        : false,
    },
  };

  if (missingInAntigravity.length > 0 || missingInCodex.length > 0) {
    addSnippetBounded(rawSnippets, topicSnippetCounters, {
      source: 'static-config',
      topic: 'cross-client-skill-gap',
      text: `Skill parity gap detected: ${missingInAntigravity.length} Claude skill(s) absent in Antigravity/Gemini and ${missingInCodex.length} absent in Codex.`,
      file: '~/.claude/skills',
    });
  }

  const nonIndexMemories = memories.filter((m) => m.type !== 'index');
  const shortSteerRatio =
    historyEntries.length > 0 ? shortSteerCount / historyEntries.length : 0;

  return {
    stats: {
      claudeHistoryEntries: historyEntries.length,
      uniqueSessions: sessionIds.size,
      activeDays: activeDaySet.size,
      promptQueueUseCount,
      numStartups,
      rapidCorrectionCount,
      shortSteerCount,
      shortSteerRatio: Number(shortSteerRatio.toFixed(4)),
      autoMemoryFiles: nonIndexMemories.length,
      topSkills,
      topPlugins,
      hasStatusLine,
      hasAsyncStopHook,
      windowsBashOnlyMatchers,
      enabledPlugins,
      parseErrors,
    },
    memories,
    crossClientDiff,
    themeCounts,
    rawSnippets,
    warnings,
  };
}
