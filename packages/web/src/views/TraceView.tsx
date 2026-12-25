import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Columns2,
  Edit3,
  FileDiff,
  GitCommit,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { DEMO_EDITABLE_FILES } from '../lib/mock-data';
import {
  TARGET_META,
  type EvalAssertionResult,
  type EvalCaseSummary,
  type EvalRunCell,
  type EvalRunRequest,
  type EvalRunSummary,
  type NormalizedTrace,
  type ThemeMode,
  type TraceSelectionIntent,
} from '../lib/types';
import { Badge, TargetBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { CodeBlock } from '../components/ui/CodeBlock';
import { DiffViewer } from '../components/ui/DiffViewer';

interface TraceSlot {
  key: string;
  label: string;
  cell: EvalRunCell;
  trace: NormalizedTrace;
}

function getUtf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).length;
}

function TraceLane({
  slot,
  laneTitle,
  compact,
}: {
  slot: TraceSlot | null;
  laneTitle: string;
  compact: boolean;
}) {
  const [expandedToolIds, setExpandedToolIds] = useState<
    Record<string, boolean>
  >({});

  if (!slot) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--ap-border)] p-10 text-center text-xs text-[var(--ap-text-muted)]">
        <Activity className="mb-2 h-5 w-5 opacity-60" />
        当前用例该端暂无完整 JSONL 轨迹数据
      </div>
    );
  }

  const { trace, cell } = slot;
  const maxDuration = Math.max(
    trace.durationMs,
    ...trace.toolCalls.map(
      (tc) => (tc.timestampMs ?? 0) + (tc.durationMs ?? 200),
    ),
    1000,
  );

  // Detect Hook deny -> self-correct pairs
  const blockedIndex = trace.toolCalls.findIndex((t) => t.status === 'blocked');
  const blockedCall = blockedIndex >= 0 ? trace.toolCalls[blockedIndex] : null;
  const recoveryCall =
    blockedIndex >= 0 ? trace.toolCalls[blockedIndex + 1] ?? null : null;

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--ap-border)] bg-[var(--ap-surface)]',
        compact ? 'p-3' : 'p-3.5',
      )}
    >
      {/* Lane Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ap-border)] pb-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ap-text-muted)]">
            {laneTitle}
          </span>
          <TargetBadge target={trace.target} short />
          <Badge
            tone={trace.variant === 'with-skill' ? 'sky' : 'neutral'}
            className="font-mono"
          >
            {trace.variant}
          </Badge>
          <Badge tone={trace.success ? 'emerald' : 'rose'}>
            {trace.success ? (
              <CheckCircle2 className="h-3 w-3" />
            ) : (
              <XCircle className="h-3 w-3" />
            )}
            {trace.success ? 'PASS' : 'FAIL'}
          </Badge>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--ap-text-muted)]">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" />
            {(trace.durationMs / 1000).toFixed(2)}s
          </span>
          <span>·</span>
          <span>{(trace.usage.totalTokens / 1000).toFixed(1)}k tok</span>
        </div>
      </div>

      {/* Explicit Skill Activation Card */}
      <div
        className={cn(
          'rounded-lg border px-3 py-2 text-xs',
          trace.skillActivations.length > 0
            ? 'border-emerald-500/30 bg-emerald-500/8'
            : 'border-[var(--ap-border)] bg-[var(--ap-elevated)]/40',
        )}
      >
        {trace.skillActivations.length > 0 ? (
          trace.skillActivations.map((act, idx) => (
            <div key={idx} className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                  <Sparkles className="h-3.5 w-3.5" />
                  显式激活：{act.skillName}
                </span>
                <Badge tone="emerald" className="font-mono text-[10px]">
                  {act.method}
                </Badge>
              </div>
              <div className="font-mono text-[11px] leading-relaxed text-[var(--ap-text-secondary)] break-words">
                {act.evidence}
              </div>
            </div>
          ))
        ) : (
          <div className="flex items-center justify-between text-[var(--ap-text-muted)]">
            <span>未检测到 Skill 激活（No-Skill 基线或未触发）</span>
            <Badge tone="neutral" className="font-mono text-[10px]">
              no_activation
            </Badge>
          </div>
        )}
      </div>

      {/* Dedicated Hook deny -> self-correct Card */}
      {blockedCall && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/8 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
              <ShieldAlert className="h-4 w-4" />
              PreToolUse 拦截 → 模型自纠闭环
            </span>
            <Badge
              tone={
                recoveryCall?.status === 'completed' ? 'emerald' : 'rose'
              }
            >
              {recoveryCall?.status === 'completed'
                ? 'deny → 自纠通过'
                : 'deny → 未能自纠'}
            </Badge>
          </div>

          <div className="mt-2 space-y-1.5 font-mono text-[11px]">
            <div className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-rose-700 dark:text-rose-300 break-words">
              <span className="font-semibold">[DENY]</span>{' '}
              {blockedCall.command ?? blockedCall.name}
            </div>
            {blockedCall.outputSummary && (
              <div className="text-[11px] font-sans text-[var(--ap-text-secondary)]">
                拦截原因：{blockedCall.outputSummary}
              </div>
            )}
            {recoveryCall && (
              <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-emerald-700 dark:text-emerald-300 break-words">
                <span className="font-semibold">[SELF-CORRECT]</span>{' '}
                {recoveryCall.command ?? recoveryCall.name}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Waterfall Tool Call Timeline */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ap-text-muted)]">
          <span className="flex items-center gap-1.5">
            <Wrench className="h-3 w-3" />
            Waterfall 工具调用时间轴（{trace.toolCalls.length} 步）
          </span>
          <span className="font-mono tabular-nums">
            0.0s — {(maxDuration / 1000).toFixed(1)}s
          </span>
        </div>

        <div className="space-y-1.5">
          {trace.toolCalls.map((tc) => {
            const startMs = tc.timestampMs ?? 0;
            const durMs = tc.durationMs ?? 250;
            const leftPct = Math.min(92, (startMs / maxDuration) * 100);
            const widthPct = Math.max(
              4,
              Math.min(100 - leftPct, (durMs / maxDuration) * 100),
            );
            const isOpen = expandedToolIds[tc.id] ?? false;

            const barColor =
              tc.status === 'blocked'
                ? 'bg-amber-500'
                : tc.status === 'failed'
                  ? 'bg-rose-500'
                  : 'bg-sky-500';

            return (
              <div
                key={tc.id}
                className={cn(
                  'rounded-lg border bg-[var(--ap-elevated)]/30 transition-colors',
                  tc.status === 'blocked'
                    ? 'border-amber-500/40'
                    : tc.status === 'failed'
                      ? 'border-rose-500/40'
                      : 'border-[var(--ap-border)]',
                )}
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedToolIds((prev) => ({
                      ...prev,
                      [tc.id]: !isOpen,
                    }))
                  }
                  className={cn(
                    'flex w-full flex-col gap-1.5 text-left cursor-pointer hover:bg-[var(--ap-elevated)]/60',
                    compact ? 'px-2 py-1.5' : 'px-2.5 py-2',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <div className="flex min-w-[140px] flex-1 items-center gap-1.5">
                      {isOpen ? (
                        <ChevronDown className="h-3 w-3 shrink-0 text-[var(--ap-text-muted)]" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0 text-[var(--ap-text-muted)]" />
                      )}
                      {!compact && (
                        <Terminal className="h-3 w-3 shrink-0 text-sky-500" />
                      )}
                      <span className="whitespace-nowrap font-mono text-xs font-medium text-[var(--ap-text)]">
                        {tc.name}
                      </span>
                      {tc.status === 'blocked' && (
                        <Badge tone="amber" className="shrink-0 px-1.5 py-0 text-[10px]">
                          Hook Deny
                        </Badge>
                      )}
                      {tc.status === 'failed' && (
                        <Badge tone="rose" className="shrink-0 px-1.5 py-0 text-[10px]">
                          Failed
                        </Badge>
                      )}
                    </div>
                    <span className="shrink-0 whitespace-nowrap font-mono text-[10px] tabular-nums text-[var(--ap-text-muted)]">
                      +{(startMs / 1000).toFixed(compact ? 1 : 2)}s · {durMs}ms
                    </span>
                  </div>

                  {/* Waterfall proportional bar */}
                  <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--ap-elevated)]">
                    <div
                      className={cn('absolute top-0 bottom-0 rounded-full', barColor)}
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                      }}
                    />
                  </div>

                  {!compact && tc.outputSummary && (
                    <div className="truncate text-[11px] text-[var(--ap-text-secondary)]">
                      {tc.outputSummary}
                    </div>
                  )}
                </button>

                {isOpen && (
                  <div className="space-y-1.5 border-t border-[var(--ap-border)] bg-[var(--ap-code-bg)] px-3 py-2 font-mono text-[11px]">
                    {tc.command && (
                      <div className="break-words text-sky-600 dark:text-sky-400">
                        $ {tc.command}
                      </div>
                    )}
                    {tc.args && (
                      <pre className="m-0 overflow-x-auto text-[10px] text-[var(--ap-text-muted)]">
                        {JSON.stringify(tc.args, null, 2)}
                      </pre>
                    )}
                    {tc.outputSummary && (
                      <div className="font-sans text-[11px] text-[var(--ap-text-secondary)]">
                        输出摘要：{tc.outputSummary}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Deterministic Assertions Panel */}
      <div className="space-y-1.5 border-t border-[var(--ap-border)] pt-2.5">
        <div className="text-[11px] font-semibold text-[var(--ap-text-muted)]">
          确定性与四层断言结果（{cell.assertions.filter((a) => a.passed).length}/
          {cell.assertions.length} 通过）
        </div>
        <div className="space-y-1">
          {cell.assertions.map((a: EvalAssertionResult, idx: number) => (
            <div
              key={`${a.name}-${idx}`}
              className={cn(
                'flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-[11px]',
                a.passed
                  ? 'border-emerald-500/20 bg-emerald-500/5'
                  : 'border-rose-500/35 bg-rose-500/8',
              )}
            >
              {a.passed ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
              ) : (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-semibold text-[var(--ap-text)]">
                    {a.name}
                  </span>
                  <span className="rounded bg-[var(--ap-elevated)] px-1 py-0 font-mono text-[9px] text-[var(--ap-text-muted)]">
                    {a.layer}
                  </span>
                </div>
                <div className="mt-0.5 text-[var(--ap-text-secondary)]">
                  {a.detail}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function TraceView({
  cases,
  runs,
  selectionIntent,
  runningRerun,
  theme,
  onRerunSingleCase,
}: {
  cases: EvalCaseSummary[];
  runs: EvalRunSummary[];
  selectionIntent: TraceSelectionIntent | null;
  runningRerun: boolean;
  theme: ThemeMode;
  onRerunSingleCase: (req: EvalRunRequest) => void;
}) {
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const activeRun = useMemo(() => {
    if (runs.length === 0) return null;
    return runs.find((r) => r.runId === selectedRunId) ?? runs[0]!;
  }, [runs, selectedRunId]);

  // Gather all cases that have traces
  const casesWithTraces = useMemo(() => {
    if (!activeRun) return [];
    const seen = new Set<string>();
    for (const c of activeRun.cells) {
      if (c.traces.length > 0) seen.add(c.caseId);
    }
    return [...seen];
  }, [activeRun]);

  const [selectedCaseId, setSelectedCaseId] = useState<string>(
    selectionIntent?.caseId ||
      casesWithTraces[0] ||
      'eval-02-anti-fake-green-bugfix',
  );
  const [compareMode, setCompareMode] = useState<'dual' | 'single'>('dual');
  const [leftSlotKey, setLeftSlotKey] = useState<string>('');
  const [rightSlotKey, setRightSlotKey] = useState<string>('');
  const [inspectorTab, setInspectorTab] = useState<
    'diff' | 'editor' | 'output'
  >('diff');
  const [diffLaneSource, setDiffLaneSource] = useState<'left' | 'right'>(
    'left',
  );

  // Inline Skill/Rule editor state
  const editableKeys = Object.keys(DEMO_EDITABLE_FILES);
  const [activeFileKey, setActiveFileKey] = useState<string>(
    editableKeys[0] ?? 'skills/bugfix-discipline/SKILL.md',
  );
  const [fileDrafts, setFileDrafts] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const [k, v] of Object.entries(DEMO_EDITABLE_FILES)) {
      init[k] = v.content;
    }
    return init;
  });
  const [showEditorDiff, setShowEditorDiff] = useState(false);

  // Auto-align selectedCaseId when activeRun switches (e.g. demo -> live ~/.agentport/eval-runs)
  useEffect(() => {
    if (casesWithTraces.length > 0 && !casesWithTraces.includes(selectedCaseId)) {
      setSelectedCaseId(casesWithTraces[0]!);
      setLeftSlotKey('');
      setRightSlotKey('');
    }
  }, [casesWithTraces, selectedCaseId]);

  // Sync intent from EvalView cell click
  useEffect(() => {
    if (!selectionIntent) return;
    if (casesWithTraces.includes(selectionIntent.caseId)) {
      setSelectedCaseId(selectionIntent.caseId);
    }
    const desiredKey = `${selectionIntent.target}:${selectionIntent.variant ?? 'with-skill'}:0`;
    setLeftSlotKey(desiredKey);
  }, [selectionIntent, casesWithTraces]);

  const slots = useMemo<TraceSlot[]>(() => {
    if (!activeRun) return [];
    const result: TraceSlot[] = [];
    for (const cell of activeRun.cells) {
      if (cell.caseId !== selectedCaseId) continue;
      cell.traces.forEach((trace, idx) => {
        result.push({
          key: `${cell.target}:${cell.variant}:${idx}`,
          label: `${TARGET_META[cell.target].label} · ${cell.variant} (#${trace.repeatIndex})`,
          cell,
          trace,
        });
      });
    }
    return result;
  }, [activeRun, selectedCaseId]);

  const leftSlot = useMemo(() => {
    if (slots.length === 0) return null;
    return slots.find((s) => s.key === leftSlotKey) ?? slots[0]!;
  }, [slots, leftSlotKey]);

  const rightSlot = useMemo(() => {
    if (slots.length < 2) return slots[0] ?? null;
    const explicit = slots.find((s) => s.key === rightSlotKey);
    if (explicit) return explicit;
    return slots.find((s) => s.key !== leftSlot?.key) ?? slots[1]!;
  }, [slots, rightSlotKey, leftSlot]);

  const inspectedSlot = diffLaneSource === 'left' ? leftSlot : rightSlot;

  const originalFileContent =
    DEMO_EDITABLE_FILES[activeFileKey]?.content ?? '';
  const currentFileContent = fileDrafts[activeFileKey] ?? originalFileContent;
  const editorBytes = getUtf8ByteLength(currentFileContent);
  const isDirty = currentFileContent !== originalFileContent;

  const caseMeta = cases.find((c) => c.id === selectedCaseId);

  return (
    <div className="space-y-4">
      {/* Top Trace Comparison Bar */}
      <Card className="p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {runs.length > 1 && (
              <select
                value={activeRun?.runId ?? ''}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setLeftSlotKey('');
                  setRightSlotKey('');
                }}
                className="h-8 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2.5 font-mono text-xs text-[var(--ap-text)] outline-none"
              >
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.runId}
                  </option>
                ))}
              </select>
            )}
            <select
              value={selectedCaseId}
              onChange={(e) => {
                setSelectedCaseId(e.target.value);
                setLeftSlotKey('');
                setRightSlotKey('');
              }}
              className="h-8 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2.5 font-mono text-xs text-[var(--ap-text)] outline-none"
            >
              {casesWithTraces.map((cid) => {
                const c = cases.find((x) => x.id === cid);
                return (
                  <option key={cid} value={cid}>
                    {cid} — {c?.title ?? cid}
                  </option>
                );
              })}
            </select>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[var(--ap-text-muted)]">左轨</span>
              <select
                value={leftSlot?.key ?? ''}
                onChange={(e) => setLeftSlotKey(e.target.value)}
                className="h-8 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2 font-mono text-xs text-[var(--ap-text)] outline-none"
              >
                {slots.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>

              {compareMode === 'dual' && (
                <>
                  <span className="text-[var(--ap-text-muted)]">vs 右轨</span>
                  <select
                    value={rightSlot?.key ?? ''}
                    onChange={(e) => setRightSlotKey(e.target.value)}
                    className="h-8 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2 font-mono text-xs text-[var(--ap-text)] outline-none"
                  >
                    {slots.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setCompareMode('dual')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2 py-1 cursor-pointer',
                  compareMode === 'dual'
                    ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                    : 'text-[var(--ap-text-muted)]',
                )}
              >
                <Columns2 className="h-3 w-3" />
                双栏并排
              </button>
              <button
                type="button"
                onClick={() => setCompareMode('single')}
                className={cn(
                  'rounded-md px-2 py-1 cursor-pointer',
                  compareMode === 'single'
                    ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                    : 'text-[var(--ap-text-muted)]',
                )}
              >
                单轨聚焦
              </button>
            </div>
          </div>
        </div>

        {caseMeta && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--ap-border)] pt-2 text-xs text-[var(--ap-text-secondary)]">
            <Badge tone="sky">{caseMeta.category}</Badge>
            <span>{caseMeta.description}</span>
          </div>
        )}
      </Card>

      {/* Main Split Workspace: Waterfall Timelines (Left) + Shiki Diff & Editor (Right) */}
      <div className="grid gap-4 xl:grid-cols-12">
        {/* Left: Waterfall Dual/Single Lanes */}
        <div
          className={cn(
            'grid min-w-0 gap-3 xl:col-span-7',
            compareMode === 'dual' ? 'md:grid-cols-2' : 'grid-cols-1',
          )}
        >
          <TraceLane
            slot={leftSlot}
            laneTitle="Trace A"
            compact={compareMode === 'dual'}
          />
          {compareMode === 'dual' && (
            <TraceLane slot={rightSlot} laneTitle="Trace B" compact />
          )}
        </div>

        {/* Right: Tabbed Inspector (Shiki git diff / Inline Skill-Rule Editor / Output & DLP) */}
        <Card className="flex min-w-0 flex-col xl:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ap-border)] px-3 py-2">
            <div className="inline-flex rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setInspectorTab('diff')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer transition-colors',
                  inspectorTab === 'diff'
                    ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                    : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
                )}
              >
                <FileDiff className="h-3.5 w-3.5" />
                git diff (Shiki)
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('editor')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer transition-colors',
                  inspectorTab === 'editor'
                    ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                    : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
                )}
              >
                <Edit3 className="h-3.5 w-3.5" />
                Skill/Rule 调优
                {isDirty && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('output')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer transition-colors',
                  inspectorTab === 'output'
                    ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                    : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
                )}
              >
                <GitCommit className="h-3.5 w-3.5" />
                输出与审计
              </button>
            </div>

            {inspectorTab !== 'editor' && compareMode === 'dual' && (
              <div className="inline-flex rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setDiffLaneSource('left')}
                  className={cn(
                    'rounded px-2 py-0.5 cursor-pointer',
                    diffLaneSource === 'left'
                      ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                      : 'text-[var(--ap-text-muted)]',
                  )}
                >
                  Trace A
                </button>
                <button
                  type="button"
                  onClick={() => setDiffLaneSource('right')}
                  className={cn(
                    'rounded px-2 py-0.5 cursor-pointer',
                    diffLaneSource === 'right'
                      ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                      : 'text-[var(--ap-text-muted)]',
                  )}
                >
                  Trace B
                </button>
              </div>
            )}
          </div>

          {/* Tab 1: Shiki Highlighted git diff */}
          {inspectorTab === 'diff' && (
            <div className="flex-1 space-y-3 p-3.5">
              {inspectedSlot?.trace.gitDiff ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--ap-text)]">
                      {inspectedSlot.label}
                    </span>
                    <Badge tone="emerald">
                      <ShieldCheck className="h-3 w-3" />
                      出站二次 DLP 已清洗 ({inspectedSlot.trace.dlpRedactionCount} 处)
                    </Badge>
                  </div>
                  <CodeBlock
                    code={inspectedSlot.trace.gitDiff}
                    lang="diff"
                    theme={theme}
                    title={`git diff · ${selectedCaseId}`}
                    maxHeightClass="max-h-[540px]"
                  />
                </>
              ) : (
                <div className="py-16 text-center text-xs text-[var(--ap-text-muted)]">
                  该轨迹未产生工作区 git diff
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Lightweight Skill / Rule Editor + Live Diff + Single-Case Rerun */}
          {inspectorTab === 'editor' && (
            <div className="flex flex-1 flex-col gap-3 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={activeFileKey}
                  onChange={(e) => setActiveFileKey(e.target.value)}
                  className="h-7 flex-1 min-w-[180px] rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2 font-mono text-xs text-[var(--ap-text)] outline-none"
                >
                  {editableKeys.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>

                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      'font-mono text-[11px] tabular-nums',
                      editorBytes > 12_000
                        ? 'text-amber-500 font-semibold'
                        : 'text-[var(--ap-text-muted)]',
                    )}
                  >
                    {editorBytes} B / 24,000 B
                  </span>
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => setShowEditorDiff((v) => !v)}
                  >
                    {showEditorDiff ? '返回编辑' : '查看修改 Diff'}
                  </Button>
                  {isDirty && (
                    <Button
                      size="xs"
                      variant="ghost"
                      icon={<RotateCcw className="h-3 w-3" />}
                      onClick={() =>
                        setFileDrafts((prev) => ({
                          ...prev,
                          [activeFileKey]: originalFileContent,
                        }))
                      }
                    >
                      重置
                    </Button>
                  )}
                </div>
              </div>

              {showEditorDiff ? (
                <DiffViewer
                  before={originalFileContent}
                  after={currentFileContent}
                  beforeLabel="基线版本"
                  afterLabel="当前编辑版本"
                  title={activeFileKey}
                  defaultMode="unified"
                  theme={theme}
                  maxHeightClass="max-h-[380px]"
                />
              ) : (
                <textarea
                  value={currentFileContent}
                  onChange={(e) =>
                    setFileDrafts((prev) => ({
                      ...prev,
                      [activeFileKey]: e.target.value,
                    }))
                  }
                  rows={16}
                  spellCheck={false}
                  className="w-full flex-1 resize-y rounded-lg border border-[var(--ap-border-strong)] bg-[var(--ap-code-bg)] p-3 font-mono text-xs leading-relaxed text-[var(--ap-text)] outline-none focus:border-sky-500"
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 p-2.5">
                <div className="text-[11px] text-[var(--ap-text-secondary)]">
                  改写触发边界词或护栏条款后，一键对当前用例发起局部验证回归
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  loading={runningRerun}
                  icon={<Play className="h-3.5 w-3.5" />}
                  onClick={() =>
                    onRerunSingleCase({
                      caseIds: [selectedCaseId],
                      tier: 'custom',
                      targets: [
                        leftSlot?.trace.target ?? 'claude-code',
                        ...(rightSlot &&
                        rightSlot.trace.target !== leftSlot?.trace.target
                          ? [rightSlot.trace.target]
                          : []),
                      ],
                      variants: ['with-skill'],
                      repeats: 1,
                      dryRunMock: true,
                    })
                  }
                >
                  单用例一键重跑
                </Button>
              </div>
            </div>
          )}

          {/* Tab 3: Final Output, Usage & Outbound DLP Audit */}
          {inspectorTab === 'output' && inspectedSlot && (
            <div className="flex-1 space-y-3.5 p-3.5">
              <div className="space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ap-text-muted)]">
                  模型最终交付总结
                </div>
                <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 p-3 text-xs leading-relaxed text-[var(--ap-text)]">
                  {inspectedSlot.trace.finalOutput}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 font-mono text-xs tabular-nums">
                <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/30 p-2.5">
                  <div className="text-[10px] text-[var(--ap-text-muted)]">
                    Input / Cached Tokens
                  </div>
                  <div className="mt-1 font-semibold text-[var(--ap-text)]">
                    {inspectedSlot.trace.usage.inputTokens.toLocaleString()} /{' '}
                    {(
                      inspectedSlot.trace.usage.cachedInputTokens ?? 0
                    ).toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/30 p-2.5">
                  <div className="text-[10px] text-[var(--ap-text-muted)]">
                    Output / Reasoning Tokens
                  </div>
                  <div className="mt-1 font-semibold text-[var(--ap-text)]">
                    {inspectedSlot.trace.usage.outputTokens.toLocaleString()} /{' '}
                    {(
                      inspectedSlot.trace.usage.reasoningTokens ?? 0
                    ).toLocaleString()}
                  </div>
                </div>
              </div>

              <Card className="border-emerald-500/30 bg-emerald-500/6 p-3">
                <CardHeader
                  title="出站二次 DLP 脱敏审计"
                  subtitle="所有落盘 JSONL、git diff 与快照均在写入前强制脱敏"
                  icon={<ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />}
                  className="border-0 p-0"
                  action={
                    <Badge tone="emerald">
                      {inspectedSlot.trace.outboundDlpRedacted
                        ? `已清洗 ${inspectedSlot.trace.dlpRedactionCount} 处`
                        : '未启用'}
                    </Badge>
                  }
                />
              </Card>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
