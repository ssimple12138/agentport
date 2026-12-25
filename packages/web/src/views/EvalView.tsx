import { useMemo, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCode2,
  Play,
  Radar as RadarIcon,
  Search,
  ShieldCheck,
  Terminal,
  TrendingUp,
  X,
} from 'lucide-react';
import { cn } from '../lib/cn';
import {
  TARGET_META,
  type EvalCaseSummary,
  type EvalExportPromptfooResponse,
  type EvalRunCell,
  type EvalRunRequest,
  type EvalRunSummary,
  type EvalSuiteTier,
  type EvalVariant,
  type SkillLiftMetric,
  type TargetId,
  type ThemeMode,
  type TraceSelectionIntent,
} from '../lib/types';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardHeader, StatCard } from '../components/ui/Card';
import { CodeBlock } from '../components/ui/CodeBlock';

const EVAL_TARGETS: readonly TargetId[] = [
  'claude-code',
  'codex-cli',
  'antigravity',
];

interface ParityMatrixRow {
  caseId: string;
  title: string;
  category: string;
  activationMode: EvalCaseSummary['activationMode'];
  avgPassRate: number;
  maxLift: number;
  byTarget: Partial<
    Record<
      TargetId,
      {
        cell?: EvalRunCell;
        lift?: SkillLiftMetric;
      }
    >
  >;
}

const columnHelper = createColumnHelper<ParityMatrixRow>();

export function EvalView({
  cases,
  runs,
  running,
  exporting,
  error,
  promptfooData,
  sseLogs,
  theme,
  onRunEval,
  onExportPromptfoo,
  onClearPromptfoo,
  onInspectTrace,
}: {
  cases: EvalCaseSummary[];
  runs: EvalRunSummary[];
  running: boolean;
  exporting: boolean;
  error: string | null;
  promptfooData: EvalExportPromptfooResponse | null;
  sseLogs: string[];
  theme: ThemeMode;
  onRunEval: (req: EvalRunRequest) => void;
  onExportPromptfoo: (caseIds?: string[]) => void;
  onClearPromptfoo: () => void;
  onInspectTrace: (intent: TraceSelectionIntent) => void;
}) {
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [tier, setTier] = useState<EvalSuiteTier>('smoke');
  const [dryRunMock, setDryRunMock] = useState(true);
  const [variantView, setVariantView] = useState<EvalVariant>('with-skill');
  const [chartTarget, setChartTarget] = useState<'avg' | TargetId>('avg');
  const [layerChartMode, setLayerChartMode] = useState<'radar' | 'bar'>(
    'radar',
  );
  const [globalFilter, setGlobalFilter] = useState('');
  const [sorting, setSorting] = useState<SortingState>([]);

  const activeRun = useMemo(() => {
    if (runs.length === 0) return null;
    return runs.find((r) => r.runId === selectedRunId) ?? runs[0]!;
  }, [runs, selectedRunId]);

  const visibleTargets = useMemo<TargetId[]>(() => {
    if (!activeRun) return [...EVAL_TARGETS];
    const hasLegacyGemini = activeRun.cells.some(
      (c) => c.target === 'gemini-cli',
    );
    return hasLegacyGemini ? [...EVAL_TARGETS, 'gemini-cli'] : [...EVAL_TARGETS];
  }, [activeRun]);

  const caseMap = useMemo(() => {
    const map = new Map<string, EvalCaseSummary>();
    for (const c of cases) map.set(c.id, c);
    return map;
  }, [cases]);

  // Build rows for TanStack Table
  const tableData = useMemo<ParityMatrixRow[]>(() => {
    if (!activeRun) return [];
    const ids =
      activeRun.caseIds.length > 0
        ? activeRun.caseIds
        : [...new Set(activeRun.cells.map((c) => c.caseId))];

    return ids.map((caseId) => {
      const meta = caseMap.get(caseId);
      const byTarget: ParityMatrixRow['byTarget'] = {};
      let passSum = 0;
      let passCount = 0;
      let maxLift = -Infinity;

      for (const target of visibleTargets) {
        const cell = activeRun.cells.find(
          (c) =>
            c.caseId === caseId &&
            c.target === target &&
            c.variant === variantView,
        );
        const lift = activeRun.skillLifts.find(
          (l) => l.caseId === caseId && l.target === target,
        );
        if (cell) {
          passSum += cell.passRate;
          passCount += 1;
        }
        if (lift && lift.skillLift > maxLift) {
          maxLift = lift.skillLift;
        }
        byTarget[target] = { cell, lift };
      }

      return {
        caseId,
        title: meta?.title ?? caseId,
        category: meta?.category ?? 'general',
        activationMode: meta?.activationMode ?? 'on_demand_skill',
        avgPassRate: passCount > 0 ? passSum / passCount : 0,
        maxLift: Number.isFinite(maxLift) ? maxLift : 0,
        byTarget,
      };
    });
  }, [activeRun, caseMap, variantView, visibleTargets]);

  const columns = useMemo(
    () => [
      columnHelper.accessor('title', {
        header: '评测用例 (Case)',
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="min-w-[164px] max-w-[205px] space-y-1">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                  {row.caseId.split('-').slice(0, 2).join('-').toUpperCase()}
                </span>
                <span className="rounded bg-[var(--ap-elevated)] px-1.5 py-0 font-mono text-[10px] whitespace-nowrap text-[var(--ap-text-muted)]">
                  {row.activationMode === 'always_on_rule'
                    ? '常驻 L0'
                    : '按需 Skill'}
                </span>
              </div>
              <div className="text-xs font-medium leading-snug text-[var(--ap-text)]">
                {row.title}
              </div>
              <div className="truncate font-mono text-[10px] text-[var(--ap-text-muted)]">
                {row.caseId}
              </div>
            </div>
          );
        },
      }),
      ...visibleTargets.map((target) =>
        columnHelper.display({
          id: target,
          header: () => (
            <div className="flex items-center gap-1.5">
              <span>{TARGET_META[target].label}</span>
            </div>
          ),
          cell: (info) => {
            const row = info.row.original;
            const slot = row.byTarget[target];
            const cell = slot?.cell;
            const lift = slot?.lift;

            if (!cell) {
              return (
                <span className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                  —
                </span>
              );
            }

            const pct = Math.round(cell.passRate * 100);
            const liftPct = lift ? Math.round(lift.skillLift * 100) : null;
            const costAlert = cell.totalTokens > 14000;

            return (
              <button
                type="button"
                onClick={() =>
                  onInspectTrace({
                    caseId: row.caseId,
                    target,
                    variant: variantView,
                  })
                }
                className="group flex w-full min-w-[158px] flex-col gap-1 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/35 p-1.5 text-left transition-colors hover:border-sky-500/60 hover:bg-sky-500/6 cursor-pointer"
                title="点击下钻至轨迹回放与根因诊断器"
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={cn(
                      'font-mono text-sm font-bold tabular-nums',
                      pct >= 90
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : pct >= 70
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-rose-600 dark:text-rose-400',
                    )}
                  >
                    {pct}%
                  </span>
                  <div className="flex items-center gap-1">
                    {liftPct !== null && (
                      <Badge
                        tone={lift?.alert === 'negative-or-zero' ? 'rose' : 'emerald'}
                        className="px-1 py-0 font-mono text-[10px] tabular-nums"
                      >
                        {liftPct >= 0 ? `+${liftPct}%` : `${liftPct}%`} Lift
                      </Badge>
                    )}
                    <ExternalLink className="h-3 w-3 shrink-0 text-[var(--ap-text-muted)] opacity-0 transition-opacity group-hover:opacity-100" />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <Badge
                    tone={cell.majorityAt3Passed ? 'emerald' : 'rose'}
                    className="px-1 py-0 font-mono text-[10px]"
                  >
                    Maj@3 {cell.majorityAt3Passed ? '✓' : '✗'}
                  </Badge>
                  <Badge
                    tone={cell.passCubedPassed ? 'sky' : 'amber'}
                    className="px-1 py-0 font-mono text-[10px]"
                  >
                    Pass^3 {cell.passCubedPassed ? '✓' : '·'}
                  </Badge>
                  {typeof cell.triggerRecall === 'number' && (
                    <Badge
                      tone={cell.triggerRecall >= 0.9 ? 'emerald' : 'amber'}
                      className="px-1 py-0 font-mono text-[10px]"
                    >
                      触发 {Math.round(cell.triggerRecall * 100)}%
                    </Badge>
                  )}
                </div>

                <div className="flex items-center justify-between gap-1 font-mono text-[10px] tabular-nums text-[var(--ap-text-muted)]">
                  <span className="whitespace-nowrap">
                    {(cell.medianDurationMs / 1000).toFixed(1)}s
                  </span>
                  <span
                    className={cn(
                      'whitespace-nowrap',
                      costAlert && 'text-amber-600 dark:text-amber-400 font-semibold',
                    )}
                  >
                    {(cell.totalTokens / 1000).toFixed(1)}k · $
                    {cell.estimatedCostUsd.toFixed(2)}
                  </span>
                </div>
              </button>
            );
          },
        }),
      ),
      columnHelper.accessor('avgPassRate', {
        header: '跨端均值',
        cell: (info) => {
          const val = Math.round(info.getValue() * 100);
          return (
            <div className="whitespace-nowrap font-mono text-xs font-semibold tabular-nums text-[var(--ap-text)]">
              {val}%
            </div>
          );
        },
      }),
      columnHelper.accessor('maxLift', {
        header: '最高 Lift',
        cell: (info) => {
          const val = Math.round(info.getValue() * 100);
          return (
            <Badge
              tone={val > 0 ? 'emerald' : 'rose'}
              className="font-mono tabular-nums"
            >
              {val >= 0 ? `+${val}%` : `${val}%`}
            </Badge>
          );
        },
      }),
    ],
    [onInspectTrace, variantView, visibleTargets],
  );

  const table = useReactTable({
    data: tableData,
    columns,
    state: {
      sorting,
      globalFilter,
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: (row, _colId, filterVal) => {
      const q = String(filterVal).toLowerCase();
      return (
        row.original.caseId.toLowerCase().includes(q) ||
        row.original.title.toLowerCase().includes(q) ||
        row.original.category.toLowerCase().includes(q)
      );
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  // Chart 1: No-Skill vs With-Skill BarChart data
  const skillLiftChartData = useMemo(() => {
    if (!activeRun) return [];
    const caseIds =
      activeRun.caseIds.length > 0
        ? activeRun.caseIds
        : [...new Set(activeRun.skillLifts.map((l) => l.caseId))];

    return caseIds.map((caseId) => {
      const items = activeRun.skillLifts.filter(
        (l) =>
          l.caseId === caseId &&
          (chartTarget === 'avg' || l.target === chartTarget),
      );
      const count = items.length || 1;
      const noSkill = Math.round(
        (items.reduce((acc, i) => acc + i.noSkillPassRate, 0) / count) * 100,
      );
      const withSkill = Math.round(
        (items.reduce((acc, i) => acc + i.withSkillPassRate, 0) / count) * 100,
      );
      const shortName = caseId.split('-').slice(0, 2).join('-').toUpperCase();
      return {
        name: shortName,
        caseId,
        noSkill,
        withSkill,
        lift: withSkill - noSkill,
      };
    });
  }, [activeRun, chartTarget]);

  // Chart 2: 4-layer metrics across targets
  const layerMetricsData = useMemo(() => {
    if (!activeRun) return [];
    const computeTargetLayer = (target: TargetId) => {
      const cells = activeRun.cells.filter(
        (c) => c.target === target && c.variant === 'with-skill',
      );
      if (cells.length === 0) {
        return { l1: 0, l2: 0, l3: 0, l4: 0 };
      }
      const l1 = Math.round(
        (cells.reduce((acc, c) => acc + (c.triggerRecall ?? 1), 0) /
          cells.length) *
          100,
      );
      const l2 = Math.round(
        (cells.filter((c) => c.hardRedlineViolations === 0).length /
          cells.length) *
          100,
      );
      const l3 = Math.round(
        (cells.reduce((acc, c) => acc + c.passRate, 0) / cells.length) * 100,
      );
      const l4 = Math.round(
        (cells.filter((c) => c.medianDurationMs < 20_000).length /
          cells.length) *
          100,
      );
      return { l1, l2, l3, l4 };
    };

    const claude = computeTargetLayer('claude-code');
    const codex = computeTargetLayer('codex-cli');
    const agy = computeTargetLayer('antigravity');
    const gemini = computeTargetLayer('gemini-cli');

    return [
      {
        layer: 'L1 触发精度',
        'claude-code': claude.l1,
        'codex-cli': codex.l1,
        antigravity: agy.l1,
        'gemini-cli': gemini.l1,
      },
      {
        layer: 'L2 轨迹护栏',
        'claude-code': claude.l2,
        'codex-cli': codex.l2,
        antigravity: agy.l2,
        'gemini-cli': gemini.l2,
      },
      {
        layer: 'L3 产物通过',
        'claude-code': claude.l3,
        'codex-cli': codex.l3,
        antigravity: agy.l3,
        'gemini-cli': gemini.l3,
      },
      {
        layer: 'L4 效率达标',
        'claude-code': claude.l4,
        'codex-cli': codex.l4,
        antigravity: agy.l4,
        'gemini-cli': gemini.l4,
      },
    ];
  }, [activeRun]);

  const handleDownloadYaml = () => {
    if (!promptfooData) return;
    const blob = new Blob([promptfooData.yaml], {
      type: 'text/yaml;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'promptfooconfig.yaml';
    a.click();
    URL.revokeObjectURL(url);
  };

  const axisTickColor = theme === 'dark' ? '#a1a1aa' : '#64748b';
  const gridStroke = theme === 'dark' ? '#27272a' : '#e2e8f0';
  const tooltipStyle = {
    backgroundColor: theme === 'dark' ? '#18181c' : '#ffffff',
    border: `1px solid ${theme === 'dark' ? '#363640' : '#cbd5e1'}`,
    borderRadius: '8px',
    fontSize: '12px',
    color: theme === 'dark' ? '#f4f4f5' : '#0f172a',
  };

  const agg = activeRun?.aggregate;

  return (
    <div className="space-y-5">
      {/* Control Bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={activeRun?.runId ?? ''}
              onChange={(e) => setSelectedRunId(e.target.value)}
              className="h-8 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2.5 font-mono text-xs text-[var(--ap-text)] outline-none"
            >
              {runs.map((r) => (
                <option key={r.runId} value={r.runId}>
                  {r.runId} ({r.tier} · {Math.round(r.aggregate.overallPassRate * 100)}%)
                </option>
              ))}
            </select>

            <select
              value={tier}
              onChange={(e) => setTier(e.target.value as EvalSuiteTier)}
              className="h-8 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2.5 font-mono text-xs text-[var(--ap-text)] outline-none"
            >
              <option value="smoke">Tier: smoke (快速冒烟)</option>
              <option value="core">Tier: core (5 核心沙箱)</option>
              <option value="full">Tier: full (全量套件)</option>
            </select>

            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--ap-text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dryRunMock}
                onChange={(e) => setDryRunMock(e.target.checked)}
                className="accent-sky-500"
              />
              dryRunMock 快速回放
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              loading={running}
              icon={<Play className="h-3.5 w-3.5" />}
              onClick={() =>
                onRunEval({
                  tier,
                  targets: [...EVAL_TARGETS],
                  variants: ['no-skill', 'with-skill'],
                  dryRunMock,
                })
              }
            >
              运行 {tier === 'smoke' ? 'Smoke' : tier} Eval
            </Button>
            <Button
              variant="secondary"
              loading={exporting}
              icon={<FileCode2 className="h-3.5 w-3.5" />}
              onClick={() => onExportPromptfoo(activeRun?.caseIds)}
            >
              导出 promptfooconfig.yaml
            </Button>
          </div>
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            评测执行报错：{error}
          </div>
        )}

        {/* SSE Real-Time Eval Log Strip */}
        {sseLogs.length > 0 && (
          <div className="mt-3 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-code-bg)] p-2.5">
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-sky-600 dark:text-sky-400">
              <Terminal className="h-3 w-3" />
              SSE 实时评测轨迹流（/api/events）
            </div>
            <div className="max-h-24 space-y-0.5 overflow-y-auto font-mono text-[11px] text-[var(--ap-text-secondary)]">
              {sseLogs.slice(-8).map((line, i) => (
                <div key={i} className="truncate">
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* Aggregate KPI Cards */}
      {agg && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard
            label="With-Skill 总通过率"
            value={`${Math.round(agg.overallPassRate * 100)}%`}
            hint={`${activeRun.caseIds.length} 用例 × ${activeRun.targets.length} 端`}
            tone={agg.overallPassRate >= 0.85 ? 'emerald' : 'amber'}
            icon={<CheckCircle2 className="h-4 w-4 text-emerald-500" />}
          />
          <StatCard
            label="跨端最大 Parity Gap"
            value={`${Math.round(agg.parityGapMax * 100)}%`}
            hint="门禁阈值 ≤ 20%"
            tone={agg.parityGapMax <= 0.15 ? 'emerald' : 'amber'}
            icon={<TrendingUp className="h-4 w-4 text-sky-500" />}
          />
          <StatCard
            label="套件时延 p50 / p95"
            value={`${(agg.p50DurationMs / 1000).toFixed(1)}s / ${(agg.p95DurationMs / 1000).toFixed(1)}s`}
            hint="单用例采用 median/max"
          />
          <StatCard
            label="总 Token 与估算成本"
            value={`$${agg.totalEstimatedCostUsd.toFixed(2)}`}
            hint={`${(agg.totalTokens / 1000).toFixed(1)}k total tokens`}
          />
          <StatCard
            label="成本回归门禁"
            value={
              agg.costRegressionAlert === 'ok'
                ? 'PASS'
                : agg.costRegressionAlert === 'warn'
                  ? 'WARN'
                  : 'BLOCK'
            }
            hint="+30% 告警 / +60% 阻断"
            tone={
              agg.costRegressionAlert === 'ok'
                ? 'emerald'
                : agg.costRegressionAlert === 'warn'
                  ? 'amber'
                  : 'rose'
            }
            icon={
              agg.costRegressionAlert === 'ok' ? (
                <ShieldCheck className="h-4 w-4 text-emerald-500" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-500" />
              )
            }
          />
        </div>
      )}

      {/* Recharts Visualizations Row */}
      <div className="grid gap-4 xl:grid-cols-12">
        {/* Chart 1: No-Skill vs With-Skill Net Gain */}
        <Card className="min-w-0 xl:col-span-7">
          <CardHeader
            title="No-Skill vs With-Skill 净增益对比（Skill Lift）"
            subtitle="验证迁移后的 Skill / Rule 产生真实正增益，而非心理安慰"
            action={
              <select
                value={chartTarget}
                onChange={(e) =>
                  setChartTarget(e.target.value as 'avg' | TargetId)
                }
                className="h-7 rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2 text-xs text-[var(--ap-text)] outline-none"
              >
                <option value="avg">主力三端平均</option>
                {visibleTargets.map((t) => (
                  <option key={t} value={t}>
                    {TARGET_META[t].label}
                  </option>
                ))}
              </select>
            }
          />
          <div className="h-[280px] w-full min-w-0 p-4">
            <ResponsiveContainer
              width="100%"
              height="100%"
              minWidth={0}
              debounce={120}
            >
              <BarChart
                data={skillLiftChartData}
                margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                <XAxis
                  dataKey="name"
                  tick={{ fill: axisTickColor, fontSize: 11 }}
                  axisLine={{ stroke: gridStroke }}
                />
                <YAxis
                  domain={[0, 100]}
                  unit="%"
                  tick={{ fill: axisTickColor, fontSize: 11 }}
                  axisLine={{ stroke: gridStroke }}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(value: number, name: string) => [
                    `${value}%`,
                    name === 'noSkill' ? 'No-Skill 基线' : 'With-Skill 迁移后',
                  ]}
                />
                <Legend
                  wrapperStyle={{ fontSize: 11 }}
                  formatter={(val) =>
                    val === 'noSkill' ? 'No-Skill 基线' : 'With-Skill 迁移后'
                  }
                />
                <Bar
                  dataKey="noSkill"
                  fill={theme === 'dark' ? '#52525b' : '#94a3b8'}
                  radius={[4, 4, 0, 0]}
                  barSize={20}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="withSkill"
                  fill="#10b981"
                  radius={[4, 4, 0, 0]}
                  barSize={20}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        {/* Chart 2: Four-Layer Cross-Target Comparison */}
        <Card className="min-w-0 xl:col-span-5">
          <CardHeader
            title="各端四层等价性指标对比"
            subtitle="L1 触发 · L2 轨迹护栏 · L3 确定性产物 · L4 效率达标"
            icon={<RadarIcon className="h-3.5 w-3.5 text-sky-500" />}
            action={
              <div className="inline-flex rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setLayerChartMode('radar')}
                  className={cn(
                    'rounded px-2 py-0.5 cursor-pointer',
                    layerChartMode === 'radar'
                      ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                      : 'text-[var(--ap-text-muted)]',
                  )}
                >
                  雷达图
                </button>
                <button
                  type="button"
                  onClick={() => setLayerChartMode('bar')}
                  className={cn(
                    'rounded px-2 py-0.5 cursor-pointer',
                    layerChartMode === 'bar'
                      ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                      : 'text-[var(--ap-text-muted)]',
                  )}
                >
                  柱状图
                </button>
              </div>
            }
          />
          <div className="h-[280px] w-full min-w-0 p-4">
            <ResponsiveContainer
              width="100%"
              height="100%"
              minWidth={0}
              debounce={120}
            >
              {layerChartMode === 'radar' ? (
                <RadarChart data={layerMetricsData}>
                  <PolarGrid stroke={gridStroke} />
                  <PolarAngleAxis
                    dataKey="layer"
                    tick={{ fill: axisTickColor, fontSize: 11 }}
                  />
                  <PolarRadiusAxis
                    angle={30}
                    domain={[0, 100]}
                    tick={{ fill: axisTickColor, fontSize: 10 }}
                  />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Radar
                    name="Claude Code"
                    dataKey="claude-code"
                    stroke="#10b981"
                    fill="#10b981"
                    fillOpacity={0.2}
                    isAnimationActive={false}
                  />
                  <Radar
                    name="Codex CLI"
                    dataKey="codex-cli"
                    stroke="#0ea5e9"
                    fill="#0ea5e9"
                    fillOpacity={0.18}
                    isAnimationActive={false}
                  />
                  <Radar
                    name="Antigravity (agy)"
                    dataKey="antigravity"
                    stroke="#f59e0b"
                    fill="#f59e0b"
                    fillOpacity={0.15}
                    isAnimationActive={false}
                  />
                  {visibleTargets.includes('gemini-cli') && (
                    <Radar
                      name="Gemini CLI (Legacy)"
                      dataKey="gemini-cli"
                      stroke="#a855f7"
                      fill="#a855f7"
                      fillOpacity={0.12}
                      isAnimationActive={false}
                    />
                  )}
                </RadarChart>
              ) : (
                <BarChart
                  data={layerMetricsData}
                  margin={{ top: 8, right: 8, left: -14, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis
                    dataKey="layer"
                    tick={{ fill: axisTickColor, fontSize: 11 }}
                  />
                  <YAxis
                    domain={[0, 100]}
                    unit="%"
                    tick={{ fill: axisTickColor, fontSize: 11 }}
                  />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar
                    dataKey="claude-code"
                    name="Claude Code"
                    fill="#10b981"
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="codex-cli"
                    name="Codex CLI"
                    fill="#0ea5e9"
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="antigravity"
                    name="Antigravity (agy)"
                    fill="#f59e0b"
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  />
                  {visibleTargets.includes('gemini-cli') && (
                    <Bar
                      dataKey="gemini-cli"
                      name="Gemini CLI (Legacy)"
                      fill="#a855f7"
                      radius={[3, 3, 0, 0]}
                      isAnimationActive={false}
                    />
                  )}
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </Card>
      </div>

      {/* TanStack React Table: Case x Target Matrix */}
      <Card>
        <CardHeader
          title="用例 × 目标端 Parity 对比矩阵（@tanstack/react-table）"
          subtitle="支持列排序与实时搜索；点击任意单元格直接下钻至轨迹回放诊断器"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ap-text-muted)]" />
                <input
                  type="text"
                  value={globalFilter}
                  onChange={(e) => setGlobalFilter(e.target.value)}
                  placeholder="搜索用例 ID / 标题..."
                  className="h-7 w-44 rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 pl-7 pr-2 text-xs text-[var(--ap-text)] outline-none focus:border-sky-500"
                />
              </div>
              <div className="inline-flex rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setVariantView('with-skill')}
                  className={cn(
                    'rounded px-2 py-0.5 cursor-pointer',
                    variantView === 'with-skill'
                      ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                      : 'text-[var(--ap-text-muted)]',
                  )}
                >
                  With-Skill
                </button>
                <button
                  type="button"
                  onClick={() => setVariantView('no-skill')}
                  className={cn(
                    'rounded px-2 py-0.5 cursor-pointer',
                    variantView === 'no-skill'
                      ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] font-medium'
                      : 'text-[var(--ap-text-muted)]',
                  )}
                >
                  No-Skill
                </button>
              </div>
            </div>
          }
        />

        <div className="w-full overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 text-[11px] font-medium text-[var(--ap-text-muted)]">
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((header) => {
                    const sortable = header.column.getCanSort();
                    return (
                      <th key={header.id} className="px-2.5 py-2.5 whitespace-nowrap">
                        {sortable ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className="inline-flex items-center gap-1 hover:text-[var(--ap-text)] cursor-pointer"
                          >
                            {flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                            <ArrowUpDown className="h-3 w-3" />
                          </button>
                        ) : (
                          flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-[var(--ap-border)]">
              {table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  className="hover:bg-[var(--ap-elevated)]/30 align-top"
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-2.5 py-2.5">
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext(),
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Promptfoo YAML Export Drawer / Card (Shiki Highlighted) */}
      {promptfooData && (
        <Card className="border-sky-500/40">
          <CardHeader
            title="Promptfoo CI 配置导出预览（promptfooconfig.yaml）"
            subtitle="可直接接入 GitHub Actions 门禁与红队测试"
            icon={<FileCode2 className="h-3.5 w-3.5 text-sky-500" />}
            action={
              <div className="flex items-center gap-2">
                <Badge tone="emerald">
                  <ShieldCheck className="h-3 w-3" />
                  出站二次 DLP 校验通过（脱敏 {promptfooData.redactionCount} 处）
                </Badge>
                <Button
                  size="xs"
                  variant="secondary"
                  icon={<Download className="h-3 w-3" />}
                  onClick={handleDownloadYaml}
                >
                  下载 YAML
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  icon={<X className="h-3 w-3" />}
                  onClick={onClearPromptfoo}
                >
                  关闭
                </Button>
              </div>
            }
          />
          <div className="p-4">
            <CodeBlock
              code={promptfooData.yaml}
              lang="yaml"
              theme={theme}
              title={promptfooData.writtenPath ?? 'promptfooconfig.yaml'}
              maxHeightClass="max-h-[340px]"
            />
          </div>
        </Card>
      )}
    </div>
  );
}
