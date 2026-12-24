import {
  API_ROUTES,
  type AgentPortSseEvent,
  type ConnectionMode,
  type EvalCasesResponse,
  type EvalExportPromptfooRequest,
  type EvalExportPromptfooResponse,
  type EvalRunRequest,
  type EvalRunResponse,
  type EvalRunsResponse,
  type HealthResponse,
  type IngestApproveRequest,
  type IngestApproveResponse,
  type IngestRunRequest,
  type IngestRunResponse,
  type PreflightResponse,
  type ScanRequest,
  type ScanResponse,
  type SyncApplyRequest,
  type SyncApplyResponse,
  type SyncPreviewRequest,
  type SyncPreviewResult,
  type SyncRollbackRequest,
  type SyncRollbackResponse,
} from './types';
import {
  DEMO_EVAL_CASES,
  DEMO_EVAL_RUNS,
  DEMO_HEALTH,
  DEMO_INGEST,
  DEMO_PREFLIGHT,
  DEMO_PROMPTFOO_EXPORT,
  DEMO_SCAN,
  DEMO_SYNC_PREVIEW,
} from './mock-data';

export class ApiClientError extends Error {
  readonly status: number;
  readonly route: string;

  constructor(route: string, status: number, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.route = route;
  }
}

async function requestJson<TResponse>(
  route: string,
  init?: RequestInit,
): Promise<TResponse> {
  const response = await fetch(route, {
    credentials: 'include',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await response.text();
  if (!response.ok) {
    let detail = text || response.statusText;
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      detail = parsed.error ?? parsed.message ?? detail;
    } catch {
      // Non-JSON error body; keep raw text
    }
    throw new ApiClientError(route, response.status, detail);
  }

  if (!text) {
    return {} as TResponse;
  }
  return JSON.parse(text) as TResponse;
}

function demoDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ApiClient {
  health(): Promise<HealthResponse>;
  preflight(): Promise<PreflightResponse>;
  scan(req?: ScanRequest): Promise<ScanResponse>;
  ingestRun(req?: IngestRunRequest): Promise<IngestRunResponse>;
  ingestApprove(req: IngestApproveRequest): Promise<IngestApproveResponse>;
  syncPreview(req: SyncPreviewRequest): Promise<SyncPreviewResult>;
  syncApply(req: SyncApplyRequest): Promise<SyncApplyResponse>;
  syncRollback(req: SyncRollbackRequest): Promise<SyncRollbackResponse>;
  evalCases(): Promise<EvalCasesResponse>;
  evalRuns(): Promise<EvalRunsResponse>;
  evalRun(req: EvalRunRequest): Promise<EvalRunResponse>;
  evalExportPromptfoo(
    req: EvalExportPromptfooRequest,
  ): Promise<EvalExportPromptfooResponse>;
}

export function createApiClient(mode: ConnectionMode): ApiClient {
  if (mode === 'demo') {
    return {
      async health() {
        await demoDelay(120);
        return { ...DEMO_HEALTH, timestamp: new Date().toISOString() };
      },
      async preflight() {
        await demoDelay(180);
        return { ...DEMO_PREFLIGHT, checkedAt: new Date().toISOString() };
      },
      async scan(req) {
        await demoDelay(420);
        return {
          ...DEMO_SCAN,
          scannedAt: new Date().toISOString(),
          workspaceDirRedacted:
            req?.workspaceDir?.trim() || DEMO_SCAN.workspaceDirRedacted,
        };
      },
      async ingestRun(req) {
        await demoDelay(520);
        return {
          ...DEMO_INGEST,
          ranAt: new Date().toISOString(),
          stats: {
            ...DEMO_INGEST.stats,
            cnbPrsScanned: req?.withCnb ? 104 : undefined,
          },
        };
      },
      async ingestApprove(req) {
        await demoDelay(380);
        const approved = req.decisions.filter((d) => d.action !== 'reject');
        const rejected = req.decisions.filter((d) => d.action === 'reject');
        return {
          runId: req.runId,
          appliedCount: approved.length,
          rejectedCount: rejected.length,
          writtenFiles: approved.map((d) => {
            const cand = DEMO_INGEST.candidates.find((c) => c.id === d.candidateId);
            const prefix =
              d.action === 'approve-l2'
                ? '<HOME>/.agentport/profiles/private/'
                : '<HOME>/.agentport/profiles/public/';
            return `${prefix}${cand?.targetFile ?? `${d.candidateId}.md`}`;
          }),
          blockedByDlp: false,
        };
      },
      async syncPreview(req) {
        await demoDelay(360);
        const activeTargets = req.targets?.length
          ? req.targets
          : DEMO_SYNC_PREVIEW.targets;
        return {
          ...DEMO_SYNC_PREVIEW,
          targets: activeTargets,
          degradationMatrix: DEMO_SYNC_PREVIEW.degradationMatrix.filter((d) =>
            activeTargets.includes(d.target),
          ),
          diffs: DEMO_SYNC_PREVIEW.diffs.filter((d) =>
            activeTargets.includes(d.target),
          ),
          conflicts: DEMO_SYNC_PREVIEW.conflicts.filter((c) =>
            activeTargets.includes(c.target),
          ),
          warnings: DEMO_SYNC_PREVIEW.warnings.filter((w) =>
            activeTargets.includes(w.target),
          ),
        };
      },
      async syncApply(req) {
        await demoDelay(480);
        const activeTargets = req.targets?.length
          ? req.targets
          : DEMO_SYNC_PREVIEW.targets;
        const stamp = new Date()
          .toISOString()
          .replace(/[:.]/g, '-')
          .slice(0, 19);
        const snapId = `snap-${stamp}-demo`;
        return {
          ...DEMO_SYNC_PREVIEW,
          targets: activeTargets,
          degradationMatrix: DEMO_SYNC_PREVIEW.degradationMatrix.filter((d) =>
            activeTargets.includes(d.target),
          ),
          diffs: DEMO_SYNC_PREVIEW.diffs.filter((d) =>
            activeTargets.includes(d.target),
          ),
          applied: true,
          snapshotId: snapId,
          snapshotDir: '<HOME>/.agentport/snapshots',
          appliedTargets: activeTargets.map((target) => ({
            target,
            writtenCount: DEMO_SYNC_PREVIEW.diffs.filter(
              (d) => d.target === target && d.status !== 'unchanged',
            ).length,
            unchangedCount: 2,
            deletedRetiredCount: target === 'codex-cli' ? 1 : 0,
            preservedUserModifiedCount: target === 'claude-code' ? 1 : 0,
          })),
        };
      },
      async syncRollback(req) {
        await demoDelay(360);
        return {
          snapshotId: req.snapshotId,
          restoredFiles: [
            '<HOME>/.gemini/config/hooks.json',
            '<HOME>/.claude/settings.json',
            '<HOME>/.codex/config.toml',
            '<HOME>/.gemini/GEMINI.md',
          ],
          removedCreatedFiles: [
            '<HOME>/.gemini/config/wrappers/agy-failclosed-wrapper.cjs',
            '<HOME>/.gemini/config/skills.json',
          ],
          verifiedBytes: true,
        };
      },
      async evalCases() {
        await demoDelay(140);
        return DEMO_EVAL_CASES;
      },
      async evalRuns() {
        await demoDelay(160);
        return { runs: DEMO_EVAL_RUNS };
      },
      async evalRun(req) {
        await demoDelay(650);
        const runId = `eval-run-${Date.now().toString(36)}`;
        const base = DEMO_EVAL_RUNS[0]!;
        const filteredCaseIds = req.caseIds?.length ? req.caseIds : base.caseIds;
        const filteredTargets = req.targets?.length ? req.targets : base.targets;
        const summary = {
          ...base,
          runId,
          tier: req.tier ?? 'smoke',
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          targets: filteredTargets,
          caseIds: filteredCaseIds,
          cells: base.cells.filter(
            (c) =>
              filteredCaseIds.includes(c.caseId) &&
              filteredTargets.includes(c.target),
          ),
          skillLifts: base.skillLifts.filter(
            (l) =>
              filteredCaseIds.includes(l.caseId) &&
              filteredTargets.includes(l.target),
          ),
        };
        return {
          runId,
          status: 'completed',
          summary,
        };
      },
      async evalExportPromptfoo() {
        await demoDelay(240);
        return DEMO_PROMPTFOO_EXPORT;
      },
    };
  }

  return {
    health: () => requestJson<HealthResponse>(API_ROUTES.health),
    preflight: () => requestJson<PreflightResponse>(API_ROUTES.preflight),
    scan: (req) =>
      requestJson<ScanResponse>(API_ROUTES.scan, {
        method: 'POST',
        body: JSON.stringify(req ?? {}),
      }),
    ingestRun: (req) =>
      requestJson<IngestRunResponse>(API_ROUTES.ingestRun, {
        method: 'POST',
        body: JSON.stringify(req ?? {}),
      }),
    ingestApprove: (req) =>
      requestJson<IngestApproveResponse>(API_ROUTES.ingestApprove, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    syncPreview: (req) =>
      requestJson<SyncPreviewResult>(API_ROUTES.syncPreview, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    syncApply: (req) =>
      requestJson<SyncApplyResponse>(API_ROUTES.syncApply, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    syncRollback: (req) =>
      requestJson<SyncRollbackResponse>(API_ROUTES.syncRollback, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    evalCases: () => requestJson<EvalCasesResponse>(API_ROUTES.evalCases),
    evalRuns: () => requestJson<EvalRunsResponse>(API_ROUTES.evalRuns),
    evalRun: (req) =>
      requestJson<EvalRunResponse>(API_ROUTES.evalRun, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    evalExportPromptfoo: (req) =>
      requestJson<EvalExportPromptfooResponse>(API_ROUTES.evalExportPromptfoo, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
  };
}

export function subscribeAgentPortEvents(handlers: {
  onOpen: () => void;
  onEvent: (event: AgentPortSseEvent) => void;
  onError: (reason: string) => void;
}): () => void {
  const source = new EventSource(API_ROUTES.events, { withCredentials: true });

  source.onopen = () => {
    handlers.onOpen();
  };

  source.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data) as AgentPortSseEvent;
      handlers.onEvent(parsed);
    } catch (err) {
      handlers.onError(
        `SSE 消息解析失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  source.onerror = () => {
    handlers.onError('SSE 连接中断，正在尝试重连');
  };

  return () => {
    source.close();
  };
}
