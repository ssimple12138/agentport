import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileDiff,
  FilterX,
  FolderCog,
  GitBranch,
  Layers,
  Play,
  RotateCcw,
  ShieldAlert,
  UploadCloud,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { inferLanguageFromPath } from '../lib/shiki';
import {
  ALL_TARGETS,
  TARGET_META,
  type ApiCapabilityLevel,
  type ApiDegradationEntry,
  type SyncApplyRequest,
  type SyncApplyResponse,
  type SyncPreviewRequest,
  type SyncPreviewResult,
  type SyncRollbackResponse,
  type TargetId,
  type ThemeMode,
} from '../lib/types';
import {
  Badge,
  CapabilityBadge,
  TargetBadge,
} from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { DiffViewer } from '../components/ui/DiffViewer';

const LEVEL_COLOR: Record<ApiCapabilityLevel, string> = {
  Native: '#10b981',
  Adapted: '#0ea5e9',
  Emulated: '#f59e0b',
  Unsupported: '#f43f5e',
};

interface CapNodeData extends Record<string, unknown> {
  label: string;
  selected: boolean;
  worstLevel: ApiCapabilityLevel;
}

interface TargetNodeData extends Record<string, unknown> {
  targetId: TargetId;
  label: string;
  configHint: string;
  selected: boolean;
  counts: Record<ApiCapabilityLevel, number>;
}

function CapabilityNode({ data }: NodeProps<Node<CapNodeData>>) {
  const borderAccent =
    data.worstLevel === 'Unsupported'
      ? 'border-l-rose-500'
      : data.worstLevel === 'Emulated'
        ? 'border-l-amber-500'
        : data.worstLevel === 'Adapted'
          ? 'border-l-sky-500'
          : 'border-l-emerald-500';

  return (
    <div
      className={cn(
        'w-[228px] rounded-lg border border-l-[3px] bg-[var(--ap-surface)] px-3 py-2 shadow-sm transition-all',
        borderAccent,
        data.selected
          ? 'border-sky-500 ring-2 ring-sky-500/30'
          : 'border-[var(--ap-border-strong)] hover:border-sky-400/70',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold text-[var(--ap-text)]">
          {data.label}
        </span>
        <span className="rounded bg-[var(--ap-elevated)] px-1 py-0.5 font-mono text-[9px] text-[var(--ap-text-muted)]">
          CAP
        </span>
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!h-2 !w-2 !border-[var(--ap-surface)] !bg-sky-500"
      />
    </div>
  );
}

function TargetClientNode({ data }: NodeProps<Node<TargetNodeData>>) {
  return (
    <div
      className={cn(
        'w-[232px] rounded-xl border bg-[var(--ap-surface)] px-3.5 py-2.5 shadow-sm transition-all',
        data.selected
          ? 'border-sky-500 ring-2 ring-sky-500/30'
          : 'border-[var(--ap-border-strong)] hover:border-sky-400/70',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2 !w-2 !border-[var(--ap-surface)] !bg-sky-500"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Cpu className="h-3.5 w-3.5 text-sky-500" />
          <span className="text-xs font-semibold text-[var(--ap-text)]">
            {data.label}
          </span>
        </div>
        <span className="font-mono text-[10px] text-[var(--ap-text-muted)]">
          Target
        </span>
      </div>
      <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--ap-text-muted)]">
        {data.configHint}
      </div>
      <div className="mt-2 grid grid-cols-4 gap-1 font-mono text-[10px] tabular-nums">
        <span className="rounded bg-emerald-500/12 px-1 py-0.5 text-center text-emerald-600 dark:text-emerald-400">
          N:{data.counts.Native}
        </span>
        <span className="rounded bg-sky-500/12 px-1 py-0.5 text-center text-sky-600 dark:text-sky-400">
          A:{data.counts.Adapted}
        </span>
        <span className="rounded bg-amber-500/12 px-1 py-0.5 text-center text-amber-700 dark:text-amber-300">
          E:{data.counts.Emulated}
        </span>
        <span className="rounded bg-rose-500/12 px-1 py-0.5 text-center text-rose-600 dark:text-rose-400">
          U:{data.counts.Unsupported}
        </span>
      </div>
    </div>
  );
}

const NODE_TYPES = {
  capability: CapabilityNode,
  targetClient: TargetClientNode,
};

const FIT_VIEW_OPTIONS = { padding: 0.14 } as const;

function AutoFitViewport({
  containerRef,
  layoutKey,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  layoutKey: string;
}) {
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const lastFittedRef = useRef<{
    layoutKey: string;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    if (!nodesInitialized) return;
    const container = containerRef.current;
    if (!container) return;

    let raf1 = 0;
    let raf2 = 0;

    const scheduleFit = (force = false) => {
      const rect = container.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (width <= 0 || height <= 0) return;

      const prev = lastFittedRef.current;
      if (
        !force &&
        prev &&
        prev.layoutKey === layoutKey &&
        Math.abs(prev.width - width) < 2 &&
        Math.abs(prev.height - height) < 2
      ) {
        return;
      }

      lastFittedRef.current = { layoutKey, width, height };
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          void fitView({ padding: 0.14, duration: 0 });
        });
      });
    };

    scheduleFit(true);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            scheduleFit(false);
          })
        : null;
    observer?.observe(container);

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      observer?.disconnect();
    };
  }, [containerRef, fitView, layoutKey, nodesInitialized]);

  return null;
}

function levelRank(l: ApiCapabilityLevel): number {
  if (l === 'Unsupported') return 3;
  if (l === 'Emulated') return 2;
  if (l === 'Adapted') return 1;
  return 0;
}

export function SyncView({
  syncData,
  loadingPreview,
  loadingApply,
  loadingRollback,
  error,
  lastApply,
  lastRollback,
  theme,
  onPreview,
  onApply,
  onRollback,
}: {
  syncData: SyncPreviewResult | null;
  loadingPreview: boolean;
  loadingApply: boolean;
  loadingRollback: boolean;
  error: string | null;
  lastApply: SyncApplyResponse | null;
  lastRollback: SyncRollbackResponse | null;
  theme: ThemeMode;
  onPreview: (req: SyncPreviewRequest) => void;
  onApply: (req: SyncApplyRequest) => void;
  onRollback: (snapshotId: string) => void;
}) {
  const [profileDir, setProfileDir] = useState(
    '~/.agentport/profiles/public',
  );
  const [selectedTargets, setSelectedTargets] = useState<TargetId[]>([
    ...ALL_TARGETS,
  ]);
  const [graphFilterCap, setGraphFilterCap] = useState<string | null>(null);
  const [graphFilterTarget, setGraphFilterTarget] = useState<TargetId | null>(
    null,
  );
  const [levelFilter, setLevelFilter] = useState<'all' | ApiCapabilityLevel>(
    'all',
  );
  const [selectedDiffKey, setSelectedDiffKey] = useState<string | null>(null);
  const [rollbackIdInput, setRollbackIdInput] = useState('');
  const flowContainerRef = useRef<HTMLDivElement | null>(null);

  const matrix = syncData?.degradationMatrix ?? [];
  const diffs = syncData?.diffs ?? [];
  const conflicts = syncData?.conflicts ?? [];

  const toggleTarget = (target: TargetId) => {
    setSelectedTargets((prev) => {
      if (prev.includes(target)) {
        if (prev.length === 1) return prev;
        return prev.filter((t) => t !== target);
      }
      return [...prev, target];
    });
  };

  // Build React Flow nodes & edges
  const { nodes, edges } = useMemo(() => {
    const capMap = new Map<string, ApiDegradationEntry[]>();
    for (const entry of matrix) {
      const list = capMap.get(entry.capability) ?? [];
      list.push(entry);
      capMap.set(entry.capability, list);
    }

    const capNames = [...capMap.keys()];
    const activeTargets = syncData?.targets ?? selectedTargets;

    const capNodes: Node<CapNodeData>[] = capNames.map((cap, idx) => {
      const entries = capMap.get(cap) ?? [];
      let worst: ApiCapabilityLevel = 'Native';
      for (const e of entries) {
        if (levelRank(e.level) > levelRank(worst)) worst = e.level;
      }
      return {
        id: `cap:${cap}`,
        type: 'capability',
        position: { x: 24, y: 18 + idx * 58 },
        data: {
          label: cap,
          selected: graphFilterCap === cap,
          worstLevel: worst,
        },
      };
    });

    const totalHeight = Math.max(360, capNames.length * 58);
    const targetGap = totalHeight / Math.max(1, activeTargets.length);

    const targetNodes: Node<TargetNodeData>[] = activeTargets.map(
      (targetId, idx) => {
        const counts: Record<ApiCapabilityLevel, number> = {
          Native: 0,
          Adapted: 0,
          Emulated: 0,
          Unsupported: 0,
        };
        for (const e of matrix) {
          if (e.target === targetId) counts[e.level] += 1;
        }
        return {
          id: `target:${targetId}`,
          type: 'targetClient',
          position: { x: 520, y: 20 + idx * Math.max(96, targetGap * 0.92) },
          data: {
            targetId,
            label: TARGET_META[targetId].label,
            configHint: TARGET_META[targetId].configHint,
            selected: graphFilterTarget === targetId,
            counts,
          },
        };
      },
    );

    const hasFocus = Boolean(graphFilterCap || graphFilterTarget);

    const builtEdges: Edge[] = matrix.map((entry) => {
      const matchesFocus =
        (!graphFilterCap || graphFilterCap === entry.capability) &&
        (!graphFilterTarget || graphFilterTarget === entry.target);
      const stroke = LEVEL_COLOR[entry.level];
      const showLabel =
        (hasFocus && matchesFocus) ||
        (!hasFocus && entry.level === 'Unsupported');

      return {
        id: `edge:${entry.capability}->${entry.target}`,
        source: `cap:${entry.capability}`,
        target: `target:${entry.target}`,
        type: 'smoothstep',
        animated:
          entry.level === 'Unsupported' ||
          (hasFocus && matchesFocus && entry.level === 'Emulated'),
        label: showLabel ? entry.level : undefined,
        labelStyle: {
          fill: stroke,
          fontSize: 10,
          fontWeight: 600,
          fontFamily: 'ui-monospace, SFMono-Regular, monospace',
        },
        labelBgStyle: {
          fill: theme === 'dark' ? '#111114' : '#ffffff',
          fillOpacity: 0.92,
        },
        labelBgPadding: [4, 2] as [number, number],
        labelBgBorderRadius: 4,
        style: {
          stroke,
          strokeWidth: matchesFocus ? (hasFocus ? 2.4 : 1.6) : 1,
          opacity: matchesFocus ? (hasFocus ? 0.95 : 0.72) : 0.14,
          strokeDasharray:
            entry.level === 'Unsupported'
              ? '5 4'
              : entry.level === 'Emulated'
                ? '3 3'
                : undefined,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 14,
          height: 14,
        },
      };
    });

    return {
      nodes: [...capNodes, ...targetNodes],
      edges: builtEdges,
    };
  }, [matrix, syncData?.targets, selectedTargets, graphFilterCap, graphFilterTarget, theme]);

  const graphLayoutKey = useMemo(
    () => nodes.map((n) => n.id).join('|'),
    [nodes],
  );

  const handleNodeClick = useCallback((_: unknown, node: Node) => {
    if (node.id.startsWith('cap:')) {
      const cap = node.id.slice(4);
      setGraphFilterCap((prev) => (prev === cap ? null : cap));
      setGraphFilterTarget(null);
    } else if (node.id.startsWith('target:')) {
      const target = node.id.slice(7) as TargetId;
      setGraphFilterTarget((prev) => (prev === target ? null : target));
      setGraphFilterCap(null);
    }
  }, []);

  const filteredMatrix = useMemo(() => {
    return matrix.filter((entry) => {
      if (graphFilterCap && entry.capability !== graphFilterCap) return false;
      if (graphFilterTarget && entry.target !== graphFilterTarget) return false;
      if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
      return true;
    });
  }, [matrix, graphFilterCap, graphFilterTarget, levelFilter]);

  const filteredDiffs = useMemo(() => {
    return diffs.filter((d) => {
      if (graphFilterTarget && d.target !== graphFilterTarget) return false;
      return true;
    });
  }, [diffs, graphFilterTarget]);

  const selectedDiff = useMemo(() => {
    if (filteredDiffs.length === 0) return null;
    return (
      filteredDiffs.find((d) => `${d.target}:${d.relativePath}` === selectedDiffKey) ??
      filteredDiffs[0]!
    );
  }, [filteredDiffs, selectedDiffKey]);

  const activeSnapshotId =
    rollbackIdInput.trim() || lastApply?.snapshotId || 'snap-2026-12-24-demo';

  const applyDisabled =
    loadingApply ||
    Boolean(syncData?.blockedByDlp) ||
    Boolean(syncData?.blockedByCompileErrors);

  return (
    <div className="space-y-5">
      {/* Top Action & Target Selector Bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[220px]">
              <FolderCog className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ap-text-muted)]" />
              <input
                type="text"
                value={profileDir}
                onChange={(e) => setProfileDir(e.target.value)}
                className="h-8 w-full rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 pl-8 pr-3 font-mono text-xs text-[var(--ap-text)] outline-none focus:border-sky-500"
              />
            </div>

            {/* Target Switches */}
            <div className="flex flex-wrap items-center gap-1.5">
              {ALL_TARGETS.map((target) => {
                const on = selectedTargets.includes(target);
                return (
                  <button
                    key={target}
                    type="button"
                    onClick={() => toggleTarget(target)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                      on
                        ? 'border-sky-500/60 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                        : 'border-[var(--ap-border)] bg-[var(--ap-elevated)]/30 text-[var(--ap-text-muted)] line-through',
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        on ? 'bg-sky-500' : 'bg-[var(--ap-text-muted)]',
                      )}
                    />
                    {TARGET_META[target].label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              loading={loadingPreview}
              icon={<Play className="h-3.5 w-3.5" />}
              onClick={() =>
                onPreview({ profileDir, targets: selectedTargets })
              }
            >
              Dry-run 预览
            </Button>
            <Button
              variant="emerald"
              disabled={applyDisabled}
              loading={loadingApply}
              icon={<UploadCloud className="h-3.5 w-3.5" />}
              onClick={() => onApply({ profileDir, targets: selectedTargets })}
            >
              应用写入 (含快照)
            </Button>
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={rollbackIdInput}
                onChange={(e) => setRollbackIdInput(e.target.value)}
                placeholder={lastApply?.snapshotId ?? '快照 ID'}
                className="h-8 w-36 rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/60 px-2 font-mono text-[11px] text-[var(--ap-text)] outline-none focus:border-amber-500"
              />
              <Button
                variant="danger"
                loading={loadingRollback}
                icon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={() => onRollback(activeSnapshotId)}
              >
                快照回滚
              </Button>
            </div>
          </div>
        </div>

        {/* Status / Apply / Rollback Feedback Banners */}
        {error && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            同步操作失败：{error}
          </div>
        )}

        {lastApply && (
          <div className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                应用写入完成 · 字节级回滚快照已创建
              </span>
              {lastApply.snapshotId && (
                <Badge tone="emerald" className="font-mono">
                  Snapshot: {lastApply.snapshotId}
                </Badge>
              )}
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {lastApply.appliedTargets.map((item) => (
                <div
                  key={item.target}
                  className="rounded-md border border-emerald-500/20 bg-[var(--ap-surface)] px-2.5 py-1.5 font-mono text-[11px] tabular-nums"
                >
                  <div className="font-semibold text-[var(--ap-text)]">
                    {TARGET_META[item.target].label}
                  </div>
                  <div className="mt-0.5 text-[var(--ap-text-secondary)]">
                    写入 {item.writtenCount} · 未变 {item.unchangedCount} · 清理僵尸{' '}
                    {item.deletedRetiredCount} · 保留个人 {item.preservedUserModifiedCount}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {lastRollback && (
          <div className="mt-3 rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-2.5 text-xs text-sky-800 dark:text-sky-200">
            <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
              <span>
                已回滚快照 <code className="font-mono">{lastRollback.snapshotId}</code>：还原{' '}
                {lastRollback.restoredFiles.length} 个文件，移除新增{' '}
                {lastRollback.removedCreatedFiles.length} 个文件
              </span>
              <Badge tone={lastRollback.verifiedBytes ? 'emerald' : 'rose'}>
                {lastRollback.verifiedBytes
                  ? 'SHA-256 字节无损校验通过'
                  : 'SHA-256 校验存在差异'}
              </Badge>
            </div>
          </div>
        )}
      </Card>

      {/* Interactive @xyflow/react Capability Degradation Topology Graph */}
      <Card className="overflow-hidden">
        <CardHeader
          title="CAP IR → 四端能力显式降级拓扑图（@xyflow/react）"
          subtitle="点击左侧 CAP 能力节点或右侧目标端节点，联动过滤下方降级矩阵与 Diff 文件列表"
          icon={<Layers className="h-3.5 w-3.5 text-sky-500" />}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <CapabilityBadge level="Native" />
              <CapabilityBadge level="Adapted" />
              <CapabilityBadge level="Emulated" />
              <CapabilityBadge level="Unsupported" />
              {(graphFilterCap || graphFilterTarget) && (
                <Button
                  size="xs"
                  variant="secondary"
                  icon={<FilterX className="h-3 w-3" />}
                  onClick={() => {
                    setGraphFilterCap(null);
                    setGraphFilterTarget(null);
                  }}
                >
                  清除节点过滤
                </Button>
              )}
            </div>
          }
        />

        <div
          ref={flowContainerRef}
          className="h-[430px] w-full bg-[var(--ap-code-bg)]"
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodeClick={handleNodeClick}
            onInit={(instance) => {
              requestAnimationFrame(() => {
                void instance.fitView(FIT_VIEW_OPTIONS);
              });
            }}
            fitView
            fitViewOptions={FIT_VIEW_OPTIONS}
            minZoom={0.5}
            maxZoom={1.5}
            proOptions={{ hideAttribution: true }}
          >
            <AutoFitViewport
              containerRef={flowContainerRef}
              layoutKey={graphLayoutKey}
            />
            <Background
              color={theme === 'dark' ? '#27272a' : '#cbd5e1'}
              gap={18}
              size={1}
            />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      </Card>

      {/* Supersedes Conflicts & Compile Warnings/Errors */}
      {(conflicts.length > 0 ||
        (syncData?.errors.length ?? 0) > 0 ||
        (syncData?.warnings.length ?? 0) > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {conflicts.length > 0 && (
            <Card className="border-amber-500/35">
              <CardHeader
                title={`supersedes 技能触发冲突提示（${conflicts.length}）`}
                subtitle="自动消除新旧同名意图 Skill 竞争触发"
                icon={<GitBranch className="h-3.5 w-3.5 text-amber-500" />}
              />
              <div className="divide-y divide-[var(--ap-border)]">
                {conflicts.map((c, i) => (
                  <div key={i} className="space-y-1 p-3.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <TargetBadge target={c.target} short />
                      <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                        {c.newSkill}
                      </span>
                      <span className="text-[var(--ap-text-muted)]">
                        supersedes
                      </span>
                      <span className="font-mono font-semibold text-rose-600 dark:text-rose-400 line-through">
                        {c.supersededSkill}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                      {c.conflictingPath}
                    </div>
                    <div className="text-[var(--ap-text-secondary)]">
                      处置动作：{c.action}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {((syncData?.warnings.length ?? 0) > 0 ||
            (syncData?.errors.length ?? 0) > 0) && (
            <Card
              className={cn(
                (syncData?.errors.length ?? 0) > 0
                  ? 'border-rose-500/40'
                  : 'border-amber-500/30',
              )}
            >
              <CardHeader
                title={`编译告警与阻断清单（${(syncData?.errors.length ?? 0) + (syncData?.warnings.length ?? 0)}）`}
                subtitle="不制造假等价：受限能力与手工信任步骤均显式呈现"
                icon={
                  (syncData?.errors.length ?? 0) > 0 ? (
                    <ShieldAlert className="h-3.5 w-3.5 text-rose-500" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  )
                }
              />
              <div className="divide-y divide-[var(--ap-border)]">
                {(syncData?.errors ?? []).map((errItem, idx) => (
                  <div
                    key={`err-${idx}`}
                    className="space-y-1 bg-rose-500/6 p-3.5 text-xs"
                  >
                    <div className="flex items-center gap-1.5">
                      <Badge tone="rose" className="font-mono">
                        {errItem.code}
                      </Badge>
                      <TargetBadge target={errItem.target} short />
                    </div>
                    <div className="font-medium text-rose-700 dark:text-rose-300">
                      {errItem.message}
                    </div>
                    {errItem.recommendation && (
                      <div className="text-[var(--ap-text-secondary)]">
                        建议：{errItem.recommendation}
                      </div>
                    )}
                  </div>
                ))}
                {(syncData?.warnings ?? []).map((w, idx) => (
                  <div key={`warn-${idx}`} className="space-y-1 p-3.5 text-xs">
                    <div className="flex items-center gap-1.5">
                      <Badge tone="amber" className="font-mono">
                        {w.code}
                      </Badge>
                      <TargetBadge target={w.target} short />
                      {w.file && (
                        <span className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                          {w.file}
                        </span>
                      )}
                    </div>
                    <div className="text-[var(--ap-text-secondary)]">
                      {w.message}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* Explicit Degradation Matrix Table */}
      <Card>
        <CardHeader
          title={`显式能力降级清单（${filteredMatrix.length} / ${matrix.length}）`}
          subtitle={
            graphFilterCap
              ? `当前按能力过滤：${graphFilterCap}`
              : graphFilterTarget
                ? `当前按目标端过滤：${TARGET_META[graphFilterTarget].label}`
                : '全量 CAP 能力 × 四端承载矩阵'
          }
          action={
            <div className="flex flex-wrap items-center gap-1">
              {(
                ['all', 'Native', 'Adapted', 'Emulated', 'Unsupported'] as const
              ).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevelFilter(lvl)}
                  className={cn(
                    'rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors cursor-pointer',
                    levelFilter === lvl
                      ? 'border-sky-500/60 bg-sky-500/12 text-sky-700 dark:text-sky-300 font-medium'
                      : 'border-[var(--ap-border)] text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
                  )}
                >
                  {lvl === 'all' ? '全部' : lvl}
                </button>
              ))}
            </div>
          }
        />
        <div className="max-h-[320px] overflow-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[var(--ap-border)] bg-[var(--ap-elevated)] text-[11px] font-medium text-[var(--ap-text-muted)]">
              <tr>
                <th className="px-4 py-2">CAP 能力类别</th>
                <th className="px-3 py-2">目标端</th>
                <th className="px-3 py-2">承载等级</th>
                <th className="px-4 py-2">编译器行为与降级说明</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ap-border)]">
              {filteredMatrix.map((row, idx) => (
                <tr
                  key={`${row.capability}-${row.target}-${idx}`}
                  className="hover:bg-[var(--ap-elevated)]/40"
                >
                  <td className="px-4 py-2.5 font-medium text-[var(--ap-text)] whitespace-nowrap">
                    {row.capability}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <TargetBadge target={row.target} short />
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <CapabilityBadge level={row.level} />
                  </td>
                  <td className="px-4 py-2.5 text-[var(--ap-text-secondary)]">
                    <div>{row.summary}</div>
                    {row.detail && (
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--ap-text-muted)]">
                        {row.detail}
                      </div>
                    )}
                    {row.recommendation && (
                      <div className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">
                        提示：{row.recommendation}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Multi-File Diff + Shiki Browser */}
      <Card>
        <CardHeader
          title={`跨端编译产物 Diff 浏览器（${filteredDiffs.length} 个文件）`}
          subtitle="支持 Unified / Split 对比与 Shiki 语法高亮预览；仅修改 Manifest 追踪范围"
          icon={<FileDiff className="h-3.5 w-3.5 text-emerald-500" />}
        />
        <div className="grid divide-y divide-[var(--ap-border)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* File Tree List */}
          <div className="max-h-[420px] divide-y divide-[var(--ap-border)] overflow-y-auto lg:col-span-4">
            {filteredDiffs.map((file) => {
              const key = `${file.target}:${file.relativePath}`;
              const active =
                selectedDiff &&
                `${selectedDiff.target}:${selectedDiff.relativePath}` === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedDiffKey(key)}
                  className={cn(
                    'flex w-full items-start justify-between gap-2 px-3.5 py-2.5 text-left transition-colors cursor-pointer',
                    active
                      ? 'bg-sky-500/10'
                      : 'hover:bg-[var(--ap-elevated)]/50',
                  )}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <TargetBadge target={file.target} short />
                      <span
                        className={cn(
                          'rounded px-1.5 py-0 font-mono text-[10px] font-semibold uppercase',
                          file.status === 'create' &&
                            'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
                          file.status === 'update' &&
                            'bg-sky-500/15 text-sky-600 dark:text-sky-400',
                          file.status === 'unchanged' &&
                            'bg-[var(--ap-elevated)] text-[var(--ap-text-muted)]',
                        )}
                      >
                        {file.status}
                      </span>
                    </div>
                    <div className="truncate font-mono text-xs font-medium text-[var(--ap-text)]">
                      {file.relativePath}
                    </div>
                    <div className="truncate font-mono text-[10px] text-[var(--ap-text-muted)]">
                      {file.targetPath}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Diff + Shiki Pane */}
          <div className="p-4 lg:col-span-8">
            {selectedDiff ? (
              <DiffViewer
                patch={selectedDiff.patch}
                title={`${TARGET_META[selectedDiff.target].label} · ${selectedDiff.targetPath}`}
                lang={inferLanguageFromPath(selectedDiff.relativePath)}
                theme={theme}
                defaultMode="unified"
                allowShikiPreview
                maxHeightClass="max-h-[380px]"
              />
            ) : (
              <div className="py-16 text-center text-xs text-[var(--ap-text-muted)]">
                暂无可预览的编译文件 Diff
              </div>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
