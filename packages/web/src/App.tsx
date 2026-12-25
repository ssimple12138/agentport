import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  createApiClient,
  subscribeAgentPortEvents,
} from './lib/api-client';
import {
  DEMO_EVAL_CASES,
  DEMO_EVAL_RUNS,
  DEMO_INGEST,
  DEMO_PREFLIGHT,
  DEMO_SCAN,
  DEMO_SYNC_PREVIEW,
} from './lib/mock-data';
import type {
  AgentPortSseEvent,
  ConnectionMode,
  EvalCaseSummary,
  EvalExportPromptfooResponse,
  EvalRunRequest,
  EvalRunSummary,
  HealthResponse,
  IngestApproveDecision,
  IngestApproveResponse,
  IngestRunRequest,
  IngestRunResponse,
  PreflightResponse,
  ScanRequest,
  ScanResponse,
  SseStatus,
  SyncApplyRequest,
  SyncApplyResponse,
  SyncPreviewRequest,
  SyncPreviewResult,
  SyncRollbackResponse,
  ThemeMode,
  TraceSelectionIntent,
  WorkbenchViewId,
} from './lib/types';
import {
  CommandPalette,
  type CommandPaletteActions,
} from './components/layout/CommandPalette';
import { Sidebar, type SidebarCounts } from './components/layout/Sidebar';
import { TopBar, type LiveProgressState } from './components/layout/TopBar';
import { ViewErrorBoundary } from './components/ui/ErrorBoundary';
import { ScanView } from './views/ScanView';

const IngestView = lazy(() =>
  import('./views/IngestView').then((m) => ({ default: m.IngestView })),
);
const SyncView = lazy(() =>
  import('./views/SyncView').then((m) => ({ default: m.SyncView })),
);
const EvalView = lazy(() =>
  import('./views/EvalView').then((m) => ({ default: m.EvalView })),
);
const TraceView = lazy(() =>
  import('./views/TraceView').then((m) => ({ default: m.TraceView })),
);

function ViewFallback() {
  return (
    <div className="flex h-64 items-center justify-center gap-2 rounded-xl border border-[var(--ap-border)] bg-[var(--ap-surface)] text-xs text-[var(--ap-text-muted)]">
      <Loader2 className="h-4 w-4 animate-spin text-sky-500" />
      正在加载工作台视图...
    </div>
  );
}

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  const saved = window.localStorage.getItem('agentport-theme');
  if (saved === 'light' || saved === 'dark') return saved;
  return 'dark';
}

export function App() {
  const [activeView, setActiveView] = useState<WorkbenchViewId>('scan');
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [mode, setMode] = useState<ConnectionMode>('demo');
  const [sseStatus, setSseStatus] = useState<SseStatus>('demo');
  const [commandOpen, setCommandOpen] = useState(false);
  const [liveProgress, setLiveProgress] = useState<LiveProgressState | null>(
    null,
  );
  const [daemonNotice, setDaemonNotice] = useState<string | null>(null);

  // Health & Preflight
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [preflight, setPreflight] = useState<PreflightResponse | null>(
    DEMO_PREFLIGHT,
  );
  const [preflightLoading, setPreflightLoading] = useState(false);

  // View 1: Scan state
  const [scanData, setScanData] = useState<ScanResponse | null>(DEMO_SCAN);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // View 2: Ingest state
  const [ingestData, setIngestData] = useState<IngestRunResponse | null>(
    DEMO_INGEST,
  );
  const [ingestLoading, setIngestLoading] = useState(false);
  const [ingestApproving, setIngestApproving] = useState(false);
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [lastApproveResult, setLastApproveResult] =
    useState<IngestApproveResponse | null>(null);

  // View 3: Sync state
  const [syncData, setSyncData] = useState<SyncPreviewResult | null>(
    DEMO_SYNC_PREVIEW,
  );
  const [syncPreviewLoading, setSyncPreviewLoading] = useState(false);
  const [syncApplyLoading, setSyncApplyLoading] = useState(false);
  const [syncRollbackLoading, setSyncRollbackLoading] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastApply, setLastApply] = useState<SyncApplyResponse | null>(null);
  const [lastRollback, setLastRollback] =
    useState<SyncRollbackResponse | null>(null);

  // View 4 & 5: Eval & Trace state
  const [evalCases, setEvalCases] = useState<EvalCaseSummary[]>(
    DEMO_EVAL_CASES.cases,
  );
  const [evalRuns, setEvalRuns] = useState<EvalRunSummary[]>(DEMO_EVAL_RUNS);
  const [evalRunning, setEvalRunning] = useState(false);
  const [promptfooExporting, setPromptfooExporting] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [promptfooData, setPromptfooData] =
    useState<EvalExportPromptfooResponse | null>(null);
  const [sseLogs, setSseLogs] = useState<string[]>([]);
  const [traceIntent, setTraceIntent] = useState<TraceSelectionIntent | null>(
    null,
  );

  const client = useMemo(() => createApiClient(mode), [mode]);

  // Apply light/dark theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.classList.remove('light');
    } else {
      root.classList.remove('dark');
      root.classList.add('light');
    }
    window.localStorage.setItem('agentport-theme', theme);
  }, [theme]);

  // Probe local daemon once on mount; seamlessly auto-connect if available, else remain in demo preview
  useEffect(() => {
    let cancelled = false;
    const daemonProbe = createApiClient('daemon');
    daemonProbe
      .health()
      .then((h) => {
        if (cancelled) return;
        if (h.ok) {
          setHealth(h);
          setMode('daemon');
          setDaemonNotice(null);
        }
      })
      .catch(() => {
        // Local daemon is offline; stay in offline demo preview mode without blocking UX
        if (!cancelled) {
          setMode('demo');
          setSseStatus('demo');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load initial preflight + eval cases/runs when mode changes
  const refreshPreflight = useCallback(async () => {
    setPreflightLoading(true);
    try {
      const res = await client.preflight();
      setPreflight(res);
      setDaemonNotice(null);
    } catch (err) {
      if (mode === 'daemon') {
        setDaemonNotice(
          `无法连接本机 Daemon (${err instanceof Error ? err.message : String(err)})，可切换至「演示预览」或启动 npx agentport ui。`,
        );
      }
    } finally {
      setPreflightLoading(false);
    }
  }, [client, mode]);

  useEffect(() => {
    let cancelled = false;
    refreshPreflight();
    Promise.all([client.evalCases(), client.evalRuns()])
      .then(([casesRes, runsRes]) => {
        if (cancelled) return;
        if (casesRes.cases.length > 0) setEvalCases(casesRes.cases);
        if (runsRes.runs.length > 0) setEvalRuns(runsRes.runs);
      })
      .catch((err) => {
        if (!cancelled && mode === 'daemon') {
          setEvalError(
            `评测数据加载失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, refreshPreflight]);

  // Subscribe to SSE (/api/events) when in daemon mode
  useEffect(() => {
    if (mode === 'demo') {
      setSseStatus('demo');
      return;
    }

    setSseStatus('connecting');
    const unsubscribe = subscribeAgentPortEvents({
      onOpen: () => {
        setSseStatus('connected');
      },
      onEvent: (ev: AgentPortSseEvent) => {
        if (ev.type === 'connected') {
          setSseStatus('connected');
        } else if (ev.type === 'scan:progress') {
          setLiveProgress({
            active: true,
            label: `扫描进行中：${ev.stage}`,
            percent: ev.percent,
          });
        } else if (ev.type === 'scan:complete') {
          setLiveProgress(null);
        } else if (ev.type === 'ingest:progress') {
          setLiveProgress({
            active: true,
            label: `习惯萃取：${ev.stage}`,
            percent: ev.percent,
          });
        } else if (ev.type === 'ingest:complete') {
          setLiveProgress(null);
        } else if (ev.type === 'sync:progress') {
          setLiveProgress({
            active: true,
            label: `同步编译 [${ev.target}]：${ev.stage}`,
          });
        } else if (ev.type === 'sync:complete') {
          setLiveProgress(null);
        } else if (ev.type === 'eval:run_started') {
          setLiveProgress({
            active: true,
            label: `Eval 运行中 (${ev.caseIds.length} 用例 × ${ev.targets.length} 端)`,
            percent: 15,
          });
          setSseLogs((prev) => [
            ...prev,
            `[${ev.timestamp.slice(11, 19)}] RUN STARTED ${ev.runId} (${ev.caseIds.join(', ')})`,
          ]);
        } else if (ev.type === 'eval:trace_event') {
          setSseLogs((prev) => [
            ...prev,
            `[${ev.timestamp.slice(11, 19)}] [${ev.target}/${ev.variant}] ${ev.caseId}: ${ev.event.summary}`,
          ]);
        } else if (ev.type === 'eval:cell_complete') {
          setSseLogs((prev) => [
            ...prev,
            `[${ev.timestamp.slice(11, 19)}] CELL COMPLETE ${ev.cell.caseId} (${ev.cell.target}): ${Math.round(ev.cell.passRate * 100)}%`,
          ]);
        } else if (ev.type === 'eval:run_complete') {
          setLiveProgress(null);
          setSseLogs((prev) => [
            ...prev,
            `[${ev.timestamp.slice(11, 19)}] RUN COMPLETE ${ev.runId}: ${Math.round(ev.overallPassRate * 100)}%`,
          ]);
        } else if (ev.type === 'error') {
          setLiveProgress(null);
          setSseLogs((prev) => [
            ...prev,
            `[${ev.timestamp.slice(11, 19)}] ERROR [${ev.scope}]: ${ev.message}`,
          ]);
        }
      },
      onError: () => {
        setSseStatus('disconnected');
      },
    });

    return unsubscribe;
  }, [mode]);

  // Action handlers
  const handleRunScan = useCallback(
    async (req?: ScanRequest) => {
      setScanLoading(true);
      setScanError(null);
      setLiveProgress({
        active: true,
        label: '正在只读扫描四端配置与规则预算...',
        percent: 45,
      });
      try {
        const res = await client.scan(req);
        setScanData(res);
      } catch (err) {
        setScanError(err instanceof Error ? err.message : String(err));
      } finally {
        setScanLoading(false);
        setLiveProgress(null);
      }
    },
    [client],
  );

  const handleRunIngest = useCallback(
    async (req: IngestRunRequest) => {
      setIngestLoading(true);
      setIngestError(null);
      setLastApproveResult(null);
      setLiveProgress({
        active: true,
        label: '正在挖掘本地历史、Git 提交并执行五道防线 DLP 脱敏...',
        percent: 55,
      });
      try {
        const res = await client.ingestRun(req);
        setIngestData(res);
      } catch (err) {
        setIngestError(err instanceof Error ? err.message : String(err));
      } finally {
        setIngestLoading(false);
        setLiveProgress(null);
      }
    },
    [client],
  );

  const handleApproveIngest = useCallback(
    async (decisions: IngestApproveDecision[]) => {
      if (!ingestData) return;
      setIngestApproving(true);
      setIngestError(null);
      try {
        const res = await client.ingestApprove({
          runId: ingestData.runId,
          decisions,
        });
        setLastApproveResult(res);
        if (!res.blockedByDlp) {
          setIngestData((prev) => {
            if (!prev) return prev;
            const decisionMap = new Map(
              decisions.map((d) => [d.candidateId, d.action]),
            );
            return {
              ...prev,
              candidates: prev.candidates.map((c) => {
                const act = decisionMap.get(c.id);
                if (!act) return c;
                return {
                  ...c,
                  status: act === 'reject' ? 'rejected' : 'approved',
                };
              }),
            };
          });
        }
      } catch (err) {
        setIngestError(err instanceof Error ? err.message : String(err));
      } finally {
        setIngestApproving(false);
      }
    },
    [client, ingestData],
  );

  const handleSyncPreview = useCallback(
    async (req: SyncPreviewRequest) => {
      setSyncPreviewLoading(true);
      setSyncError(null);
      setLiveProgress({
        active: true,
        label: '正在编译 CAP IR 并生成四端显式降级与 Diff...',
        percent: 50,
      });
      try {
        const res = await client.syncPreview(req);
        setSyncData(res);
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncPreviewLoading(false);
        setLiveProgress(null);
      }
    },
    [client],
  );

  const handleSyncApply = useCallback(
    async (req: SyncApplyRequest) => {
      setSyncApplyLoading(true);
      setSyncError(null);
      setLastRollback(null);
      setLiveProgress({
        active: true,
        label: '正在创建字节级快照并应用 Manifest 安全写入...',
        percent: 70,
      });
      try {
        const res = await client.syncApply(req);
        setSyncData(res);
        setLastApply(res);
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncApplyLoading(false);
        setLiveProgress(null);
      }
    },
    [client],
  );

  const handleSyncRollback = useCallback(
    async (snapshotId: string) => {
      setSyncRollbackLoading(true);
      setSyncError(null);
      try {
        const res = await client.syncRollback({ snapshotId });
        setLastRollback(res);
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncRollbackLoading(false);
      }
    },
    [client],
  );

  const handleRunEval = useCallback(
    async (req: EvalRunRequest) => {
      setEvalRunning(true);
      setEvalError(null);
      const stamp = new Date().toISOString().slice(11, 19);
      setSseLogs((prev) => [
        ...prev,
        `[${stamp}] 启动 Eval (${req.tier ?? 'smoke'} · targets: ${(req.targets ?? []).join(', ')})`,
      ]);
      setLiveProgress({
        active: true,
        label: `正在执行 ${req.tier ?? 'smoke'} Eval 跨端沙箱评测...`,
        percent: 60,
      });
      try {
        const res = await client.evalRun(req);
        if (res.summary) {
          setEvalRuns((prev) => [res.summary!, ...prev]);
          setSseLogs((prev) => [
            ...prev,
            `[${new Date().toISOString().slice(11, 19)}] 完成 ${res.runId} · 总通过率 ${Math.round(res.summary!.aggregate.overallPassRate * 100)}%`,
          ]);
        } else {
          const refreshed = await client.evalRuns();
          if (refreshed.runs.length > 0) setEvalRuns(refreshed.runs);
        }
      } catch (err) {
        setEvalError(err instanceof Error ? err.message : String(err));
      } finally {
        setEvalRunning(false);
        setLiveProgress(null);
      }
    },
    [client],
  );

  const handleExportPromptfoo = useCallback(
    async (caseIds?: string[]) => {
      setPromptfooExporting(true);
      setEvalError(null);
      try {
        const res = await client.evalExportPromptfoo({ caseIds });
        setPromptfooData(res);
      } catch (err) {
        setEvalError(err instanceof Error ? err.message : String(err));
      } finally {
        setPromptfooExporting(false);
      }
    },
    [client],
  );

  const handleInspectTrace = useCallback((intent: TraceSelectionIntent) => {
    setTraceIntent(intent);
    setActiveView('trace');
  }, []);

  const sidebarCounts = useMemo<SidebarCounts>(() => {
    const latestRun = evalRuns[0];
    const traceCount = latestRun
      ? latestRun.cells.reduce((acc, c) => acc + c.traces.length, 0)
      : 0;
    return {
      scanIssues:
        (scanData?.summary.critical ?? 0) + (scanData?.summary.error ?? 0),
      ingestPending:
        ingestData?.candidates.filter((c) => c.status === 'pending').length ??
        0,
      syncDiffs:
        syncData?.diffs.filter((d) => d.status !== 'unchanged').length ?? 0,
      evalPassPct: latestRun
        ? latestRun.aggregate.overallPassRate * 100
        : null,
      traceCount,
    };
  }, [scanData, ingestData, syncData, evalRuns]);

  const commandActions = useMemo<CommandPaletteActions>(
    () => ({
      onSelectView: setActiveView,
      onRunScan: () => {
        setActiveView('scan');
        handleRunScan();
      },
      onRunIngest: () => {
        setActiveView('ingest');
        handleRunIngest({ withCnb: true, useCluster: false });
      },
      onRunSyncPreview: () => {
        setActiveView('sync');
        handleSyncPreview({ profileDir: '~/.agentport/profiles/public' });
      },
      onRunSmokeEval: () => {
        setActiveView('eval');
        handleRunEval({
          tier: 'smoke',
          targets: ['claude-code', 'codex-cli', 'antigravity'],
          variants: ['no-skill', 'with-skill'],
          dryRunMock: true,
        });
      },
      onExportPromptfoo: () => {
        setActiveView('eval');
        handleExportPromptfoo();
      },
      onRefreshPreflight: refreshPreflight,
      onToggleMode: (next) => {
        setDaemonNotice(null);
        setMode(next);
      },
      onToggleTheme: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
    }),
    [
      handleRunScan,
      handleRunIngest,
      handleSyncPreview,
      handleRunEval,
      handleExportPromptfoo,
      refreshPreflight,
    ],
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--ap-bg)] text-[var(--ap-text)]">
      <Sidebar
        activeView={activeView}
        onSelectView={setActiveView}
        counts={sidebarCounts}
        daemonVersion={health?.version}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          activeView={activeView}
          mode={mode}
          onToggleMode={(next) => {
            setDaemonNotice(null);
            setMode(next);
          }}
          sseStatus={sseStatus}
          preflight={preflight}
          onRefreshPreflight={refreshPreflight}
          preflightLoading={preflightLoading}
          theme={theme}
          onToggleTheme={() =>
            setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
          }
          onOpenCommandPalette={() => setCommandOpen(true)}
          liveProgress={liveProgress}
        />

        {daemonNotice && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-200">
            <span>{daemonNotice}</span>
            <button
              type="button"
              onClick={() => {
                setMode('demo');
                setDaemonNotice(null);
              }}
              className="rounded border border-amber-500/40 px-2 py-0.5 font-medium hover:bg-amber-500/15 cursor-pointer"
            >
              切换演示预览
            </button>
          </div>
        )}

        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          <div className="mx-auto max-w-[1440px]">
            <ViewErrorBoundary
              activeView={activeView}
              onSwitchView={setActiveView}
            >
              <Suspense fallback={<ViewFallback />}>
                {activeView === 'scan' && (
                  <ScanView
                    scanData={scanData}
                    loading={scanLoading}
                    error={scanError}
                    theme={theme}
                    onRunScan={handleRunScan}
                    onNavigate={setActiveView}
                  />
                )}

                {activeView === 'ingest' && (
                  <IngestView
                    ingestData={ingestData}
                    loading={ingestLoading}
                    approving={ingestApproving}
                    error={ingestError}
                    lastApproveResult={lastApproveResult}
                    theme={theme}
                    onRunIngest={handleRunIngest}
                    onApprove={handleApproveIngest}
                  />
                )}

                {activeView === 'sync' && (
                  <SyncView
                    syncData={syncData}
                    loadingPreview={syncPreviewLoading}
                    loadingApply={syncApplyLoading}
                    loadingRollback={syncRollbackLoading}
                    error={syncError}
                    lastApply={lastApply}
                    lastRollback={lastRollback}
                    theme={theme}
                    onPreview={handleSyncPreview}
                    onApply={handleSyncApply}
                    onRollback={handleSyncRollback}
                  />
                )}

                {activeView === 'eval' && (
                  <EvalView
                    cases={evalCases}
                    runs={evalRuns}
                    running={evalRunning}
                    exporting={promptfooExporting}
                    error={evalError}
                    promptfooData={promptfooData}
                    sseLogs={sseLogs}
                    theme={theme}
                    onRunEval={handleRunEval}
                    onExportPromptfoo={handleExportPromptfoo}
                    onClearPromptfoo={() => setPromptfooData(null)}
                    onInspectTrace={handleInspectTrace}
                  />
                )}

                {activeView === 'trace' && (
                  <TraceView
                    cases={evalCases}
                    runs={evalRuns}
                    selectionIntent={traceIntent}
                    runningRerun={evalRunning}
                    theme={theme}
                    onRerunSingleCase={handleRunEval}
                  />
                )}
              </Suspense>
            </ViewErrorBoundary>
          </div>
        </main>
      </div>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        mode={mode}
        theme={theme}
        actions={commandActions}
      />
    </div>
  );
}
