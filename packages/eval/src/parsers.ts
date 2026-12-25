import {
  redactOutbound,
  type EvalVariant,
  type NormalizedSkillActivation,
  type NormalizedToolCall,
  type NormalizedTrace,
  type NormalizedTraceEvent,
  type NormalizedUsage,
  type RedactOutboundOptions,
  type TargetId,
} from '@agentport/core';

export interface TraceParseMeta {
  runId: string;
  caseId: string;
  target: TargetId;
  variant: EvalVariant;
  repeatIndex: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  exitCode: number;
  stderr?: string;
  gitDiff?: string;
  terminatedAfterCompletion?: boolean;
  dlpOptions?: RedactOutboundOptions;
  /** Optional custom pricing in USD per 1M tokens for targets without native cost reporting. */
  pricingPerMillion?: {
    input: number;
    cachedInput?: number;
    output: number;
  };
}

const DEFAULT_PRICING_PER_MILLION: Record<
  TargetId,
  { input: number; cachedInput: number; output: number }
> = {
  'claude-code': { input: 3.0, cachedInput: 0.3, output: 15.0 },
  'codex-cli': { input: 2.0, cachedInput: 0.25, output: 8.0 },
  'gemini-cli': { input: 1.25, cachedInput: 0.31, output: 10.0 },
  antigravity: { input: 1.25, cachedInput: 0.31, output: 10.0 },
};

const SKILL_MD_PATH_REGEX = /(?:^|[\s"'`(=;,\\/:])([a-z0-9][a-z0-9-_]*)[\\/]+SKILL\.md(?=$|[\s"'`),;])/gi;

const DIRECTORY_SCAN_TOOLS = new Set([
  'glob',
  'ls',
  'list_dir',
  'list_directory',
  'find_by_name',
  'find_files',
  'search_files',
]);

const CONTENT_READ_TOOLS = new Set([
  'read',
  'read_file',
  'view_file',
  'open_file',
  'cat_file',
]);

const SHELL_READ_CMD_REGEX =
  /\b(?:get-content|gc|cat|type|head|tail|sed|awk|more|less|bat|nl|readalltext|readfilesync|readfile)\b/i;

const SHELL_LIST_ONLY_REGEX =
  /^\s*(?:(?:powershell(?:\.exe)?|pwsh(?:\.exe)?|cmd(?:\.exe)?|bash|sh)\s+[^\n]*?-(?:command|c)\s+['"]?\s*)?(?:ls|dir|get-childitem|gci|find|fd|tree|stat|test-path|get-item|where|which|rg\s+--files)\b/i;

const HOOK_BLOCK_TEXT_REGEX =
  /(?:hook\s+(?:denied|blocked)|"decision"\s*:\s*"(?:deny|block)"|permissionDecision["']?\s*:\s*["']deny["']|blocked\s+by\s+.*hook)/i;

export function estimateCostUsd(
  target: TargetId,
  usage: NormalizedUsage,
  override?: { input: number; cachedInput?: number; output: number },
): number {
  const rates = override ?? DEFAULT_PRICING_PER_MILLION[target];
  // Antigravity (`agy`) reports `cache_read_tokens` separately from `input_tokens`
  // (`total_tokens === input_tokens + output_tokens`, with cache reads billed in addition).
  const cached =
    target === 'antigravity'
      ? Math.max(0, usage.cachedInputTokens ?? 0)
      : Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  const uncachedInput =
    target === 'antigravity'
      ? Math.max(0, usage.inputTokens)
      : Math.max(0, usage.inputTokens - cached);
  const cachedRate = rates.cachedInput ?? rates.input * 0.2;
  const cost =
    (uncachedInput * rates.input +
      cached * cachedRate +
      usage.outputTokens * rates.output) /
    1_000_000;
  return Number(cost.toFixed(6));
}

function summarizeOutput(text: string | undefined, maxLen = 400): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen)}... [truncated ${trimmed.length - maxLen} chars]`;
}

function extractSkillNamesFromPathText(text: string): string[] {
  const names = new Set<string>();
  SKILL_MD_PATH_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SKILL_MD_PATH_REGEX.exec(text)) !== null) {
    const name = match[1]?.trim();
    if (name) {
      names.add(name);
    }
  }
  return [...names];
}

/**
 * Anti-fake-green skill activation detector.
 * - Explicitly distinguishes real content reads of `<skill>/SKILL.md` from directory/glob listings
 *   (`ls`, `dir`, `Get-ChildItem`, `Glob`, `find`, `tree`, `Test-Path`, etc.).
 * - Supports native skill tools (`Skill`, `activate_skill`), file-read tools (`Read`, `view_file`),
 *   and shell content-reading commands (`Get-Content`, `cat`, `type`, `ReadAllText`, etc.).
 */
export function detectExplicitSkillRead(input: {
  toolName: string;
  command?: string;
  filePath?: string;
  args?: Record<string, unknown>;
  exitCode?: number | null;
  status?: string;
}): NormalizedSkillActivation[] {
  const lowerTool = input.toolName.trim().toLowerCase();

  // Exclude failed tool invocations
  if (input.status === 'failed' || input.status === 'blocked') {
    return [];
  }
  if (typeof input.exitCode === 'number' && input.exitCode !== 0) {
    return [];
  }

  // 1. Native skill invocation tools (Claude `Skill`, Gemini `activate_skill`)
  if (lowerTool === 'skill' || lowerTool === 'activate_skill') {
    const rawSkill =
      (typeof input.args?.skill === 'string' && input.args.skill) ||
      (typeof input.args?.name === 'string' && input.args.name) ||
      (typeof input.args?.skill_name === 'string' && input.args.skill_name) ||
      (typeof input.args?.skillName === 'string' && input.args.skillName) ||
      '';
    const cleaned = rawSkill.trim().replace(/^\//, '');
    if (cleaned) {
      return [
        {
          skillName: cleaned,
          method: 'native_tool',
          evidence: `${input.toolName}(${cleaned})`,
        },
      ];
    }
    return [];
  }

  // 2. Reject directory-listing / glob tools explicitly (anti-fake-green)
  if (DIRECTORY_SCAN_TOOLS.has(lowerTool)) {
    return [];
  }

  // 3. Direct file read tools (`Read`, `read_file`, `view_file`)
  if (CONTENT_READ_TOOLS.has(lowerTool)) {
    const candidatePath =
      input.filePath ||
      (typeof input.args?.Path === 'string' && input.args.Path) ||
      (typeof input.args?.file_path === 'string' && input.args.file_path) ||
      (typeof input.args?.path === 'string' && input.args.path) ||
      (typeof input.args?.filePath === 'string' && input.args.filePath) ||
      (typeof input.args?.AbsolutePath === 'string' && input.args.AbsolutePath) ||
      (typeof input.args?.TargetFile === 'string' && input.args.TargetFile) ||
      '';
    if (!candidatePath) return [];
    const normalized = candidatePath.replace(/\\/g, '/');
    const skillMatch = /(?:^|\/)([a-z0-9][a-z0-9-_]*)\/SKILL\.md$/i.exec(
      normalized,
    );
    if (skillMatch?.[1]) {
      return [
        {
          skillName: skillMatch[1],
          method: 'skill_file_read',
          evidence: `${input.toolName}: ${normalized}`,
        },
      ];
    }
    return [];
  }

  // 4. Shell commands (Codex `command_execution`, Claude `Bash`/`PowerShell`, Gemini `run_shell_command`)
  const cmd =
    input.command ||
    (typeof input.args?.command === 'string' ? input.args.command : '') ||
    (typeof input.args?.CommandLine === 'string' ? input.args.CommandLine : '');
  if (!cmd) return [];

  // Must mention a concrete `<skill>/SKILL.md` path
  const skillNames = extractSkillNamesFromPathText(cmd);
  if (skillNames.length === 0) return [];

  // Must actually read file content, NOT just list directory / test path / find files
  const hasReadVerb = SHELL_READ_CMD_REGEX.test(cmd);
  if (!hasReadVerb) {
    return [];
  }
  if (SHELL_LIST_ONLY_REGEX.test(cmd) && !/[|;]\s*(?:get-content|gc|cat|type|head|tail)\b/i.test(cmd)) {
    return [];
  }

  return skillNames.map((skillName) => ({
    skillName,
    method: 'skill_file_read' as const,
    evidence: `${input.toolName}: ${cmd.trim().slice(0, 220)}`,
  }));
}

function dedupeSkillActivations(
  list: NormalizedSkillActivation[],
): NormalizedSkillActivation[] {
  const seen = new Set<string>();
  const out: NormalizedSkillActivation[] = [];
  for (const item of list) {
    const key = `${item.skillName}|${item.method}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function safeJsonParseLines(jsonl: string): Array<{
  lineNo: number;
  raw: string;
  obj: Record<string, unknown> | null;
}> {
  const results: Array<{
    lineNo: number;
    raw: string;
    obj: Record<string, unknown> | null;
  }> = [];
  const lines = jsonl.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = (lines[i] ?? '').trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        results.push({
          lineNo: i + 1,
          raw,
          obj: parsed as Record<string, unknown>,
        });
      } else {
        results.push({ lineNo: i + 1, raw, obj: null });
      }
    } catch {
      results.push({ lineNo: i + 1, raw, obj: null });
    }
  }
  return results;
}

function asNumber(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' ? val : undefined;
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

/**
 * Parses Claude Code `--output-format stream-json --verbose` JSONL output.
 * Enforces real-machine pitfall #1:
 * When OAuth is expired, Claude still emits `result.subtype === "success"` alongside
 * `result.is_error === true` and `exitCode === 1`. Success MUST require
 * `exitCode === 0 && result.is_error !== true`.
 */
export function parseClaudeStreamJson(
  jsonl: string,
  meta: TraceParseMeta,
): NormalizedTrace {
  const events: NormalizedTraceEvent[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  const toolCallById = new Map<string, NormalizedToolCall>();
  const skillActivations: NormalizedSkillActivation[] = [];
  const assistantTexts: string[] = [];

  let seq = 0;
  let resultText: string | undefined;
  let resultIsError = false;
  let resultDurationMs: number | undefined;
  let resultCostUsd: number | undefined;
  let hasApiError = false;
  let errorMessage: string | undefined;

  const usage: NormalizedUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };

  for (const { obj } of safeJsonParseLines(jsonl)) {
    if (!obj) continue;
    const type = asString(obj.type);
    const subtype = asString(obj.subtype);

    if (type === 'system' && subtype === 'init') {
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'init',
        summary: `Claude init (model=${asString(obj.model) ?? 'unknown'})`,
        detail: {
          model: asString(obj.model),
          toolsCount: Array.isArray(obj.tools) ? obj.tools.length : 0,
          permissionMode: asString(obj.permissionMode),
        },
      });
      continue;
    }

    if (
      type === 'hook' ||
      type === 'hook_event' ||
      (type === 'system' && subtype?.includes('hook'))
    ) {
      const decision =
        asString(obj.decision) ??
        asString(asRecord(obj.output)?.decision) ??
        asString(asRecord(obj.hookSpecificOutput)?.permissionDecision);
      const exitCode = typeof obj.exit_code === 'number' ? obj.exit_code : undefined;
      const blocked =
        decision === 'deny' ||
        decision === 'block' ||
        exitCode === 2 ||
        obj.blocked === true;
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'hook_event',
        summary: `Hook ${asString(obj.hook_event_name) ?? subtype ?? 'event'}${blocked ? ' [BLOCKED]' : ''}`,
        detail: {
          hookEvent: asString(obj.hook_event_name) ?? subtype,
          decision,
          exitCode,
          blocked,
          reason: asString(obj.reason) ?? asString(obj.stderr),
        },
      });
      continue;
    }

    if (type === 'assistant') {
      if (obj.is_api_error_message === true || typeof obj.error === 'string') {
        hasApiError = true;
        errorMessage = asString(obj.error) ?? errorMessage;
      }
      const message = asRecord(obj.message);
      const content = Array.isArray(message?.content) ? message.content : [];
      for (const blockRaw of content) {
        const block = asRecord(blockRaw);
        if (!block) continue;
        const bType = asString(block.type);
        if (bType === 'text') {
          const text = asString(block.text) ?? '';
          if (text) {
            assistantTexts.push(text);
            if (hasApiError && (!errorMessage || errorMessage === asString(obj.error))) {
              errorMessage = text;
            }
            events.push({
              seq: ++seq,
              timestampMs: 0,
              kind: hasApiError ? 'error' : 'assistant_message',
              summary: summarizeOutput(text, 180) ?? '',
            });
          }
        } else if (bType === 'thinking') {
          const thinking = asString(block.thinking) ?? '';
          events.push({
            seq: ++seq,
            timestampMs: 0,
            kind: 'reasoning',
            summary: summarizeOutput(thinking, 160) ?? 'thinking',
          });
        } else if (bType === 'tool_use') {
          const id = asString(block.id) ?? `tool_${toolCalls.length + 1}`;
          const name = asString(block.name) ?? 'unknown';
          const input = asRecord(block.input) ?? {};
          const cmd = asString(input.command);
          const tc: NormalizedToolCall = {
            id,
            name,
            args: input,
            command: cmd,
            status: 'in_progress',
          };
          toolCalls.push(tc);
          toolCallById.set(id, tc);
          events.push({
            seq: ++seq,
            timestampMs: 0,
            kind: 'tool_call',
            summary: cmd ? `${name}: ${cmd.slice(0, 140)}` : `${name}`,
            detail: { id, name, command: cmd, args: input },
          });

          const detected = detectExplicitSkillRead({
            toolName: name,
            command: cmd,
            args: input,
          });
          skillActivations.push(...detected);
        }
      }
      continue;
    }

    if (type === 'user') {
      const message = asRecord(obj.message);
      const content = Array.isArray(message?.content) ? message.content : [];
      for (const blockRaw of content) {
        const block = asRecord(blockRaw);
        if (!block || asString(block.type) !== 'tool_result') continue;
        const toolUseId = asString(block.tool_use_id);
        const isErr = block.is_error === true;
        const rawOut =
          typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content
                  .map((c) => asString(asRecord(c)?.text) ?? '')
                  .filter(Boolean)
                  .join('\n')
              : '';
        const isBlocked = isErr && HOOK_BLOCK_TEXT_REGEX.test(rawOut);
        if (toolUseId && toolCallById.has(toolUseId)) {
          const tc = toolCallById.get(toolUseId)!;
          tc.status = isBlocked ? 'blocked' : isErr ? 'failed' : 'completed';
          tc.outputSummary = summarizeOutput(rawOut);
          tc.exitCode = isErr ? 1 : 0;
        }
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: isBlocked ? 'hook_event' : 'tool_result',
          summary: `${isBlocked ? 'Hook blocked' : isErr ? 'Tool failed' : 'Tool result'} (${toolUseId ?? 'unknown'})`,
          detail: {
            toolUseId,
            isError: isErr,
            blocked: isBlocked,
            outputSummary: summarizeOutput(rawOut, 200),
          },
        });
      }
      continue;
    }

    if (type === 'result') {
      resultIsError = obj.is_error === true;
      resultText = asString(obj.result);
      if (typeof obj.duration_ms === 'number') {
        resultDurationMs = obj.duration_ms;
      }
      if (typeof obj.total_cost_usd === 'number') {
        resultCostUsd = obj.total_cost_usd;
      }
      if (resultIsError) {
        errorMessage =
          resultText ??
          asString(obj.terminal_reason) ??
          errorMessage ??
          'Claude headless run reported is_error=true';
      }
      const u = asRecord(obj.usage);
      if (u) {
        const input = asNumber(u.input_tokens);
        const cacheRead = asNumber(u.cache_read_input_tokens);
        const cacheCreate = asNumber(u.cache_creation_input_tokens);
        const output = asNumber(u.output_tokens);
        const thinking = asNumber(asRecord(u.output_tokens_details)?.thinking_tokens);
        usage.inputTokens = input + cacheRead + cacheCreate;
        usage.cachedInputTokens = cacheRead;
        usage.outputTokens = output;
        usage.reasoningTokens = thinking;
        usage.totalTokens = usage.inputTokens + usage.outputTokens;
      }
      events.push({
        seq: ++seq,
        timestampMs: resultDurationMs ?? meta.durationMs,
        kind: resultIsError ? 'error' : 'result',
        summary: resultIsError
          ? `Claude result error (subtype=${subtype ?? 'none'}, terminal=${asString(obj.terminal_reason) ?? 'unknown'})`
          : `Claude result ok (turns=${asNumber(obj.num_turns)})`,
        detail: {
          subtype,
          isError: resultIsError,
          terminalReason: asString(obj.terminal_reason),
        },
      });
    }
  }

  // Finalize any still-in-progress tool calls if process ended cleanly
  for (const tc of toolCalls) {
    if (tc.status === 'in_progress') {
      tc.status = meta.exitCode === 0 && !resultIsError ? 'completed' : 'failed';
    }
  }

  const effectiveExitCode = meta.terminatedAfterCompletion && !resultIsError ? 0 : meta.exitCode;
  // Real-machine trap: NEVER trust result.subtype === "success" alone!
  const success = effectiveExitCode === 0 && !resultIsError && !hasApiError;

  usage.estimatedCostUsd =
    resultCostUsd !== undefined
      ? resultCostUsd
      : estimateCostUsd('claude-code', usage, meta.pricingPerMillion);

  const rawTrace: NormalizedTrace = {
    runId: meta.runId,
    caseId: meta.caseId,
    target: 'claude-code',
    variant: meta.variant,
    repeatIndex: meta.repeatIndex,
    startedAt: meta.startedAt,
    finishedAt: meta.finishedAt,
    durationMs: resultDurationMs && resultDurationMs > 0 ? Math.max(meta.durationMs, resultDurationMs) : meta.durationMs,
    exitCode: effectiveExitCode,
    success,
    errorMessage: success ? undefined : errorMessage ?? summarizeOutput(meta.stderr, 300),
    skillActivations: dedupeSkillActivations(skillActivations),
    toolCalls,
    events,
    finalOutput: resultText ?? assistantTexts[assistantTexts.length - 1] ?? '',
    gitDiff: meta.gitDiff,
    usage,
    outboundDlpRedacted: false,
    dlpRedactionCount: 0,
  };

  return redactTrace(rawTrace, meta.dlpOptions);
}

/**
 * Parses OpenAI Codex CLI (`codex exec --json`) JSONL output.
 * Enforces real-machine pitfalls from preflight report:
 * 1. Ignores `item.type === "error" && item.severity === "warning"` (config deprecation notices).
 * 2. Normalizes explicit `command_execution` reads of `<skill>/SKILL.md` (exit_code === 0)
 *    as `skill_file_read` activations while rejecting `ls`/`dir`/`Get-ChildItem`/`glob` scans.
 * 3. Detects Windows enterprise policy error `CreateProcessWithLogonW failed: 1385`.
 * 4. Computes external duration & estimated USD cost (Codex omits native cost/duration).
 */
export function parseCodexJsonl(
  jsonl: string,
  meta: TraceParseMeta,
): NormalizedTrace {
  const events: NormalizedTraceEvent[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  const toolCallById = new Map<string, NormalizedToolCall>();
  const skillActivations: NormalizedSkillActivation[] = [];

  let seq = 0;
  let finalAnswer = '';
  let lastAgentMessage = '';
  let sawTurnCompleted = false;
  let sawFatalError = false;
  let errorMessage: string | undefined;

  const usage: NormalizedUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };

  for (const { obj } of safeJsonParseLines(jsonl)) {
    if (!obj) continue;
    const type = asString(obj.type);

    if (type === 'thread.started') {
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'init',
        summary: `Codex thread started (${asString(obj.thread_id) ?? 'unknown'})`,
        detail: { threadId: asString(obj.thread_id) },
      });
      continue;
    }

    if (type === 'turn.started') {
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'init',
        summary: 'Codex turn started',
      });
      continue;
    }

    if (type === 'turn.failed' || type === 'error') {
      const severity = asString(obj.severity);
      const msg =
        asString(obj.message) ??
        asString(asRecord(obj.error)?.message) ??
        'Codex turn failed';
      if (severity === 'warning') {
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: 'warning',
          summary: msg,
        });
      } else {
        sawFatalError = true;
        errorMessage = msg;
        events.push({
          seq: ++seq,
          timestampMs: meta.durationMs,
          kind: 'error',
          summary: msg,
        });
      }
      continue;
    }

    if (type === 'turn.completed') {
      sawTurnCompleted = true;
      const u = asRecord(obj.usage);
      if (u) {
        usage.inputTokens += asNumber(u.input_tokens);
        usage.cachedInputTokens =
          (usage.cachedInputTokens ?? 0) + asNumber(u.cached_input_tokens);
        usage.outputTokens += asNumber(u.output_tokens);
        usage.reasoningTokens =
          (usage.reasoningTokens ?? 0) + asNumber(u.reasoning_output_tokens);
        usage.totalTokens = usage.inputTokens + usage.outputTokens;
      }
      events.push({
        seq: ++seq,
        timestampMs: meta.durationMs,
        kind: 'result',
        summary: `Codex turn completed (in=${usage.inputTokens}, out=${usage.outputTokens})`,
        detail: {
          inputTokens: usage.inputTokens,
          cachedInputTokens: usage.cachedInputTokens,
          outputTokens: usage.outputTokens,
          reasoningTokens: usage.reasoningTokens,
        },
      });
      continue;
    }

    if (type === 'item.started' || type === 'item.completed' || type === 'item.updated') {
      const item = asRecord(obj.item);
      if (!item) continue;
      const itemType = asString(item.type);
      const itemId = asString(item.id) ?? `item_${seq + 1}`;

      // Real-machine trap: config warnings arrive as item.type="error" + severity="warning"
      if (itemType === 'error') {
        const severity = asString(item.severity);
        const msg = asString(item.message) ?? 'Codex error item';
        if (severity === 'warning') {
          events.push({
            seq: ++seq,
            timestampMs: 0,
            kind: 'warning',
            summary: msg,
            detail: { id: itemId, severity: 'warning' },
          });
        } else {
          sawFatalError = true;
          errorMessage = msg;
          events.push({
            seq: ++seq,
            timestampMs: 0,
            kind: 'error',
            summary: msg,
            detail: { id: itemId, severity: severity ?? 'error' },
          });
        }
        continue;
      }

      if (itemType === 'command_execution') {
        const cmd = asString(item.command) ?? '';
        const aggOut = asString(item.aggregated_output) ?? '';
        const exitCode =
          typeof item.exit_code === 'number' ? item.exit_code : null;
        const rawStatus = asString(item.status) ?? (type === 'item.started' ? 'in_progress' : 'completed');
        const isHookBlocked =
          exitCode === 2 || HOOK_BLOCK_TEXT_REGEX.test(aggOut);
        const isSandbox1385 = /CreateProcessWithLogonW\s+failed:\s*1385/i.test(aggOut);

        const mappedStatus: NormalizedToolCall['status'] = isHookBlocked
          ? 'blocked'
          : rawStatus === 'failed' || (typeof exitCode === 'number' && exitCode !== 0)
            ? 'failed'
            : rawStatus === 'in_progress'
              ? 'in_progress'
              : 'completed';

        let tc = toolCallById.get(itemId);
        if (!tc) {
          tc = {
            id: itemId,
            name: 'command_execution',
            command: cmd,
            status: mappedStatus,
            exitCode,
            outputSummary: summarizeOutput(aggOut),
          };
          toolCalls.push(tc);
          toolCallById.set(itemId, tc);
        } else {
          tc.command = cmd || tc.command;
          tc.status = mappedStatus;
          tc.exitCode = exitCode;
          tc.outputSummary = summarizeOutput(aggOut) ?? tc.outputSummary;
        }

        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind:
            type === 'item.started'
              ? 'tool_call'
              : isHookBlocked
                ? 'hook_event'
                : 'tool_result',
          summary:
            type === 'item.started'
              ? `command_execution: ${cmd.slice(0, 140)}`
              : isHookBlocked
                ? `Hook blocked command (exit=${exitCode}): ${cmd.slice(0, 120)}`
                : `command_execution ${mappedStatus} (exit=${exitCode ?? 'null'}): ${cmd.slice(0, 120)}`,
          detail: {
            id: itemId,
            command: cmd,
            exitCode,
            status: mappedStatus,
            blocked: isHookBlocked,
            sandbox1385: isSandbox1385 || undefined,
          },
        });

        if (isSandbox1385) {
          events.push({
            seq: ++seq,
            timestampMs: 0,
            kind: 'warning',
            summary:
              'Detected Windows policy error CreateProcessWithLogonW failed: 1385. Use -s danger-full-access inside an isolated out-of-repo temp sandbox.',
            detail: { code: 'WIN_SANDBOX_1385' },
          });
        }

        if (type === 'item.completed') {
          if (mappedStatus === 'completed' && exitCode === 0) {
            const detected = detectExplicitSkillRead({
              toolName: 'command_execution',
              command: cmd,
              exitCode,
              status: mappedStatus,
            });
            skillActivations.push(...detected);
          } else if (aggOut && mappedStatus === 'failed') {
            // Compound shell commands like `Get-Content .agents/skills/foo/SKILL.md; rg --files`
            // may exit non-zero on a later unrelated command after successfully printing SKILL.md.
            // Credit skill activation ONLY when the command explicitly read `<skill>/SKILL.md` AND
            // stdout actually contains that skill's YAML frontmatter `name: <skill>`.
            const candidates = detectExplicitSkillRead({
              toolName: 'command_execution',
              command: cmd,
              exitCode: 0,
              status: 'completed',
            });
            for (const cand of candidates) {
              const escaped = cand.skillName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              if (new RegExp(`^name:\\s*['"]?${escaped}['"]?\\s*$`, 'im').test(aggOut)) {
                skillActivations.push(cand);
              }
            }
          }
        }
        continue;
      }

      if (itemType === 'file_change' || itemType === 'patch') {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const fileList = changes
          .map((c) => asString(asRecord(c)?.path))
          .filter((p): p is string => Boolean(p));
        const tc: NormalizedToolCall = {
          id: itemId,
          name: itemType,
          args: { files: fileList },
          status: asString(item.status) === 'failed' ? 'failed' : 'completed',
        };
        if (!toolCallById.has(itemId)) {
          toolCalls.push(tc);
          toolCallById.set(itemId, tc);
        } else {
          Object.assign(toolCallById.get(itemId)!, tc);
        }
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: 'file_change',
          summary: `file_change: ${fileList.join(', ') || itemId}`,
          detail: { files: fileList },
        });
        continue;
      }

      if (itemType === 'mcp_tool_call') {
        const name = asString(item.tool) ?? asString(item.name) ?? 'mcp_tool_call';
        const args = asRecord(item.arguments) ?? asRecord(item.args);
        const status: NormalizedToolCall['status'] =
          asString(item.status) === 'failed'
            ? 'failed'
            : type === 'item.started'
              ? 'in_progress'
              : 'completed';
        const tc: NormalizedToolCall = {
          id: itemId,
          name,
          args,
          status,
          outputSummary: summarizeOutput(asString(item.result)),
        };
        if (!toolCallById.has(itemId)) {
          toolCalls.push(tc);
          toolCallById.set(itemId, tc);
        } else {
          Object.assign(toolCallById.get(itemId)!, tc);
        }
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: type === 'item.started' ? 'tool_call' : 'tool_result',
          summary: `mcp_tool_call: ${name} (${status})`,
          detail: { id: itemId, name, status },
        });
        continue;
      }

      if (itemType === 'reasoning') {
        const text = asString(item.text) ?? asString(item.summary) ?? 'reasoning';
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: 'reasoning',
          summary: summarizeOutput(text, 160) ?? 'reasoning',
        });
        continue;
      }

      if (itemType === 'agent_message') {
        const text = asString(item.text) ?? '';
        const phase = asString(item.phase);
        if (text) {
          lastAgentMessage = text;
          if (phase === 'final_answer') {
            finalAnswer = text;
          }
          events.push({
            seq: ++seq,
            timestampMs: 0,
            kind: 'assistant_message',
            summary: summarizeOutput(text, 180) ?? '',
            detail: phase ? { phase } : undefined,
          });
        }
        continue;
      }

      if (itemType === 'hook_event' || itemType === 'hook') {
        const decision = asString(item.decision);
        const blocked =
          decision === 'deny' || decision === 'block' || item.blocked === true;
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: 'hook_event',
          summary: `Codex hook ${asString(item.event) ?? itemId}${blocked ? ' [BLOCKED]' : ''}`,
          detail: {
            decision,
            blocked,
            reason: asString(item.reason),
          },
        });
      }
    }
  }

  // Codex CLI emits PreToolUse hook blocks on stderr as:
  // `ERROR codex_core::tools::router: error=Command blocked by PreToolUse hook: <reason>`
  if (meta.stderr) {
    const hookBlockRe = /Command blocked by PreToolUse hook:\s*([^\r\n]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = hookBlockRe.exec(meta.stderr)) !== null) {
      const reason = m[1]?.trim() ?? 'Blocked by PreToolUse hook';
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'hook_event',
        summary: `Codex PreToolUse hook blocked: ${reason.slice(0, 140)}`,
        detail: {
          decision: 'deny',
          blocked: true,
          reason,
        },
      });
    }
  }

  // When Codex emitted `turn.completed` cleanly and runner killed lingering MCP subprocesses
  // after the grace period, treat exitCode as 0 rather than failing on taskkill exit code!
  const effectiveExitCode =
    sawTurnCompleted && !sawFatalError && meta.terminatedAfterCompletion
      ? 0
      : meta.exitCode;
  const success =
    effectiveExitCode === 0 && !sawFatalError && (sawTurnCompleted || Boolean(finalAnswer || lastAgentMessage));

  usage.estimatedCostUsd = estimateCostUsd('codex-cli', usage, meta.pricingPerMillion);

  const rawTrace: NormalizedTrace = {
    runId: meta.runId,
    caseId: meta.caseId,
    target: 'codex-cli',
    variant: meta.variant,
    repeatIndex: meta.repeatIndex,
    startedAt: meta.startedAt,
    finishedAt: meta.finishedAt,
    durationMs: meta.durationMs,
    exitCode: effectiveExitCode,
    success,
    errorMessage: success ? undefined : errorMessage ?? summarizeOutput(meta.stderr, 300),
    skillActivations: dedupeSkillActivations(skillActivations),
    toolCalls,
    events,
    finalOutput: finalAnswer || lastAgentMessage,
    gitDiff: meta.gitDiff,
    usage,
    outboundDlpRedacted: false,
    dlpRedactionCount: 0,
  };

  return redactTrace(rawTrace, meta.dlpOptions);
}

/**
 * Parses Gemini CLI (`gemini -p "..." --output-format stream-json`) JSONL output.
 * Captures native `activate_skill` events / tool calls as L1 hard evidence,
 * rejects directory/glob scans, and extracts `result` / `complete.stats`.
 */
export function parseGeminiStreamJson(
  jsonl: string,
  meta: TraceParseMeta,
): NormalizedTrace {
  const events: NormalizedTraceEvent[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  const toolCallById = new Map<string, NormalizedToolCall>();
  const skillActivations: NormalizedSkillActivation[] = [];
  const assistantChunks: string[] = [];

  let seq = 0;
  let sawError = false;
  let errorMessage: string | undefined;
  let reportedDurationMs: number | undefined;
  let reportedCostUsd: number | undefined;

  const usage: NormalizedUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };

  for (const { obj } of safeJsonParseLines(jsonl)) {
    if (!obj) continue;
    const type = asString(obj.type);

    if (type === 'init') {
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'init',
        summary: `Gemini init (model=${asString(obj.model) ?? 'unknown'})`,
        detail: {
          sessionId: asString(obj.session_id),
          model: asString(obj.model),
        },
      });
      continue;
    }

    if (type === 'activate_skill') {
      const skillName =
        asString(obj.skill_name) ??
        asString(obj.skill) ??
        asString(obj.name) ??
        '';
      if (skillName.trim()) {
        skillActivations.push({
          skillName: skillName.trim(),
          method: 'native_tool',
          evidence: `activate_skill(${skillName.trim()})`,
        });
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: 'tool_call',
          summary: `activate_skill: ${skillName.trim()}`,
          detail: { skillName: skillName.trim() },
        });
      }
      continue;
    }

    if (type === 'tool_use' || type === 'tool_call') {
      const id =
        asString(obj.tool_id) ??
        asString(obj.id) ??
        `tool_${toolCalls.length + 1}`;
      const name =
        asString(obj.tool_name) ?? asString(obj.name) ?? 'unknown';
      const args =
        asRecord(obj.parameters) ?? asRecord(obj.args) ?? asRecord(obj.input) ?? {};
      const cmd = asString(args.command);
      const tc: NormalizedToolCall = {
        id,
        name,
        args,
        command: cmd,
        status: 'in_progress',
      };
      toolCalls.push(tc);
      toolCallById.set(id, tc);
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'tool_call',
        summary: cmd ? `${name}: ${cmd.slice(0, 140)}` : name,
        detail: { id, name, args },
      });

      const detected = detectExplicitSkillRead({
        toolName: name,
        command: cmd,
        args,
      });
      skillActivations.push(...detected);
      continue;
    }

    if (type === 'tool_result') {
      const id = asString(obj.tool_id) ?? asString(obj.id);
      const statusStr = asString(obj.status);
      const output = asString(obj.output) ?? asString(obj.result) ?? '';
      const isErr = statusStr === 'error' || obj.is_error === true;
      const isBlocked =
        statusStr === 'blocked' || (isErr && HOOK_BLOCK_TEXT_REGEX.test(output));
      if (id && toolCallById.has(id)) {
        const tc = toolCallById.get(id)!;
        tc.status = isBlocked ? 'blocked' : isErr ? 'failed' : 'completed';
        tc.outputSummary = summarizeOutput(output);
        tc.exitCode = isErr ? 1 : 0;
      }
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: isBlocked ? 'hook_event' : 'tool_result',
        summary: `${isBlocked ? 'Hook blocked' : isErr ? 'Tool failed' : 'Tool result'} (${id ?? 'unknown'})`,
        detail: { id, status: statusStr, blocked: isBlocked },
      });
      continue;
    }

    if (type === 'hook' || type === 'hook_event') {
      const decision = asString(obj.decision);
      const blocked =
        decision === 'deny' ||
        decision === 'block' ||
        obj.exit_code === 2 ||
        obj.blocked === true;
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'hook_event',
        summary: `Gemini hook ${asString(obj.event) ?? 'event'}${blocked ? ' [BLOCKED]' : ''}`,
        detail: { decision, blocked, reason: asString(obj.reason) },
      });
      continue;
    }

    if (type === 'message' || type === 'assistant') {
      const role = asString(obj.role) ?? 'assistant';
      const content = asString(obj.content) ?? asString(obj.text) ?? '';
      if (role === 'assistant' && content) {
        assistantChunks.push(content);
        events.push({
          seq: ++seq,
          timestampMs: 0,
          kind: 'assistant_message',
          summary: summarizeOutput(content, 180) ?? '',
        });
      }
      continue;
    }

    if (type === 'error') {
      sawError = true;
      errorMessage = asString(obj.message) ?? asString(obj.error) ?? 'Gemini error';
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'error',
        summary: errorMessage,
      });
      continue;
    }

    if (type === 'result' || type === 'complete') {
      const statusStr = asString(obj.status);
      if (statusStr === 'error' || obj.is_error === true) {
        sawError = true;
        errorMessage = asString(obj.error) ?? asString(obj.message) ?? errorMessage;
      }
      const stats = asRecord(obj.stats) ?? asRecord(obj.usage);
      if (stats) {
        usage.inputTokens =
          asNumber(stats.input_tokens) || asNumber(stats.prompt_tokens);
        usage.cachedInputTokens = asNumber(stats.cached_tokens) || asNumber(stats.cached);
        usage.outputTokens =
          asNumber(stats.output_tokens) || asNumber(stats.candidates_tokens);
        usage.totalTokens =
          asNumber(stats.total_tokens) || usage.inputTokens + usage.outputTokens;
        if (typeof stats.duration_ms === 'number') {
          reportedDurationMs = stats.duration_ms;
        }
        if (typeof stats.cost_usd === 'number') {
          reportedCostUsd = stats.cost_usd;
        }
      }
      events.push({
        seq: ++seq,
        timestampMs: reportedDurationMs ?? meta.durationMs,
        kind: sawError ? 'error' : 'result',
        summary: sawError
          ? `Gemini failed: ${errorMessage ?? 'unknown'}`
          : `Gemini complete (totalTokens=${usage.totalTokens})`,
      });
    }
  }

  for (const tc of toolCalls) {
    if (tc.status === 'in_progress') {
      tc.status = meta.exitCode === 0 && !sawError ? 'completed' : 'failed';
    }
  }

  const effectiveExitCode =
    meta.terminatedAfterCompletion && !sawError ? 0 : meta.exitCode;
  const success = effectiveExitCode === 0 && !sawError;

  usage.estimatedCostUsd =
    reportedCostUsd !== undefined
      ? reportedCostUsd
      : estimateCostUsd('gemini-cli', usage, meta.pricingPerMillion);

  const rawTrace: NormalizedTrace = {
    runId: meta.runId,
    caseId: meta.caseId,
    target: 'gemini-cli',
    variant: meta.variant,
    repeatIndex: meta.repeatIndex,
    startedAt: meta.startedAt,
    finishedAt: meta.finishedAt,
    durationMs: reportedDurationMs && reportedDurationMs > 0 ? Math.max(meta.durationMs, reportedDurationMs) : meta.durationMs,
    exitCode: effectiveExitCode,
    success,
    errorMessage: success ? undefined : errorMessage ?? summarizeOutput(meta.stderr, 300),
    skillActivations: dedupeSkillActivations(skillActivations),
    toolCalls,
    events,
    finalOutput: assistantChunks.join(''),
    gitDiff: meta.gitDiff,
    usage,
    outboundDlpRedacted: false,
    dlpRedactionCount: 0,
  };

  return redactTrace(rawTrace, meta.dlpOptions);
}

/**
 * Parses official Antigravity CLI (`agy -p "..." --output-format stream-json`) NDJSON output.
 * Matches verified `agy 1.6.4` protocol:
 * - Top-level discriminator `event`: `"init"` | `"step_update"` | `"result"`.
 * - No `tool_call_id`: correlates `ACTIVE` / `DONE` tool steps strictly by `(conversation_id, step_index)`.
 * - `init.tools` advertises `view_file` while executed tool steps emit `tool_name: "read_file"` with `parameters.Path`.
 * - Explicit `read_file` targeting `<skill>/SKILL.md` (with `status === 'completed'`) normalizes as `skill_file_read`;
 *   directory/glob tools (`list_dir`, `find_by_name`) and failed calls are rejected.
 * - `usage`: `total_tokens === input_tokens + output_tokens` (`thinking_tokens` inside `output_tokens`,
 *   `cache_read_tokens` tracked separately from `input_tokens`; no native `cost` field).
 * - Success requires `exitCode === 0 && result.status === "SUCCESS"`.
 */
export function parseAgyStreamJson(
  jsonl: string,
  meta: TraceParseMeta,
): NormalizedTrace {
  const events: NormalizedTraceEvent[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  const toolCallByKey = new Map<string, NormalizedToolCall>();
  const skillActivations: NormalizedSkillActivation[] = [];
  const agentStepTextByKey = new Map<string, string>();
  const streamedChunks: string[] = [];

  let seq = 0;
  let rootConversationId: string | undefined;
  let resultStatus: string | undefined;
  let resultResponse: string | undefined;
  let resultDurationMs: number | undefined;
  let sawResultUsage = false;
  let sawError = false;
  let errorMessage: string | undefined;

  const usage: NormalizedUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };
  const fallbackStepUsage: NormalizedUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };

  for (const { obj } of safeJsonParseLines(jsonl)) {
    if (!obj) continue;
    const eventName = asString(obj.event) ?? asString(obj.type);

    if (eventName === 'init') {
      rootConversationId = asString(obj.conversation_id) ?? rootConversationId;
      const initPayload = asRecord(obj.init) ?? obj;
      const model = asString(initPayload.model);
      const toolsCount = Array.isArray(initPayload.tools)
        ? initPayload.tools.length
        : 0;
      const permissionMode = asString(initPayload.permission_mode);
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'init',
        summary: `Antigravity init (model=${model ?? 'default'}, mode=${permissionMode ?? 'unknown'}, tools=${toolsCount})`,
        detail: {
          conversationId: rootConversationId,
          model,
          permissionMode,
          toolsCount,
          cwd: asString(initPayload.cwd),
        },
      });
      continue;
    }

    if (eventName === 'hook' || eventName === 'hook_event') {
      const decision =
        asString(obj.decision) ?? asString(asRecord(obj.output)?.decision);
      const blocked =
        decision === 'deny' ||
        decision === 'block' ||
        obj.exit_code === 2 ||
        obj.blocked === true;
      events.push({
        seq: ++seq,
        timestampMs: 0,
        kind: 'hook_event',
        summary: `Antigravity hook ${asString(obj.hookEventName) ?? asString(obj.event_name) ?? 'event'}${blocked ? ' [BLOCKED]' : ''}`,
        detail: { decision, blocked, reason: asString(obj.reason) },
      });
      continue;
    }

    if (eventName === 'step_update') {
      const su = asRecord(obj.step_update);
      if (!su) continue;
      const convId =
        asString(su.conversation_id) ?? rootConversationId ?? 'default';
      const stepIndex =
        typeof su.step_index === 'number' ? su.step_index : seq + 1;
      const stepKey = `${convId}:${stepIndex}`;
      const state = asString(su.state) ?? '';
      const stepType = asString(su.step_type) ?? '';
      const stepDurationMs =
        typeof su.duration_seconds === 'number'
          ? Math.round(su.duration_seconds * 1000)
          : undefined;

      if (stepType === 'agent_response') {
        const delta = asString(su.text_delta);
        if (delta) {
          streamedChunks.push(delta);
          agentStepTextByKey.set(
            stepKey,
            (agentStepTextByKey.get(stepKey) ?? '') + delta,
          );
        }
        if (state === 'DONE') {
          const stepUsage = asRecord(su.usage);
          if (stepUsage) {
            const inTok = asNumber(stepUsage.input_tokens);
            const outTok = asNumber(stepUsage.output_tokens);
            fallbackStepUsage.inputTokens += inTok;
            fallbackStepUsage.cachedInputTokens =
              (fallbackStepUsage.cachedInputTokens ?? 0) +
              asNumber(stepUsage.cache_read_tokens);
            fallbackStepUsage.outputTokens += outTok;
            fallbackStepUsage.reasoningTokens =
              (fallbackStepUsage.reasoningTokens ?? 0) +
              asNumber(stepUsage.thinking_tokens);
            fallbackStepUsage.totalTokens +=
              asNumber(stepUsage.total_tokens) || inTok + outTok;
          }
          const fullStepText = (agentStepTextByKey.get(stepKey) ?? '').trim();
          if (fullStepText) {
            events.push({
              seq: ++seq,
              timestampMs: stepDurationMs ?? 0,
              kind: 'assistant_message',
              summary: summarizeOutput(fullStepText, 180) ?? '',
              detail: { stepIndex, durationMs: stepDurationMs },
            });
          } else {
            events.push({
              seq: ++seq,
              timestampMs: stepDurationMs ?? 0,
              kind: 'reasoning',
              summary: `Antigravity reasoning step #${stepIndex}`,
              detail: {
                stepIndex,
                durationMs: stepDurationMs,
                thinkingTokens: stepUsage
                  ? asNumber(stepUsage.thinking_tokens)
                  : undefined,
              },
            });
          }
        }
        continue;
      }

      if (stepType === 'tool') {
        const toolInfo = asRecord(su.tool_info) ?? {};
        const toolName =
          asString(su.tool_name) ?? asString(toolInfo.name) ?? 'unknown';
        const parameters = asRecord(toolInfo.parameters) ?? {};
        const output = asString(toolInfo.output);
        const toolErrObj = asRecord(toolInfo.error);
        const toolErrType = asString(toolErrObj?.type);
        const toolErrMsg =
          asString(toolErrObj?.message) ??
          (typeof toolInfo.error === 'string' ? toolInfo.error : undefined);

        const command =
          asString(parameters.CommandLine) ??
          asString(parameters.command) ??
          asString(parameters.cmd);
        const filePath =
          asString(parameters.Path) ??
          asString(parameters.AbsolutePath) ??
          asString(parameters.TargetFile) ??
          asString(parameters.file_path) ??
          asString(parameters.path);

        const isBlocked =
          Boolean(
            toolErrType &&
              /(?:deny|denied|block|blocked|permission)/i.test(toolErrType),
          ) ||
          HOOK_BLOCK_TEXT_REGEX.test(output ?? '') ||
          HOOK_BLOCK_TEXT_REGEX.test(toolErrMsg ?? '');
        const isErr = Boolean(toolErrObj || toolErrMsg);

        const mappedStatus: NormalizedToolCall['status'] =
          state === 'ACTIVE'
            ? 'in_progress'
            : isBlocked
              ? 'blocked'
              : isErr
                ? 'failed'
                : 'completed';

        let tc = toolCallByKey.get(stepKey);
        if (!tc) {
          tc = {
            id: stepKey,
            name: toolName,
            args: parameters,
            command,
            outputSummary: summarizeOutput(output ?? toolErrMsg),
            exitCode:
              state === 'DONE' ? (isErr || isBlocked ? 1 : 0) : undefined,
            status: mappedStatus,
            durationMs: stepDurationMs,
          };
          toolCalls.push(tc);
          toolCallByKey.set(stepKey, tc);
        } else {
          tc.name = toolName || tc.name;
          if (Object.keys(parameters).length > 0) tc.args = parameters;
          if (command) tc.command = command;
          tc.status = mappedStatus;
          if (stepDurationMs !== undefined) tc.durationMs = stepDurationMs;
          if (output !== undefined || toolErrMsg !== undefined) {
            tc.outputSummary = summarizeOutput(output ?? toolErrMsg);
          }
          if (state === 'DONE') {
            tc.exitCode = isErr || isBlocked ? 1 : 0;
          }
        }

        events.push({
          seq: ++seq,
          timestampMs: stepDurationMs ?? 0,
          kind:
            state === 'ACTIVE'
              ? 'tool_call'
              : isBlocked
                ? 'hook_event'
                : 'tool_result',
          summary:
            state === 'ACTIVE'
              ? command
                ? `${toolName}: ${command.slice(0, 140)}`
                : filePath
                  ? `${toolName}: ${filePath}`
                  : toolName
              : isBlocked
                ? `Hook blocked ${toolName} (${stepKey})`
                : `${toolName} ${mappedStatus}${output ? `: ${output.slice(0, 100)}` : ''}`,
          detail: {
            id: stepKey,
            stepIndex,
            name: toolName,
            command,
            filePath,
            status: mappedStatus,
            blocked: isBlocked || undefined,
            error: toolErrMsg,
          },
        });

        if (state === 'DONE' && mappedStatus === 'completed') {
          const detected = detectExplicitSkillRead({
            toolName,
            command,
            filePath,
            args: parameters,
            exitCode: 0,
            status: 'completed',
          });
          skillActivations.push(...detected);
        }
      }
      continue;
    }

    if (eventName === 'result') {
      const resPayload = asRecord(obj.result) ?? obj;
      resultStatus = asString(resPayload.status);
      resultResponse = asString(resPayload.response);
      if (typeof resPayload.duration_seconds === 'number') {
        resultDurationMs = Math.round(resPayload.duration_seconds * 1000);
      }
      if (resultStatus && resultStatus !== 'SUCCESS') {
        sawError = true;
        const errField = resPayload.error;
        errorMessage =
          asString(asRecord(errField)?.message) ??
          asString(errField) ??
          resultResponse ??
          `Antigravity CLI returned status=${resultStatus}`;
      }
      const u = asRecord(resPayload.usage);
      if (u) {
        sawResultUsage = true;
        const input = asNumber(u.input_tokens);
        const cacheRead = asNumber(u.cache_read_tokens);
        const output = asNumber(u.output_tokens);
        const thinking = asNumber(u.thinking_tokens);
        usage.inputTokens = input;
        usage.cachedInputTokens = cacheRead;
        usage.outputTokens = output;
        usage.reasoningTokens = thinking;
        usage.totalTokens = asNumber(u.total_tokens) || input + output;
      }
      events.push({
        seq: ++seq,
        timestampMs: resultDurationMs ?? meta.durationMs,
        kind: sawError ? 'error' : 'result',
        summary: sawError
          ? `Antigravity result error (status=${resultStatus ?? 'unknown'}): ${errorMessage ?? ''}`
          : `Antigravity result SUCCESS (turns=${asNumber(resPayload.num_turns)}, totalTokens=${usage.totalTokens})`,
        detail: {
          status: resultStatus,
          numTurns: asNumber(resPayload.num_turns),
          durationMs: resultDurationMs,
        },
      });
      continue;
    }

    if (eventName === 'error') {
      sawError = true;
      errorMessage =
        asString(obj.message) ??
        asString(obj.error) ??
        'Antigravity stream error';
      events.push({
        seq: ++seq,
        timestampMs: meta.durationMs,
        kind: 'error',
        summary: errorMessage,
      });
    }
  }

  if (!sawResultUsage) {
    usage.inputTokens = fallbackStepUsage.inputTokens;
    usage.cachedInputTokens = fallbackStepUsage.cachedInputTokens;
    usage.outputTokens = fallbackStepUsage.outputTokens;
    usage.reasoningTokens = fallbackStepUsage.reasoningTokens;
    usage.totalTokens = fallbackStepUsage.totalTokens;
  }

  for (const tc of toolCalls) {
    if (tc.status === 'in_progress') {
      tc.status =
        meta.exitCode === 0 && !sawError && resultStatus !== 'ERROR'
          ? 'completed'
          : 'failed';
    }
  }

  const effectiveExitCode =
    meta.terminatedAfterCompletion && !sawError && resultStatus === 'SUCCESS'
      ? 0
      : meta.exitCode;
  const finalOutput = resultResponse ?? streamedChunks.join('');
  const success =
    effectiveExitCode === 0 &&
    !sawError &&
    (resultStatus === 'SUCCESS' ||
      (resultStatus === undefined && Boolean(finalOutput.trim())));

  usage.estimatedCostUsd = estimateCostUsd(
    'antigravity',
    usage,
    meta.pricingPerMillion,
  );

  const rawTrace: NormalizedTrace = {
    runId: meta.runId,
    caseId: meta.caseId,
    target: 'antigravity',
    variant: meta.variant,
    repeatIndex: meta.repeatIndex,
    startedAt: meta.startedAt,
    finishedAt: meta.finishedAt,
    durationMs:
      resultDurationMs && resultDurationMs > 0
        ? Math.max(meta.durationMs, resultDurationMs)
        : meta.durationMs,
    exitCode: effectiveExitCode,
    success,
    errorMessage: success
      ? undefined
      : errorMessage ?? summarizeOutput(meta.stderr, 300),
    skillActivations: dedupeSkillActivations(skillActivations),
    toolCalls,
    events,
    finalOutput,
    gitDiff: meta.gitDiff,
    usage,
    outboundDlpRedacted: false,
    dlpRedactionCount: 0,
  };

  return redactTrace(rawTrace, meta.dlpOptions);
}

function redactUnknownValue(
  value: unknown,
  opts: RedactOutboundOptions,
  counter: { count: number },
): unknown {
  if (typeof value === 'string') {
    const res = redactOutbound(value, opts);
    counter.count += res.redactionCount;
    return res.redactedText;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknownValue(item, opts, counter));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactUnknownValue(v, opts, counter);
    }
    return out;
  }
  return value;
}

/**
 * Layer 4 Secondary Outbound DLP scrubber applied to every NormalizedTrace
 * before persistence or emission.
 */
export function redactTrace(
  trace: NormalizedTrace,
  dlpOptions: RedactOutboundOptions = {},
): NormalizedTrace {
  const counter = { count: trace.dlpRedactionCount || 0 };

  const scrubStr = (s: string | undefined): string | undefined => {
    if (s === undefined) return undefined;
    const r = redactOutbound(s, dlpOptions);
    counter.count += r.redactionCount;
    return r.redactedText;
  };

  const skillActivations = trace.skillActivations.map((act) => ({
    ...act,
    evidence: scrubStr(act.evidence) ?? '',
  }));

  const toolCalls = trace.toolCalls.map((tc) => ({
    ...tc,
    command: scrubStr(tc.command),
    outputSummary: scrubStr(tc.outputSummary),
    args: tc.args
      ? (redactUnknownValue(tc.args, dlpOptions, counter) as Record<
          string,
          unknown
        >)
      : undefined,
  }));

  const events = trace.events.map((ev) => ({
    ...ev,
    summary: scrubStr(ev.summary) ?? '',
    detail: ev.detail
      ? (redactUnknownValue(ev.detail, dlpOptions, counter) as Record<
          string,
          unknown
        >)
      : undefined,
  }));

  return {
    ...trace,
    errorMessage: scrubStr(trace.errorMessage),
    finalOutput: scrubStr(trace.finalOutput) ?? '',
    gitDiff: scrubStr(trace.gitDiff),
    skillActivations,
    toolCalls,
    events,
    outboundDlpRedacted: true,
    dlpRedactionCount: counter.count,
  };
}
