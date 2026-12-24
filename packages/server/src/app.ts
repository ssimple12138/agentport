import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  API_ROUTES,
  TargetIdSchema,
  redactOutbound,
  type HealthResponse,
  type IngestCandidate,
  type PreflightResponse,
  type ScanResponse,
} from '@agentport/core';
import { scanEnvironment } from '@agentport/adapters';
import {
  approveIngestCandidates,
  runIngest,
  type RunIngestResult,
} from '@agentport/ingestor';
import {
  AgentPortEvalService,
  redactEvalRunSummary,
  type ServerEvalService,
} from './eval-service.js';
import { AgentPortEventBus } from './events.js';
import { runServerPreflight } from './preflight.js';
import {
  applySecurityHeaders,
  createSecurityContext,
  createSecurityMiddleware,
  handleAuthExchange,
  type SecurityContext,
} from './security.js';
import { applySync, previewSync, rollbackSync } from './sync-service.js';

export const SERVER_VERSION = '0.1.0';
const MAX_STORED_INGEST_RUNS = 25;

export interface CreateAppOptions {
  /** Expected bound port for strict Host/Origin checks (null until listen or test mode). */
  boundPort?: number | null;
  /** Optional deterministic bootstrap token (32 random bytes by default). */
  bootstrapToken?: string;
  /** Optional explicit loopback dev origins (e.g. Vite dev server). */
  devOrigins?: string[];
  /** Default home directory when omitted by API requests. */
  defaultHomeDir?: string;
  /** Default workspace directory when omitted by API requests. */
  defaultWorkspaceDir?: string;
  /** Default CAP profile directory fallback (e.g. starter-packs/l1-habits-template). */
  defaultProfileDir?: string;
  /** Default snapshot storage directory for sync apply/rollback. */
  defaultSnapshotDir?: string;
  /** Default benchmark directory for eval cases. */
  benchmarkDir?: string;
  /** Directory storing local JSON eval run snapshots. */
  evalRunsDir?: string;
  /** Directory containing built static web UI (`packages/web/dist`). */
  webDistDir?: string;
  /** Optional injectable eval service (used in Wave 3 to wire `@agentport/eval` directly). */
  evalService?: ServerEvalService;
  /** Optional injectable preflight probe function. */
  preflightFn?: () => PreflightResponse | Promise<PreflightResponse>;
  /** SSE heartbeat interval in ms (set 0 in tests if desired). */
  sseHeartbeatMs?: number;
  /** Platform override for adapters/sync tests. */
  platform?: NodeJS.Platform;
}

export interface AgentPortAppBundle {
  app: Hono;
  security: SecurityContext;
  eventBus: AgentPortEventBus;
  evalService: ServerEvalService;
  ingestRuns: Map<string, RunIngestResult>;
}

const ScanRequestSchema = z.object({
  workspaceDir: z.string().min(1).optional(),
  homeDir: z.string().min(1).optional(),
});

const IngestRunRequestSchema = z.object({
  workspaceDir: z.string().min(1).optional(),
  homeDir: z.string().min(1).optional(),
  withCnb: z.boolean().optional(),
  includeCnb: z.boolean().optional(),
  useCluster: z.boolean().optional(),
  envPrivatePath: z.string().min(1).optional(),
  blocklistPath: z.string().min(1).optional(),
  maxCommits: z.number().int().positive().max(10_000).optional(),
});

const IngestApproveRequestSchema = z.object({
  runId: z.string().min(1),
  decisions: z.array(
    z.object({
      candidateId: z.string().min(1),
      action: z.enum(['approve-l1', 'approve-l2', 'reject']),
      editedContent: z.string().optional(),
    }),
  ),
  publicProfileDir: z.string().min(1).optional(),
  privateProfileDir: z.string().min(1).optional(),
  envPrivatePath: z.string().min(1).optional(),
  blocklistPath: z.string().min(1).optional(),
  /** Optional inline candidate fallback if approving without cached runId. */
  candidates: z.array(z.unknown()).optional(),
});

const SyncPreviewRequestSchema = z.object({
  profileDir: z.string().min(1),
  targets: z.array(TargetIdSchema).optional(),
  workspaceDir: z.string().min(1).optional(),
  homeDir: z.string().min(1).optional(),
  skipDlp: z.boolean().optional(),
  envPrivatePath: z.string().min(1).optional(),
  blocklistPath: z.string().min(1).optional(),
});

const SyncApplyRequestSchema = SyncPreviewRequestSchema.extend({
  snapshotDir: z.string().min(1).optional(),
});

const SyncRollbackRequestSchema = z.object({
  snapshotId: z.string().min(1),
  snapshotDir: z.string().min(1).optional(),
});

const EvalRunRequestSchema = z.object({
  caseIds: z.array(z.string().min(1)).optional(),
  tier: z.enum(['smoke', 'core', 'full', 'custom']).optional(),
  targets: z.array(TargetIdSchema).optional(),
  variants: z.array(z.enum(['no-skill', 'with-skill'])).optional(),
  repeats: z.number().int().positive().max(10).optional(),
  profileDir: z.string().min(1).optional(),
  benchmarkDir: z.string().min(1).optional(),
  dryRunMock: z.boolean().optional(),
});

const EvalExportPromptfooRequestSchema = z.object({
  caseIds: z.array(z.string().min(1)).optional(),
  targets: z.array(TargetIdSchema).optional(),
  benchmarkDir: z.string().min(1).optional(),
  outputPath: z.string().min(1).optional(),
});

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function defaultWebDistDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'web', 'dist');
}

async function fileIsReadable(filePath: string): Promise<boolean> {
  try {
    const st = await fs.stat(filePath);
    return st.isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function redactUnknownRecursive(value: unknown, homeDir: string): unknown {
  if (typeof value === 'string') {
    return redactOutbound(value, { homeDir }).redactedText;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknownRecursive(item, homeDir));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactUnknownRecursive(v, homeDir);
    }
    return out;
  }
  return value;
}

/**
 * Outbound secondary DLP scrubbing for ScanResponse.
 */
function redactScanResponseOutbound(
  report: ScanResponse,
  homeDir: string,
): ScanResponse {
  return {
    ...report,
    homeDirRedacted: redactOutbound(report.homeDirRedacted, { homeDir })
      .redactedText,
    workspaceDirRedacted: report.workspaceDirRedacted
      ? redactOutbound(report.workspaceDirRedacted, { homeDir }).redactedText
      : undefined,
    findings: report.findings.map((f) => ({
      ...f,
      title: redactOutbound(f.title, { homeDir }).redactedText,
      path: f.path
        ? redactOutbound(f.path, { homeDir }).redactedText
        : undefined,
      detail: redactOutbound(f.detail, { homeDir }).redactedText,
      recommendation: redactOutbound(f.recommendation, { homeDir }).redactedText,
      evidence: f.evidence
        ? (redactUnknownRecursive(f.evidence, homeDir) as Record<
            string,
            unknown
          >)
        : undefined,
    })),
  };
}

async function parseJsonBody<T>(
  req: Request,
  schema: z.ZodType<T>,
  allowEmpty = false,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  let rawObj: unknown = {};
  const text = await req.text();
  if (text.trim().length > 0) {
    try {
      rawObj = JSON.parse(text);
    } catch {
      return { ok: false, error: 'Request body must be valid JSON.' };
    }
  } else if (!allowEmpty) {
    rawObj = {};
  }

  const parsed = schema.safeParse(rawObj);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    return { ok: false, error: `Validation failed: ${issues}` };
  }
  return { ok: true, data: parsed.data };
}

export function createApp(options: CreateAppOptions = {}): AgentPortAppBundle {
  const startedAtMs = Date.now();
  const defaultHomeDir = path.resolve(options.defaultHomeDir ?? os.homedir());
  const defaultWorkspaceDir = options.defaultWorkspaceDir
    ? path.resolve(options.defaultWorkspaceDir)
    : undefined;
  const webDistDir = path.resolve(options.webDistDir ?? defaultWebDistDir());

  const security = createSecurityContext({
    boundPort: options.boundPort ?? null,
    bootstrapToken: options.bootstrapToken,
    devOrigins: options.devOrigins,
  });

  const eventBus = new AgentPortEventBus({ homeDir: defaultHomeDir });
  const evalService: ServerEvalService =
    options.evalService ??
    new AgentPortEvalService({
      benchmarkDir: options.benchmarkDir,
      defaultProfileDir: options.defaultProfileDir,
      runsDir: options.evalRunsDir,
      homeDir: defaultHomeDir,
    });

  const ingestRuns = new Map<string, RunIngestResult>();
  const storeIngestRun = (run: RunIngestResult): void => {
    ingestRuns.set(run.runId, run);
    if (ingestRuns.size > MAX_STORED_INGEST_RUNS) {
      const oldestKey = ingestRuns.keys().next().value;
      if (oldestKey) ingestRuns.delete(oldestKey);
    }
  };

  const app = new Hono();

  // Global 4-layer local security middleware
  app.use('*', createSecurityMiddleware(security));

  // Global error handler with outbound DLP redaction and security headers
  app.onError((err, _c) => {
    const safeMsg = redactOutbound(err.message || 'Internal server error', {
      homeDir: defaultHomeDir,
    }).redactedText;
    eventBus.publish({
      type: 'error',
      timestamp: new Date().toISOString(),
      scope: 'server',
      message: safeMsg,
    });
    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    applySecurityHeaders(headers);
    return new Response(
      JSON.stringify({
        error: 'InternalServerError',
        message: safeMsg,
      }),
      { status: 500, headers },
    );
  });

  // ==========================================================================
  // Auth Bootstrap Exchange (One-time 32-byte Token -> HttpOnly Strict Cookie + 302)
  // ==========================================================================
  app.get(API_ROUTES.authExchange, (c) => handleAuthExchange(c, security));

  // ==========================================================================
  // Health & Preflight
  // ==========================================================================
  app.get(API_ROUTES.health, (c) => {
    const body: HealthResponse = {
      ok: true,
      version: SERVER_VERSION,
      uptimeMs: Date.now() - startedAtMs,
      dbReady: true,
      timestamp: new Date().toISOString(),
    };
    return c.json(body);
  });

  app.get(API_ROUTES.preflight, async (c) => {
    const report = options.preflightFn
      ? await options.preflightFn()
      : runServerPreflight({ homeDir: defaultHomeDir });
    return c.json(report);
  });

  // ==========================================================================
  // Read-Only Scan (with Outbound Secondary DLP)
  // ==========================================================================
  app.post(API_ROUTES.scan, async (c) => {
    const parsed = await parseJsonBody(c.req.raw, ScanRequestSchema, true);
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }

    const homeDir = path.resolve(parsed.data.homeDir ?? defaultHomeDir);
    const workspaceDir = parsed.data.workspaceDir
      ? path.resolve(parsed.data.workspaceDir)
      : defaultWorkspaceDir;

    eventBus.publish({
      type: 'scan:progress',
      timestamp: new Date().toISOString(),
      stage: 'Scanning local agent environments',
      percent: 25,
    });

    const rawReport = await scanEnvironment({
      homeDir,
      workspaceDir,
      platform: options.platform,
    });

    eventBus.publish({
      type: 'scan:progress',
      timestamp: new Date().toISOString(),
      stage: 'Applying outbound DLP redaction',
      percent: 85,
    });

    const safeReport = redactScanResponseOutbound(rawReport, homeDir);

    eventBus.publish({
      type: 'scan:complete',
      timestamp: new Date().toISOString(),
      summary: safeReport.summary,
    });

    return c.json(safeReport);
  });

  // ==========================================================================
  // Ingest Run & Approve (with Fail-Closed L1 DLP Gate)
  // ==========================================================================
  app.post(API_ROUTES.ingestRun, async (c) => {
    const parsed = await parseJsonBody(c.req.raw, IngestRunRequestSchema, true);
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }

    const homeDir = path.resolve(parsed.data.homeDir ?? defaultHomeDir);
    const workspaceDir = parsed.data.workspaceDir
      ? path.resolve(parsed.data.workspaceDir)
      : defaultWorkspaceDir;

    const result = await runIngest({
      homeDir,
      workspaceDir,
      withCnb: parsed.data.withCnb ?? parsed.data.includeCnb,
      includeCnb: parsed.data.includeCnb ?? parsed.data.withCnb,
      useCluster: parsed.data.useCluster,
      envPrivatePath: parsed.data.envPrivatePath,
      blocklistPath: parsed.data.blocklistPath,
      maxCommits: parsed.data.maxCommits,
      onProgress: (stage, percent) => {
        eventBus.publish({
          type: 'ingest:progress',
          timestamp: new Date().toISOString(),
          runId: 'pending',
          stage,
          percent,
        });
      },
    });

    storeIngestRun(result);

    eventBus.publish({
      type: 'ingest:complete',
      timestamp: new Date().toISOString(),
      runId: result.runId,
      candidateCount: result.candidates.length,
    });

    return c.json(result);
  });

  app.post(API_ROUTES.ingestApprove, async (c) => {
    const parsed = await parseJsonBody(
      c.req.raw,
      IngestApproveRequestSchema,
      false,
    );
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }

    const cachedRun = ingestRuns.get(parsed.data.runId);
    const candidates =
      cachedRun?.candidates ??
      (parsed.data.candidates as IngestCandidate[] | undefined);

    if (!candidates || candidates.length === 0) {
      return c.json(
        {
          error: 'NotFound',
          message: `Ingest run "${parsed.data.runId}" not found. Run ${API_ROUTES.ingestRun} first.`,
        },
        404,
      );
    }

    const result = await approveIngestCandidates({
      runId: parsed.data.runId,
      decisions: parsed.data.decisions,
      candidates,
      homeDir: defaultHomeDir,
      publicProfileDir: parsed.data.publicProfileDir,
      privateProfileDir: parsed.data.privateProfileDir,
      envPrivatePath: parsed.data.envPrivatePath,
      blocklistPath: parsed.data.blocklistPath,
    });

    // Update cached candidate statuses on successful write
    if (cachedRun && !result.blockedByDlp) {
      const decisionMap = new Map(
        parsed.data.decisions.map((d) => [d.candidateId, d.action]),
      );
      for (const cand of cachedRun.candidates) {
        const action = decisionMap.get(cand.id);
        if (action === 'reject') cand.status = 'rejected';
        else if (action === 'approve-l1' || action === 'approve-l2') {
          cand.status = 'approved';
        }
      }
    }

    return c.json(result);
  });

  // ==========================================================================
  // Sync Preview / Apply / Rollback
  // ==========================================================================
  const syncCtx = {
    eventBus,
    defaultHomeDir,
    defaultWorkspaceDir,
    defaultSnapshotDir: options.defaultSnapshotDir,
    platform: options.platform,
  };

  app.post(API_ROUTES.syncPreview, async (c) => {
    const parsed = await parseJsonBody(
      c.req.raw,
      SyncPreviewRequestSchema,
      false,
    );
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }
    const result = await previewSync(parsed.data, syncCtx);
    return c.json(result);
  });

  app.post(API_ROUTES.syncApply, async (c) => {
    const parsed = await parseJsonBody(
      c.req.raw,
      SyncApplyRequestSchema,
      false,
    );
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }
    const result = await applySync(parsed.data, syncCtx);
    return c.json(result);
  });

  app.post(API_ROUTES.syncRollback, async (c) => {
    const parsed = await parseJsonBody(
      c.req.raw,
      SyncRollbackRequestSchema,
      false,
    );
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }
    const result = await rollbackSync(parsed.data, syncCtx);
    return c.json(result);
  });

  // ==========================================================================
  // Eval Cases / Runs / Run / Export Promptfoo (Outbound Secondary DLP)
  // ==========================================================================
  app.get(API_ROUTES.evalCases, async (c) => {
    const benchmarkDir = c.req.query('benchmarkDir');
    const result = await evalService.listCases(benchmarkDir);
    return c.json(result);
  });

  app.get(API_ROUTES.evalRuns, async (c) => {
    const result = await evalService.listRuns();
    // Enforce outbound secondary DLP even when custom evalService is injected
    const safeRuns = result.runs.map((run) =>
      redactEvalRunSummary(run, { homeDir: defaultHomeDir }),
    );
    return c.json({ runs: safeRuns });
  });

  app.post(API_ROUTES.evalRun, async (c) => {
    const parsed = await parseJsonBody(c.req.raw, EvalRunRequestSchema, true);
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }
    const result = await evalService.runEval(parsed.data, (evt) => {
      eventBus.publish(evt);
    });
    if (result.summary) {
      result.summary = redactEvalRunSummary(result.summary, {
        homeDir: defaultHomeDir,
      });
    }
    return c.json(result);
  });

  app.post(API_ROUTES.evalExportPromptfoo, async (c) => {
    const parsed = await parseJsonBody(
      c.req.raw,
      EvalExportPromptfooRequestSchema,
      true,
    );
    if (!parsed.ok) {
      return c.json({ error: 'BadRequest', message: parsed.error }, 400);
    }
    const result = await evalService.exportPromptfoo(parsed.data);
    // Double-check outbound DLP on returned YAML
    const finalRedacted = redactOutbound(result.yaml, {
      homeDir: defaultHomeDir,
    });
    return c.json({
      ...result,
      yaml: finalRedacted.redactedText,
      dlpRedacted: true,
      redactionCount: result.redactionCount + finalRedacted.redactionCount,
    });
  });

  // ==========================================================================
  // SSE Event Bus (GET /api/events)
  // ==========================================================================
  app.get(API_ROUTES.events, (c) => {
    return eventBus.createSseResponse(c.req.raw.signal, {
      heartbeatMs: options.sseHeartbeatMs ?? 15_000,
      serverVersion: SERVER_VERSION,
    });
  });

  // ==========================================================================
  // Static Web UI Hosting (`packages/web/dist`) + SPA Fallback
  // ==========================================================================
  app.get('*', async (c) => {
    const reqPath = c.req.path;
    // Never serve SPA fallback for unknown API or auth paths
    if (
      reqPath === '/api' ||
      reqPath.startsWith('/api/') ||
      reqPath === '/auth' ||
      reqPath.startsWith('/auth/')
    ) {
      return c.json(
        { error: 'NotFound', message: `Route "${reqPath}" not found.` },
        404,
      );
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(reqPath);
    } catch {
      return c.json({ error: 'BadRequest', message: 'Malformed URI path.' }, 400);
    }
    if (decodedPath.includes('\0')) {
      return c.json({ error: 'BadRequest', message: 'Invalid path.' }, 400);
    }

    const relPath =
      decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
    const candidatePath = path.resolve(webDistDir, relPath);
    const relFromDist = path.relative(webDistDir, candidatePath);
    if (relFromDist.startsWith('..') || path.isAbsolute(relFromDist)) {
      return c.json({ error: 'Forbidden', message: 'Path escape blocked.' }, 403);
    }

    if (await fileIsReadable(candidatePath)) {
      const content = await fs.readFile(candidatePath);
      const ext = path.extname(candidatePath).toLowerCase();
      const headers = new Headers({
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control':
          ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      });
      applySecurityHeaders(headers);
      return new Response(content, { status: 200, headers });
    }

    // SPA fallback to index.html if built
    const indexPath = path.join(webDistDir, 'index.html');
    if (await fileIsReadable(indexPath)) {
      const html = await fs.readFile(indexPath);
      const headers = new Headers({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      applySecurityHeaders(headers);
      return new Response(html, { status: 200, headers });
    }

    const fallbackHtml =
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>AgentPort Local Daemon</title></head><body><h1>AgentPort Local Daemon</h1><p>Web UI dist not built yet. Run <code>pnpm --filter @agentport/web build</code>.</p></body></html>';
    const headers = new Headers({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    applySecurityHeaders(headers);
    return new Response(fallbackHtml, { status: 200, headers });
  });

  return {
    app,
    security,
    eventBus,
    evalService,
    ingestRuns,
  };
}
