import { useEffect } from 'react';
import { Command } from 'cmdk';
import {
  Activity,
  BarChart3,
  FileCode2,
  GitCompareArrows,
  Moon,
  Play,
  RefreshCw,
  ScanSearch,
  Search,
  Server,
  Sparkles,
  Sun,
} from 'lucide-react';
import type { ConnectionMode, ThemeMode, WorkbenchViewId } from '../../lib/types';

export interface CommandPaletteActions {
  onSelectView: (view: WorkbenchViewId) => void;
  onRunScan: () => void;
  onRunIngest: () => void;
  onRunSyncPreview: () => void;
  onRunSmokeEval: () => void;
  onExportPromptfoo: () => void;
  onRefreshPreflight: () => void;
  onToggleMode: (mode: ConnectionMode) => void;
  onToggleTheme: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  mode,
  theme,
  actions,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  mode: ConnectionMode;
  theme: ThemeMode;
  actions: CommandPaletteActions;
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  const exec = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 pt-[12vh] backdrop-blur-xs px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-[var(--ap-border-strong)] bg-[var(--ap-surface)] shadow-2xl">
        <Command label="AgentPort 全局命令面板">
          <div className="flex items-center gap-2 border-b border-[var(--ap-border)] px-3.5 py-2.5">
            <Search className="h-4 w-4 text-[var(--ap-text-muted)]" />
            <Command.Input
              autoFocus
              placeholder="输入视图名称、动作或端点（如 scan、eval、promptfoo、回滚）..."
              className="w-full bg-transparent text-sm text-[var(--ap-text)] outline-none placeholder:text-[var(--ap-text-muted)]"
            />
            <kbd className="rounded border border-[var(--ap-border)] bg-[var(--ap-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ap-text-muted)]">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-[360px] overflow-y-auto p-2">
            <Command.Empty>未找到匹配的命令或工作台视图</Command.Empty>

            <Command.Group heading="切换工作台视图">
              <Command.Item
                value="scan 资产扫描 隐私分级 24kb 预算"
                onSelect={() => exec(() => actions.onSelectView('scan'))}
              >
                <span className="flex items-center gap-2">
                  <ScanSearch className="h-4 w-4 text-sky-500" />
                  资产扫描与隐私分级向导
                </span>
                <span className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                  ScanView
                </span>
              </Command.Item>
              <Command.Item
                value="ingest 习惯萃取 git cnb dlp 审批"
                onSelect={() => exec(() => actions.onSelectView('ingest'))}
              >
                <span className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-amber-500" />
                  习惯与 Git/CNB 萃取工作台
                </span>
                <span className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                  IngestView
                </span>
              </Command.Item>
              <Command.Item
                value="sync 跨端编译 能力拓扑图 diff 回滚"
                onSelect={() => exec(() => actions.onSelectView('sync'))}
              >
                <span className="flex items-center gap-2">
                  <GitCompareArrows className="h-4 w-4 text-emerald-500" />
                  跨端编译、能力拓扑图与同步 Diff
                </span>
                <span className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                  SyncView
                </span>
              </Command.Item>
              <Command.Item
                value="eval skill parity lift 评测 仪表盘 promptfoo"
                onSelect={() => exec(() => actions.onSelectView('eval'))}
              >
                <span className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-sky-500" />
                  Skill Parity Eval 仪表盘
                </span>
                <span className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                  EvalView
                </span>
              </Command.Item>
              <Command.Item
                value="trace 轨迹回放 waterfall hook 根因诊断 编辑器"
                onSelect={() => exec(() => actions.onSelectView('trace'))}
              >
                <span className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-rose-500" />
                  轨迹回放与根因诊断器
                </span>
                <span className="font-mono text-[11px] text-[var(--ap-text-muted)]">
                  TraceView
                </span>
              </Command.Item>
            </Command.Group>

            <Command.Group heading="快速执行">
              <Command.Item
                value="run scan 执行只读体检扫描"
                onSelect={() => exec(actions.onRunScan)}
              >
                <span className="flex items-center gap-2">
                  <Play className="h-3.5 w-3.5 text-emerald-500" />
                  立即执行只读资产扫描 (POST /api/scan)
                </span>
              </Command.Item>
              <Command.Item
                value="run ingest 运行本地习惯与 git 萃取"
                onSelect={() => exec(actions.onRunIngest)}
              >
                <span className="flex items-center gap-2">
                  <Play className="h-3.5 w-3.5 text-amber-500" />
                  运行本地习惯与 Git 萃取 (POST /api/ingest/run)
                </span>
              </Command.Item>
              <Command.Item
                value="sync preview dry-run 跨端编译预览"
                onSelect={() => exec(actions.onRunSyncPreview)}
              >
                <span className="flex items-center gap-2">
                  <Play className="h-3.5 w-3.5 text-sky-500" />
                  生成四端同步 Dry-run 预览 (POST /api/sync/preview)
                </span>
              </Command.Item>
              <Command.Item
                value="run smoke eval 运行烟雾评测"
                onSelect={() => exec(actions.onRunSmokeEval)}
              >
                <span className="flex items-center gap-2">
                  <Play className="h-3.5 w-3.5 text-emerald-500" />
                  运行 Smoke Eval 对比套件 (POST /api/eval/run)
                </span>
              </Command.Item>
              <Command.Item
                value="export promptfoo 导出 promptfooconfig.yaml"
                onSelect={() => exec(actions.onExportPromptfoo)}
              >
                <span className="flex items-center gap-2">
                  <FileCode2 className="h-3.5 w-3.5 text-sky-500" />
                  导出 promptfooconfig.yaml (含二次 DLP 校验)
                </span>
              </Command.Item>
              <Command.Item
                value="preflight 重新探测本机 cli 状态"
                onSelect={() => exec(actions.onRefreshPreflight)}
              >
                <span className="flex items-center gap-2">
                  <RefreshCw className="h-3.5 w-3.5 text-[var(--ap-text-muted)]" />
                  重新探测本机 CLI Preflight 状态
                </span>
              </Command.Item>
            </Command.Group>

            <Command.Group heading="环境与外观">
              <Command.Item
                value="mode switch daemon demo 切换数据源"
                onSelect={() =>
                  exec(() =>
                    actions.onToggleMode(mode === 'daemon' ? 'demo' : 'daemon'),
                  )
                }
              >
                <span className="flex items-center gap-2">
                  <Server className="h-3.5 w-3.5 text-sky-500" />
                  {mode === 'daemon'
                    ? '切换至离线演示数据预览'
                    : '连接本机 Hono Daemon (127.0.0.1)'}
                </span>
              </Command.Item>
              <Command.Item
                value="theme dark light 切换明暗主题"
                onSelect={() => exec(actions.onToggleTheme)}
              >
                <span className="flex items-center gap-2">
                  {theme === 'dark' ? (
                    <Sun className="h-3.5 w-3.5 text-amber-400" />
                  ) : (
                    <Moon className="h-3.5 w-3.5 text-sky-500" />
                  )}
                  切换至{theme === 'dark' ? '浅色' : '深色'}主题
                </span>
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
