import {
  Activity,
  BarChart3,
  GitCompareArrows,
  Lock,
  ScanSearch,
  Sparkles,
  Waypoints,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import type { WorkbenchViewId } from '../../lib/types';

export interface SidebarCounts {
  scanIssues: number;
  ingestPending: number;
  syncDiffs: number;
  evalPassPct: number | null;
  traceCount: number;
}

const NAV_ITEMS: Array<{
  id: WorkbenchViewId;
  label: string;
  sublabel: string;
  icon: typeof ScanSearch;
  shortcut: string;
}> = [
  {
    id: 'scan',
    label: '资产扫描',
    sublabel: '体检 · 预算 · 隐私分级',
    icon: ScanSearch,
    shortcut: '1',
  },
  {
    id: 'ingest',
    label: '习惯萃取',
    sublabel: '历史 · Git · DLP 审批',
    icon: Sparkles,
    shortcut: '2',
  },
  {
    id: 'sync',
    label: '跨端同步',
    sublabel: '拓扑图 · 降级 · Diff',
    icon: GitCompareArrows,
    shortcut: '3',
  },
  {
    id: 'eval',
    label: '效果评测',
    sublabel: 'Parity · Skill Lift',
    icon: BarChart3,
    shortcut: '4',
  },
  {
    id: 'trace',
    label: '轨迹诊断',
    sublabel: 'Waterfall · 现场调优',
    icon: Activity,
    shortcut: '5',
  },
];

export function Sidebar({
  activeView,
  onSelectView,
  counts,
  daemonVersion,
}: {
  activeView: WorkbenchViewId;
  onSelectView: (view: WorkbenchViewId) => void;
  counts: SidebarCounts;
  daemonVersion?: string;
}) {
  const getBadge = (id: WorkbenchViewId): { text: string; tone?: string } | null => {
    if (id === 'scan' && counts.scanIssues > 0) {
      return {
        text: String(counts.scanIssues),
        tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30',
      };
    }
    if (id === 'ingest' && counts.ingestPending > 0) {
      return {
        text: String(counts.ingestPending),
        tone: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
      };
    }
    if (id === 'sync' && counts.syncDiffs > 0) {
      return {
        text: String(counts.syncDiffs),
        tone: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
      };
    }
    if (id === 'eval' && counts.evalPassPct !== null) {
      return {
        text: `${Math.round(counts.evalPassPct)}%`,
        tone: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      };
    }
    if (id === 'trace' && counts.traceCount > 0) {
      return {
        text: String(counts.traceCount),
        tone: 'bg-[var(--ap-elevated)] text-[var(--ap-text-secondary)] border-[var(--ap-border)]',
      };
    }
    return null;
  };

  return (
    <aside className="flex h-full w-[224px] shrink-0 flex-col border-r border-[var(--ap-border)] bg-[var(--ap-surface)]">
      {/* Brand */}
      <div className="flex h-[52px] items-center gap-2.5 border-b border-[var(--ap-border)] px-4">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-400">
          <Waypoints className="h-4 w-4" />
        </div>
        <div className="min-w-0 leading-tight">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-semibold tracking-tight text-[var(--ap-text)]">
              AgentPort
            </span>
            <span className="rounded border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-1 py-0.2 font-mono text-[10px] text-[var(--ap-text-muted)]">
              CAP v1
            </span>
          </div>
          <div className="truncate text-[11px] text-[var(--ap-text-muted)]">
            跨端 AI 习惯工作台
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto p-2.5" aria-label="工作台视图">
        <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ap-text-muted)]">
          工作流阶段
        </div>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          const badge = getBadge(item.id);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              className={cn(
                'group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                isActive
                  ? 'bg-[var(--ap-elevated)] text-[var(--ap-text)] shadow-xs'
                  : 'text-[var(--ap-text-secondary)] hover:bg-[var(--ap-elevated)]/60 hover:text-[var(--ap-text)]',
              )}
            >
              {isActive && (
                <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-sky-500" />
              )}
              <Icon
                className={cn(
                  'h-4 w-4 shrink-0',
                  isActive
                    ? 'text-sky-600 dark:text-sky-400'
                    : 'text-[var(--ap-text-muted)] group-hover:text-[var(--ap-text-secondary)]',
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-[13px] font-medium">
                    {item.label}
                  </span>
                  {badge && (
                    <span
                      className={cn(
                        'rounded border px-1.5 py-0 font-mono text-[10px] tabular-nums leading-4',
                        badge.tone,
                      )}
                    >
                      {badge.text}
                    </span>
                  )}
                </div>
                <div className="truncate text-[11px] text-[var(--ap-text-muted)]">
                  {item.sublabel}
                </div>
              </div>
            </button>
          );
        })}
      </nav>

      {/* Footer Security Baseline */}
      <div className="border-t border-[var(--ap-border)] p-3">
        <div className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/50 p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--ap-text)]">
            <Lock className="h-3.5 w-3.5 text-emerald-500" />
            本地零外传 · Fail-Closed DLP
          </div>
          <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[var(--ap-text-muted)]">
            <span>127.0.0.1 Cookie</span>
            <span>{daemonVersion ?? 'v0.1.0'}</span>
          </div>
        </div>
      </div>
    </aside>
  );
}
