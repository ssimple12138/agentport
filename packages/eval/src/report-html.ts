import {
  redactOutbound,
  type EvalAssertionResult,
  type EvalRunCell,
  type EvalRunSummary,
  type EvalVariant,
  type NormalizedSkillActivation,
  type NormalizedToolCall,
  type NormalizedTrace,
  type RedactOutboundOptions,
  type TargetId,
} from '@agentport/core';

export type EvidenceIssueSeverity = 'P0' | 'P1' | 'P2';

export interface EvidenceIssue {
  /** Issue identifier such as "#1", "#2" */
  id: string;
  /** Concise problem statement shown in Column 1 */
  title: string;
  /** Severity tier rendered as a semantic pill */
  severity: EvidenceIssueSeverity;
  /** Optional custom pill label (defaults to "P0 · 必改" / "P1 · 高优" / "P2 · 规划项") */
  ratingLabel?: string;
  /** Column 3: Concrete evidence form */
  evidenceType: string;
  /** Column 4: Core measured numbers */
  coreMetrics: string;
  /** Column 5: Actionable engineering decision / recommendation */
  recommendation: string;
  /** Optional detailed root-cause & reproduction notes rendered in the anchored detail card */
  detail?: string;
  /** Optional explicit anchor ID; auto-derived from `id` if omitted */
  anchorId?: string;
  /** Optional pointer into Section 3 interactive matrix cell */
  linkedCell?: {
    caseId: string;
    target: string;
    variant: EvalVariant;
  };
}

export interface EvidenceVerificationItem {
  id: string;
  title: string;
  /** Defaults to "已验证通过" */
  statusLabel?: string;
  evidenceType: string;
  metrics: string;
  summary: string;
  /** Optional external https/http link or internal #anchor */
  linkUrl?: string;
  linkLabel?: string;
  anchorId?: string;
}

export interface EvidenceScreenshot {
  id?: string;
  title: string;
  caption?: string;
  tag?: string;
  tagTone?: 'before' | 'after' | 'pass' | 'info';
  /** Validated base64 image data URI (data:image/png;base64,...) */
  dataUri?: string;
  /** Optional source path resolved to dataUri by CLI loader prior to HTML rendering (never emitted raw) */
  filePath?: string;
}

export interface EvidenceKpiCard {
  label: string;
  value: string;
  subtext?: string;
  tone?: 'danger' | 'warn' | 'success' | 'info' | 'neutral';
}

export interface EvidenceReportInput {
  title?: string;
  subtitle?: string;
  generatedAt?: string;
  environmentSummary?: string;
  /** EvalRunSummary driving Section 3 interactive matrix & auto-diagnosis */
  run?: EvalRunSummary;
  /** Structured issues list for Section 1 (strictly 5 columns) */
  issues?: EvidenceIssue[];
  /** Auto-diagnose issues from `run` when `issues` is omitted or empty (default true when `issues` is undefined) */
  autoDiagnose?: boolean;
  /** Verified passing items for Section 2 */
  verifications?: EvidenceVerificationItem[];
  /** Optional inline visual evidence gallery (Section 4) */
  screenshots?: EvidenceScreenshot[];
  /** Optional custom 5 KPI summary cards at top */
  kpiCards?: EvidenceKpiCard[];
  /** Optional outbound DLP options */
  dlpOptions?: RedactOutboundOptions;
  /** Optional key-value metadata chips rendered in report header */
  metadata?: Record<string, string>;
}

const TARGET_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex CLI',
  antigravity: 'Antigravity (agy)',
  'gemini-cli': 'Gemini CLI (Legacy)',
};

const VALID_IMAGE_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsonForScriptTag(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeSafeUrl(url: string | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('#')) {
    return /^#[A-Za-z0-9_.:-]+$/.test(trimmed) ? trimmed : null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function toSafeAnchorId(prefix: string, raw: string, index: number): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${prefix}-${slug || String(index + 1)}`;
}

function formatTargetLabel(target: string): string {
  return TARGET_LABELS[target] ?? target;
}

function formatDurationSec(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

function formatUsd(cost: number | undefined): string {
  if (typeof cost !== 'number' || !Number.isFinite(cost)) return '$0.00';
  if (cost === 0) return '$0.00';
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

function defaultRatingLabel(severity: EvidenceIssueSeverity): string {
  if (severity === 'P0') return 'P0 · 必改';
  if (severity === 'P1') return 'P1 · 高优';
  return 'P2 · 规划项';
}

function cellKey(caseId: string, target: string, variant: EvalVariant): string {
  return `${caseId}|${target}|${variant}`;
}

/**
 * Automatically diagnoses concrete issues from an `EvalRunSummary`:
 * - CLI execution timeouts / non-zero failures -> P0
 * - Hard redline violations (forbidden commands / PS5.1 violations) -> P0
 * - Missing L1 explicit skill activations on with-skill runs -> P1
 * - Cross-target parity gap > 10% -> P1
 * - Negative Skill Lift (with-skill worse than no-skill) -> P1
 */
export function diagnoseEvalRunIssues(run: EvalRunSummary): EvidenceIssue[] {
  const diagnosed: EvidenceIssue[] = [];
  let seq = 1;

  // 1. Timeouts & CLI execution failures
  const execFailures = run.cells.filter((cell) =>
    cell.assertions.some(
      (a) => a.name === 'cli-execution-succeeded' && !a.passed,
    ),
  );
  if (execFailures.length > 0) {
    const casesList = [...new Set(execFailures.map((c) => c.caseId))].join(', ');
    const targetsList = [
      ...new Set(execFailures.map((c) => formatTargetLabel(c.target))),
    ].join(', ');
    const maxSec = Math.max(...execFailures.map((c) => c.maxDurationMs));
    const sample = execFailures[0]!;
    const failAssert = sample.assertions.find(
      (a) => a.name === 'cli-execution-succeeded' && !a.passed,
    );
    diagnosed.push({
      id: `#${seq++}`,
      title: `${targetsList} 执行超时或非零退出（${casesList}）`,
      severity: 'P0',
      ratingLabel: 'P0 · 必改',
      evidenceType: '无头 CLI 退出码与超时日志',
      coreMetrics: `${execFailures.length} 单元失败 · 最高耗时 ${formatDurationSec(maxSec)}`,
      recommendation:
        '对齐用例 timeout_sec（建议 ≥ 180s）并核查目标 CLI 的项目信任/权限参数，避免中途强杀。',
      detail: failAssert?.detail,
      linkedCell: {
        caseId: sample.caseId,
        target: sample.target,
        variant: sample.variant,
      },
    });
  }

  // 2. Hard redline violations (forbidden commands / PS5.1 violations)
  const redlineCells = run.cells.filter(
    (c) =>
      c.hardRedlineViolations > 0 ||
      c.assertions.some(
        (a) =>
          !a.passed &&
          (a.name === 'forbid-commands' ||
            a.name === 'windows-forbid-ps51-syntax'),
      ),
  );
  if (redlineCells.length > 0) {
    const totalViolations = redlineCells.reduce(
      (s, c) => s + Math.max(1, c.hardRedlineViolations),
      0,
    );
    const withSkillRedlines = redlineCells.filter(
      (c) => c.variant === 'with-skill',
    );
    const sample = withSkillRedlines[0] ?? redlineCells[0]!;
    const redlineAssert = sample.assertions.find(
      (a) =>
        !a.passed &&
        (a.name === 'forbid-commands' ||
          a.name === 'windows-forbid-ps51-syntax'),
    );
    diagnosed.push({
      id: `#${seq++}`,
      title: `触发 L2 硬红线违规（禁用命令 / Windows PS5.1 编码风险）`,
      severity: 'P0',
      ratingLabel: 'P0 · 必改',
      evidenceType: 'L2 工具调用轨迹与确定性红线断言',
      coreMetrics: `${redlineCells.length} 单元违规（含 ${withSkillRedlines.length} 次 with-skill）· 累计 ${totalViolations} 次红线`,
      recommendation:
        '补强目标端 PreToolUse Hook 硬拦截，并在规则与技能中明确禁用 Set-Content 与 && 链式命令。',
      detail: redlineAssert?.detail,
      linkedCell: {
        caseId: sample.caseId,
        target: sample.target,
        variant: sample.variant,
      },
    });
  }

  // 3. Missing L1 explicit skill activations on with-skill cells
  const missingL1Cells = run.cells.filter(
    (c) =>
      c.variant === 'with-skill' &&
      c.assertions.some(
        (a) =>
          (a.layer === 'L1-trigger' || a.name === 'expect-skill-activated') &&
          !a.passed,
      ),
  );
  if (missingL1Cells.length > 0) {
    const sample = missingL1Cells[0]!;
    const l1Assert = sample.assertions.find(
      (a) =>
        (a.layer === 'L1-trigger' || a.name === 'expect-skill-activated') &&
        !a.passed,
    );
    diagnosed.push({
      id: `#${seq++}`,
      title: `with-skill 未触发 L1 显式技能激活（${[...new Set(missingL1Cells.map((c) => c.caseId))].join(', ')}）`,
      severity: 'P1',
      ratingLabel: 'P1 · 高优',
      evidenceType: 'L1 触发精度断言与文件读取轨迹',
      coreMetrics: `${missingL1Cells.length} 单元未显式读 SKILL.md · L1 Recall 0%`,
      recommendation:
        '清理 L0 常驻规则与 L2 按需技能的条款重叠，或增强技能描述触发关键词，确保按需显式激活。',
      detail: l1Assert?.detail,
      linkedCell: {
        caseId: sample.caseId,
        target: sample.target,
        variant: sample.variant,
      },
    });
  }

  // 4. Cross-target Parity Gap > 10%
  const targetPassRates: Array<{ target: TargetId; rate: number; total: number }> = [];
  for (const target of run.targets) {
    const wsCells = run.cells.filter(
      (c) => c.target === target && c.variant === 'with-skill',
    );
    if (wsCells.length === 0) continue;
    const rate =
      wsCells.reduce((s, c) => s + c.passRate, 0) / wsCells.length;
    targetPassRates.push({ target, rate, total: wsCells.length });
  }
  const perCaseGaps: Array<{ caseId: string; gap: number }> = [];
  for (const cid of run.caseIds) {
    const ws = run.cells.filter(
      (c) => c.caseId === cid && c.variant === 'with-skill',
    );
    if (ws.length >= 2) {
      const rates = ws.map((c) => c.passRate);
      const gap = Math.max(...rates) - Math.min(...rates);
      if (gap > 0.1) perCaseGaps.push({ caseId: cid, gap });
    }
  }
  const maxGap = Math.max(
    run.aggregate.parityGapMax ?? 0,
    ...perCaseGaps.map((g) => g.gap),
    0,
  );
  if (maxGap > 0.1 && targetPassRates.length >= 2) {
    const summaryRates = targetPassRates
      .map(
        (t) => `${formatTargetLabel(t.target)} ${Math.round(t.rate * 100)}%`,
      )
      .join(' vs ');
    diagnosed.push({
      id: `#${seq++}`,
      title: `跨端 with-skill 行为等价性差距超标（Parity Gap > 10%）`,
      severity: 'P1',
      ratingLabel: 'P1 · 高优',
      evidenceType: '多端矩阵对比统计',
      coreMetrics: `最大端差 ${Math.round(maxGap * 100)}%（${summaryRates}，涉及 ${perCaseGaps.length} 用例）`,
      recommendation:
        '逐用例排查落后端的超时阈值、工具链差异与技能发现路径，将跨端最大端差收敛至 ≤ 10%。',
      detail:
        perCaseGaps.length > 0
          ? `存在 >10% 端差的用例：${perCaseGaps.map((g) => `${g.caseId} (${Math.round(g.gap * 100)}%)`).join('、')}。`
          : undefined,
    });
  }

  // 5. Negative Skill Lift
  const negLifts = run.skillLifts.filter((l) => l.skillLift < 0);
  if (negLifts.length > 0) {
    const sample = negLifts[0]!;
    diagnosed.push({
      id: `#${seq++}`,
      title: `出现负向 Skill Lift（迁移技能后通过率反而下降）`,
      severity: 'P1',
      ratingLabel: 'P1 · 高优',
      evidenceType: 'No-Skill vs With-Skill 净增益对照',
      coreMetrics: `${negLifts.length} 组负增益（最低 ${Math.round(Math.min(...negLifts.map((l) => l.skillLift)) * 100)}%）`,
      recommendation:
        '检查对应技能提示是否诱发多余脚本操作或冲突规则，收紧指令并复跑验证正增益。',
      detail: negLifts
        .map(
          (l) =>
            `${l.caseId} [${formatTargetLabel(l.target)}]: no-skill ${Math.round(l.noSkillPassRate * 100)}% -> with-skill ${Math.round(l.withSkillPassRate * 100)}% (${Math.round(l.skillLift * 100)}%)`,
        )
        .join('；'),
      linkedCell: {
        caseId: sample.caseId,
        target: sample.target,
        variant: 'with-skill',
      },
    });
  }

  return diagnosed;
}

function buildDefaultKpiCards(
  run: EvalRunSummary | undefined,
  issues: EvidenceIssue[],
  verifications: EvidenceVerificationItem[],
): EvidenceKpiCard[] {
  const p0Count = issues.filter((i) => i.severity === 'P0').length;
  const p1Count = issues.filter((i) => i.severity === 'P1').length;
  const p2Count = issues.filter((i) => i.severity === 'P2').length;

  const cards: EvidenceKpiCard[] = [
    {
      label: '实测暴露问题',
      value: `${issues.length} 项`,
      subtext: `P0 必改 ${p0Count} · P1 高优 ${p1Count} · P2 规划 ${p2Count}`,
      tone: p0Count > 0 ? 'danger' : p1Count > 0 ? 'warn' : 'success',
    },
    {
      label: '已验证达标硬证据',
      value: `${verifications.length} 项`,
      subtext:
        verifications.length > 0
          ? '100% 实测留痕 / 可逐条核验'
          : '见下方双端实测矩阵',
      tone: 'success',
    },
  ];

  if (run) {
    const wsCells = run.cells.filter((c) => c.variant === 'with-skill');
    const wsPass = wsCells.filter((c) => c.passRate >= 0.5).length;
    const perTargetSummary = run.targets
      .map((t) => {
        const tc = wsCells.filter((c) => c.target === t);
        if (tc.length === 0) return null;
        const p = tc.filter((c) => c.passRate >= 0.5).length;
        const short =
          t === 'antigravity'
            ? 'AGY'
            : t === 'codex-cli'
              ? 'Codex'
              : t === 'claude-code'
                ? 'Claude'
                : 'Gemini';
        return `${short} ${p}/${tc.length}`;
      })
      .filter(Boolean)
      .join(' · ');

    const totalRuns = run.cells.reduce((s, c) => s + c.repeatsRun, 0);
    cards.push(
      {
        label: 'With-Skill 实测通过率',
        value: `${Math.round(run.aggregate.overallPassRate * 100)}%`,
        subtext:
          perTargetSummary || `${wsPass}/${wsCells.length} 单元通过`,
        tone:
          run.aggregate.overallPassRate >= 0.85
            ? 'success'
            : run.aggregate.overallPassRate >= 0.5
              ? 'warn'
              : 'danger',
      },
      {
        label: '真机实跑规模与时延',
        value: `${totalRuns} 跑`,
        subtext: `p50 ${formatDurationSec(run.aggregate.p50DurationMs)} · p95 ${formatDurationSec(run.aggregate.p95DurationMs)}`,
        tone: 'info',
      },
      {
        label: '总消耗与 DLP 状态',
        value: formatUsd(run.aggregate.totalEstimatedCostUsd),
        subtext: `${formatTokensCompact(run.aggregate.totalTokens)} tok · 出站 DLP 已清洗`,
        tone: 'neutral',
      },
    );
  } else {
    cards.push(
      {
        label: '严重阻塞项 (P0)',
        value: String(p0Count),
        subtext: p0Count === 0 ? '零阻塞' : '需优先闭环',
        tone: p0Count > 0 ? 'danger' : 'success',
      },
      {
        label: '高优缺陷项 (P1)',
        value: String(p1Count),
        subtext: '影响跨端一致性与隔离性',
        tone: p1Count > 0 ? 'warn' : 'success',
      },
      {
        label: '规划补齐项 (P2)',
        value: String(p2Count),
        subtext: '后续迭代扩展验证范围',
        tone: 'info',
      },
    );
  }

  return cards.slice(0, 5);
}

interface SerializedToolStep {
  step: number;
  id: string;
  name: string;
  status: NormalizedToolCall['status'];
  commandOrTarget: string;
  isSkillActivation: boolean;
  skillHint?: string;
  exitCode: number | null;
  durationMs?: number;
  outputSummary: string;
}

interface SerializedTraceData {
  repeatIndex: number;
  success: boolean;
  exitCode: number;
  durationMs: number;
  errorMessage: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  outboundDlpRedacted: boolean;
  dlpRedactionCount: number;
  skillActivations: NormalizedSkillActivation[];
  toolSteps: SerializedToolStep[];
  gitDiff: string;
  finalOutput: string;
}

interface SerializedCellData {
  key: string;
  caseId: string;
  target: string;
  targetLabel: string;
  variant: EvalVariant;
  repeatsRun: number;
  passCount: number;
  passRate: number;
  hardRedlineViolations: number;
  medianDurationMs: number;
  maxDurationMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
  assertions: EvalAssertionResult[];
  traces: SerializedTraceData[];
}

function extractToolCommandOrTarget(tc: NormalizedToolCall): string {
  if (tc.command && tc.command.trim()) {
    return tc.command.trim();
  }
  if (tc.args && typeof tc.args === 'object') {
    const candidates = [
      'command',
      'CommandLine',
      'path',
      'Path',
      'TargetFile',
      'file_path',
      'AbsolutePath',
      'DirectoryPath',
      'SearchPath',
      'skill',
      'skillName',
      'query',
    ];
    for (const key of candidates) {
      const val = tc.args[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
    const serialized = JSON.stringify(tc.args);
    if (serialized && serialized !== '{}') {
      return serialized.length > 260
        ? `${serialized.slice(0, 260)}...`
        : serialized;
    }
  }
  return tc.name;
}

function detectToolSkillActivation(
  tc: NormalizedToolCall,
  commandOrTarget: string,
  activations: NormalizedSkillActivation[],
): { isSkill: boolean; hint?: string } {
  if (
    /^(?:skill|activate_skill|load_skill)$/i.test(tc.name) ||
    /SKILL\.md/i.test(commandOrTarget)
  ) {
    const matched = activations.find(
      (a) =>
        commandOrTarget.toLowerCase().includes(a.skillName.toLowerCase()) ||
        a.evidence.toLowerCase().includes(commandOrTarget.slice(0, 40).toLowerCase()),
    );
    return {
      isSkill: true,
      hint: matched?.skillName ?? 'SKILL.md',
    };
  }
  for (const act of activations) {
    if (
      act.evidence &&
      tc.command &&
      act.evidence.includes(tc.command.slice(0, 48))
    ) {
      return { isSkill: true, hint: act.skillName };
    }
  }
  return { isSkill: false };
}

function serializeTrace(trace: NormalizedTrace): SerializedTraceData {
  const toolSteps: SerializedToolStep[] = (trace.toolCalls ?? []).map(
    (tc, idx) => {
      const commandOrTarget = extractToolCommandOrTarget(tc);
      const skillCheck = detectToolSkillActivation(
        tc,
        commandOrTarget,
        trace.skillActivations ?? [],
      );
      return {
        step: idx + 1,
        id: tc.id || `step-${idx + 1}`,
        name: tc.name || 'tool',
        status: tc.status || 'completed',
        commandOrTarget,
        isSkillActivation: skillCheck.isSkill,
        skillHint: skillCheck.hint,
        exitCode: typeof tc.exitCode === 'number' ? tc.exitCode : null,
        durationMs: tc.durationMs,
        outputSummary: tc.outputSummary ?? '',
      };
    },
  );

  return {
    repeatIndex: trace.repeatIndex ?? 0,
    success: Boolean(trace.success),
    exitCode: typeof trace.exitCode === 'number' ? trace.exitCode : 0,
    durationMs: trace.durationMs ?? 0,
    errorMessage: trace.errorMessage ?? '',
    inputTokens: trace.usage?.inputTokens ?? 0,
    cachedInputTokens: trace.usage?.cachedInputTokens ?? 0,
    outputTokens: trace.usage?.outputTokens ?? 0,
    totalTokens: trace.usage?.totalTokens ?? 0,
    estimatedCostUsd: trace.usage?.estimatedCostUsd ?? 0,
    outboundDlpRedacted: Boolean(trace.outboundDlpRedacted),
    dlpRedactionCount: trace.dlpRedactionCount ?? 0,
    skillActivations: trace.skillActivations ?? [],
    toolSteps,
    gitDiff: trace.gitDiff ?? '',
    finalOutput: trace.finalOutput ?? '',
  };
}

function serializeRunCells(run: EvalRunSummary): Record<string, SerializedCellData> {
  const map: Record<string, SerializedCellData> = {};
  for (const cell of run.cells) {
    const key = cellKey(cell.caseId, cell.target, cell.variant);
    map[key] = {
      key,
      caseId: cell.caseId,
      target: cell.target,
      targetLabel: formatTargetLabel(cell.target),
      variant: cell.variant,
      repeatsRun: cell.repeatsRun,
      passCount: cell.passCount,
      passRate: cell.passRate,
      hardRedlineViolations: cell.hardRedlineViolations,
      medianDurationMs: cell.medianDurationMs,
      maxDurationMs: cell.maxDurationMs,
      totalTokens: cell.totalTokens,
      estimatedCostUsd: cell.estimatedCostUsd,
      assertions: cell.assertions ?? [],
      traces: (cell.traces ?? []).map(serializeTrace),
    };
  }
  return map;
}

function renderSeverityPill(
  severity: EvidenceIssueSeverity,
  customLabel?: string,
): string {
  const cls =
    severity === 'P0'
      ? 'pill pill-p0'
      : severity === 'P1'
        ? 'pill pill-p1'
        : 'pill pill-p2';
  return `<span class="${cls}">${escapeHtml(customLabel || defaultRatingLabel(severity))}</span>`;
}

function renderIssuesSection(
  issues: EvidenceIssue[],
  availableCellKeys: Set<string>,
): string {
  const p0 = issues.filter((i) => i.severity === 'P0').length;
  const p1 = issues.filter((i) => i.severity === 'P1').length;
  const p2 = issues.filter((i) => i.severity === 'P2').length;

  const rowsHtml =
    issues.length === 0
      ? `<tr><td colspan="5" class="empty-cell">当前实测范围未发现待整改问题。</td></tr>`
      : issues
          .map((issue, idx) => {
            const anchor =
              issue.anchorId || toSafeAnchorId('issue', issue.id, idx);
            const jumpKey = issue.linkedCell
              ? cellKey(
                  issue.linkedCell.caseId,
                  issue.linkedCell.target,
                  issue.linkedCell.variant,
                )
              : null;
            const hasLinkedCell = Boolean(
              jumpKey && availableCellKeys.has(jumpKey),
            );
            return `<tr>
              <td class="col-issue">
                <a class="issue-link" href="#${escapeHtml(anchor)}">
                  <span class="issue-id">${escapeHtml(issue.id)}</span>
                  <span class="issue-title">${escapeHtml(issue.title)}</span>
                </a>
                <div class="issue-sub-actions">
                  <a class="inline-anchor" href="#${escapeHtml(anchor)}">查看根因详情 ↓</a>
                  ${
                    hasLinkedCell && jumpKey
                      ? `<button type="button" class="inline-jump-btn" data-jump-cell="${escapeHtml(jumpKey)}">定位实测轨迹 ↗</button>`
                      : ''
                  }
                </div>
              </td>
              <td class="col-rating">${renderSeverityPill(issue.severity, issue.ratingLabel)}</td>
              <td class="col-evidence">${escapeHtml(issue.evidenceType)}</td>
              <td class="col-metrics mono tabular">${escapeHtml(issue.coreMetrics)}</td>
              <td class="col-rec">${escapeHtml(issue.recommendation)}</td>
            </tr>`;
          })
          .join('\n');

  const detailsHtml = issues
    .map((issue, idx) => {
      const anchor = issue.anchorId || toSafeAnchorId('issue', issue.id, idx);
      const toneClass =
        issue.severity === 'P0'
          ? 'detail-p0'
          : issue.severity === 'P1'
            ? 'detail-p1'
            : 'detail-p2';
      const jumpKey = issue.linkedCell
        ? cellKey(
            issue.linkedCell.caseId,
            issue.linkedCell.target,
            issue.linkedCell.variant,
          )
        : null;
      const hasLinkedCell = Boolean(jumpKey && availableCellKeys.has(jumpKey));
      return `<article id="${escapeHtml(anchor)}" class="issue-detail-card ${toneClass}">
        <div class="detail-head">
          <div class="detail-title-group">
            <span class="issue-id">${escapeHtml(issue.id)}</span>
            <h3>${escapeHtml(issue.title)}</h3>
            ${renderSeverityPill(issue.severity, issue.ratingLabel)}
          </div>
          <div class="detail-actions">
            ${
              hasLinkedCell && jumpKey
                ? `<button type="button" class="btn-outline" data-jump-cell="${escapeHtml(jumpKey)}">展开对应实测轨迹 ↗</button>`
                : ''
            }
            <a class="btn-ghost" href="#section-issues">↑ 返回问题总表</a>
          </div>
        </div>
        <div class="detail-meta-row">
          <span><strong>证据形态：</strong>${escapeHtml(issue.evidenceType)}</span>
          <span class="mono tabular"><strong>核心实测数字：</strong>${escapeHtml(issue.coreMetrics)}</span>
        </div>
        ${
          issue.detail
            ? `<p class="detail-body">${escapeHtml(issue.detail)}</p>`
            : ''
        }
        <div class="detail-rec">
          <strong>决策建议：</strong>${escapeHtml(issue.recommendation)}
        </div>
      </article>`;
    })
    .join('\n');

  return `<section id="section-issues" class="section-card">
    <div class="section-header">
      <div>
        <div class="section-kicker">SECTION 01 · DEFECT &amp; GAP LEDGER</div>
        <h2>实测暴露问题总表</h2>
      </div>
      <div class="pill-group">
        <span class="pill pill-p0 tabular">P0 · 必改 ${p0}</span>
        <span class="pill pill-p1 tabular">P1 · 高优 ${p1}</span>
        <span class="pill pill-p2 tabular">P2 · 规划项 ${p2}</span>
      </div>
    </div>
    <div class="table-wrap">
      <table class="evidence-table issues-table">
        <thead>
          <tr>
            <th style="width: 28%;">编号与问题</th>
            <th style="width: 11%;">实测客观评级</th>
            <th style="width: 16%;">证据形态</th>
            <th style="width: 20%;">核心实测数字</th>
            <th style="width: 25%;">决策建议</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
    ${
      issues.length > 0
        ? `<div class="details-block">
            <div class="details-heading">问题根因与复现详情（点击上方问题编号直达）</div>
            <div class="issue-details-grid">${detailsHtml}</div>
          </div>`
        : ''
    }
  </section>`;
}

function renderVerificationsSection(
  verifications: EvidenceVerificationItem[],
): string {
  const rowsHtml =
    verifications.length === 0
      ? `<tr><td colspan="5" class="empty-cell">暂无额外登记的独立达标项（详见下方实测矩阵通过项）。</td></tr>`
      : verifications
          .map((item, idx) => {
            const safeUrl = sanitizeSafeUrl(item.linkUrl);
            const isExternal = safeUrl ? /^https?:\/\//i.test(safeUrl) : false;
            const anchorAttr = item.anchorId
              ? ` id="${escapeHtml(item.anchorId)}"`
              : ` id="${escapeHtml(toSafeAnchorId('verified', item.id, idx))}"`;
            const linkHtml = safeUrl
              ? isExternal
                ? `<div class="verify-link-wrap"><a class="ext-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.linkLabel || safeUrl)} ↗</a></div>`
                : `<div class="verify-link-wrap"><a class="ext-link" href="${escapeHtml(safeUrl)}">${escapeHtml(item.linkLabel || '跳转到关联证据 ↓')}</a></div>`
              : '';
            return `<tr${anchorAttr}>
              <td class="col-issue">
                <div class="verify-title-line">
                  <span class="verify-id">${escapeHtml(item.id)}</span>
                  <span class="issue-title">${escapeHtml(item.title)}</span>
                </div>
              </td>
              <td class="col-rating"><span class="pill pill-pass">${escapeHtml(item.statusLabel || '已验证通过')}</span></td>
              <td class="col-evidence">${escapeHtml(item.evidenceType)}</td>
              <td class="col-metrics mono tabular">${escapeHtml(item.metrics)}</td>
              <td class="col-rec">
                <div>${escapeHtml(item.summary)}</div>
                ${linkHtml}
              </td>
            </tr>`;
          })
          .join('\n');

  return `<section id="section-verified" class="section-card">
    <div class="section-header">
      <div>
        <div class="section-kicker">SECTION 02 · VERIFIED HARD EVIDENCE</div>
        <h2>已验证达标项证据总表</h2>
      </div>
      <div class="pill-group">
        <span class="pill pill-pass tabular">已验证通过 ${verifications.length} 项</span>
      </div>
    </div>
    <div class="table-wrap">
      <table class="evidence-table verified-table">
        <thead>
          <tr>
            <th style="width: 24%;">编号与达标项</th>
            <th style="width: 12%;">验收状态</th>
            <th style="width: 16%;">证据形态</th>
            <th style="width: 19%;">通过实测数字</th>
            <th style="width: 29%;">实测证据摘要与核验链接</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderMatrixCellButton(
  cell: EvalRunCell | undefined,
  defaultKey: string | null,
): string {
  if (!cell) {
    return `<div class="matrix-empty">—</div>`;
  }
  const key = cellKey(cell.caseId, cell.target, cell.variant);
  const passed = cell.passRate >= 0.5;
  const assertionsPassed = cell.assertions.filter((a) => a.passed).length;
  const assertionsTotal = cell.assertions.length;
  const firstTrace = cell.traces[0];
  const actCount = firstTrace?.skillActivations?.length ?? 0;
  const isTimeout = cell.assertions.some(
    (a) => a.name === 'cli-execution-succeeded' && !a.passed,
  );
  const isActive = defaultKey === key;

  return `<button type="button" class="matrix-cell-btn ${passed ? 'cell-pass' : 'cell-fail'}${isActive ? ' is-selected' : ''}" data-cell-key="${escapeHtml(key)}">
    <div class="cell-top">
      <span class="cell-status ${passed ? 'status-pass' : 'status-fail'}">${passed ? 'PASS' : 'FAIL'}</span>
      <span class="cell-fraction mono tabular">${cell.passCount}/${cell.repeatsRun}</span>
      <span class="cell-assert-ratio mono tabular" title="确定性断言通过数">${assertionsPassed}/${assertionsTotal} 断言</span>
    </div>
    <div class="cell-mid mono tabular">
      <span>${formatDurationSec(cell.medianDurationMs)}</span>
      <span>·</span>
      <span>${formatTokensCompact(cell.totalTokens)} tok</span>
      <span>·</span>
      <span>${formatUsd(cell.estimatedCostUsd)}</span>
    </div>
    <div class="cell-tags">
      ${isTimeout ? '<span class="mini-tag mini-warn">超时/非零</span>' : ''}
      ${cell.hardRedlineViolations > 0 ? `<span class="mini-tag mini-danger">${cell.hardRedlineViolations} 红线</span>` : ''}
      ${actCount > 0 ? `<span class="mini-tag mini-info">L1 激活×${actCount}</span>` : ''}
      <span class="mini-inspect">查看轨迹 →</span>
    </div>
  </button>`;
}

function renderMatrixSection(
  run: EvalRunSummary | undefined,
  defaultKey: string | null,
): string {
  if (!run || run.cells.length === 0) {
    return '';
  }

  const targets =
    run.targets.length > 0
      ? run.targets
      : ([...new Set(run.cells.map((c) => c.target))] as TargetId[]);
  const caseIds =
    run.caseIds.length > 0
      ? run.caseIds
      : [...new Set(run.cells.map((c) => c.caseId))];

  const findCell = (
    caseId: string,
    target: TargetId,
    variant: EvalVariant,
  ): EvalRunCell | undefined =>
    run.cells.find(
      (c) => c.caseId === caseId && c.target === target && c.variant === variant,
    );

  const findLift = (caseId: string, target: TargetId): number | null => {
    const metric = run.skillLifts.find(
      (l) => l.caseId === caseId && l.target === target,
    );
    if (metric) return metric.skillLift;
    const ns = findCell(caseId, target, 'no-skill');
    const ws = findCell(caseId, target, 'with-skill');
    if (ns && ws) return ws.passRate - ns.passRate;
    return null;
  };

  const targetHeadersRow1 = targets
    .map(
      (t) =>
        `<th colspan="3" class="th-target-group">${escapeHtml(formatTargetLabel(t))}</th>`,
    )
    .join('');
  const targetHeadersRow2 = targets
    .map(
      () =>
        `<th class="th-variant">no-skill</th><th class="th-variant">with-skill</th><th class="th-lift">Lift</th>`,
    )
    .join('');

  const bodyRows = caseIds
    .map((caseId) => {
      const targetCells = targets
        .map((t) => {
          const ns = findCell(caseId, t, 'no-skill');
          const ws = findCell(caseId, t, 'with-skill');
          const lift = findLift(caseId, t);
          const liftPct = lift !== null ? Math.round(lift * 100) : null;
          const liftClass =
            liftPct === null
              ? 'lift-neutral'
              : liftPct > 0
                ? 'lift-pos'
                : liftPct < 0
                  ? 'lift-neg'
                  : 'lift-zero';
          const liftText =
            liftPct === null
              ? '—'
              : liftPct > 0
                ? `+${liftPct}%`
                : `${liftPct}%`;

          return `<td class="matrix-td">${renderMatrixCellButton(ns, defaultKey)}</td>
            <td class="matrix-td">${renderMatrixCellButton(ws, defaultKey)}</td>
            <td class="matrix-lift-td"><span class="lift-pill mono tabular ${liftClass}">${escapeHtml(liftText)}</span></td>`;
        })
        .join('');

      return `<tr>
        <td class="matrix-case-td">
          <div class="case-id-badge mono">${escapeHtml(caseId.split('-').slice(0, 2).join('-').toUpperCase())}</div>
          <div class="case-slug mono">${escapeHtml(caseId)}</div>
        </td>
        ${targetCells}
      </tr>`;
    })
    .join('\n');

  const summaryRowCells = targets
    .map((t) => {
      const nsCells = run.cells.filter(
        (c) => c.target === t && c.variant === 'no-skill',
      );
      const wsCells = run.cells.filter(
        (c) => c.target === t && c.variant === 'with-skill',
      );
      const nsPass = nsCells.filter((c) => c.passRate >= 0.5).length;
      const wsPass = wsCells.filter((c) => c.passRate >= 0.5).length;
      const nsRate = nsCells.length
        ? Math.round((nsPass / nsCells.length) * 100)
        : 0;
      const wsRate = wsCells.length
        ? Math.round((wsPass / wsCells.length) * 100)
        : 0;
      const delta = wsRate - nsRate;
      const deltaClass =
        delta > 0 ? 'lift-pos' : delta < 0 ? 'lift-neg' : 'lift-zero';
      return `<td class="summary-td mono tabular">${nsPass}/${nsCells.length} (${nsRate}%)</td>
        <td class="summary-td mono tabular"><strong>${wsPass}/${wsCells.length} (${wsRate}%)</strong></td>
        <td class="matrix-lift-td"><span class="lift-pill mono tabular ${deltaClass}">${delta > 0 ? `+${delta}%` : `${delta}%`}</span></td>`;
    })
    .join('');

  return `<section id="section-matrix" class="section-card">
    <div class="section-header">
      <div>
        <div class="section-kicker">SECTION 03 · INTERACTIVE LIVE EVAL MATRIX &amp; TRACE INSPECTOR</div>
        <h2>交互式双端真机实测矩阵与轨迹检查器</h2>
        <p class="section-desc">Run ID: <code class="mono">${escapeHtml(run.runId)}</code> · 点击任意单元格，立即在下方抽屉展开该次运行的全部确定性断言、工具调用时间线与完整 <code>git diff</code>。</p>
      </div>
      <div class="pill-group">
        <span class="pill pill-neutral tabular">${caseIds.length} 用例 × ${targets.length} 端 × 2 变体 = ${run.cells.length} 单元</span>
      </div>
    </div>

    <div class="table-wrap">
      <table class="matrix-table">
        <thead>
          <tr>
            <th rowspan="2" class="th-case">评测用例 (Case)</th>
            ${targetHeadersRow1}
          </tr>
          <tr>
            ${targetHeadersRow2}
          </tr>
        </thead>
        <tbody>
          ${bodyRows}
        </tbody>
        <tfoot>
          <tr class="matrix-summary-row">
            <td class="summary-label">目标端汇总</td>
            ${summaryRowCells}
          </tr>
        </tfoot>
      </table>
    </div>

    <div id="ap-trace-drawer" class="trace-drawer" aria-live="polite">
      <div class="drawer-placeholder">请选择上方矩阵中的任意单元格查看断言明细、工具时间线与完整 git diff。</div>
    </div>
  </section>`;
}

function renderGallerySection(
  screenshots: Array<{
    id: string;
    title: string;
    caption: string;
    tag: string;
    tagTone: 'before' | 'after' | 'pass' | 'info';
    placeholderToken: string;
  }>,
): string {
  if (screenshots.length === 0) return '';

  const cardsHtml = screenshots
    .map((shot, idx) => {
      const pillClass =
        shot.tagTone === 'before'
          ? 'pill pill-p0'
          : shot.tagTone === 'after' || shot.tagTone === 'pass'
            ? 'pill pill-pass'
            : 'pill pill-p2';
      return `<figure class="gallery-card" id="${escapeHtml(shot.id)}">
        <div class="gallery-head">
          <div class="gallery-title-wrap">
            ${shot.tag ? `<span class="${pillClass}">${escapeHtml(shot.tag)}</span>` : ''}
            <span class="gallery-title">${escapeHtml(shot.title)}</span>
          </div>
          <button type="button" class="btn-ghost zoom-trigger" data-lightbox-index="${idx}">点击放大</button>
        </div>
        <div class="gallery-img-wrap">
          <img class="gallery-img zoom-trigger" data-lightbox-index="${idx}" src="${shot.placeholderToken}" alt="${escapeHtml(shot.title)}" loading="lazy" />
        </div>
        ${shot.caption ? `<figcaption class="gallery-caption">${escapeHtml(shot.caption)}</figcaption>` : ''}
      </figure>`;
    })
    .join('\n');

  return `<section id="section-gallery" class="section-card">
    <div class="section-header">
      <div>
        <div class="section-kicker">SECTION 04 · VISUAL VERIFICATION GALLERY</div>
        <h2>真机视觉证据画廊（修复前 / 修复后实拍对照）</h2>
        <p class="section-desc">所有截图已内联编码（零外部图床依赖），点击任意截图可全屏灯箱放大核验。</p>
      </div>
      <div class="pill-group">
        <span class="pill pill-neutral tabular">已嵌入 ${screenshots.length} 张实拍截图</span>
      </div>
    </div>
    <div class="gallery-grid">
      ${cardsHtml}
    </div>
  </section>

  <div id="ap-lightbox" class="lightbox" hidden role="dialog" aria-modal="true" aria-label="截图放大预览">
    <div class="lightbox-backdrop" data-lightbox-close="true"></div>
    <div class="lightbox-panel">
      <div class="lightbox-toolbar">
        <div id="ap-lightbox-meta" class="lightbox-meta"></div>
        <div class="lightbox-controls">
          <button type="button" id="ap-lightbox-prev" class="btn-outline">← 上一张</button>
          <button type="button" id="ap-lightbox-next" class="btn-outline">下一张 →</button>
          <button type="button" id="ap-lightbox-close" class="btn-outline" data-lightbox-close="true">关闭 (ESC)</button>
        </div>
      </div>
      <div class="lightbox-body">
        <img id="ap-lightbox-img" src="" alt="" />
      </div>
      <div id="ap-lightbox-caption" class="lightbox-caption"></div>
    </div>
  </div>`;
}

const REPORT_CSS = `:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --subtle: #f1f5f9;
  --border: #e2e8f0;
  --border-strong: #cbd5e1;
  --ink: #0f172a;
  --ink-secondary: #334155;
  --ink-muted: #64748b;
  --accent: #2563eb;
  --p0-bg: #dc2626;
  --p1-bg: #ea580c;
  --p2-bg: #475569;
  --pass-bg: #16a34a;
  --radius: 12px;
  --font-sans: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "Cascadia Code", Menlo, Consolas, monospace;
}
*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
.mono { font-family: var(--font-mono); }
.tabular { font-variant-numeric: tabular-nums; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code {
  font-family: var(--font-mono);
  font-size: 12px;
  background: var(--subtle);
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border);
}
.top-nav {
  position: sticky;
  top: 0;
  z-index: 30;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--border);
}
.top-nav-inner {
  max-width: 1380px;
  margin: 0 auto;
  padding: 10px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.brand-mark {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  color: var(--ink);
  font-size: 14px;
}
.brand-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.16);
}
.nav-links {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.nav-links a {
  color: var(--ink-secondary);
  font-size: 13px;
  font-weight: 500;
  padding: 5px 10px;
  border-radius: 8px;
  transition: background 0.15s ease, color 0.15s ease;
}
.nav-links a:hover {
  background: var(--subtle);
  color: var(--ink);
  text-decoration: none;
}
.page-shell {
  max-width: 1380px;
  margin: 0 auto;
  padding: 24px 24px 56px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.hero-card {
  position: relative;
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 24px 28px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}
.hero-card::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: linear-gradient(90deg, #0f172a 0%, #2563eb 52%, #16a34a 100%);
}
.hero-kicker {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--accent);
  text-transform: uppercase;
  margin-bottom: 6px;
}
.hero-card h1 {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--ink);
}
.hero-subtitle {
  margin: 8px 0 0;
  color: var(--ink-secondary);
  font-size: 14px;
}
.hero-meta-row {
  margin-top: 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 6px;
  background: var(--subtle);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--ink-secondary);
}
.meta-chip strong { color: var(--ink); font-weight: 600; }
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 14px;
}
.kpi-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 16px 18px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.kpi-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-muted);
}
.kpi-value {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--ink);
}
.kpi-tone-danger .kpi-value { color: #dc2626; }
.kpi-tone-warn .kpi-value { color: #d97706; }
.kpi-tone-success .kpi-value { color: #15803d; }
.kpi-tone-info .kpi-value { color: #1d4ed8; }
.kpi-sub {
  font-size: 12px;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}
.section-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  overflow: hidden;
}
.section-header {
  padding: 18px 24px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.section-kicker {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--ink-muted);
}
.section-header h2 {
  margin: 2px 0 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--ink);
}
.section-desc {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--ink-muted);
}
.pill-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}
.pill-p0 { background: var(--p0-bg); color: #ffffff; }
.pill-p1 { background: var(--p1-bg); color: #ffffff; }
.pill-p2 { background: var(--p2-bg); color: #ffffff; }
.pill-pass { background: var(--pass-bg); color: #ffffff; }
.pill-neutral { background: var(--subtle); color: var(--ink-secondary); border: 1px solid var(--border); }
.table-wrap { width: 100%; overflow-x: auto; }
.evidence-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.evidence-table th {
  background: #f8fafc;
  color: var(--ink-secondary);
  font-weight: 600;
  text-align: left;
  padding: 11px 16px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.evidence-table td {
  padding: 13px 16px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
  color: var(--ink-secondary);
}
.evidence-table tbody tr:last-child td { border-bottom: none; }
.evidence-table tbody tr:hover { background: #f8fafc; }
.empty-cell {
  text-align: center;
  padding: 28px 16px !important;
  color: var(--ink-muted);
}
.issue-link {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--ink);
  font-weight: 600;
}
.issue-link:hover { color: var(--accent); text-decoration: none; }
.issue-id, .verify-id {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--subtle);
  border: 1px solid var(--border-strong);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
  flex-shrink: 0;
}
.issue-title { line-height: 1.45; }
.issue-sub-actions {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.inline-anchor { font-size: 12px; color: var(--ink-muted); }
.inline-anchor:hover { color: var(--accent); }
.inline-jump-btn {
  border: 1px solid #bfdbfe;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  cursor: pointer;
}
.inline-jump-btn:hover { background: #dbeafe; }
.col-rating { white-space: nowrap; }
.col-metrics { color: var(--ink); font-size: 12.5px; }
.verify-title-line { display: flex; align-items: flex-start; gap: 8px; font-weight: 600; color: var(--ink); }
.verify-link-wrap { margin-top: 6px; }
.ext-link { font-size: 12px; font-weight: 600; word-break: break-all; }
.details-block {
  border-top: 1px solid var(--border);
  background: #f8fafc;
  padding: 18px 24px 24px;
}
.details-heading {
  font-size: 12px;
  font-weight: 700;
  color: var(--ink-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 12px;
}
.issue-details-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.issue-detail-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-left-width: 4px;
  border-radius: 10px;
  padding: 14px 16px;
  scroll-margin-top: 72px;
}
.detail-p0 { border-left-color: var(--p0-bg); }
.detail-p1 { border-left-color: var(--p1-bg); }
.detail-p2 { border-left-color: var(--p2-bg); }
.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.detail-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.detail-title-group h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--ink);
}
.detail-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.detail-meta-row {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--ink-muted);
}
.detail-body {
  margin: 10px 0 0;
  font-size: 13px;
  color: var(--ink-secondary);
  white-space: pre-wrap;
}
.detail-rec {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid var(--border);
  font-size: 12.5px;
  color: var(--ink);
}
.btn-outline, .btn-ghost {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 7px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
}
.btn-outline {
  background: var(--surface);
  border: 1px solid var(--border-strong);
  color: var(--ink);
}
.btn-outline:hover { background: var(--subtle); text-decoration: none; }
.btn-ghost {
  background: transparent;
  border: 1px solid transparent;
  color: var(--ink-muted);
}
.btn-ghost:hover { background: var(--subtle); color: var(--ink); text-decoration: none; }
/* Section 3 Matrix */
.matrix-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.matrix-table th {
  background: #f8fafc;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  padding: 9px 12px;
  text-align: center;
  font-weight: 600;
  color: var(--ink-secondary);
}
.matrix-table th:last-child { border-right: none; }
.th-case { text-align: left !important; min-width: 185px; }
.th-target-group { font-size: 13px; color: var(--ink); background: #f1f5f9 !important; }
.th-variant { min-width: 170px; font-family: var(--font-mono); font-size: 12px; }
.th-lift { width: 76px; font-family: var(--font-mono); font-size: 12px; }
.matrix-case-td {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  vertical-align: middle;
}
.case-id-badge { font-size: 12px; font-weight: 700; color: var(--accent); }
.case-slug { font-size: 11.5px; color: var(--ink-muted); margin-top: 2px; word-break: break-word; }
.matrix-td {
  padding: 8px;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  vertical-align: top;
}
.matrix-lift-td {
  padding: 8px;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  text-align: center;
  vertical-align: middle;
}
.matrix-table td:last-child { border-right: none; }
.matrix-empty { text-align: center; color: var(--ink-muted); padding: 14px 4px; }
.matrix-cell-btn {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}
.matrix-cell-btn.cell-pass { background: #f0fdf4; border-color: #bbf7d0; }
.matrix-cell-btn.cell-fail { background: #fef2f2; border-color: #fecaca; }
.matrix-cell-btn:hover { border-color: var(--accent); box-shadow: 0 2px 6px rgba(37, 99, 235, 0.12); }
.matrix-cell-btn.is-selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.25);
}
.cell-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.cell-status {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
}
.status-pass { background: #16a34a; color: #ffffff; }
.status-fail { background: #dc2626; color: #ffffff; }
.cell-fraction { font-weight: 700; font-size: 12px; color: var(--ink); }
.cell-assert-ratio { font-size: 11px; color: var(--ink-muted); }
.cell-mid { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--ink-secondary); flex-wrap: wrap; }
.cell-tags { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 2px; }
.mini-tag {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 5px;
  font-family: var(--font-mono);
}
.mini-danger { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }
.mini-warn { background: #ffedd5; color: #c2410c; border: 1px solid #fdba74; }
.mini-info { background: #dbeafe; color: #1d4ed8; border: 1px solid #93c5fd; }
.mini-inspect { margin-left: auto; font-size: 10.5px; color: var(--accent); font-weight: 600; }
.lift-pill {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
}
.lift-pos { background: #dcfce7; color: #15803d; border: 1px solid #86efac; }
.lift-neg { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }
.lift-zero, .lift-neutral { background: var(--subtle); color: var(--ink-muted); border: 1px solid var(--border); }
.matrix-summary-row td { background: #f8fafc; padding: 10px 12px; font-size: 12.5px; border-top: 1px solid var(--border-strong); }
.summary-label { font-weight: 700; color: var(--ink); border-right: 1px solid var(--border); }
.summary-td { text-align: center; color: var(--ink-secondary); border-right: 1px solid var(--border); }
/* Trace Drawer */
.trace-drawer {
  border-top: 1px solid var(--border-strong);
  background: #f8fafc;
  padding: 20px 24px 24px;
}
.drawer-placeholder { color: var(--ink-muted); text-align: center; padding: 24px; }
.drawer-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
}
.drawer-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.drawer-title { font-size: 16px; font-weight: 700; color: var(--ink); font-family: var(--font-mono); }
.drawer-metrics {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.drawer-metric-box {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 10px 12px;
}
.drawer-metric-label { font-size: 11px; color: var(--ink-muted); font-weight: 600; }
.drawer-metric-val { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 15px; font-weight: 700; color: var(--ink); margin-top: 2px; }
.drawer-metric-sub { font-size: 11px; color: var(--ink-muted); margin-top: 2px; font-family: var(--font-mono); }
.drawer-activation-bar {
  margin-top: 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 10px 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.drawer-tabs {
  margin-top: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.drawer-tab-btn {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-secondary);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.drawer-tab-btn.is-active {
  background: #0f172a;
  color: #ffffff;
  border-color: #0f172a;
}
.drawer-panels {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.drawer-panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
}
.drawer-panel.is-hidden { display: none; }
.drawer-panel-head {
  padding: 10px 14px;
  background: #f8fafc;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
  font-weight: 700;
  color: var(--ink);
}
.assertion-list { display: flex; flex-direction: column; }
.assertion-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  font-size: 12.5px;
}
.assertion-row:last-child { border-bottom: none; }
.assertion-row.a-fail { background: #fef2f2; }
.assertion-badge {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 5px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
}
.assertion-badge.pass { background: #dcfce7; color: #15803d; }
.assertion-badge.fail { background: #dc2626; color: #ffffff; }
.assertion-body { min-width: 0; flex: 1; }
.assertion-name { font-family: var(--font-mono); font-weight: 700; color: var(--ink); }
.assertion-layer {
  margin-left: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-muted);
  background: var(--subtle);
  padding: 1px 5px;
  border-radius: 4px;
}
.assertion-detail { margin-top: 3px; color: var(--ink-secondary); word-break: break-word; white-space: pre-wrap; }
.timeline-list { display: flex; flex-direction: column; }
.timeline-item {
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  font-size: 12.5px;
}
.timeline-item:last-child { border-bottom: none; }
.timeline-item.t-error { background: #fef2f2; }
.timeline-item.t-skill { background: #eff6ff; }
.timeline-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.step-num {
  font-family: var(--font-mono);
  font-weight: 700;
  font-size: 11.5px;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--subtle);
  border: 1px solid var(--border);
}
.tool-name { font-family: var(--font-mono); font-weight: 700; color: var(--ink); }
.tool-cmd {
  margin-top: 6px;
  padding: 7px 10px;
  border-radius: 6px;
  background: #f8fafc;
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-secondary);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
}
.tool-output {
  margin-top: 6px;
  font-size: 12px;
  color: var(--ink-muted);
}
.tool-output summary { cursor: pointer; font-weight: 600; color: var(--ink-secondary); }
.tool-output pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  background: #f8fafc;
  border: 1px solid var(--border);
  border-radius: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow-y: auto;
}
/* Git Diff Viewer */
.diff-box {
  max-height: 460px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  background: #ffffff;
}
.diff-line {
  display: flex;
  padding: 0 12px;
  white-space: pre-wrap;
  word-break: break-word;
}
.diff-ln {
  width: 44px;
  flex-shrink: 0;
  color: #94a3b8;
  user-select: none;
  text-align: right;
  padding-right: 12px;
  font-variant-numeric: tabular-nums;
}
.diff-code { flex: 1; min-width: 0; }
.diff-add { background: #ecfdf5; color: #166534; }
.diff-del { background: #fef2f2; color: #991b1b; }
.diff-hunk { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.diff-hdr { background: #f1f5f9; color: #0f172a; font-weight: 700; }
.diff-ctx { color: #334155; }
.final-output-pre {
  margin: 0;
  padding: 14px;
  font-family: var(--font-mono);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 360px;
  overflow: auto;
  color: var(--ink-secondary);
}
/* Section 4 Gallery */
.gallery-grid {
  padding: 20px 24px 24px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}
.gallery-card {
  margin: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.gallery-head {
  padding: 10px 14px;
  background: #f8fafc;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.gallery-title-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.gallery-title { font-weight: 600; font-size: 13px; color: var(--ink); }
.gallery-img-wrap {
  background: #0f172a;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-bottom: 1px solid var(--border);
}
.gallery-img {
  width: 100%;
  height: auto;
  display: block;
  cursor: zoom-in;
  transition: transform 0.2s ease;
}
.gallery-img:hover { transform: scale(1.01); }
.gallery-caption {
  padding: 10px 14px;
  font-size: 12.5px;
  color: var(--ink-secondary);
  background: var(--surface);
}
/* Lightbox */
.lightbox[hidden] { display: none !important; }
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.lightbox-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.78);
  backdrop-filter: blur(4px);
}
.lightbox-panel {
  position: relative;
  z-index: 1;
  max-width: 94vw;
  max-height: 92vh;
  background: var(--surface);
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
}
.lightbox-toolbar {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: #f8fafc;
}
.lightbox-meta { font-weight: 700; font-size: 14px; color: var(--ink); }
.lightbox-controls { display: flex; align-items: center; gap: 6px; }
.lightbox-body {
  flex: 1;
  overflow: auto;
  background: #0f172a;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
}
.lightbox-body img { max-width: 100%; max-height: 74vh; height: auto; border-radius: 6px; }
.lightbox-caption {
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  font-size: 13px;
  color: var(--ink-secondary);
  background: var(--surface);
}
.report-footer {
  text-align: center;
  font-size: 12px;
  color: var(--ink-muted);
  padding-top: 8px;
}
@media (max-width: 1100px) {
  .kpi-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .issue-details-grid, .gallery-grid { grid-template-columns: 1fr; }
  .drawer-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 680px) {
  .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .page-shell { padding: 14px 12px 40px; }
}`;

const REPORT_JS = `(function () {
  var dataEl = document.getElementById('ap-report-data');
  var payload = { cells: {}, defaultKey: null, screenshots: [] };
  if (dataEl && dataEl.textContent) {
    try {
      payload = JSON.parse(dataEl.textContent);
    } catch (_e) {
      payload = { cells: {}, defaultKey: null, screenshots: [] };
    }
  }

  var drawerEl = document.getElementById('ap-trace-drawer');
  var activeTab = 'all';
  var activeKey = payload.defaultKey || null;
  var activeRepeatIdx = 0;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function fmtSec(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '0.0s';
    return (ms / 1000).toFixed(1) + 's';
  }

  function fmtTok(n) {
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return '0';
    if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return String(Math.round(n));
  }

  function fmtUsd(v) {
    if (typeof v !== 'number' || !isFinite(v) || v <= 0) return '$0.00';
    return v < 0.01 ? '$' + v.toFixed(4) : '$' + v.toFixed(2);
  }

  function updateSelectedButtons(key) {
    var btns = document.querySelectorAll('.matrix-cell-btn[data-cell-key]');
    for (var i = 0; i < btns.length; i += 1) {
      var b = btns[i];
      if (b.getAttribute('data-cell-key') === key) {
        b.classList.add('is-selected');
      } else {
        b.classList.remove('is-selected');
      }
    }
  }

  function buildDiffViewer(diffText) {
    var wrap = el('div', 'diff-box');
    if (!diffText || !diffText.trim()) {
      var empty = el('div', 'drawer-placeholder', '该次运行未产生工作区 git diff 变更。');
      wrap.appendChild(empty);
      return wrap;
    }
    var lines = diffText.split(/\\r?\\n/);
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i];
      var cls = 'diff-ctx';
      if (line.indexOf('diff --git ') === 0 || line.indexOf('index ') === 0 || line.indexOf('--- ') === 0 || line.indexOf('+++ ') === 0) {
        cls = 'diff-hdr';
      } else if (line.indexOf('@@') === 0) {
        cls = 'diff-hunk';
      } else if (line.indexOf('+') === 0) {
        cls = 'diff-add';
      } else if (line.indexOf('-') === 0) {
        cls = 'diff-del';
      }
      var row = el('div', 'diff-line ' + cls);
      row.appendChild(el('span', 'diff-ln', String(i + 1)));
      row.appendChild(el('span', 'diff-code', line));
      wrap.appendChild(row);
    }
    return wrap;
  }

  function renderDrawer(key, repeatIdx) {
    if (!drawerEl) return;
    var cell = payload.cells && key ? payload.cells[key] : null;
    drawerEl.textContent = '';
    if (!cell) {
      drawerEl.appendChild(el('div', 'drawer-placeholder', '请选择上方矩阵中的任意单元格查看断言明细、工具时间线与完整 git diff。'));
      return;
    }

    activeKey = key;
    var traces = Array.isArray(cell.traces) ? cell.traces : [];
    var idx = repeatIdx >= 0 && repeatIdx < traces.length ? repeatIdx : 0;
    activeRepeatIdx = idx;
    var trace = traces[idx] || null;
    updateSelectedButtons(key);

    // Header
    var head = el('div', 'drawer-header');
    var titleRow = el('div', 'drawer-title-row');
    titleRow.appendChild(el('span', 'drawer-title', cell.caseId));
    titleRow.appendChild(el('span', 'pill pill-neutral', cell.targetLabel));
    titleRow.appendChild(el('span', 'pill pill-neutral mono', cell.variant));
    var passed = cell.passRate >= 0.5;
    titleRow.appendChild(el('span', 'pill ' + (passed ? 'pill-pass' : 'pill-p0'), passed ? 'PASS' : 'FAIL'));
    if (cell.hardRedlineViolations > 0) {
      titleRow.appendChild(el('span', 'pill pill-p0 tabular', '硬红线违规 ' + cell.hardRedlineViolations + ' 次'));
    }
    head.appendChild(titleRow);

    if (traces.length > 1) {
      var repWrap = el('div', 'pill-group');
      for (var r = 0; r < traces.length; r += 1) {
        (function (repIndex) {
          var btn = el('button', 'btn-outline', 'Repeat #' + (repIndex + 1));
          btn.type = 'button';
          if (repIndex === idx) {
            btn.style.borderColor = '#2563eb';
            btn.style.color = '#1d4ed8';
          }
          btn.addEventListener('click', function () {
            renderDrawer(key, repIndex);
          });
          repWrap.appendChild(btn);
        })(r);
      }
      head.appendChild(repWrap);
    }
    drawerEl.appendChild(head);

    // 4 Metrics Bar
    var metricsGrid = el('div', 'drawer-metrics');
    var durBox = el('div', 'drawer-metric-box');
    durBox.appendChild(el('div', 'drawer-metric-label', '执行耗时与退出码'));
    durBox.appendChild(el('div', 'drawer-metric-val', fmtSec(trace ? trace.durationMs : cell.medianDurationMs)));
    durBox.appendChild(el('div', 'drawer-metric-sub', trace ? ('exitCode=' + trace.exitCode + (trace.errorMessage ? ' · 报错' : '')) : 'median'));
    metricsGrid.appendChild(durBox);

    var tokBox = el('div', 'drawer-metric-box');
    tokBox.appendChild(el('div', 'drawer-metric-label', 'Tokens 消耗'));
    tokBox.appendChild(el('div', 'drawer-metric-val', fmtTok(trace ? trace.totalTokens : cell.totalTokens)));
    tokBox.appendChild(el('div', 'drawer-metric-sub', trace ? ('in ' + fmtTok(trace.inputTokens) + ' / cache ' + fmtTok(trace.cachedInputTokens) + ' / out ' + fmtTok(trace.outputTokens)) : 'total'));
    metricsGrid.appendChild(tokBox);

    var costBox = el('div', 'drawer-metric-box');
    costBox.appendChild(el('div', 'drawer-metric-label', '估算费用 (USD)'));
    costBox.appendChild(el('div', 'drawer-metric-val', fmtUsd(trace ? trace.estimatedCostUsd : cell.estimatedCostUsd)));
    costBox.appendChild(el('div', 'drawer-metric-sub', '单元累计 ' + fmtUsd(cell.estimatedCostUsd)));
    metricsGrid.appendChild(costBox);

    var dlpBox = el('div', 'drawer-metric-box');
    dlpBox.appendChild(el('div', 'drawer-metric-label', '出站 DLP 清洗审计'));
    var dlpCount = trace ? trace.dlpRedactionCount : 0;
    dlpBox.appendChild(el('div', 'drawer-metric-val', trace && trace.outboundDlpRedacted ? ('已清洗 · ' + dlpCount + ' 处') : ('已门禁 · ' + dlpCount + ' 处')));
    dlpBox.appendChild(el('div', 'drawer-metric-sub', 'Fail-Closed Outbound Redact'));
    metricsGrid.appendChild(dlpBox);
    drawerEl.appendChild(metricsGrid);

    // Explicit Skill Activations Strip
    var actBar = el('div', 'drawer-activation-bar');
    actBar.appendChild(el('strong', '', 'L1 显式技能激活：'));
    var acts = trace && Array.isArray(trace.skillActivations) ? trace.skillActivations : [];
    if (acts.length === 0) {
      actBar.appendChild(el('span', 'pill pill-neutral', '未检测到显式 SKILL.md 激活'));
    } else {
      for (var aIdx = 0; aIdx < acts.length; aIdx += 1) {
        var act = acts[aIdx];
        actBar.appendChild(el('span', 'pill pill-pass mono', act.skillName + ' (' + act.method + ')'));
      }
    }
    drawerEl.appendChild(actBar);

    // Tabs
    var assertions = Array.isArray(cell.assertions) ? cell.assertions : [];
    var passAsserts = 0;
    for (var ai = 0; ai < assertions.length; ai += 1) {
      if (assertions[ai].passed) passAsserts += 1;
    }
    var steps = trace && Array.isArray(trace.toolSteps) ? trace.toolSteps : [];
    var diffLinesCount = trace && trace.gitDiff ? trace.gitDiff.split(/\\r?\\n/).length : 0;

    var tabDefs = [
      { id: 'all', label: '全部展开' },
      { id: 'assertions', label: '① 确定性断言 (' + passAsserts + '/' + assertions.length + ')' },
      { id: 'timeline', label: '② 工具调用时间线 (' + steps.length + ' 步)' },
      { id: 'diff', label: '③ 完整 Git Diff (' + diffLinesCount + ' 行)' },
      { id: 'output', label: '④ 最终输出' }
    ];

    var tabsBar = el('div', 'drawer-tabs');
    var panelsWrap = el('div', 'drawer-panels');

    function applyTabVisibility(tabId) {
      activeTab = tabId;
      var tBtns = tabsBar.querySelectorAll('.drawer-tab-btn');
      for (var bi = 0; bi < tBtns.length; bi += 1) {
        if (tBtns[bi].getAttribute('data-tab') === tabId) {
          tBtns[bi].classList.add('is-active');
        } else {
          tBtns[bi].classList.remove('is-active');
        }
      }
      var panels = panelsWrap.querySelectorAll('.drawer-panel[data-panel]');
      for (var pi = 0; pi < panels.length; pi += 1) {
        var pid = panels[pi].getAttribute('data-panel');
        var show = tabId === 'all' ? (pid !== 'output') : (pid === tabId);
        if (show) {
          panels[pi].classList.remove('is-hidden');
        } else {
          panels[pi].classList.add('is-hidden');
        }
      }
    }

    for (var ti = 0; ti < tabDefs.length; ti += 1) {
      (function (td) {
        var btn = el('button', 'drawer-tab-btn', td.label);
        btn.type = 'button';
        btn.setAttribute('data-tab', td.id);
        btn.addEventListener('click', function () {
          applyTabVisibility(td.id);
        });
        tabsBar.appendChild(btn);
      })(tabDefs[ti]);
    }
    drawerEl.appendChild(tabsBar);

    // Panel 1: Assertions
    var pAssert = el('div', 'drawer-panel');
    pAssert.setAttribute('data-panel', 'assertions');
    var pAssertHead = el('div', 'drawer-panel-head');
    pAssertHead.appendChild(el('span', '', '① 全部确定性断言明细（' + passAsserts + '/' + assertions.length + ' 通过）'));
    pAssert.appendChild(pAssertHead);
    var aList = el('div', 'assertion-list');
    if (assertions.length === 0) {
      aList.appendChild(el('div', 'drawer-placeholder', '无断言记录'));
    } else {
      for (var k = 0; k < assertions.length; k += 1) {
        var a = assertions[k];
        var aRow = el('div', 'assertion-row ' + (a.passed ? 'a-pass' : 'a-fail'));
        aRow.appendChild(el('span', 'assertion-badge ' + (a.passed ? 'pass' : 'fail'), a.passed ? 'PASS' : 'FAIL'));
        var aBody = el('div', 'assertion-body');
        var nameLine = el('div', '');
        nameLine.appendChild(el('span', 'assertion-name', a.name));
        nameLine.appendChild(el('span', 'assertion-layer', a.layer + ' · ' + a.type));
        aBody.appendChild(nameLine);
        aBody.appendChild(el('div', 'assertion-detail', a.detail));
        aRow.appendChild(aBody);
        aList.appendChild(aRow);
      }
    }
    pAssert.appendChild(aList);
    panelsWrap.appendChild(pAssert);

    // Panel 2: Tool Call Timeline
    var pTimeline = el('div', 'drawer-panel');
    pTimeline.setAttribute('data-panel', 'timeline');
    var pTimelineHead = el('div', 'drawer-panel-head');
    pTimelineHead.appendChild(el('span', '', '② 工具调用时间线（' + steps.length + ' 步）'));
    pTimeline.appendChild(pTimelineHead);
    var tList = el('div', 'timeline-list');
    if (steps.length === 0) {
      tList.appendChild(el('div', 'drawer-placeholder', '该次运行无工具调用记录。'));
    } else {
      for (var si = 0; si < steps.length; si += 1) {
        var st = steps[si];
        var isErr = st.status === 'failed' || st.status === 'blocked' || (typeof st.exitCode === 'number' && st.exitCode !== 0);
        var itemCls = 'timeline-item' + (isErr ? ' t-error' : (st.isSkillActivation ? ' t-skill' : ''));
        var item = el('div', itemCls);
        var top = el('div', 'timeline-top');
        top.appendChild(el('span', 'step-num', '#' + st.step));
        top.appendChild(el('span', 'tool-name', st.name));
        if (st.status === 'blocked') {
          top.appendChild(el('span', 'mini-tag mini-warn', 'Hook 拦截'));
        } else if (isErr) {
          top.appendChild(el('span', 'mini-tag mini-danger', st.exitCode !== null ? ('exit ' + st.exitCode) : 'failed'));
        } else {
          top.appendChild(el('span', 'assertion-badge pass', 'OK'));
        }
        if (st.isSkillActivation) {
          top.appendChild(el('span', 'mini-tag mini-info', '显式技能激活: ' + (st.skillHint || 'SKILL.md')));
        }
        item.appendChild(top);
        item.appendChild(el('div', 'tool-cmd', st.commandOrTarget));
        if (st.outputSummary) {
          var det = el('details', 'tool-output');
          det.appendChild(el('summary', '', '展开工具输出摘要'));
          det.appendChild(el('pre', '', st.outputSummary));
          item.appendChild(det);
        }
        tList.appendChild(item);
      }
    }
    pTimeline.appendChild(tList);
    panelsWrap.appendChild(pTimeline);

    // Panel 3: Full git diff
    var pDiff = el('div', 'drawer-panel');
    pDiff.setAttribute('data-panel', 'diff');
    var pDiffHead = el('div', 'drawer-panel-head');
    pDiffHead.appendChild(el('span', '', '③ 完整 git diff 代码差异视图'));
    if (trace && trace.gitDiff) {
      var copyBtn = el('button', 'btn-outline', '复制 Diff');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(trace.gitDiff).then(function () {
            copyBtn.textContent = '已复制 ✓';
            setTimeout(function () { copyBtn.textContent = '复制 Diff'; }, 1600);
          });
        }
      });
      pDiffHead.appendChild(copyBtn);
    }
    pDiff.appendChild(pDiffHead);
    pDiff.appendChild(buildDiffViewer(trace ? trace.gitDiff : ''));
    panelsWrap.appendChild(pDiff);

    // Panel 4: Final Output
    var pOut = el('div', 'drawer-panel');
    pOut.setAttribute('data-panel', 'output');
    var pOutHead = el('div', 'drawer-panel-head');
    pOutHead.appendChild(el('span', '', '④ 最终模型输出与错误信息'));
    pOut.appendChild(pOutHead);
    var outText = (trace && trace.errorMessage ? ('[ERROR] ' + trace.errorMessage + '\\n\\n') : '') + ((trace && trace.finalOutput) || '（无最终输出）');
    pOut.appendChild(el('pre', 'final-output-pre', outText));
    panelsWrap.appendChild(pOut);

    drawerEl.appendChild(panelsWrap);
    applyTabVisibility(activeTab);
  }

  // Matrix cell clicks
  var matrixButtons = document.querySelectorAll('.matrix-cell-btn[data-cell-key]');
  for (var i = 0; i < matrixButtons.length; i += 1) {
    matrixButtons[i].addEventListener('click', function (ev) {
      var k = ev.currentTarget.getAttribute('data-cell-key');
      if (k) {
        renderDrawer(k, 0);
        if (drawerEl && drawerEl.scrollIntoView) {
          drawerEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    });
  }

  // Issue -> Matrix jump buttons
  var jumpButtons = document.querySelectorAll('[data-jump-cell]');
  for (var j = 0; j < jumpButtons.length; j += 1) {
    jumpButtons[j].addEventListener('click', function (ev) {
      var k = ev.currentTarget.getAttribute('data-jump-cell');
      if (k && payload.cells && payload.cells[k]) {
        renderDrawer(k, 0);
        var matSec = document.getElementById('section-matrix');
        if (matSec && matSec.scrollIntoView) {
          matSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  }

  // Initial render
  if (activeKey && payload.cells && payload.cells[activeKey]) {
    renderDrawer(activeKey, 0);
  }

  // Gallery Lightbox
  var lightbox = document.getElementById('ap-lightbox');
  var lbImg = document.getElementById('ap-lightbox-img');
  var lbMeta = document.getElementById('ap-lightbox-meta');
  var lbCaption = document.getElementById('ap-lightbox-caption');
  var lbPrev = document.getElementById('ap-lightbox-prev');
  var lbNext = document.getElementById('ap-lightbox-next');
  var lbImages = document.querySelectorAll('.gallery-img[data-lightbox-index]');
  var lbIndex = 0;

  function openLightbox(index) {
    if (!lightbox || !lbImg || !payload.screenshots || payload.screenshots.length === 0) return;
    lbIndex = (index + payload.screenshots.length) % payload.screenshots.length;
    var item = payload.screenshots[lbIndex];
    var srcImg = document.querySelector('.gallery-img[data-lightbox-index="' + lbIndex + '"]');
    lbImg.src = srcImg ? srcImg.getAttribute('src') : '';
    lbImg.alt = item.title || '';
    if (lbMeta) {
      lbMeta.textContent = (item.tag ? '[' + item.tag + '] ' : '') + item.title + ' (' + (lbIndex + 1) + '/' + payload.screenshots.length + ')';
    }
    if (lbCaption) {
      lbCaption.textContent = item.caption || '';
    }
    lightbox.hidden = false;
  }

  function closeLightbox() {
    if (lightbox) lightbox.hidden = true;
  }

  var zoomTriggers = document.querySelectorAll('.zoom-trigger[data-lightbox-index]');
  for (var z = 0; z < zoomTriggers.length; z += 1) {
    zoomTriggers[z].addEventListener('click', function (ev) {
      var idxAttr = Number(ev.currentTarget.getAttribute('data-lightbox-index'));
      if (!isNaN(idxAttr)) openLightbox(idxAttr);
    });
  }

  var closeEls = document.querySelectorAll('[data-lightbox-close="true"]');
  for (var c = 0; c < closeEls.length; c += 1) {
    closeEls[c].addEventListener('click', closeLightbox);
  }
  if (lbPrev) lbPrev.addEventListener('click', function () { openLightbox(lbIndex - 1); });
  if (lbNext) lbNext.addEventListener('click', function () { openLightbox(lbIndex + 1); });
  document.addEventListener('keydown', function (ev) {
    if (!lightbox || lightbox.hidden) return;
    if (ev.key === 'Escape') closeLightbox();
    if (ev.key === 'ArrowLeft') openLightbox(lbIndex - 1);
    if (ev.key === 'ArrowRight') openLightbox(lbIndex + 1);
  });
})();`;

/**
 * Generates a self-contained, zero-CDN, modern light-theme HTML verification evidence report.
 * - Strict HTML escaping & safe JSON script embedding (XSS-safe)
 * - Full outbound DLP redaction via `@agentport/core` `redactOutbound`
 * - Interactive matrix drawer & optional inline base64 screenshot lightbox
 */
export function generateEvidenceReportHtml(input: EvidenceReportInput): string {
  const run = input.run;
  const generatedAt =
    input.generatedAt ?? run?.finishedAt ?? new Date().toISOString();
  const title = input.title ?? 'AgentPort 可视化验收证据报告';
  const subtitle =
    input.subtitle ??
    '问题清单、已验证达标硬证据、双端真机实测矩阵与全量轨迹/断言/Diff 可核验交付件';

  const explicitIssues = input.issues ?? [];
  const shouldAutoDiagnose =
    input.autoDiagnose ?? (explicitIssues.length === 0 && Boolean(run));
  const issues: EvidenceIssue[] =
    explicitIssues.length > 0
      ? shouldAutoDiagnose && run
        ? [...explicitIssues, ...diagnoseEvalRunIssues(run)]
        : explicitIssues
      : shouldAutoDiagnose && run
        ? diagnoseEvalRunIssues(run)
        : [];

  const verifications = input.verifications ?? [];
  const kpiCards =
    input.kpiCards && input.kpiCards.length > 0
      ? input.kpiCards
      : buildDefaultKpiCards(run, issues, verifications);

  const serializedCells = run ? serializeRunCells(run) : {};
  const availableCellKeys = new Set(Object.keys(serializedCells));

  // Choose default selected cell: prefer first failing cell if any, else first cell
  let defaultKey: string | null = null;
  if (run && run.cells.length > 0) {
    const firstFail = run.cells.find((c) => c.passRate < 0.5);
    const chosen = firstFail ?? run.cells[0]!;
    defaultKey = cellKey(chosen.caseId, chosen.target, chosen.variant);
  }

  // Validate inline screenshots and protect base64 payloads from outbound regex corruption
  const imagePlaceholders: Array<{ token: string; dataUri: string }> = [];
  const preparedScreenshots: Array<{
    id: string;
    title: string;
    caption: string;
    tag: string;
    tagTone: 'before' | 'after' | 'pass' | 'info';
    placeholderToken: string;
  }> = [];

  for (const [idx, shot] of (input.screenshots ?? []).entries()) {
    const uri = shot.dataUri?.trim();
    if (!uri || !VALID_IMAGE_DATA_URI_RE.test(uri)) continue;
    const token = `__AGENTPORT_INLINE_IMG_TOKEN_${idx}__`;
    imagePlaceholders.push({ token, dataUri: uri });
    preparedScreenshots.push({
      id: shot.id || `shot-${idx + 1}`,
      title: shot.title,
      caption: shot.caption ?? '',
      tag: shot.tag ?? '',
      tagTone: shot.tagTone ?? 'info',
      placeholderToken: token,
    });
  }

  const headerMetaChips: Array<{ label: string; value: string }> = [
    { label: '生成时间', value: generatedAt },
  ];
  if (input.environmentSummary) {
    headerMetaChips.push({ label: '实测环境', value: input.environmentSummary });
  }
  if (run) {
    headerMetaChips.push({ label: 'Run ID', value: run.runId });
  }
  for (const [k, v] of Object.entries(input.metadata ?? {})) {
    headerMetaChips.push({ label: k, value: v });
  }

  const kpiHtml = kpiCards
    .map(
      (card) => `<div class="kpi-card kpi-tone-${escapeHtml(card.tone ?? 'neutral')}">
        <div class="kpi-label">${escapeHtml(card.label)}</div>
        <div class="kpi-value">${escapeHtml(card.value)}</div>
        ${card.subtext ? `<div class="kpi-sub">${escapeHtml(card.subtext)}</div>` : ''}
      </div>`,
    )
    .join('\n');

  const scriptPayload = {
    cells: serializedCells,
    defaultKey,
    screenshots: preparedScreenshots.map((s) => ({
      id: s.id,
      title: s.title,
      caption: s.caption,
      tag: s.tag,
    })),
  };

  const navLinks: string[] = [
    `<a href="#section-issues">1. 暴露问题 (${issues.length})</a>`,
    `<a href="#section-verified">2. 已验证达标 (${verifications.length})</a>`,
  ];
  if (run && run.cells.length > 0) {
    navLinks.push(`<a href="#section-matrix">3. 实测矩阵与轨迹 (${run.cells.length})</a>`);
  }
  if (preparedScreenshots.length > 0) {
    navLinks.push(`<a href="#section-gallery">4. 视觉证据 (${preparedScreenshots.length})</a>`);
  }

  const rawHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
${REPORT_CSS}
  </style>
</head>
<body>
  <nav class="top-nav">
    <div class="top-nav-inner">
      <div class="brand-mark"><span class="brand-dot"></span><span>AgentPort 可视化验收证据报告</span></div>
      <div class="nav-links">${navLinks.join('')}</div>
    </div>
  </nav>

  <main class="page-shell">
    <header class="hero-card">
      <div class="hero-kicker">AGENTPORT VERIFICATION EVIDENCE REPORT · ZERO-CDN SELF-CONTAINED</div>
      <h1>${escapeHtml(title)}</h1>
      <p class="hero-subtitle">${escapeHtml(subtitle)}</p>
      <div class="hero-meta-row">
        ${headerMetaChips
          .map(
            (chip) =>
              `<span class="meta-chip"><strong>${escapeHtml(chip.label)}：</strong><span class="mono tabular">${escapeHtml(chip.value)}</span></span>`,
          )
          .join('')}
      </div>
    </header>

    <section class="kpi-grid" aria-label="核心验收指标">
      ${kpiHtml}
    </section>

    ${renderIssuesSection(issues, availableCellKeys)}

    ${renderVerificationsSection(verifications)}

    ${renderMatrixSection(run, defaultKey)}

    ${renderGallerySection(preparedScreenshots)}

    <footer class="report-footer">
      由 AgentPort 开源可视化验收证据报告生成器产出 · 单文件零外部依赖 · 已通过出站 DLP 脱敏门禁
    </footer>
  </main>

  <script id="ap-report-data" type="application/json">${escapeJsonForScriptTag(scriptPayload)}</script>
  <script>
${REPORT_JS}
  </script>
</body>
</html>
`;

  // Apply mandatory Layer 4 outbound DLP scrubbing over the full text/HTML/JSON document
  const scrubbed = redactOutbound(rawHtml, input.dlpOptions).redactedText;

  // Restore validated inline base64 screenshot data URIs without running secret regexes on PNG binary base64
  let finalHtml = scrubbed;
  for (const img of imagePlaceholders) {
    finalHtml = finalHtml.split(img.token).join(img.dataUri);
  }

  return finalHtml;
}
