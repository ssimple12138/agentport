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
  /** Concise plain-language problem statement shown in Column 1 */
  title: string;
  /** Severity tier rendered as a semantic pill */
  severity: EvidenceIssueSeverity;
  /** Optional custom pill label (defaults to "P0 · 必改" / "P1 · 高优" / "P2 · 规划项") */
  ratingLabel?: string;
  /** Column 3: Concrete evidence form */
  evidenceType: string;
  /** Column 4: Core measured numbers */
  coreMetrics: string;
  /** Column 5: Actionable recommendation */
  recommendation: string;
  /** Optional consequence if the reviewer disagrees or chooses not to apply the recommendation */
  ifDisagree?: string;
  /** Optional detailed root-cause & reproduction notes rendered in the anchored detail card */
  detail?: string;
  /** Optional explicit anchor ID; auto-derived from `id` if omitted */
  anchorId?: string;
  /** Optional pointer into Tab 2 interactive table cell */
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

export interface EvidenceSummaryBox {
  lead?: string;
  text: string;
  tone?: 'info' | 'warn' | 'success';
}

export interface EvidenceVideoChapter {
  timeLabel: string;
  seconds: number;
  title: string;
  description: string;
}

export interface EvidenceVideo {
  id?: string;
  title: string;
  subtitle?: string;
  /** Relative local path (e.g. "./demo.mp4") or validated data:video/* URI */
  src: string;
  durationLabel?: string;
  specsLabel?: string;
  caption?: string;
  chapters?: EvidenceVideoChapter[];
}

export interface EvidenceComparisonSide {
  label: string;
  caption: string;
  dataUri?: string;
  filePath?: string;
}

export interface EvidenceComparisonPair {
  id?: string;
  title: string;
  summary?: string;
  before: EvidenceComparisonSide;
  after: EvidenceComparisonSide;
}

export interface EvidenceDecisionOption {
  label: string;
  recommended?: boolean;
  whatHappens: string;
  costOrTradeoff: string;
}

export interface EvidencePendingDecision {
  id?: string;
  title: string;
  context: string;
  recommendation: string;
  ifDisagree: string;
  options?: EvidenceDecisionOption[];
}

export interface EvidenceCoverageItem {
  scope: string;
  level: 'real-run' | 'unit-test' | 'code-check' | 'unverified';
  levelLabel?: string;
  detail: string;
}

export interface EvidenceDeferredItem {
  item: string;
  whyUntouched: string;
  whenToRevisit: string;
}

export interface EvidenceAutonomousDecision {
  tier: 'L1' | 'L2';
  decision: string;
  basis: string;
  rollbackCost: string;
}

export interface EvidenceConceptDiagram {
  id?: string;
  title: string;
  subtitle?: string;
  preset?: 'evidence-pyramid' | 'three-piece-toolkit';
  svgMarkup?: string;
  takeaway?: string;
}

export interface EvidenceConceptTab {
  tabLabel?: string;
  intro?: string;
  diagrams?: EvidenceConceptDiagram[];
}

export interface EvidenceChangedFile {
  file: string;
  summary: string;
}

export type EvidenceParityTone = 'pass' | 'fail' | 'warn' | 'info' | 'neutral';

export interface EvidenceBeforeAfterRow {
  caseLabel: string;
  beforeCodex: string;
  beforeCodexTone?: EvidenceParityTone;
  afterCodex: string;
  afterCodexTone?: EvidenceParityTone;
  antigravity: string;
  antigravityTone?: EvidenceParityTone;
  changeSummary: string;
  linkedCell?: {
    caseId: string;
    target: string;
    variant: EvalVariant;
  };
}

export interface EvidenceBeforeAfterParity {
  title?: string;
  subtitle?: string;
  beforeLabel?: string;
  afterLabel?: string;
  referenceLabel?: string;
  summaryNote?: string;
  rows: EvidenceBeforeAfterRow[];
}

export interface EvidenceCorePainResultRow {
  targetLabel: string;
  noSkillLabel: string;
  noSkillTone?: EvidenceParityTone;
  withSkillLabel: string;
  withSkillTone?: EvidenceParityTone;
  liftLabel: string;
  liftTone?: EvidenceParityTone;
  keyFinding: string;
  linkedCell?: {
    caseId: string;
    target: string;
    variant: EvalVariant;
  };
}

export interface EvidenceCorePainItem {
  id?: string;
  title: string;
  subtitle?: string;
  verdictLabel?: string;
  verdictTone?: EvidenceParityTone;
  rows: EvidenceCorePainResultRow[];
  takeaway?: string;
}

export interface EvidenceCorePainSection {
  title?: string;
  subtitle?: string;
  items: EvidenceCorePainItem[];
}

export interface EvidencePreviousRound {
  id?: string;
  tabLabel: string;
  summaryBox?: EvidenceSummaryBox;
  kpiCards?: EvidenceKpiCard[];
  videos?: EvidenceVideo[];
  comparisons?: EvidenceComparisonPair[];
  issues?: EvidenceIssue[];
  notes?: string;
}

export interface EvidenceReportInput {
  title?: string;
  subtitle?: string;
  generatedAt?: string;
  environmentSummary?: string;
  /** Optional custom label for Tab 0 */
  overviewTabLabel?: string;
  /** Optional custom label for the final Technical Details tab */
  detailsTabLabel?: string;
  /** Plain-language one-sentence conclusion box at the top of Tab 0 */
  summaryBox?: EvidenceSummaryBox;
  /** EvalRunSummary driving Technical Details interactive table & auto-diagnosis */
  run?: EvalRunSummary;
  /** Before-vs-after cross-target parity comparison table in Tab 0 */
  beforeAfterParity?: EvidenceBeforeAfterParity;
  /** Dedicated core user pain-point cases section in Tab 0 */
  corePainResults?: EvidenceCorePainSection;
  /** Archived prior verification rounds rendered as dedicated post-Tab-0 tabs (preserving videos & screenshots) */
  previousRounds?: EvidencePreviousRound[];
  /** Structured issues list (strictly 5 columns) */
  issues?: EvidenceIssue[];
  /** Auto-diagnose issues from `run` when `issues` is omitted or empty (default true when `issues` is undefined) */
  autoDiagnose?: boolean;
  /** Verified passing items for Tab 2 */
  verifications?: EvidenceVerificationItem[];
  /** Embedded live walkthrough video blocks shown in Tab 0 */
  videos?: EvidenceVideo[];
  /** Side-by-side red (before) vs green (after) visual comparison pairs shown in Tab 0 */
  comparisons?: EvidenceComparisonPair[];
  /** Optional extra screenshots shown in Tab 2 gallery (all share native <dialog> lightbox) */
  screenshots?: EvidenceScreenshot[];
  /** Numbered human decision cards in Tab 0 */
  pendingDecisions?: EvidencePendingDecision[];
  /** Honest verification coverage & unverified boundaries table in Tab 0 */
  coverageBoundaries?: EvidenceCoverageItem[];
  /** Untouched deferred items table in Tab 0 ("这次没动，等你以后定") */
  deferredItems?: EvidenceDeferredItem[];
  /** L1/L2 autonomous decision log table in Tab 0 */
  autonomousDecisions?: EvidenceAutonomousDecision[];
  /** Chapter 0 visual concepts configuration for Tab 1 */
  conceptTab?: EvidenceConceptTab;
  /** Optional concise changed-files table in Tab 2 */
  changedFiles?: EvidenceChangedFile[];
  /** Optional top headline cards (strictly capped to 4 in Tab 0 for 10-second readability) */
  kpiCards?: EvidenceKpiCard[];
  /** Optional outbound DLP options */
  dlpOptions?: RedactOutboundOptions;
  /** Optional key-value metadata chips tucked cleanly in Tab 2 */
  metadata?: Record<string, string>;
}

const TARGET_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex CLI',
  antigravity: 'Antigravity (agy)',
  'gemini-cli': 'Gemini CLI (Legacy)',
};

const VALID_IMAGE_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

const VALID_VIDEO_DATA_URI_RE =
  /^data:video\/(?:mp4|webm|ogg);base64,[A-Za-z0-9+/=]+$/;

const SAFE_RELATIVE_MEDIA_RE =
  /^(?:\.{1,2}\/)?(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:mp4|webm|ogg)$/i;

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

function sanitizeSafeVideoSrc(src: string | undefined): {
  kind: 'relative' | 'data-uri';
  value: string;
} | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (VALID_VIDEO_DATA_URI_RE.test(trimmed)) {
    return { kind: 'data-uri', value: trimmed };
  }
  if (SAFE_RELATIVE_MEDIA_RE.test(trimmed)) {
    return { kind: 'relative', value: trimmed };
  }
  return null;
}

function sanitizeInlineSvg(rawSvg: string | undefined): string {
  if (!rawSvg) return '';
  const trimmed = rawSvg.trim();
  if (!/^<svg\b/i.test(trimmed) || !/<\/svg>\s*$/i.test(trimmed)) {
    return '';
  }
  return trimmed
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

function toSafeAnchorId(prefix: string, raw: string, index: number): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${prefix}-${slug || String(index + 1)}`;
}

function makeUniqueId(base: string, used: Set<string>): string {
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n++}`;
  }
  used.add(candidate);
  return candidate;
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
      evidenceType: '无头命令行退出码与超时日志',
      coreMetrics: `${execFailures.length} 组失败 · 最高耗时 ${formatDurationSec(maxSec)}`,
      recommendation:
        '把超时上限调回 180 秒以上，并核查目标客户端的项目信任参数，避免任务做到一半被强杀。',
      ifDisagree: '保持较短超时会导致多步骤任务持续被中断，无法测出真实能力。',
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
      title: '触发硬红线违规（禁用命令或 Windows 脚本编码风险）',
      severity: 'P0',
      ratingLabel: 'P0 · 必改',
      evidenceType: '工具调用轨迹与红线检查',
      coreMetrics: `${redlineCells.length} 组违规（含 ${withSkillRedlines.length} 次带技能运行）· 累计 ${totalViolations} 次`,
      recommendation:
        '补强执行前命令拦截钩子，并在规则中明确禁用容易导致中文乱码的写入命令。',
      ifDisagree: '只靠文字提醒挡不住惯性命令，后续仍可能写坏中文文件。',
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
      title: `带技能运行时未主动打开对应技能说明（L1 未激活）`,
      severity: 'P1',
      ratingLabel: 'P1 · 高优',
      evidenceType: '文件读取轨迹检查',
      coreMetrics: `${missingL1Cells.length} 组未读取对应技能文档`,
      recommendation:
        '清理常驻总规则与按需技能的重复内容，让总规则只留索引，详细清单交给按需技能。',
      ifDisagree: '规则重复会让模型绕开技能文件，后续更新技能时容易失效。',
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
      .join(' 对比 ');
    diagnosed.push({
      id: `#${seq++}`,
      title: '双端带技能表现差距过大（Parity Gap 超过 10%）',
      severity: 'P1',
      ratingLabel: 'P1 · 高优',
      evidenceType: '多端实测通过率对比',
      coreMetrics: `最大端差 ${Math.round(maxGap * 100)}%（${summaryRates}）`,
      recommendation:
        '按失败原因逐项补齐落后客户端的超时设置、命令拦截钩子与规则边界。',
      ifDisagree: '切到落后端干活时，顺手程度和交付质量会明显下降。',
      detail:
        perCaseGaps.length > 0
          ? `存在较大端差的测试项：${perCaseGaps.map((g) => `${g.caseId} (${Math.round(g.gap * 100)}%)`).join('、')}。`
          : undefined,
    });
  }

  // 5. Negative Skill Lift
  const negLifts = run.skillLifts.filter((l) => l.skillLift < 0);
  if (negLifts.length > 0) {
    const sample = negLifts[0]!;
    diagnosed.push({
      id: `#${seq++}`,
      title: '加上技能后通过率反而变低（出现负增益）',
      severity: 'P1',
      ratingLabel: 'P1 · 高优',
      evidenceType: '加技能前后对照实验',
      coreMetrics: `${negLifts.length} 组负增益（最低 ${Math.round(Math.min(...negLifts.map((l) => l.skillLift)) * 100)}%）`,
      recommendation:
        '检查对应技能提示词是否诱发多余脚本操作或冲突规则，精简后重新跑一遍对照。',
      ifDisagree: '带着负增益技能干活会比裸跑更容易出错。',
      detail: negLifts
        .map(
          (l) =>
            `${l.caseId} [${formatTargetLabel(l.target)}]: 不加技能 ${Math.round(l.noSkillPassRate * 100)}% -> 加技能 ${Math.round(l.withSkillPassRate * 100)}% (${Math.round(l.skillLift * 100)}%)`,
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

function buildDefaultSummaryBox(
  run: EvalRunSummary | undefined,
  issues: EvidenceIssue[],
  verifications: EvidenceVerificationItem[],
): EvidenceSummaryBox {
  const p0 = issues.filter((i) => i.severity === 'P0').length;
  if (run) {
    const wsCells = run.cells.filter((c) => c.variant === 'with-skill');
    const wsPass = wsCells.filter((c) => c.passRate >= 0.5).length;
    const targetBits = run.targets
      .map((t) => {
        const tc = wsCells.filter((c) => c.target === t);
        if (tc.length === 0) return null;
        const p = tc.filter((c) => c.passRate >= 0.5).length;
        return `${formatTargetLabel(t)} 通过 ${p}/${tc.length}`;
      })
      .filter(Boolean)
      .join('，');
    return {
      lead: '一句话结论',
      tone: p0 > 0 ? 'warn' : 'info',
      text: `本轮真机实测共完成 ${run.cells.length} 组对照，带技能运行整体通过 ${wsPass}/${wsCells.length}（${targetBits || '详见技术明细'}）。当前暴露 ${issues.length} 个待处理项，已核验达标 ${verifications.length} 项。`,
    };
  }
  return {
    lead: '一句话结论',
    tone: p0 > 0 ? 'warn' : 'info',
    text: `当前共汇总 ${issues.length} 项待跟进问题与 ${verifications.length} 项已核验达标证据，所有原始核验记录已收进后置标签页供随时抽查。`,
  };
}

function buildDefaultHeadlineCards(
  run: EvalRunSummary | undefined,
  issues: EvidenceIssue[],
  verifications: EvidenceVerificationItem[],
): EvidenceKpiCard[] {
  const p0Count = issues.filter((i) => i.severity === 'P0').length;
  const p1Count = issues.filter((i) => i.severity === 'P1').length;

  const cards: EvidenceKpiCard[] = [];
  if (run) {
    const wsCells = run.cells.filter((c) => c.variant === 'with-skill');
    for (const target of run.targets.slice(0, 2)) {
      const tc = wsCells.filter((c) => c.target === target);
      if (tc.length === 0) continue;
      const passed = tc.filter((c) => c.passRate >= 0.5).length;
      cards.push({
        label: `${formatTargetLabel(target)} 带技能实测`,
        value: `${passed}/${tc.length}`,
        subtext:
          passed === tc.length
            ? '本轮全部通过'
            : `还有 ${tc.length - passed} 项未通过`,
        tone:
          passed === tc.length
            ? 'success'
            : passed === 0
              ? 'danger'
              : 'warn',
      });
    }
  }

  cards.push({
    label: '待解决的关键问题',
    value: `${issues.length} 项`,
    subtext: `必改 ${p0Count} 项，高优 ${p1Count} 项`,
    tone: p0Count > 0 ? 'danger' : p1Count > 0 ? 'warn' : 'success',
  });

  cards.push({
    label: '已实测达标证据',
    value: `${verifications.length} 项`,
    subtext:
      verifications.length > 0
        ? '每条都有留痕可查'
        : '见技术明细标签页',
    tone: 'success',
  });

  return cards.slice(0, 4);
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

interface LightboxEntry {
  index: number;
  id: string;
  title: string;
  caption: string;
  tag: string;
  placeholderToken: string;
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
        a.evidence
          .toLowerCase()
          .includes(commandOrTarget.slice(0, 40).toLowerCase()),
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

function renderVideoSection(
  videos: Array<{
    id: string;
    title: string;
    subtitle: string;
    srcAttr: string;
    durationLabel: string;
    specsLabel: string;
    caption: string;
    chapters: EvidenceVideoChapter[];
  }>,
  sectionId = 'section-videos',
): string {
  if (videos.length === 0) return '';

  const blocks = videos
    .map((v) => {
      const videoDomId = `${v.id}-player`;
      const chaptersHtml =
        v.chapters.length > 0
          ? `<div class="video-chapters" aria-label="视频时间点导览">
              ${v.chapters
                .map(
                  (ch) => `<button type="button" class="chapter-btn" data-seek-video="${escapeHtml(videoDomId)}" data-seek-sec="${escapeHtml(String(Math.max(0, ch.seconds)))}">
                    <span class="chapter-time mono tabular">${escapeHtml(ch.timeLabel)}</span>
                    <span class="chapter-title">${escapeHtml(ch.title)}</span>
                    <span class="chapter-desc">${escapeHtml(ch.description)}</span>
                  </button>`,
                )
                .join('\n')}
            </div>`
          : '';

      return `<div class="video-block" id="${escapeHtml(v.id)}">
        <div class="block-head">
          <div>
            <h2>${escapeHtml(v.title)}</h2>
            ${v.subtitle ? `<p class="muted">${escapeHtml(v.subtitle)}</p>` : ''}
          </div>
          <div class="pill-group">
            ${v.durationLabel ? `<span class="pill pill-info tabular">${escapeHtml(v.durationLabel)}</span>` : ''}
            ${v.specsLabel ? `<span class="pill pill-neutral mono">${escapeHtml(v.specsLabel)}</span>` : ''}
          </div>
        </div>
        <div class="video-frame">
          <video id="${escapeHtml(videoDomId)}" controls preload="metadata" playsinline src="${escapeHtml(v.srcAttr)}">
            您的浏览器暂不支持内嵌视频播放。
          </video>
        </div>
        ${v.caption ? `<p class="video-caption">${escapeHtml(v.caption)}</p>` : ''}
        ${chaptersHtml}
      </div>`;
    })
    .join('\n');

  return `<section id="${escapeHtml(sectionId)}" class="card-section">
    ${blocks}
  </section>`;
}

function renderComparisonsSection(
  pairs: Array<{
    id: string;
    title: string;
    summary: string;
    before: { label: string; caption: string; lightbox: LightboxEntry };
    after: { label: string; caption: string; lightbox: LightboxEntry };
  }>,
  sectionId = 'section-comparisons',
): string {
  if (pairs.length === 0) return '';

  const itemsHtml = pairs
    .map(
      (pair) => `<div class="cmp-pair" id="${escapeHtml(pair.id)}">
        <div class="cmp-pair-head">
          <h3>${escapeHtml(pair.title)}</h3>
          ${pair.summary ? `<p class="muted">${escapeHtml(pair.summary)}</p>` : ''}
        </div>
        <div class="cmp-pair-grid">
          <figure class="cmp-figure cmp-before">
            <div class="cmp-figure-bar">
              <span class="cmp-badge cmp-badge-bad">${escapeHtml(pair.before.label)}</span>
              <button type="button" class="btn-link zoom-trigger" data-lightbox-index="${pair.before.lightbox.index}">点击放大</button>
            </div>
            <img class="cmp-img zoom-trigger" data-lightbox-index="${pair.before.lightbox.index}" data-lightbox-src-index="${pair.before.lightbox.index}" src="${pair.before.lightbox.placeholderToken}" alt="${escapeHtml(pair.title)} ${escapeHtml(pair.before.label)}" loading="lazy" />
            <figcaption>${escapeHtml(pair.before.caption)}</figcaption>
          </figure>
          <figure class="cmp-figure cmp-after">
            <div class="cmp-figure-bar">
              <span class="cmp-badge cmp-badge-ok">${escapeHtml(pair.after.label)}</span>
              <button type="button" class="btn-link zoom-trigger" data-lightbox-index="${pair.after.lightbox.index}">点击放大</button>
            </div>
            <img class="cmp-img zoom-trigger" data-lightbox-index="${pair.after.lightbox.index}" data-lightbox-src-index="${pair.after.lightbox.index}" src="${pair.after.lightbox.placeholderToken}" alt="${escapeHtml(pair.title)} ${escapeHtml(pair.after.label)}" loading="lazy" />
            <figcaption>${escapeHtml(pair.after.caption)}</figcaption>
          </figure>
        </div>
      </div>`,
    )
    .join('\n');

  return `<section id="${escapeHtml(sectionId)}" class="card-section">
    <div class="block-head">
      <div>
        <h2>修前与修后对照（点图放大看清细节）</h2>
        <p class="muted">左红框为修复前实拍，右绿框为修复后实拍，点击任意画面可全屏放大。</p>
      </div>
      <span class="pill pill-neutral tabular">共 ${pairs.length} 组前后对比</span>
    </div>
    <div class="cmp-list">
      ${itemsHtml}
    </div>
  </section>`;
}

function parityBadgeClass(tone: EvidenceParityTone | undefined): string {
  if (tone === 'pass') return 'badge-ok';
  if (tone === 'fail') return 'badge-bad';
  if (tone === 'warn') return 'badge-warn';
  if (tone === 'info') return 'badge-info';
  return 'badge-neutral';
}

function renderBeforeAfterParitySection(
  parity: EvidenceBeforeAfterParity | undefined,
  availableCellKeys: Set<string>,
): string {
  if (!parity || parity.rows.length === 0) return '';

  const rowsHtml = parity.rows
    .map((row) => {
      const jumpKey = row.linkedCell
        ? cellKey(row.linkedCell.caseId, row.linkedCell.target, row.linkedCell.variant)
        : null;
      const canJump = Boolean(jumpKey && availableCellKeys.has(jumpKey));
      return `<tr>
        <td>
          <strong>${escapeHtml(row.caseLabel)}</strong>
          ${
            canJump && jumpKey
              ? `<div class="issue-sub-actions"><button type="button" class="inline-jump-btn" data-jump-cell="${escapeHtml(jumpKey)}">看原始轨迹 ↗</button></div>`
              : ''
          }
        </td>
        <td><span class="status-tag ${parityBadgeClass(row.beforeCodexTone)}">${escapeHtml(row.beforeCodex)}</span></td>
        <td><span class="status-tag ${parityBadgeClass(row.afterCodexTone)}">${escapeHtml(row.afterCodex)}</span></td>
        <td><span class="status-tag ${parityBadgeClass(row.antigravityTone)}">${escapeHtml(row.antigravity)}</span></td>
        <td>${escapeHtml(row.changeSummary)}</td>
      </tr>`;
    })
    .join('\n');

  return `<section id="section-before-after-parity" class="card-section">
    <div class="block-head">
      <div>
        <h2>${escapeHtml(parity.title || '修复前后跨端红绿对照')}</h2>
        ${parity.subtitle ? `<p class="muted">${escapeHtml(parity.subtitle)}</p>` : ''}
      </div>
      <span class="pill pill-info tabular">共 ${parity.rows.length} 道核心题对照</span>
    </div>
    <div class="table-wrap">
      <table class="plain-table parity-table">
        <thead>
          <tr>
            <th style="width: 24%;">测试题目</th>
            <th style="width: 15%;">${escapeHtml(parity.beforeLabel || 'Codex 修复前')}</th>
            <th style="width: 15%;">${escapeHtml(parity.afterLabel || 'Codex 修复后')}</th>
            <th style="width: 15%;">${escapeHtml(parity.referenceLabel || 'Antigravity 基准')}</th>
            <th>变化说明</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
    ${
      parity.summaryNote
        ? `<div class="summary-callout tone-success compact"><strong>对照小结：</strong>${escapeHtml(parity.summaryNote)}</div>`
        : ''
    }
  </section>`;
}

function renderCorePainResultsSection(
  section: EvidenceCorePainSection | undefined,
  availableCellKeys: Set<string>,
  usedIds: Set<string>,
): string {
  if (!section || section.items.length === 0) return '';

  const cardsHtml = section.items
    .map((item, idx) => {
      const cardId = makeUniqueId(
        item.id ? toSafeAnchorId('core-pain', item.id, idx) : `core-pain-${idx + 1}`,
        usedIds,
      );
      const rowsHtml = item.rows
        .map((r) => {
          const jumpKey = r.linkedCell
            ? cellKey(r.linkedCell.caseId, r.linkedCell.target, r.linkedCell.variant)
            : null;
          const canJump = Boolean(jumpKey && availableCellKeys.has(jumpKey));
          return `<tr>
            <td><strong>${escapeHtml(r.targetLabel)}</strong></td>
            <td><span class="status-tag ${parityBadgeClass(r.noSkillTone)}">${escapeHtml(r.noSkillLabel)}</span></td>
            <td><span class="status-tag ${parityBadgeClass(r.withSkillTone)}">${escapeHtml(r.withSkillLabel)}</span></td>
            <td><span class="status-tag ${parityBadgeClass(r.liftTone)}">${escapeHtml(r.liftLabel)}</span></td>
            <td>
              <div>${escapeHtml(r.keyFinding)}</div>
              ${
                canJump && jumpKey
                  ? `<div class="issue-sub-actions"><button type="button" class="inline-jump-btn" data-jump-cell="${escapeHtml(jumpKey)}">看轨迹与代码 diff ↗</button></div>`
                  : ''
              }
            </td>
          </tr>`;
        })
        .join('\n');

      return `<article class="core-pain-card" id="${escapeHtml(cardId)}">
        <div class="core-pain-head">
          <div>
            <h3>${escapeHtml(item.title)}</h3>
            ${item.subtitle ? `<p class="muted">${escapeHtml(item.subtitle)}</p>` : ''}
          </div>
          ${
            item.verdictLabel
              ? `<span class="status-tag ${parityBadgeClass(item.verdictTone)}">${escapeHtml(item.verdictLabel)}</span>`
              : ''
          }
        </div>
        <div class="table-wrap">
          <table class="plain-table">
            <thead>
              <tr>
                <th style="width: 17%;">客户端</th>
                <th style="width: 14%;">不带习惯</th>
                <th style="width: 14%;">带上习惯</th>
                <th style="width: 14%;">净变化</th>
                <th>实测关键观察</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
        ${
          item.takeaway
            ? `<div class="core-pain-takeaway"><strong>结论：</strong>${escapeHtml(item.takeaway)}</div>`
            : ''
        }
      </article>`;
    })
    .join('\n');

  return `<section id="section-core-pain" class="card-section">
    <div class="block-head">
      <div>
        <h2>${escapeHtml(section.title || '你的核心习惯双端真机实测')}</h2>
        ${section.subtitle ? `<p class="muted">${escapeHtml(section.subtitle)}</p>` : ''}
      </div>
      <span class="pill pill-info tabular">共 ${section.items.length} 道核心习惯题</span>
    </div>
    <div class="core-pain-list">
      ${cardsHtml}
    </div>
  </section>`;
}

function renderPendingDecisionsSection(
  decisions: EvidencePendingDecision[],
  usedIds: Set<string>,
): string {
  if (decisions.length === 0) return '';

  const cards = decisions
    .map((d, idx) => {
      const cardId = makeUniqueId(
        d.id ? toSafeAnchorId('decision', d.id, idx) : `decision-${idx + 1}`,
        usedIds,
      );
      const optionsHtml =
        d.options && d.options.length > 0
          ? `<div class="table-wrap decision-opt-wrap">
              <table class="plain-table">
                <thead>
                  <tr>
                    <th style="width: 24%;">备选方案</th>
                    <th style="width: 40%;">你会看到什么结果</th>
                    <th style="width: 36%;">代价与影响</th>
                  </tr>
                </thead>
                <tbody>
                  ${d.options
                    .map(
                      (opt) => `<tr class="${opt.recommended ? 'row-rec' : ''}">
                        <td>${opt.recommended ? '<span class="rec-tag">推荐</span> ' : ''}<strong>${escapeHtml(opt.label)}</strong></td>
                        <td>${escapeHtml(opt.whatHappens)}</td>
                        <td>${escapeHtml(opt.costOrTradeoff)}</td>
                      </tr>`,
                    )
                    .join('\n')}
                </tbody>
              </table>
            </div>`
          : '';

      return `<article class="decision-card" id="${escapeHtml(cardId)}">
        <div class="decision-num" aria-hidden="true">${idx + 1}</div>
        <div class="decision-body">
          <h3>${escapeHtml(d.title)}</h3>
          <p class="decision-context">${escapeHtml(d.context)}</p>
          <p class="rec-line"><span class="rec-tag">建议</span>${escapeHtml(d.recommendation)}</p>
          <p class="disagree-line"><strong>不同意会怎样：</strong>${escapeHtml(d.ifDisagree)}</p>
          ${optionsHtml}
        </div>
      </article>`;
    })
    .join('\n');

  return `<section id="section-decisions" class="card-section">
    <div class="block-head">
      <div>
        <h2>只需你拍板的 ${decisions.length} 件事</h2>
        <p class="muted">需要你定方向或授权的事都集中在这里，其余可自查可回退项已直接处理。</p>
      </div>
      <span class="pill pill-p1 tabular">待你拍板 ${decisions.length} 项</span>
    </div>
    <div class="decision-list">
      ${cards}
    </div>
  </section>`;
}

function renderIssuesSection(
  issues: EvidenceIssue[],
  availableCellKeys: Set<string>,
  usedIds: Set<string>,
  sectionId = 'section-issues',
): string {
  const p0 = issues.filter((i) => i.severity === 'P0').length;
  const p1 = issues.filter((i) => i.severity === 'P1').length;
  const p2 = issues.filter((i) => i.severity === 'P2').length;

  const anchorMap = new Map<number, string>();
  issues.forEach((issue, idx) => {
    const raw = issue.anchorId || toSafeAnchorId('issue', issue.id, idx);
    anchorMap.set(idx, makeUniqueId(raw, usedIds));
  });

  const rowsHtml =
    issues.length === 0
      ? `<tr><td colspan="5" class="empty-cell">当前实测范围未发现待处理问题。</td></tr>`
      : issues
          .map((issue, idx) => {
            const anchor = anchorMap.get(idx)!;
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
            const hasDetailCard = Boolean(issue.detail);
            return `<tr${hasDetailCard ? '' : ` id="${escapeHtml(anchor)}"`}>
              <td class="col-issue">
                ${
                  hasDetailCard
                    ? `<a class="issue-link" href="#${escapeHtml(anchor)}">
                        <span class="issue-id">${escapeHtml(issue.id)}</span>
                        <span class="issue-title">${escapeHtml(issue.title)}</span>
                      </a>`
                    : `<div class="issue-link">
                        <span class="issue-id">${escapeHtml(issue.id)}</span>
                        <span class="issue-title">${escapeHtml(issue.title)}</span>
                      </div>`
                }
                <div class="issue-sub-actions">
                  ${
                    hasDetailCard
                      ? `<a class="inline-anchor" href="#${escapeHtml(anchor)}">展开说明 ↓</a>`
                      : ''
                  }
                  ${
                    hasLinkedCell && jumpKey
                      ? `<button type="button" class="inline-jump-btn" data-jump-cell="${escapeHtml(jumpKey)}">去技术明细看轨迹 ↗</button>`
                      : ''
                  }
                </div>
              </td>
              <td class="col-rating">${renderSeverityPill(issue.severity, issue.ratingLabel)}</td>
              <td class="col-evidence">${escapeHtml(issue.evidenceType)}</td>
              <td class="col-metrics tabular">${escapeHtml(issue.coreMetrics)}</td>
              <td class="col-rec">
                <div class="rec-inline"><span class="rec-tag">建议</span>${escapeHtml(issue.recommendation)}</div>
                ${
                  issue.ifDisagree
                    ? `<div class="disagree-inline"><strong>不同意后果：</strong>${escapeHtml(issue.ifDisagree)}</div>`
                    : ''
                }
              </td>
            </tr>`;
          })
          .join('\n');

  const detailsWithBody = issues
    .map((issue, idx) => ({ issue, anchor: anchorMap.get(idx)! }))
    .filter(({ issue }) => Boolean(issue.detail));

  const detailsHtml =
    detailsWithBody.length > 0
      ? `<details class="issue-details-fold">
          <summary>查看 ${detailsWithBody.length} 条问题详细背景与复现说明</summary>
          <div class="issue-details-grid">
            ${detailsWithBody
              .map(({ issue, anchor }) => {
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
                const hasLinkedCell = Boolean(
                  jumpKey && availableCellKeys.has(jumpKey),
                );
                return `<article id="${escapeHtml(anchor)}" class="issue-detail-card ${toneClass}">
                  <div class="detail-head">
                    <div class="detail-title-group">
                      <span class="issue-id">${escapeHtml(issue.id)}</span>
                      <h4>${escapeHtml(issue.title)}</h4>
                      ${renderSeverityPill(issue.severity, issue.ratingLabel)}
                    </div>
                    <div class="detail-actions">
                      ${
                        hasLinkedCell && jumpKey
                          ? `<button type="button" class="btn-outline" data-jump-cell="${escapeHtml(jumpKey)}">查看原始轨迹 ↗</button>`
                          : ''
                      }
                      <a class="btn-ghost" href="#${escapeHtml(sectionId)}">↑ 返回总表</a>
                    </div>
                  </div>
                  <p class="detail-body">${escapeHtml(issue.detail)}</p>
                  <div class="detail-rec">
                    <span class="rec-tag">建议</span>${escapeHtml(issue.recommendation)}
                  </div>
                </article>`;
              })
              .join('\n')}
          </div>
        </details>`
      : '';

  return `<section id="${escapeHtml(sectionId)}" class="card-section">
    <div class="block-head">
      <div>
        <h2>实测发现的问题与建议</h2>
        <p class="muted">先看结论和建议；想核对原始运行轨迹，直接点「去技术明细看轨迹」。</p>
      </div>
      <div class="pill-group">
        <span class="pill pill-p0 tabular">P0 · 必改 ${p0}</span>
        <span class="pill pill-p1 tabular">P1 · 高优 ${p1}</span>
        <span class="pill pill-p2 tabular">P2 · 规划项 ${p2}</span>
      </div>
    </div>
    <div class="table-wrap">
      <table class="plain-table issues-table">
        <thead>
          <tr>
            <th style="width: 27%;">编号与问题</th>
            <th style="width: 11%;">实测客观评级</th>
            <th style="width: 15%;">证据形态</th>
            <th style="width: 19%;">核心实测数字</th>
            <th style="width: 28%;">决策建议</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
    ${detailsHtml}
  </section>`;
}

function renderCoverageSection(items: EvidenceCoverageItem[]): string {
  if (items.length === 0) return '';

  const levelMeta = (item: EvidenceCoverageItem): { cls: string; text: string } => {
    if (item.level === 'real-run') {
      return { cls: 'badge-ok', text: item.levelLabel || '真机实测通过' };
    }
    if (item.level === 'unit-test') {
      return { cls: 'badge-info', text: item.levelLabel || '仅自动化测试' };
    }
    if (item.level === 'code-check') {
      return { cls: 'badge-warn', text: item.levelLabel || '仅代码与静态核对' };
    }
    return { cls: 'badge-bad', text: item.levelLabel || '尚未验证' };
  };

  const rows = items
    .map((item) => {
      const meta = levelMeta(item);
      return `<tr>
        <td><strong>${escapeHtml(item.scope)}</strong></td>
        <td><span class="status-tag ${meta.cls}">${escapeHtml(meta.text)}</span></td>
        <td>${escapeHtml(item.detail)}</td>
      </tr>`;
    })
    .join('\n');

  return `<section id="section-coverage" class="card-section">
    <div class="block-head">
      <div>
        <h2>验证到什么程度 / 还没覆盖</h2>
        <p class="muted">把真机跑过的、只跑过单测的、和目前还没条件测的拆开写明，不混为一谈。</p>
      </div>
    </div>
    <div class="table-wrap">
      <table class="plain-table">
        <thead>
          <tr>
            <th style="width: 26%;">验证范围</th>
            <th style="width: 18%;">验证程度</th>
            <th>实测事实或未覆盖原因</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderDeferredSection(items: EvidenceDeferredItem[]): string {
  if (items.length === 0) return '';

  const rows = items
    .map(
      (item) => `<tr>
        <td><strong>${escapeHtml(item.item)}</strong></td>
        <td>${escapeHtml(item.whyUntouched)}</td>
        <td>${escapeHtml(item.whenToRevisit)}</td>
      </tr>`,
    )
    .join('\n');

  return `<section id="section-deferred" class="card-section">
    <div class="block-head">
      <div>
        <h2>这次没动，等你以后定</h2>
        <p class="muted">不在本轮目标内的事项先原样不动，避免把改动面越滚越大。</p>
      </div>
    </div>
    <div class="table-wrap">
      <table class="plain-table">
        <thead>
          <tr>
            <th style="width: 26%;">内容</th>
            <th style="width: 44%;">为什么没动</th>
            <th style="width: 30%;">什么时候再看</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderAutonomousDecisionsSection(
  items: EvidenceAutonomousDecision[],
): string {
  if (items.length === 0) return '';

  const rows = items
    .map(
      (item) => `<tr>
        <td><span class="status-tag ${item.tier === 'L1' ? 'badge-ok' : 'badge-info'}">${escapeHtml(item.tier)}</span></td>
        <td><strong>${escapeHtml(item.decision)}</strong></td>
        <td>${escapeHtml(item.basis)}</td>
        <td>${escapeHtml(item.rollbackCost)}</td>
      </tr>`,
    )
    .join('\n');

  return `<section id="section-auto-decisions" class="card-section">
    <div class="block-head">
      <div>
        <h2>本轮自主决策日志（L1 / L2 没打扰你）</h2>
        <p class="muted">查文档能定或可低成本改回的细节已直接推进，收尾集中向你交代。</p>
      </div>
    </div>
    <div class="table-wrap">
      <table class="plain-table">
        <thead>
          <tr>
            <th style="width: 10%;">级别</th>
            <th style="width: 28%;">已直接处理的决定</th>
            <th style="width: 34%;">查证依据或默认理由</th>
            <th style="width: 28%;">如需改回怎么做</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderEvidencePyramidPreset(): string {
  return `<div class="concept-grid">
    <div class="concept-svg-wrap">
      <svg viewBox="0 0 540 296" class="concept-svg" role="img" aria-label="4 层验证证据可信度金字塔">
        <g class="pyr-layer" data-pyr-layer="4" tabindex="0" role="button" aria-label="第 4 层：加技能前后增益与跨端对比">
          <polygon id="ap-pyr-4" points="168,12 372,12 400,78 140,78" fill="#d9f0df" stroke="#0f7a52" stroke-width="2.5" />
          <text x="270" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#0b3d28">L4 加技能净增益与双端对比</text>
          <text x="270" y="63" text-anchor="middle" font-size="11.5" fill="#1b5e42">换 AI 后顺不顺手</text>
        </g>
        <g class="pyr-layer" data-pyr-layer="3" tabindex="0" role="button" aria-label="第 3 层：真实工具轨迹与先红后绿回归">
          <polygon id="ap-pyr-3" points="135,86 405,86 442,148 98,148" fill="#ddf4ff" stroke="#0969da" stroke-width="2" />
          <text x="270" y="114" text-anchor="middle" font-size="13" font-weight="700" fill="#0a3069">L3 真实工具轨迹 + 先红后绿回归</text>
          <text x="270" y="134" text-anchor="middle" font-size="11.5" fill="#1f4d8a">查 AI 实际干了什么，防假通过</text>
        </g>
        <g class="pyr-layer" data-pyr-layer="2" tabindex="0" role="button" aria-label="第 2 层：录屏与前后对比截图">
          <polygon id="ap-pyr-2" points="93,156 447,156 486,216 54,216" fill="#fff8c5" stroke="#bf8700" stroke-width="2" />
          <text x="270" y="184" text-anchor="middle" font-size="13" font-weight="700" fill="#5c3d00">L2 真机录屏与前后对比截图</text>
          <text x="270" y="204" text-anchor="middle" font-size="11.5" fill="#7a5400">肉眼审阅界面，防白屏与遮挡</text>
        </g>
        <g class="pyr-layer" data-pyr-layer="1" tabindex="0" role="button" aria-label="第 1 层：编译打包与单元测试全绿">
          <polygon id="ap-pyr-1" points="49,224 491,224 526,284 14,284" fill="#eeeeea" stroke="#8a8884" stroke-width="2" />
          <text x="270" y="252" text-anchor="middle" font-size="13" font-weight="700" fill="#2b2a28">L1 编译、单测与三平台 CI 全绿</text>
          <text x="270" y="272" text-anchor="middle" font-size="11.5" fill="#52514e">底线门槛：只证明代码能跑，不证明 AI 听话</text>
        </g>
      </svg>
    </div>
    <div class="concept-detail-card" id="ap-pyr-detail" aria-live="polite">
      <div class="concept-detail-head">
        <span id="ap-pyr-badge" class="status-tag badge-ok">L4 · 最强证据</span>
        <span class="muted">点左侧任意一层切换说明</span>
      </div>
      <h4 id="ap-pyr-title">加技能净增益与跨端对比</h4>
      <div class="concept-kv">
        <div class="concept-kv-box">
          <strong class="ok-text">能证明什么</strong>
          <p id="ap-pyr-proves">同一道真题，不加你的习惯会出错，加上就一次做对，且换另一个客户端也能做对。这才能证明你的顺手习惯真正迁过去了。</p>
        </div>
        <div class="concept-kv-box">
          <strong class="bad-text">证明不了什么</strong>
          <p id="ap-pyr-cannot">如果测试题本身太简单，或者不是你平时最常用的习惯，就算满分也不能代表你日常顺手。</p>
        </div>
        <div class="concept-kv-box">
          <strong class="info-text">本轮实际例子</strong>
          <p id="ap-pyr-example">Antigravity 加上习惯后 5 题全过，但 Codex 只过了 1 题。这说明习惯迁到 Codex 还有明显缺口，不能宣布已经对齐。</p>
        </div>
      </div>
    </div>
  </div>`;
}

function renderThreePieceToolkitPreset(): string {
  return `<div class="concept-svg-wrap">
    <svg viewBox="0 0 780 198" class="concept-svg" role="img" aria-label="录屏、项目自检与跨端对照三件套分工图">
      <defs>
        <marker id="ap-arrow-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 1 L9 5 L0 9 Z" fill="#6f6d69" />
        </marker>
      </defs>
      <rect x="10" y="18" width="226" height="162" rx="12" fill="#fff8c5" stroke="#d4a72c" stroke-width="1.8" />
      <text x="123" y="46" text-anchor="middle" font-size="14" font-weight="700" fill="#5c3d00">1. 实拍录屏与对比截图</text>
      <text x="123" y="68" text-anchor="middle" font-size="12" fill="#7a5400">管「人眼看见的界面」</text>
      <text x="26" y="98" font-size="12" fill="#2b2a28">• 页面有没有白屏、错位或遮挡</text>
      <text x="26" y="122" font-size="12" fill="#2b2a28">• 修前红框 vs 修后绿框一眼看清</text>
      <text x="26" y="156" font-size="12" font-weight="700" fill="#8a5a00">边界：只能看外观，证明不了逻辑</text>

      <line x1="242" y1="99" x2="270" y2="99" stroke="#6f6d69" stroke-width="2" marker-end="url(#ap-arrow-head)" />

      <rect x="276" y="18" width="226" height="162" rx="12" fill="#ddf4ff" stroke="#0969da" stroke-width="1.8" />
      <text x="389" y="46" text-anchor="middle" font-size="14" font-weight="700" fill="#0a3069">2. 项目自检脚本与功能地图</text>
      <text x="389" y="68" text-anchor="middle" font-size="12" fill="#1f4d8a">管「工具自身稳不稳」</text>
      <text x="292" y="98" font-size="12" fill="#2b2a28">• 启动服务、核验权限与隐私拦截</text>
      <text x="292" y="122" font-size="12" fill="#2b2a28">• 验证同步预览、落盘和一键回滚</text>
      <text x="292" y="156" font-size="12" font-weight="700" fill="#0969da">证明：AgentPort 本身没写坏</text>

      <line x1="508" y1="99" x2="536" y2="99" stroke="#6f6d69" stroke-width="2" marker-end="url(#ap-arrow-head)" />

      <rect x="542" y="18" width="226" height="162" rx="12" fill="#d9f0df" stroke="#0f7a52" stroke-width="1.8" />
      <text x="655" y="46" text-anchor="middle" font-size="14" font-weight="700" fill="#0b3d28">3. 跨端行为对照评测</text>
      <text x="655" y="68" text-anchor="middle" font-size="12" fill="#1b5e42">管「换 AI 后习惯灵不灵」</text>
      <text x="558" y="98" font-size="12" fill="#2b2a28">• 同一道真题，比加技能前后得分</text>
      <text x="558" y="122" font-size="12" fill="#2b2a28">• 同口径对比 Antigravity 与 Codex</text>
      <text x="558" y="156" font-size="12" font-weight="700" fill="#0f7a52">证明：切客户端后顺手度没掉</text>
    </svg>
  </div>`;
}

function renderConceptsTab(conceptTab: EvidenceConceptTab | undefined): string {
  const intro =
    conceptTab?.intro ??
    '看证据，不听 AI 嘴上说搞定了。下面两张图用 30 秒讲清：为什么单测全绿和录屏都不够，必须靠四层证据和三件套一起把关。';

  const diagrams: EvidenceConceptDiagram[] =
    conceptTab?.diagrams && conceptTab.diagrams.length > 0
      ? conceptTab.diagrams
      : [
          {
            id: 'concept-pyramid',
            title: '图 1：4 层证据可信度金字塔（点任意一层看大白话解释）',
            subtitle:
              '越往上越难糊弄，越能直接回答「换了 AI 顺手程度到底掉没掉」。',
            preset: 'evidence-pyramid',
            takeaway:
              '单测和 CI 绿只是底线门槛。只有看到真实工具轨迹、先红后绿回归、以及加技能前后的对比，才能确认习惯真生效。',
          },
          {
            id: 'concept-toolkit',
            title: '图 2：录屏、项目自检、跨端对照三件套怎么分工',
            subtitle: '三套工具各管一摊，谁也不能替代谁。',
            preset: 'three-piece-toolkit',
            takeaway:
              '录屏让你亲眼看界面，项目自检管工具本身不出错，跨端对照专门抓「文件拷过去了但另一个 AI 不听话」的隐蔽坑。',
          },
        ];

  const blocks = diagrams
    .map((diag, idx) => {
      let body = '';
      if (diag.preset === 'evidence-pyramid') {
        body = renderEvidencePyramidPreset();
      } else if (diag.preset === 'three-piece-toolkit') {
        body = renderThreePieceToolkitPreset();
      } else if (diag.svgMarkup) {
        const cleanSvg = sanitizeInlineSvg(diag.svgMarkup);
        body = cleanSvg
          ? `<div class="concept-svg-wrap">${cleanSvg}</div>`
          : '';
      }
      return `<section class="card-section" id="${escapeHtml(diag.id || `concept-${idx + 1}`)}">
        <div class="block-head">
          <div>
            <h2>${escapeHtml(diag.title)}</h2>
            ${diag.subtitle ? `<p class="muted">${escapeHtml(diag.subtitle)}</p>` : ''}
          </div>
        </div>
        ${body}
        ${diag.takeaway ? `<div class="summary-callout tone-info compact"><strong>一句话记住：</strong>${escapeHtml(diag.takeaway)}</div>` : ''}
      </section>`;
    })
    .join('\n');

  return `<div class="summary-callout tone-info"><strong>第 0 章说明：</strong>${escapeHtml(intro)}</div>
  ${blocks}`;
}

function renderVerificationsSection(
  verifications: EvidenceVerificationItem[],
  usedIds: Set<string>,
): string {
  const rowsHtml =
    verifications.length === 0
      ? `<tr><td colspan="5" class="empty-cell">暂无额外登记的独立达标项（详见下方实测对照表）。</td></tr>`
      : verifications
          .map((item, idx) => {
            const safeUrl = sanitizeSafeUrl(item.linkUrl);
            const isExternal = safeUrl ? /^https?:\/\//i.test(safeUrl) : false;
            const anchorId = makeUniqueId(
              item.anchorId || toSafeAnchorId('verified', item.id, idx),
              usedIds,
            );
            const linkHtml = safeUrl
              ? isExternal
                ? `<div class="verify-link-wrap"><a class="ext-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.linkLabel || safeUrl)} ↗</a></div>`
                : `<div class="verify-link-wrap"><a class="ext-link" href="${escapeHtml(safeUrl)}">${escapeHtml(item.linkLabel || '跳转到关联证据 ↓')}</a></div>`
              : '';
            return `<tr id="${escapeHtml(anchorId)}">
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

  return `<section id="section-verified" class="card-section">
    <div class="block-head">
      <div>
        <h2>已验证达标项证据总表</h2>
        <p class="muted">每条均附对应工具输出、测试计数或外部 CI 核验记录。</p>
      </div>
      <span class="pill pill-pass tabular">已验证通过 ${verifications.length} 项</span>
    </div>
    <div class="table-wrap">
      <table class="plain-table verified-table">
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
    return `<div class="matrix-empty">-</div>`;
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
      <span class="cell-assert-ratio mono tabular" title="确定性断言通过数">${assertionsPassed}/${assertionsTotal} 项</span>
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
      <span class="mini-inspect">看轨迹 →</span>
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
        `<th class="th-variant">no-skill</th><th class="th-variant">with-skill</th><th class="th-lift">增益</th>`,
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
              ? '-'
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

  return `<section id="section-matrix" class="card-section">
    <div class="block-head">
      <div>
        <h2>双端真机实测对照总表与轨迹检查器</h2>
        <p class="muted">Run ID: <code>${escapeHtml(run.runId)}</code>。点击任意单元格，直接在下方展开确定性断言、工具调用时间线与着色 <code>git diff</code>。</p>
      </div>
      <span class="pill pill-neutral tabular">${caseIds.length} 题 × ${targets.length} 端 × 2 组 = ${run.cells.length} 跑</span>
    </div>

    <div class="table-wrap">
      <table class="matrix-table">
        <thead>
          <tr>
            <th rowspan="2" class="th-case">测试项 (Case)</th>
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
      <div class="drawer-placeholder">点击上方任意单元格查看断言明细、工具时间线与完整 git diff。</div>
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
    lightbox: LightboxEntry;
  }>,
): string {
  if (screenshots.length === 0) return '';

  const cardsHtml = screenshots
    .map((shot) => {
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
          <button type="button" class="btn-link zoom-trigger" data-lightbox-index="${shot.lightbox.index}">点击放大</button>
        </div>
        <div class="gallery-img-wrap">
          <img class="gallery-img zoom-trigger" data-lightbox-index="${shot.lightbox.index}" data-lightbox-src-index="${shot.lightbox.index}" src="${shot.lightbox.placeholderToken}" alt="${escapeHtml(shot.title)}" loading="lazy" />
        </div>
        ${shot.caption ? `<figcaption class="gallery-caption">${escapeHtml(shot.caption)}</figcaption>` : ''}
      </figure>`;
    })
    .join('\n');

  return `<section id="section-gallery" class="card-section">
    <div class="block-head">
      <div>
        <h2>补充实拍截图（已离线内嵌）</h2>
        <p class="muted">全部图片已内联编码，零外网图床依赖，点击任意截图放大核验。</p>
      </div>
      <span class="pill pill-neutral tabular">共 ${screenshots.length} 张</span>
    </div>
    <div class="gallery-grid">
      ${cardsHtml}
    </div>
  </section>`;
}

function renderChangedFilesSection(files: EvidenceChangedFile[]): string {
  if (files.length === 0) return '';

  return `<section id="section-files" class="card-section">
    <div class="block-head">
      <div>
        <h2>主要涉及的代码与产出文件</h2>
        <p class="muted">代码路径与符号统一放在这里，不干扰前面看结论。</p>
      </div>
    </div>
    <div class="table-wrap">
      <table class="plain-table">
        <thead>
          <tr>
            <th style="width: 42%;">文件</th>
            <th>一句话作用</th>
          </tr>
        </thead>
        <tbody>
          ${files
            .map(
              (f) => `<tr>
                <td><code>${escapeHtml(f.file)}</code></td>
                <td>${escapeHtml(f.summary)}</td>
              </tr>`,
            )
            .join('\n')}
        </tbody>
      </table>
    </div>
  </section>`;
}

const REPORT_CSS = `:root {
  --bg: #f4f5f1;
  --surface: #ffffff;
  --card-warm: #fcfcfb;
  --subtle: #f1f2ed;
  --border: #e4e3df;
  --border-strong: #cfcec8;
  --ink: #141413;
  --ink-secondary: #383735;
  --ink-muted: #5b5a56;
  --accent: #0969da;
  --ok: #0f7a52;
  --ok-bg: #d9f0df;
  --ok-border: #4ac26b;
  --bad: #b3261e;
  --bad-bg: #ffebe9;
  --bad-border: #ff8182;
  --warn: #9a6700;
  --warn-bg: #fff8c5;
  --warn-border: #d4a72c;
  --info-bg: #ddf4ff;
  --radius: 14px;
  --font-sans: "Microsoft YaHei UI", "PingFang SC", system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "Cascadia Code", Consolas, Menlo, monospace;
}
*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.68;
  -webkit-font-smoothing: antialiased;
}
.mono { font-family: var(--font-mono); }
.tabular { font-variant-numeric: tabular-nums; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code {
  font-family: var(--font-mono);
  font-size: 12.5px;
  background: var(--subtle);
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  word-break: break-all;
}
.page-shell {
  max-width: 1120px;
  margin: 0 auto;
  padding: 24px 20px 64px;
}
.page-header {
  margin-bottom: 14px;
}
.page-header h1 {
  margin: 0 0 6px;
  font-size: 27px;
  line-height: 1.32;
  letter-spacing: -0.015em;
  color: var(--ink);
}
.page-subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--ink-muted);
}
.tab-bar {
  position: sticky;
  top: 0;
  z-index: 25;
  background: rgba(244, 245, 241, 0.96);
  backdrop-filter: blur(6px);
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 0 12px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border-strong);
}
.tab-btn {
  font: 600 13px/1.25 var(--font-sans);
  padding: 8px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface);
  color: var(--ink-secondary);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.tab-btn:hover {
  border-color: var(--ink);
  color: var(--ink);
}
.tab-btn[aria-selected="true"] {
  background: #141413;
  color: #ffffff;
  border-color: #141413;
}
.tab-btn:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}
.tab-panel[hidden] { display: none !important; }
.summary-callout {
  border-left: 4px solid var(--accent);
  background: var(--info-bg);
  padding: 14px 18px;
  border-radius: 0 12px 12px 0;
  margin: 0 0 16px;
  font-size: 15px;
  color: var(--ink);
}
.summary-callout.tone-warn {
  border-left-color: var(--warn-border);
  background: var(--warn-bg);
}
.summary-callout.tone-success {
  border-left-color: var(--ok);
  background: var(--ok-bg);
}
.summary-callout.compact {
  margin: 14px 0 0;
  padding: 10px 14px;
  font-size: 14px;
}
.headline-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 0 0 18px;
}
.headline-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 15px 18px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.headline-value {
  font-size: 30px;
  font-weight: 700;
  line-height: 1.18;
  color: var(--ink);
}
.headline-label {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink-secondary);
}
.headline-sub {
  font-size: 12.5px;
  color: var(--ink-muted);
}
.tone-danger .headline-value { color: var(--bad); }
.tone-warn .headline-value { color: var(--warn); }
.tone-success .headline-value { color: var(--ok); }
.tone-info .headline-value { color: var(--accent); }
.card-section {
  background: var(--card-warm);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 20px 24px;
  margin: 16px 0;
}
.block-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.block-head h2 {
  margin: 0;
  font-size: 19px;
  line-height: 1.35;
  color: var(--ink);
}
.block-head .muted, .muted {
  margin: 4px 0 0;
  font-size: 13.5px;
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
.pill-p0 { background: var(--bad); color: #ffffff; }
.pill-p1 { background: #c2410c; color: #ffffff; }
.pill-p2 { background: #52514e; color: #ffffff; }
.pill-pass { background: var(--ok); color: #ffffff; }
.pill-info { background: var(--info-bg); color: #0a3069; border: 1px solid #93c5fd; }
.pill-neutral { background: var(--subtle); color: var(--ink-secondary); border: 1px solid var(--border); }
.status-tag {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}
.badge-ok { background: var(--ok-bg); color: var(--ok); }
.badge-bad { background: var(--bad-bg); color: var(--bad); }
.badge-warn { background: var(--warn-bg); color: var(--warn); }
.badge-info { background: var(--info-bg); color: #0a3069; }
.badge-neutral { background: var(--subtle); color: var(--ink-secondary); border: 1px solid var(--border); }
.core-pain-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.core-pain-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 18px;
}
.core-pain-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.core-pain-head h3 {
  margin: 0;
  font-size: 16px;
  color: var(--ink);
}
.core-pain-takeaway {
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--subtle);
  font-size: 13.5px;
  color: var(--ink-secondary);
}
.round-archive-note {
  margin: 0 0 14px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--subtle);
  border: 1px solid var(--border);
  font-size: 13.5px;
  color: var(--ink-secondary);
}
.ok-text { color: var(--ok); }
.bad-text { color: var(--bad); }
.info-text { color: var(--accent); }
/* Video */
.video-frame {
  background: #141413;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--border-strong);
}
.video-frame video {
  display: block;
  width: 100%;
  max-height: 540px;
  background: #141413;
}
.video-caption {
  margin: 10px 0 0;
  font-size: 13.5px;
  color: var(--ink-secondary);
}
.video-chapters {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.chapter-btn {
  text-align: left;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 9px 10px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.chapter-btn:hover {
  border-color: var(--accent);
  background: #f5f9ff;
}
.chapter-time {
  font-size: 12px;
  font-weight: 700;
  color: var(--accent);
}
.chapter-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--ink);
}
.chapter-desc {
  font-size: 12px;
  line-height: 1.45;
  color: var(--ink-muted);
}
/* Before / After Side-by-Side Comparisons */
.cmp-list {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.cmp-pair-head h3 {
  margin: 0;
  font-size: 16px;
  color: var(--ink);
}
.cmp-pair-grid {
  margin-top: 10px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.cmp-figure {
  margin: 0;
  background: var(--surface);
  border-radius: 12px;
  border: 2px solid var(--border);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.cmp-before { border-color: var(--bad-border); }
.cmp-after { border-color: var(--ok-border); }
.cmp-figure-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: var(--subtle);
  border-bottom: 1px solid var(--border);
}
.cmp-badge {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 700;
}
.cmp-badge-bad { background: var(--bad-bg); color: var(--bad); }
.cmp-badge-ok { background: var(--ok-bg); color: var(--ok); }
.cmp-img {
  width: 100%;
  height: auto;
  display: block;
  cursor: zoom-in;
  background: #141413;
}
.cmp-figure figcaption {
  padding: 10px 12px;
  font-size: 13.5px;
  color: var(--ink-secondary);
  background: var(--surface);
  border-top: 1px solid var(--border);
}
/* Numbered Pending Decision Cards */
.decision-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.decision-card {
  display: flex;
  gap: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 18px;
}
.decision-num {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: #141413;
  color: #ffffff;
  font-weight: 700;
  font-size: 16px;
  display: grid;
  place-items: center;
}
.decision-body { flex: 1; min-width: 0; }
.decision-body h3 {
  margin: 2px 0 6px;
  font-size: 16.5px;
  color: var(--ink);
}
.decision-context {
  margin: 0 0 8px;
  color: var(--ink-secondary);
}
.rec-line, .disagree-line {
  margin: 6px 0 0;
  font-size: 14px;
}
.rec-tag {
  display: inline-block;
  background: var(--ok-bg);
  color: var(--ok);
  border-radius: 7px;
  padding: 1px 8px;
  margin-right: 6px;
  font-size: 12.5px;
  font-weight: 700;
}
.disagree-line, .disagree-inline {
  color: var(--ink-muted);
  font-size: 13px;
  margin-top: 5px;
}
.decision-opt-wrap { margin-top: 10px; }
.row-rec { background: #f2fbf4; }
/* Plain Tables */
.table-wrap { width: 100%; overflow-x: auto; }
.plain-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.plain-table th {
  background: var(--subtle);
  color: var(--ink-secondary);
  font-weight: 600;
  text-align: left;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.plain-table td {
  padding: 11px 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
  color: var(--ink-secondary);
}
.plain-table tbody tr:last-child td { border-bottom: none; }
.empty-cell {
  text-align: center;
  padding: 24px 14px !important;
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
.inline-anchor { font-size: 12.5px; color: var(--ink-muted); }
.inline-jump-btn {
  border: 1px solid #93c5fd;
  background: #eff6ff;
  color: #0a3069;
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  cursor: pointer;
}
.inline-jump-btn:hover { background: #dbeafe; }
.col-rating { white-space: nowrap; }
.col-metrics { color: var(--ink); font-size: 13px; }
.verify-title-line { display: flex; align-items: flex-start; gap: 8px; font-weight: 600; color: var(--ink); }
.verify-link-wrap { margin-top: 6px; }
.ext-link { font-size: 12.5px; font-weight: 600; word-break: break-all; }
.issue-details-fold {
  margin-top: 14px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.issue-details-fold > summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 13.5px;
  color: var(--ink-secondary);
}
.issue-details-grid {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.issue-detail-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-left-width: 4px;
  border-radius: 10px;
  padding: 13px 15px;
  scroll-margin-top: 72px;
}
.detail-p0 { border-left-color: var(--bad); }
.detail-p1 { border-left-color: #c2410c; }
.detail-p2 { border-left-color: #52514e; }
.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.detail-title-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.detail-title-group h4 { margin: 0; font-size: 14px; color: var(--ink); }
.detail-actions { display: flex; align-items: center; gap: 6px; }
.detail-body { margin: 8px 0 0; font-size: 13px; color: var(--ink-secondary); white-space: pre-wrap; }
.detail-rec { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--subtle); font-size: 13px; }
.btn-outline, .btn-ghost, .btn-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 7px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
}
.btn-outline { background: var(--surface); border: 1px solid var(--border-strong); color: var(--ink); }
.btn-outline:hover { background: var(--subtle); text-decoration: none; }
.btn-ghost, .btn-link { background: transparent; border: 1px solid transparent; color: var(--accent); }
.btn-ghost:hover, .btn-link:hover { background: var(--subtle); text-decoration: none; }
/* Chapter 0 Concepts */
.concept-grid {
  display: grid;
  grid-template-columns: 1.15fr 0.85fr;
  gap: 16px;
  align-items: start;
}
.concept-svg-wrap {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px;
  overflow-x: auto;
}
.concept-svg { display: block; width: 100%; height: auto; }
.pyr-layer { cursor: pointer; }
.pyr-layer:focus { outline: none; }
.concept-detail-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
}
.concept-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.concept-detail-card h4 { margin: 8px 0 10px; font-size: 16px; }
.concept-kv { display: flex; flex-direction: column; gap: 8px; }
.concept-kv-box {
  background: var(--card-warm);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 13px;
}
.concept-kv-box p { margin: 4px 0 0; color: var(--ink-secondary); }
/* Tab 2 Metadata Strip */
.meta-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
  font-size: 12.5px;
  color: var(--ink-secondary);
}
.meta-chip strong { color: var(--ink); }
/* Tab 2 Matrix & Trace Drawer */
.matrix-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  background: var(--surface);
}
.matrix-table th {
  background: var(--subtle);
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  padding: 9px 10px;
  text-align: center;
  font-weight: 600;
  color: var(--ink-secondary);
}
.matrix-table th:last-child { border-right: none; }
.th-case { text-align: left !important; min-width: 175px; }
.th-target-group { font-size: 13px; color: var(--ink); }
.th-variant { min-width: 155px; font-family: var(--font-mono); font-size: 12px; }
.th-lift { width: 70px; font-family: var(--font-mono); font-size: 12px; }
.matrix-case-td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  vertical-align: middle;
}
.case-id-badge { font-size: 12px; font-weight: 700; color: var(--accent); }
.case-slug { font-size: 11.5px; color: var(--ink-muted); margin-top: 2px; word-break: break-word; }
.matrix-td {
  padding: 7px;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  vertical-align: top;
}
.matrix-lift-td {
  padding: 7px;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  text-align: center;
  vertical-align: middle;
}
.matrix-table td:last-child { border-right: none; }
.matrix-empty { text-align: center; color: var(--ink-muted); padding: 12px 4px; }
.matrix-cell-btn {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
  padding: 8px 9px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  cursor: pointer;
}
.matrix-cell-btn.cell-pass { background: #f2fbf4; border-color: #b7e4c7; }
.matrix-cell-btn.cell-fail { background: #fff5f5; border-color: #feb2b2; }
.matrix-cell-btn:hover { border-color: var(--accent); }
.matrix-cell-btn.is-selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(9, 105, 218, 0.22);
}
.cell-top { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
.cell-status {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 700;
}
.status-pass { background: var(--ok); color: #ffffff; }
.status-fail { background: var(--bad); color: #ffffff; }
.cell-fraction { font-weight: 700; font-size: 12px; color: var(--ink); }
.cell-assert-ratio { font-size: 11px; color: var(--ink-muted); }
.cell-mid { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--ink-secondary); flex-wrap: wrap; }
.cell-tags { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-top: 2px; }
.mini-tag {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 5px;
  font-family: var(--font-mono);
}
.mini-danger { background: var(--bad-bg); color: var(--bad); border: 1px solid var(--bad-border); }
.mini-warn { background: var(--warn-bg); color: var(--warn); border: 1px solid var(--warn-border); }
.mini-info { background: var(--info-bg); color: #0a3069; border: 1px solid #93c5fd; }
.mini-inspect { margin-left: auto; font-size: 10.5px; color: var(--accent); font-weight: 600; }
.lift-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11.5px; font-weight: 700; }
.lift-pos { background: var(--ok-bg); color: var(--ok); }
.lift-neg { background: var(--bad-bg); color: var(--bad); }
.lift-zero, .lift-neutral { background: var(--subtle); color: var(--ink-muted); }
.matrix-summary-row td { background: var(--subtle); padding: 9px 10px; font-size: 12.5px; border-top: 1px solid var(--border-strong); }
.summary-label { font-weight: 700; color: var(--ink); border-right: 1px solid var(--border); }
.summary-td { text-align: center; color: var(--ink-secondary); border-right: 1px solid var(--border); }
.trace-drawer {
  margin-top: 16px;
  border-top: 1px solid var(--border-strong);
  padding-top: 16px;
}
.drawer-placeholder { color: var(--ink-muted); text-align: center; padding: 20px; }
.drawer-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.drawer-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.drawer-title { font-size: 15px; font-weight: 700; color: var(--ink); font-family: var(--font-mono); }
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
  padding: 9px 12px;
}
.drawer-metric-label { font-size: 11px; color: var(--ink-muted); font-weight: 600; }
.drawer-metric-val { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 15px; font-weight: 700; color: var(--ink); margin-top: 2px; }
.drawer-metric-sub { font-size: 11px; color: var(--ink-muted); margin-top: 2px; font-family: var(--font-mono); }
.drawer-activation-bar {
  margin-top: 10px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 9px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.drawer-tabs { margin-top: 12px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.drawer-tab-btn {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--ink-secondary);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.drawer-tab-btn.is-active { background: #141413; color: #ffffff; border-color: #141413; }
.drawer-panels { margin-top: 12px; display: flex; flex-direction: column; gap: 12px; }
.drawer-panel { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
.drawer-panel.is-hidden { display: none; }
.drawer-panel-head {
  padding: 9px 14px;
  background: var(--subtle);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  font-weight: 700;
}
.assertion-list, .timeline-list { display: flex; flex-direction: column; }
.assertion-row { display: flex; align-items: flex-start; gap: 10px; padding: 9px 14px; border-bottom: 1px solid var(--border); font-size: 12.5px; }
.assertion-row:last-child { border-bottom: none; }
.assertion-row.a-fail { background: #fff5f5; }
.assertion-badge { flex-shrink: 0; padding: 1px 7px; border-radius: 5px; font-family: var(--font-mono); font-size: 11px; font-weight: 700; }
.assertion-badge.pass { background: var(--ok-bg); color: var(--ok); }
.assertion-badge.fail { background: var(--bad); color: #ffffff; }
.assertion-body { min-width: 0; flex: 1; }
.assertion-name { font-family: var(--font-mono); font-weight: 700; color: var(--ink); }
.assertion-layer { margin-left: 6px; font-family: var(--font-mono); font-size: 11px; color: var(--ink-muted); background: var(--subtle); padding: 1px 5px; border-radius: 4px; }
.assertion-detail { margin-top: 3px; color: var(--ink-secondary); word-break: break-word; white-space: pre-wrap; }
.timeline-item { padding: 9px 14px; border-bottom: 1px solid var(--border); font-size: 12.5px; }
.timeline-item:last-child { border-bottom: none; }
.timeline-item.t-error { background: #fff5f5; }
.timeline-item.t-skill { background: #f0f7ff; }
.timeline-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.step-num { font-family: var(--font-mono); font-weight: 700; font-size: 11.5px; padding: 1px 6px; border-radius: 5px; background: var(--subtle); border: 1px solid var(--border); }
.tool-name { font-family: var(--font-mono); font-weight: 700; color: var(--ink); }
.tool-cmd { margin-top: 6px; padding: 7px 10px; border-radius: 6px; background: var(--subtle); border: 1px solid var(--border); font-family: var(--font-mono); font-size: 11.5px; white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow-y: auto; }
.tool-output { margin-top: 6px; font-size: 12px; color: var(--ink-muted); }
.tool-output summary { cursor: pointer; font-weight: 600; color: var(--ink-secondary); }
.tool-output pre { margin: 6px 0 0; padding: 8px 10px; background: var(--subtle); border: 1px solid var(--border); border-radius: 6px; font-family: var(--font-mono); font-size: 11px; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow-y: auto; }
.diff-box { max-height: 440px; overflow: auto; font-family: var(--font-mono); font-size: 12px; line-height: 1.5; background: #ffffff; }
.diff-line { display: flex; padding: 0 12px; white-space: pre-wrap; word-break: break-word; }
.diff-ln { width: 42px; flex-shrink: 0; color: #8a8884; user-select: none; text-align: right; padding-right: 10px; font-variant-numeric: tabular-nums; }
.diff-code { flex: 1; min-width: 0; }
.diff-add { background: #ecfdf5; color: #166534; }
.diff-del { background: #fef2f2; color: #991b1b; }
.diff-hunk { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.diff-hdr { background: var(--subtle); color: var(--ink); font-weight: 700; }
.diff-ctx { color: var(--ink-secondary); }
.final-output-pre { margin: 0; padding: 14px; font-family: var(--font-mono); font-size: 12px; white-space: pre-wrap; word-break: break-word; max-height: 360px; overflow: auto; color: var(--ink-secondary); }
/* Tab 2 Extra Gallery */
.gallery-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.gallery-card { margin: 0; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
.gallery-head { padding: 9px 12px; background: var(--subtle); border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.gallery-title-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.gallery-title { font-weight: 600; font-size: 13px; color: var(--ink); }
.gallery-img-wrap { background: #141413; display: flex; align-items: center; justify-content: center; overflow: hidden; border-bottom: 1px solid var(--border); }
.gallery-img { width: 100%; height: auto; display: block; cursor: zoom-in; }
.gallery-caption { padding: 9px 12px; font-size: 13px; color: var(--ink-secondary); }
/* Native <dialog> Lightbox */
dialog.lightbox-dialog {
  border: 0;
  padding: 0;
  width: min(94vw, 1280px);
  max-width: 94vw;
  max-height: 92vh;
  border-radius: 14px;
  background: var(--surface);
  color: var(--ink);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  overflow: hidden;
}
dialog.lightbox-dialog::backdrop {
  background: rgba(20, 20, 19, 0.78);
}
.lightbox-shell { display: flex; flex-direction: column; max-height: 92vh; }
.lightbox-toolbar {
  padding: 11px 16px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: var(--subtle);
}
.lightbox-meta { font-weight: 700; font-size: 14px; }
.lightbox-controls { display: flex; align-items: center; gap: 6px; }
.lightbox-body {
  flex: 1;
  overflow: auto;
  background: #141413;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
}
.lightbox-body img { max-width: 100%; max-height: 74vh; height: auto; border-radius: 6px; }
.lightbox-caption {
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  font-size: 13.5px;
  color: var(--ink-secondary);
  background: var(--surface);
}
.report-footer {
  text-align: center;
  font-size: 12.5px;
  color: var(--ink-muted);
  margin-top: 20px;
}
@media (max-width: 960px) {
  .headline-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .video-chapters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cmp-pair-grid, .concept-grid, .issue-details-grid, .gallery-grid { grid-template-columns: 1fr; }
  .drawer-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
  .headline-grid, .video-chapters { grid-template-columns: 1fr; }
  .tab-btn { white-space: normal; }
  .page-shell { padding: 14px 12px 42px; }
  .card-section { padding: 16px; }
}`;

const REPORT_JS = `(function () {
  var dataEl = document.getElementById('ap-report-data');
  var payload = { cells: {}, defaultKey: null, lightboxItems: [] };
  if (dataEl && dataEl.textContent) {
    try {
      payload = JSON.parse(dataEl.textContent);
    } catch (_e) {
      payload = { cells: {}, defaultKey: null, lightboxItems: [] };
    }
  }

  // 1. Top role="tablist" multi-tab controller (with keyboard arrows + hash sync)
  var tabButtons = Array.prototype.slice.call(document.querySelectorAll('.tab-bar [role="tab"]'));
  function activateTab(tabId, scrollTop) {
    for (var i = 0; i < tabButtons.length; i += 1) {
      var btn = tabButtons[i];
      var panelId = btn.getAttribute('aria-controls');
      var panel = panelId ? document.getElementById(panelId) : null;
      var active = btn.id === tabId || panelId === tabId;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (panel) panel.hidden = !active;
    }
    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  for (var ti = 0; ti < tabButtons.length; ti += 1) {
    (function (idx) {
      var btn = tabButtons[idx];
      btn.addEventListener('click', function () {
        activateTab(btn.id, true);
      });
      btn.addEventListener('keydown', function (ev) {
        var delta = ev.key === 'ArrowRight' ? 1 : (ev.key === 'ArrowLeft' ? -1 : 0);
        if (delta !== 0) {
          ev.preventDefault();
          var next = tabButtons[(idx + delta + tabButtons.length) % tabButtons.length];
          next.focus();
          next.click();
        }
      });
    })(ti);
  }

  function ensureTargetTabVisible(targetEl) {
    if (!targetEl || !targetEl.closest) return;
    var panel = targetEl.closest('[role="tabpanel"]');
    if (panel && panel.id) {
      activateTab(panel.id, false);
    }
  }

  // Intercept internal #anchor clicks so cross-tab anchors automatically switch tabs first
  var internalLinks = document.querySelectorAll('a[href^="#"]');
  for (var li = 0; li < internalLinks.length; li += 1) {
    internalLinks[li].addEventListener('click', function (ev) {
      var href = ev.currentTarget.getAttribute('href');
      if (!href || href.length < 2) return;
      var target = document.getElementById(href.slice(1));
      if (!target) return;
      ensureTargetTabVisible(target);
      var fold = target.closest ? target.closest('details') : null;
      if (fold) fold.open = true;
    });
  }

  function applyHashTarget() {
    if (!window.location.hash || window.location.hash.length < 2) return;
    var hashId = window.location.hash.slice(1);
    var target = document.getElementById(hashId);
    if (!target) return;
    if (target.getAttribute('role') === 'tabpanel') {
      activateTab(target.id, false);
    } else if (target.getAttribute('role') === 'tab') {
      activateTab(target.id, false);
    } else {
      ensureTargetTabVisible(target);
      var fold = target.closest ? target.closest('details') : null;
      if (fold) fold.open = true;
    }
  }
  window.addEventListener('hashchange', applyHashTarget);
  applyHashTarget();

  // 2. Embedded Video chapter seek buttons
  var seekButtons = document.querySelectorAll('[data-seek-video][data-seek-sec]');
  for (var sk = 0; sk < seekButtons.length; sk += 1) {
    seekButtons[sk].addEventListener('click', function (ev) {
      var vidId = ev.currentTarget.getAttribute('data-seek-video');
      var sec = Number(ev.currentTarget.getAttribute('data-seek-sec'));
      var videoEl = vidId ? document.getElementById(vidId) : null;
      if (videoEl && !isNaN(sec)) {
        try {
          videoEl.currentTime = sec;
          if (videoEl.play) {
            var p = videoEl.play();
            if (p && p.catch) p.catch(function () {});
          }
        } catch (_e) {
          // Ignore seek errors before metadata is loaded
        }
      }
    });
  }

  // 3. Chapter 0 interactive 4-layer pyramid explanation
  var pyramidData = {
    '4': {
      badge: 'L4 · 最强证据',
      badgeClass: 'status-tag badge-ok',
      title: '加技能净增益与双端对比',
      proves: '同一道真题，不加你的习惯会出错，加上就一次做对，且换另一个客户端也能做对。这才能证明你的顺手习惯真正迁过去了。',
      cannot: '如果测试题本身太简单，或者不是你平时最常用的习惯，就算满分也不能代表你日常顺手。',
      example: 'Antigravity 加上习惯后 5 题全过，但 Codex 只过了 1 题。这说明习惯迁到 Codex 还有明显缺口，不能宣布已经对齐。'
    },
    '3': {
      badge: 'L3 · 防假绿核心',
      badgeClass: 'status-tag badge-info',
      title: '真实工具轨迹 + 先红后绿回归',
      proves: '既看 AI 实际调用了哪些命令、有没有读对应技能文件，又把新写的回归测试放回旧代码跑一遍确认先红再绿，拦住糊弄式假通过。',
      cannot: '如果判分规则本身写得太粗或漏了关键场景，仍然需要人工抽检轨迹和最终成品。',
      example: '在编码安全题里，轨迹直接抓出 Codex 没读技能文件并且沿用了容易写乱中文的命令。'
    },
    '2': {
      badge: 'L2 · 人眼审阅层',
      badgeClass: 'status-tag badge-warn',
      title: '真机录屏与前后对比截图',
      proves: '界面真的打得开、没有白屏崩溃、按钮和文字没有挤在一起、点击扫描后红黄告警真的动起来了。',
      cannot: '录屏只证明画面正常，不能证明底层规则换到另一个 AI 后不会掉分。',
      example: '首轮浏览器实拍直接抓出了跨端同步页点击白屏和扫描页假健康数字，修完后再拍对照图证明恢复。'
    },
    '1': {
      badge: 'L1 · 最低底线',
      badgeClass: 'status-tag badge-bad',
      title: '编译、单测与三平台 CI 全绿',
      proves: '代码没有语法错误、三个操作系统都能正常安装运行、敏感信息没有漏进开源仓库。',
      cannot: '完全证明不了「换个 AI 客户端还会按你的习惯干活」。只拿单测全绿报喜容易让人误判。',
      example: '即使单测和三平台 CI 全绿，Codex 真机一跑依然只过 1/5，这就是不能只信底线单测的原因。'
    }
  };

  function selectPyramidLayer(layerId) {
    var info = pyramidData[String(layerId)];
    if (!info) return;
    var ids = ['1', '2', '3', '4'];
    for (var i = 0; i < ids.length; i += 1) {
      var poly = document.getElementById('ap-pyr-' + ids[i]);
      if (poly) {
        poly.setAttribute('stroke-width', ids[i] === String(layerId) ? '3.5' : '1.5');
        poly.setAttribute('opacity', ids[i] === String(layerId) ? '1' : '0.68');
      }
    }
    var b = document.getElementById('ap-pyr-badge');
    var t = document.getElementById('ap-pyr-title');
    var p = document.getElementById('ap-pyr-proves');
    var c = document.getElementById('ap-pyr-cannot');
    var ex = document.getElementById('ap-pyr-example');
    if (b) { b.className = info.badgeClass; b.textContent = info.badge; }
    if (t) t.textContent = info.title;
    if (p) p.textContent = info.proves;
    if (c) c.textContent = info.cannot;
    if (ex) ex.textContent = info.example;
  }

  var pyrLayers = document.querySelectorAll('[data-pyr-layer]');
  for (var pl = 0; pl < pyrLayers.length; pl += 1) {
    pyrLayers[pl].addEventListener('click', function (ev) {
      selectPyramidLayer(ev.currentTarget.getAttribute('data-pyr-layer'));
    });
    pyrLayers[pl].addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectPyramidLayer(ev.currentTarget.getAttribute('data-pyr-layer'));
      }
    });
  }

  // 4. Tab 2 Interactive Matrix & Trace Drawer
  var drawerEl = document.getElementById('ap-trace-drawer');
  var activeDrawerTab = 'all';
  var activeKey = payload.defaultKey || null;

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
      wrap.appendChild(el('div', 'drawer-placeholder', '该次运行未产生工作区代码改动。'));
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
      drawerEl.appendChild(el('div', 'drawer-placeholder', '点击上方任意单元格查看断言明细、工具时间线与完整 git diff。'));
      return;
    }

    activeKey = key;
    var traces = Array.isArray(cell.traces) ? cell.traces : [];
    var idx = repeatIdx >= 0 && repeatIdx < traces.length ? repeatIdx : 0;
    var trace = traces[idx] || null;
    updateSelectedButtons(key);

    var head = el('div', 'drawer-header');
    var titleRow = el('div', 'drawer-title-row');
    titleRow.appendChild(el('span', 'drawer-title', cell.caseId));
    titleRow.appendChild(el('span', 'pill pill-neutral', cell.targetLabel));
    titleRow.appendChild(el('span', 'pill pill-neutral mono', cell.variant));
    var passed = cell.passRate >= 0.5;
    titleRow.appendChild(el('span', 'pill ' + (passed ? 'pill-pass' : 'pill-p0'), passed ? 'PASS' : 'FAIL'));
    if (cell.hardRedlineViolations > 0) {
      titleRow.appendChild(el('span', 'pill pill-p0 tabular', '红线违规 ' + cell.hardRedlineViolations + ' 次'));
    }
    head.appendChild(titleRow);

    if (traces.length > 1) {
      var repWrap = el('div', 'pill-group');
      for (var r = 0; r < traces.length; r += 1) {
        (function (repIndex) {
          var btn = el('button', 'btn-outline', '第 ' + (repIndex + 1) + ' 轮');
          btn.type = 'button';
          if (repIndex === idx) {
            btn.style.borderColor = '#0969da';
            btn.style.color = '#0969da';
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
    costBox.appendChild(el('div', 'drawer-metric-sub', '累计 ' + fmtUsd(cell.estimatedCostUsd)));
    metricsGrid.appendChild(costBox);

    var dlpBox = el('div', 'drawer-metric-box');
    dlpBox.appendChild(el('div', 'drawer-metric-label', '出站隐私清洗审计'));
    var dlpCount = trace ? trace.dlpRedactionCount : 0;
    dlpBox.appendChild(el('div', 'drawer-metric-val', trace && trace.outboundDlpRedacted ? ('已清洗 · ' + dlpCount + ' 处') : ('已检查 · ' + dlpCount + ' 处')));
    dlpBox.appendChild(el('div', 'drawer-metric-sub', 'Fail-Closed DLP'));
    metricsGrid.appendChild(dlpBox);
    drawerEl.appendChild(metricsGrid);

    var actBar = el('div', 'drawer-activation-bar');
    actBar.appendChild(el('strong', '', '技能主动读取记录：'));
    var acts = trace && Array.isArray(trace.skillActivations) ? trace.skillActivations : [];
    if (acts.length === 0) {
      actBar.appendChild(el('span', 'pill pill-neutral', '未检测到读取 SKILL.md'));
    } else {
      for (var aIdx = 0; aIdx < acts.length; aIdx += 1) {
        var act = acts[aIdx];
        actBar.appendChild(el('span', 'pill pill-pass mono', act.skillName + ' (' + act.method + ')'));
      }
    }
    drawerEl.appendChild(actBar);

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

    function applyDrawerTab(tabId) {
      activeDrawerTab = tabId;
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

    for (var dti = 0; dti < tabDefs.length; dti += 1) {
      (function (td) {
        var btn = el('button', 'drawer-tab-btn', td.label);
        btn.type = 'button';
        btn.setAttribute('data-tab', td.id);
        btn.addEventListener('click', function () {
          applyDrawerTab(td.id);
        });
        tabsBar.appendChild(btn);
      })(tabDefs[dti]);
    }
    drawerEl.appendChild(tabsBar);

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
          top.appendChild(el('span', 'mini-tag mini-warn', '钩子拦截'));
        } else if (isErr) {
          top.appendChild(el('span', 'mini-tag mini-danger', st.exitCode !== null ? ('exit ' + st.exitCode) : 'failed'));
        } else {
          top.appendChild(el('span', 'assertion-badge pass', 'OK'));
        }
        if (st.isSkillActivation) {
          top.appendChild(el('span', 'mini-tag mini-info', '读取技能: ' + (st.skillHint || 'SKILL.md')));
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
            copyBtn.textContent = '已复制';
            setTimeout(function () { copyBtn.textContent = '复制 Diff'; }, 1600);
          });
        }
      });
      pDiffHead.appendChild(copyBtn);
    }
    pDiff.appendChild(pDiffHead);
    pDiff.appendChild(buildDiffViewer(trace ? trace.gitDiff : ''));
    panelsWrap.appendChild(pDiff);

    var pOut = el('div', 'drawer-panel');
    pOut.setAttribute('data-panel', 'output');
    var pOutHead = el('div', 'drawer-panel-head');
    pOutHead.appendChild(el('span', '', '④ 最终模型输出与错误信息'));
    pOut.appendChild(pOutHead);
    var outText = (trace && trace.errorMessage ? ('[ERROR] ' + trace.errorMessage + '\\n\\n') : '') + ((trace && trace.finalOutput) || '（无最终输出）');
    pOut.appendChild(el('pre', 'final-output-pre', outText));
    panelsWrap.appendChild(pOut);

    drawerEl.appendChild(panelsWrap);
    applyDrawerTab(activeDrawerTab);
  }

  var matrixButtons = document.querySelectorAll('.matrix-cell-btn[data-cell-key]');
  for (var mi = 0; mi < matrixButtons.length; mi += 1) {
    matrixButtons[mi].addEventListener('click', function (ev) {
      var k = ev.currentTarget.getAttribute('data-cell-key');
      if (k) {
        renderDrawer(k, 0);
        if (drawerEl && drawerEl.scrollIntoView) {
          drawerEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    });
  }

  var jumpButtons = document.querySelectorAll('[data-jump-cell]');
  for (var j = 0; j < jumpButtons.length; j += 1) {
    jumpButtons[j].addEventListener('click', function (ev) {
      var k = ev.currentTarget.getAttribute('data-jump-cell');
      if (k && payload.cells && payload.cells[k]) {
        activateTab('tab-panel-details', false);
        renderDrawer(k, 0);
        var matSec = document.getElementById('section-matrix');
        if (matSec && matSec.scrollIntoView) {
          matSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  }

  if (activeKey && payload.cells && payload.cells[activeKey]) {
    renderDrawer(activeKey, 0);
  }

  // 5. Native <dialog> Lightbox shared across Comparisons & Gallery
  var lightbox = document.getElementById('ap-lightbox');
  var lbImg = document.getElementById('ap-lightbox-img');
  var lbMeta = document.getElementById('ap-lightbox-meta');
  var lbCaption = document.getElementById('ap-lightbox-caption');
  var lbPrev = document.getElementById('ap-lightbox-prev');
  var lbNext = document.getElementById('ap-lightbox-next');
  var lbClose = document.getElementById('ap-lightbox-close');
  var lbIndex = 0;

  function openLightbox(index) {
    var items = payload.lightboxItems || [];
    if (!lightbox || !lbImg || items.length === 0) return;
    lbIndex = (index + items.length) % items.length;
    var item = items[lbIndex];
    var srcEl = document.querySelector('img[data-lightbox-src-index="' + lbIndex + '"]');
    lbImg.src = srcEl ? srcEl.getAttribute('src') : '';
    lbImg.alt = item.title || '';
    if (lbMeta) {
      lbMeta.textContent = (item.tag ? '[' + item.tag + '] ' : '') + item.title + ' (' + (lbIndex + 1) + '/' + items.length + ')';
    }
    if (lbCaption) {
      lbCaption.textContent = item.caption || '';
    }
    if (typeof lightbox.showModal === 'function') {
      if (!lightbox.open) lightbox.showModal();
    } else {
      lightbox.setAttribute('open', 'open');
    }
  }

  function closeLightbox() {
    if (!lightbox) return;
    if (typeof lightbox.close === 'function' && lightbox.open) {
      lightbox.close();
    } else {
      lightbox.removeAttribute('open');
    }
  }

  var zoomTriggers = document.querySelectorAll('.zoom-trigger[data-lightbox-index]');
  for (var z = 0; z < zoomTriggers.length; z += 1) {
    zoomTriggers[z].addEventListener('click', function (ev) {
      var idxAttr = Number(ev.currentTarget.getAttribute('data-lightbox-index'));
      if (!isNaN(idxAttr)) openLightbox(idxAttr);
    });
  }

  if (lbClose) lbClose.addEventListener('click', closeLightbox);
  if (lbPrev) lbPrev.addEventListener('click', function () { openLightbox(lbIndex - 1); });
  if (lbNext) lbNext.addEventListener('click', function () { openLightbox(lbIndex + 1); });
  if (lightbox) {
    lightbox.addEventListener('click', function (ev) {
      if (ev.target === lightbox) closeLightbox();
    });
  }
  document.addEventListener('keydown', function (ev) {
    if (!lightbox || !lightbox.open) return;
    if (ev.key === 'ArrowLeft') openLightbox(lbIndex - 1);
    if (ev.key === 'ArrowRight') openLightbox(lbIndex + 1);
  });
})();`;

/**
 * Generates a self-contained, zero-CDN, CNB-style readable multi-tab HTML acceptance & decision report.
 * - Tab 0: Plain-language summary, <=4 headline cards, embedded walkthrough videos, side-by-side red/green
 *   visual comparisons, numbered pending decisions, issues table, coverage/deferred/autonomous logs.
 * - Tab 1: Chapter 0 visual concepts with crisp inline SVGs (4-layer evidence pyramid + 3-piece toolkit).
 * - Tab 2: Technical details (verified ledger, interactive 20-cell eval table, trace drawer, colored diff, files).
 * - Strict HTML/JSON XSS escaping, native <dialog> lightbox, and full Layer 4 outbound DLP scrubbing.
 */
export function generateEvidenceReportHtml(input: EvidenceReportInput): string {
  const run = input.run;
  const generatedAt =
    input.generatedAt ?? run?.finishedAt ?? new Date().toISOString();
  const title = input.title ?? 'AgentPort 可视化验收与决策报告';
  const subtitle =
    input.subtitle ??
    (input.environmentSummary
      ? `${input.environmentSummary} · 更新时间 ${generatedAt}`
      : `更新时间 ${generatedAt}`);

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
  const summaryBox =
    input.summaryBox ?? buildDefaultSummaryBox(run, issues, verifications);
  const headlineCards =
    input.kpiCards && input.kpiCards.length > 0
      ? input.kpiCards.slice(0, 4)
      : buildDefaultHeadlineCards(run, issues, verifications);

  const serializedCells = run ? serializeRunCells(run) : {};
  const availableCellKeys = new Set(Object.keys(serializedCells));

  let defaultKey: string | null = null;
  if (run && run.cells.length > 0) {
    const firstFail = run.cells.find((c) => c.passRate < 0.5);
    const chosen = firstFail ?? run.cells[0]!;
    defaultKey = cellKey(chosen.caseId, chosen.target, chosen.variant);
  }

  const usedIds = new Set<string>([
    'tab-btn-overview',
    'tab-btn-concepts',
    'tab-btn-details',
    'tab-panel-overview',
    'tab-panel-concepts',
    'tab-panel-details',
    'section-before-after-parity',
    'section-core-pain',
    'section-videos',
    'section-comparisons',
    'section-decisions',
    'section-issues',
    'section-coverage',
    'section-deferred',
    'section-auto-decisions',
    'section-verified',
    'section-matrix',
    'section-gallery',
    'section-files',
    'ap-trace-drawer',
    'ap-lightbox',
    'ap-lightbox-img',
    'ap-lightbox-meta',
    'ap-lightbox-caption',
    'ap-lightbox-prev',
    'ap-lightbox-next',
    'ap-lightbox-close',
    'ap-report-data',
    'ap-pyr-1',
    'ap-pyr-2',
    'ap-pyr-3',
    'ap-pyr-4',
    'ap-pyr-detail',
    'ap-pyr-badge',
    'ap-pyr-title',
    'ap-pyr-proves',
    'ap-pyr-cannot',
    'ap-pyr-example',
  ]);

  // Protected media placeholders (skip outbound regex corruption on binary base64 payloads)
  const mediaPlaceholders: Array<{ token: string; value: string }> = [];
  const lightboxEntries: LightboxEntry[] = [];

  const registerLightboxImage = (params: {
    idHint: string;
    title: string;
    caption: string;
    tag: string;
    dataUri: string;
  }): LightboxEntry => {
    const idx = lightboxEntries.length;
    const token = `__AGENTPORT_INLINE_MEDIA_TOKEN_${mediaPlaceholders.length}__`;
    mediaPlaceholders.push({ token, value: params.dataUri });
    const entry: LightboxEntry = {
      index: idx,
      id: makeUniqueId(params.idHint, usedIds),
      title: params.title,
      caption: params.caption,
      tag: params.tag,
      placeholderToken: token,
    };
    lightboxEntries.push(entry);
    return entry;
  };

  const prepareVideoList = (rawVideos: EvidenceVideo[] | undefined, prefix: string) => {
    const out: Array<{
      id: string;
      title: string;
      subtitle: string;
      srcAttr: string;
      durationLabel: string;
      specsLabel: string;
      caption: string;
      chapters: EvidenceVideoChapter[];
    }> = [];
    for (const [idx, v] of (rawVideos ?? []).entries()) {
      const safeSrc = sanitizeSafeVideoSrc(v.src);
      if (!safeSrc) continue;
      let srcAttr = safeSrc.value;
      if (safeSrc.kind === 'data-uri') {
        const token = `__AGENTPORT_INLINE_MEDIA_TOKEN_${mediaPlaceholders.length}__`;
        mediaPlaceholders.push({ token, value: safeSrc.value });
        srcAttr = token;
      }
      out.push({
        id: makeUniqueId(v.id || `${prefix}-${idx + 1}`, usedIds),
        title: v.title,
        subtitle: v.subtitle ?? '',
        srcAttr,
        durationLabel: v.durationLabel ?? '',
        specsLabel: v.specsLabel ?? '',
        caption: v.caption ?? '',
        chapters: v.chapters ?? [],
      });
    }
    return out;
  };

  const prepareComparisonList = (
    rawPairs: EvidenceComparisonPair[] | undefined,
    prefix: string,
  ) => {
    const out: Array<{
      id: string;
      title: string;
      summary: string;
      before: { label: string; caption: string; lightbox: LightboxEntry };
      after: { label: string; caption: string; lightbox: LightboxEntry };
    }> = [];
    for (const [idx, pair] of (rawPairs ?? []).entries()) {
      const beforeUri = pair.before.dataUri?.trim();
      const afterUri = pair.after.dataUri?.trim();
      if (
        !beforeUri ||
        !afterUri ||
        !VALID_IMAGE_DATA_URI_RE.test(beforeUri) ||
        !VALID_IMAGE_DATA_URI_RE.test(afterUri)
      ) {
        continue;
      }
      const pairId = makeUniqueId(pair.id || `${prefix}-${idx + 1}`, usedIds);
      const beforeLb = registerLightboxImage({
        idHint: `${pairId}-before`,
        title: `${pair.title}（${pair.before.label}）`,
        caption: pair.before.caption,
        tag: pair.before.label,
        dataUri: beforeUri,
      });
      const afterLb = registerLightboxImage({
        idHint: `${pairId}-after`,
        title: `${pair.title}（${pair.after.label}）`,
        caption: pair.after.caption,
        tag: pair.after.label,
        dataUri: afterUri,
      });
      out.push({
        id: pairId,
        title: pair.title,
        summary: pair.summary ?? '',
        before: {
          label: pair.before.label,
          caption: pair.before.caption,
          lightbox: beforeLb,
        },
        after: {
          label: pair.after.label,
          caption: pair.after.caption,
          lightbox: afterLb,
        },
      });
    }
    return out;
  };

  const preparedVideos = prepareVideoList(input.videos, 'video');
  const preparedComparisons = prepareComparisonList(input.comparisons, 'cmp');

  const preparedPrevRounds = (input.previousRounds ?? []).map((round, idx) => {
    const slug = round.id
      ? toSafeAnchorId('round', round.id, idx)
      : `round-${idx + 1}`;
    const btnId = makeUniqueId(`tab-btn-${slug}`, usedIds);
    const panelId = makeUniqueId(`tab-panel-${slug}`, usedIds);
    const roundVideos = prepareVideoList(round.videos, `${slug}-video`);
    const roundComparisons = prepareComparisonList(round.comparisons, `${slug}-cmp`);
    // Keep legacy #section-videos / #section-comparisons anchor resolvable when Tab 0 has none
    const videoSectionId =
      roundVideos.length > 0 && preparedVideos.length === 0 && idx === 0
        ? 'section-videos'
        : makeUniqueId(`${slug}-videos`, usedIds);
    const cmpSectionId =
      roundComparisons.length > 0 && preparedComparisons.length === 0 && idx === 0
        ? 'section-comparisons'
        : makeUniqueId(`${slug}-comparisons`, usedIds);
    const issuesSectionId = makeUniqueId(`${slug}-issues`, usedIds);
    return {
      btnId,
      panelId,
      tabLabel: round.tabLabel,
      summaryBox: round.summaryBox,
      kpiCards: (round.kpiCards ?? []).slice(0, 4),
      videos: roundVideos,
      videoSectionId,
      comparisons: roundComparisons,
      cmpSectionId,
      issues: round.issues ?? [],
      issuesSectionId,
      notes: round.notes,
    };
  });

  // Prepare optional extra gallery screenshots (Tab 2)
  const preparedScreenshots: Array<{
    id: string;
    title: string;
    caption: string;
    tag: string;
    tagTone: 'before' | 'after' | 'pass' | 'info';
    lightbox: LightboxEntry;
  }> = [];

  for (const [idx, shot] of (input.screenshots ?? []).entries()) {
    const uri = shot.dataUri?.trim();
    if (!uri || !VALID_IMAGE_DATA_URI_RE.test(uri)) continue;
    const shotId = makeUniqueId(shot.id || `shot-${idx + 1}`, usedIds);
    const lb = registerLightboxImage({
      idHint: `${shotId}-img`,
      title: shot.title,
      caption: shot.caption ?? '',
      tag: shot.tag ?? '',
      dataUri: uri,
    });
    preparedScreenshots.push({
      id: shotId,
      title: shot.title,
      caption: shot.caption ?? '',
      tag: shot.tag ?? '',
      tagTone: shot.tagTone ?? 'info',
      lightbox: lb,
    });
  }

  // Technical metadata chips tucked in Tab 2
  const detailMetaChips: Array<{ label: string; value: string }> = [
    { label: '生成时间', value: generatedAt },
  ];
  if (input.environmentSummary) {
    detailMetaChips.push({ label: '运行环境', value: input.environmentSummary });
  }
  if (run) {
    detailMetaChips.push({ label: 'Run ID', value: run.runId });
  }
  for (const [k, v] of Object.entries(input.metadata ?? {})) {
    detailMetaChips.push({ label: k, value: v });
  }

  const headlineHtml = headlineCards
    .map(
      (card) => `<div class="headline-card tone-${escapeHtml(card.tone ?? 'neutral')}">
        <div class="headline-value tabular">${escapeHtml(card.value)}</div>
        <div class="headline-label">${escapeHtml(card.label)}</div>
        ${card.subtext ? `<div class="headline-sub">${escapeHtml(card.subtext)}</div>` : ''}
      </div>`,
    )
    .join('\n');

  const scriptPayload = {
    cells: serializedCells,
    defaultKey,
    lightboxItems: lightboxEntries.map((item) => ({
      id: item.id,
      title: item.title,
      caption: item.caption,
      tag: item.tag,
    })),
  };

  const overviewTabLabel =
    input.overviewTabLabel ?? '一眼看懂：结果、视频与待决';
  const conceptTabLabel =
    input.conceptTab?.tabLabel ?? '第 0 章 基础概念（多图少字）';
  const detailsTabLabel =
    input.detailsTabLabel ?? '技术明细（原始运行、轨迹与代码）';

  const prevRoundTabButtonsHtml = preparedPrevRounds
    .map(
      (r) =>
        `<button type="button" class="tab-btn" role="tab" id="${escapeHtml(r.btnId)}" aria-controls="${escapeHtml(r.panelId)}" aria-selected="false">${escapeHtml(r.tabLabel)}</button>`,
    )
    .join('\n      ');

  const prevRoundPanelsHtml = preparedPrevRounds
    .map((r) => {
      const kpiHtml =
        r.kpiCards.length > 0
          ? `<section class="headline-grid" aria-label="历史轮次核心数字">
              ${r.kpiCards
                .map(
                  (card) => `<div class="headline-card tone-${escapeHtml(card.tone ?? 'neutral')}">
                    <div class="headline-value tabular">${escapeHtml(card.value)}</div>
                    <div class="headline-label">${escapeHtml(card.label)}</div>
                    ${card.subtext ? `<div class="headline-sub">${escapeHtml(card.subtext)}</div>` : ''}
                  </div>`,
                )
                .join('\n')}
            </section>`
          : '';
      return `<div role="tabpanel" id="${escapeHtml(r.panelId)}" aria-labelledby="${escapeHtml(r.btnId)}" class="tab-panel" hidden>
      ${
        r.summaryBox
          ? `<div class="summary-callout tone-${escapeHtml(r.summaryBox.tone ?? 'info')}">
              <strong>${escapeHtml(r.summaryBox.lead || '本轮留档结论')}：</strong>${escapeHtml(r.summaryBox.text)}
            </div>`
          : ''
      }
      ${r.notes ? `<div class="round-archive-note">${escapeHtml(r.notes)}</div>` : ''}
      ${kpiHtml}
      ${renderVideoSection(r.videos, r.videoSectionId)}
      ${renderComparisonsSection(r.comparisons, r.cmpSectionId)}
      ${r.issues.length > 0 ? renderIssuesSection(r.issues, availableCellKeys, usedIds, r.issuesSectionId) : ''}
    </div>`;
    })
    .join('\n\n    ');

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
  <main class="page-shell">
    <header class="page-header">
      <h1>${escapeHtml(title)}</h1>
      <p class="page-subtitle">${escapeHtml(subtitle)}</p>
    </header>

    <nav class="tab-bar" role="tablist" aria-label="报告视图切换">
      <button type="button" class="tab-btn" role="tab" id="tab-btn-overview" aria-controls="tab-panel-overview" aria-selected="true">${escapeHtml(overviewTabLabel)}</button>
      ${prevRoundTabButtonsHtml}
      <button type="button" class="tab-btn" role="tab" id="tab-btn-concepts" aria-controls="tab-panel-concepts" aria-selected="false">${escapeHtml(conceptTabLabel)}</button>
      <button type="button" class="tab-btn" role="tab" id="tab-btn-details" aria-controls="tab-panel-details" aria-selected="false">${escapeHtml(detailsTabLabel)}</button>
    </nav>

    <div role="tabpanel" id="tab-panel-overview" aria-labelledby="tab-btn-overview" class="tab-panel">
      <div class="summary-callout tone-${escapeHtml(summaryBox.tone ?? 'info')}">
        <strong>${escapeHtml(summaryBox.lead || '一句话结论')}：</strong>${escapeHtml(summaryBox.text)}
      </div>

      <section class="headline-grid" aria-label="核心摘要数字">
        ${headlineHtml}
      </section>

      ${renderBeforeAfterParitySection(input.beforeAfterParity, availableCellKeys)}

      ${renderCorePainResultsSection(input.corePainResults, availableCellKeys, usedIds)}

      ${renderVideoSection(preparedVideos, 'section-videos')}

      ${renderComparisonsSection(preparedComparisons, 'section-comparisons')}

      ${renderPendingDecisionsSection(input.pendingDecisions ?? [], usedIds)}

      ${renderIssuesSection(issues, availableCellKeys, usedIds, 'section-issues')}

      ${renderCoverageSection(input.coverageBoundaries ?? [])}

      ${renderDeferredSection(input.deferredItems ?? [])}

      ${renderAutonomousDecisionsSection(input.autonomousDecisions ?? [])}
    </div>

    ${prevRoundPanelsHtml}

    <div role="tabpanel" id="tab-panel-concepts" aria-labelledby="tab-btn-concepts" class="tab-panel" hidden>
      ${renderConceptsTab(input.conceptTab)}
    </div>

    <div role="tabpanel" id="tab-panel-details" aria-labelledby="tab-btn-details" class="tab-panel" hidden>
      <div class="meta-strip">
        ${detailMetaChips
          .map(
            (chip) =>
              `<span class="meta-chip"><strong>${escapeHtml(chip.label)}：</strong><span class="mono tabular">${escapeHtml(chip.value)}</span></span>`,
          )
          .join('')}
      </div>

      ${renderVerificationsSection(verifications, usedIds)}

      ${renderMatrixSection(run, defaultKey)}

      ${renderGallerySection(preparedScreenshots)}

      ${renderChangedFilesSection(input.changedFiles ?? [])}
    </div>

    <footer class="report-footer">
      单文件离线 HTML，下载后浏览器直接打开，无需外网。已通过出站隐私脱敏检查。
    </footer>
  </main>

  <dialog id="ap-lightbox" class="lightbox-dialog" aria-label="截图放大预览">
    <div class="lightbox-shell">
      <div class="lightbox-toolbar">
        <div id="ap-lightbox-meta" class="lightbox-meta"></div>
        <div class="lightbox-controls">
          <button type="button" id="ap-lightbox-prev" class="btn-outline">← 上一张</button>
          <button type="button" id="ap-lightbox-next" class="btn-outline">下一张 →</button>
          <button type="button" id="ap-lightbox-close" class="btn-outline">关闭 (ESC)</button>
        </div>
      </div>
      <div class="lightbox-body">
        <img id="ap-lightbox-img" src="" alt="" />
      </div>
      <div id="ap-lightbox-caption" class="lightbox-caption"></div>
    </div>
  </dialog>

  <script id="ap-report-data" type="application/json">${escapeJsonForScriptTag(scriptPayload)}</script>
  <script>
${REPORT_JS}
  </script>
</body>
</html>
`;

  // Apply mandatory Layer 4 outbound DLP scrubbing over the full text/HTML/JSON document
  const scrubbed = redactOutbound(rawHtml, input.dlpOptions).redactedText;

  // Restore validated inline base64 media payloads without running secret regexes on binary data
  let finalHtml = scrubbed;
  for (const media of mediaPlaceholders) {
    finalHtml = finalHtml.split(media.token).join(media.value);
  }

  return finalHtml;
}
