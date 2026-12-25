import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Command,
  Moon,
  RefreshCw,
  Server,
  Sparkles,
  Sun,
  Terminal,
  XCircle,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import type {
  ConnectionMode,
  PreflightResponse,
  SseStatus,
  ThemeMode,
  WorkbenchViewId,
} from '../../lib/types';
import { Badge } from '../ui/Badge';

const VIEW_TITLES: Record<WorkbenchViewId, { title: string; desc: string }> = {
  scan: {
    title: '资产扫描与隐私分级',
    desc: '只读体检四端配置断层、24 KB 预算与隐私边界',
  },
  ingest: {
    title: '习惯与 Git/CNB 萃取工作台',
    desc: '挖掘本地历史与提交，经 DLP 脱敏后审批落盘',
  },
  sync: {
    title: '跨端编译、能力拓扑与同步 Diff',
    desc: 'CAP IR 显式降级编译、预览与快照回滚',
  },
  eval: {
    title: 'Skill Parity Eval 仪表盘',
    desc: 'No-Skill vs With-Skill 净增益、四层门禁与导出',
  },
  trace: {
    title: '轨迹回放与根因诊断器',
    desc: '并排 Waterfall 时间轴、Hook 自纠与现场调优',
  },
};

export interface LiveProgressState {
  label: string;
  percent?: number;
  active: boolean;
}

export function TopBar({
  activeView,
  mode,
  onToggleMode,
  sseStatus,
  preflight,
  onRefreshPreflight,
  preflightLoading,
  theme,
  onToggleTheme,
  onOpenCommandPalette,
  liveProgress,
}: {
  activeView: WorkbenchViewId;
  mode: ConnectionMode;
  onToggleMode: (next: ConnectionMode) => void;
  sseStatus: SseStatus;
  preflight: PreflightResponse | null;
  onRefreshPreflight: () => void;
  preflightLoading: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
  liveProgress: LiveProgressState | null;
}) {
  const [preflightOpen, setPreflightOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!preflightOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPreflightOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [preflightOpen]);

  const meta = VIEW_TITLES[activeView];
  const agentClis = preflight?.clis.filter((c) =>
    ['claude-code', 'codex-cli', 'gemini-cli', 'antigravity'].includes(c.id),
  );
  const installedAgentCount =
    agentClis?.filter((c) => c.installed).length ?? 0;

  return (
    <header className="relative z-20 shrink-0 border-b border-[var(--ap-border)] bg-[var(--ap-surface)]">
      <div className="flex h-[52px] items-center justify-between gap-2.5 px-4">
        {/* Left: View title (single-line, title never clipped at 1280px+) */}
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <h1
            className="shrink-0 whitespace-nowrap text-sm font-semibold text-[var(--ap-text)] max-sm:shrink max-sm:truncate"
            title={meta.title}
          >
            {meta.title}
          </h1>
          <span
            className="hidden min-w-0 truncate text-xs text-[var(--ap-text-muted)] xl:inline"
            title={meta.desc}
          >
            · {meta.desc}
          </span>
        </div>

        {/* Right: Status & Controls (strictly single-line pills) */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* SSE indicator */}
          <div
            className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--ap-border)] bg-[var(--ap-elevated)]/70 px-2 py-1 text-[11px] leading-none text-[var(--ap-text-secondary)] md:inline-flex"
            title="Server-Sent Events (/api/events) 实时连接态"
          >
            <span
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                sseStatus === 'connected' && 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]',
                sseStatus === 'connecting' && 'animate-pulse bg-amber-500',
                sseStatus === 'demo' && 'bg-sky-500',
                sseStatus === 'disconnected' && 'bg-rose-500',
              )}
            />
            <span className="font-mono text-[11px] whitespace-nowrap">
              {sseStatus === 'connected'
                ? 'SSE 实时'
                : sseStatus === 'connecting'
                  ? 'SSE 重连'
                  : sseStatus === 'demo'
                    ? '离线预览'
                    : 'SSE 离线'}
            </span>
          </div>

          {/* Preflight CLI Pill */}
          <div className="relative shrink-0" ref={popoverRef}>
            <button
              type="button"
              onClick={() => setPreflightOpen((v) => !v)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--ap-border)] bg-[var(--ap-elevated)]/70 px-2 py-1 text-[11px] font-medium leading-none text-[var(--ap-text-secondary)] transition-colors hover:border-[var(--ap-border-strong)] hover:text-[var(--ap-text)] cursor-pointer"
              title={
                preflight
                  ? `CLI 探测：${preflight.readyHeadlessAgentCount} 个无头可用 / ${installedAgentCount} 个已安装客户端`
                  : '正在探测本机 CLI'
              }
            >
              <Terminal className="h-3 w-3 shrink-0 text-sky-500" />
              <span className="font-mono tabular-nums whitespace-nowrap">
                CLI{' '}
                {preflight
                  ? `${preflight.readyHeadlessAgentCount}无头/${installedAgentCount}端`
                  : '探测中'}
              </span>
            </button>

            {preflightOpen && (
              <div className="absolute right-0 mt-2 w-[380px] rounded-xl border border-[var(--ap-border-strong)] bg-[var(--ap-surface)] p-3 shadow-xl">
                <div className="flex items-center justify-between border-b border-[var(--ap-border)] pb-2">
                  <div>
                    <div className="text-xs font-semibold text-[var(--ap-text)]">
                      本机 CLI Preflight 探测状态
                    </div>
                    <div className="font-mono text-[10px] text-[var(--ap-text-muted)]">
                      {preflight
                        ? `${preflight.platform} · Node ${preflight.nodeVersion}`
                        : '等待探测结果'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onRefreshPreflight}
                    disabled={preflightLoading}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-2 py-1 text-[11px] text-[var(--ap-text-secondary)] hover:text-[var(--ap-text)] cursor-pointer"
                  >
                    <RefreshCw
                      className={cn(
                        'h-3 w-3',
                        preflightLoading && 'animate-spin',
                      )}
                    />
                    重新探测
                  </button>
                </div>

                <div className="mt-2.5 max-h-[300px] space-y-1.5 overflow-y-auto">
                  {(preflight?.clis ?? []).map((cli) => (
                    <div
                      key={cli.id}
                      className="rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/40 px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          {cli.installed ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-rose-500" />
                          )}
                          <span className="font-mono text-xs font-medium text-[var(--ap-text)]">
                            {cli.id}
                          </span>
                          {cli.version && (
                            <span className="font-mono text-[10px] text-[var(--ap-text-muted)]">
                              v{cli.version.replace(/^v/, '')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {cli.authStatus === 'authenticated' && (
                            <Badge tone="emerald">已鉴权</Badge>
                          )}
                          {cli.authStatus === 'custom-provider' && (
                            <Badge tone="sky">自定义源</Badge>
                          )}
                          {cli.authStatus === 'unauthenticated' && (
                            <Badge tone="amber">未登录</Badge>
                          )}
                          {cli.id === 'gemini-cli' && (
                            <Badge tone="neutral">Legacy</Badge>
                          )}
                          {cli.headlessSupported &&
                            [
                              'claude-code',
                              'codex-cli',
                              'antigravity',
                              'gemini-cli',
                            ].includes(cli.id) && <Badge tone="sky">Headless</Badge>}
                        </div>
                      </div>
                      {cli.notes && (
                        <div className="mt-1 text-[11px] text-[var(--ap-text-muted)]">
                          {cli.notes}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Daemon vs Demo Toggle */}
          <div className="inline-flex shrink-0 items-center whitespace-nowrap rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => onToggleMode('daemon')}
              className={cn(
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium leading-none transition-colors cursor-pointer',
                mode === 'daemon'
                  ? 'bg-[var(--ap-surface)] text-[var(--ap-text)] shadow-xs'
                  : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
              )}
              title="连接本地 Hono Daemon (127.0.0.1)"
            >
              <Server className="h-3 w-3 shrink-0" />
              <span className="hidden sm:inline whitespace-nowrap">
                本机<span className="hidden 2xl:inline"> Daemon</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => onToggleMode('demo')}
              className={cn(
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium leading-none transition-colors cursor-pointer',
                mode === 'demo'
                  ? 'bg-[var(--ap-surface)] text-sky-600 dark:text-sky-400 shadow-xs'
                  : 'text-[var(--ap-text-muted)] hover:text-[var(--ap-text)]',
              )}
              title="离线脱敏演示数据预览"
            >
              <Sparkles className="h-3 w-3 shrink-0" />
              <span className="hidden sm:inline whitespace-nowrap">
                演示<span className="hidden 2xl:inline">预览</span>
              </span>
            </button>
          </div>

          {/* Command Palette button */}
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/70 px-2 text-[11px] text-[var(--ap-text-secondary)] transition-colors hover:border-[var(--ap-border-strong)] hover:text-[var(--ap-text)] cursor-pointer"
            title="打开全局命令面板 (Ctrl+K / Cmd+K)"
          >
            <Command className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden whitespace-nowrap 2xl:inline">命令</span>
            <kbd className="whitespace-nowrap rounded border border-[var(--ap-border-strong)] bg-[var(--ap-surface)] px-1 font-mono text-[10px] text-[var(--ap-text-muted)]">
              Ctrl K
            </kbd>
          </button>

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--ap-border)] bg-[var(--ap-elevated)]/70 text-[var(--ap-text-secondary)] transition-colors hover:border-[var(--ap-border-strong)] hover:text-[var(--ap-text)] cursor-pointer"
            title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            aria-label="切换主题"
          >
            {theme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Live SSE Progress Strip */}
      {liveProgress?.active && (
        <div className="border-t border-[var(--ap-border)] bg-sky-500/8 px-4 py-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="flex items-center gap-2 font-medium text-sky-700 dark:text-sky-300">
              <span className="h-1.5 w-1.5 animate-ping rounded-full bg-sky-500" />
              {liveProgress.label}
            </span>
            {typeof liveProgress.percent === 'number' && (
              <span className="font-mono tabular-nums text-sky-700 dark:text-sky-300">
                {Math.round(liveProgress.percent)}%
              </span>
            )}
          </div>
          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-sky-500/20">
            <div
              className="h-full rounded-full bg-sky-500 transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.max(8, liveProgress.percent ?? 35))}%`,
              }}
            />
          </div>
        </div>
      )}
    </header>
  );
}
