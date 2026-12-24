import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  MANIFEST_FILENAME,
  createSnapshot,
  loadCapProfile,
  parseTargetList,
  readManifest,
  redactOutbound,
  rollbackSnapshot,
  scanDlp,
  type ApiFileDiff,
  type DlpScanResult,
  type SyncApplyRequest,
  type SyncApplyResponse,
  type SyncPreviewRequest,
  type SyncPreviewResult,
  type SyncRollbackRequest,
  type SyncRollbackResponse,
  type TargetId,
} from '@agentport/core';
import {
  deepMergeSettingsJson,
  getAdapter,
  pathExists,
  type CompileResult,
} from '@agentport/adapters';
import { sanitizeDlpResultForOutbound } from '@agentport/ingestor';
import { createUnifiedDiff } from './diff.js';
import type { AgentPortEventBus } from './events.js';

export interface SyncServiceContext {
  eventBus?: AgentPortEventBus;
  defaultHomeDir?: string;
  defaultWorkspaceDir?: string;
  defaultSnapshotDir?: string;
  platform?: NodeJS.Platform;
}

interface InternalSyncPlan {
  profile: Awaited<ReturnType<typeof loadCapProfile>>;
  targets: TargetId[];
  targetRoot: string;
  homeDir: string;
  workspaceDir: string;
  dlpResult?: DlpScanResult;
  blockedByDlp: boolean;
  blockedByCompileErrors: boolean;
  compileResults: CompileResult[];
  preview: SyncPreviewResult;
}

function resolveSnapshotDir(
  requestedDir: string | undefined,
  ctx: SyncServiceContext,
  homeDir: string,
): string {
  return path.resolve(
    requestedDir ??
      ctx.defaultSnapshotDir ??
      path.join(homeDir, '.agentport', 'snapshots'),
  );
}

async function buildSyncPlan(
  req: SyncPreviewRequest,
  ctx: SyncServiceContext = {},
): Promise<InternalSyncPlan> {
  const profileDir = path.resolve(req.profileDir);
  const profile = await loadCapProfile(profileDir);
  const targets =
    req.targets && req.targets.length > 0
      ? parseTargetList(req.targets)
      : profile.config.targets;

  const homeDir = path.resolve(
    req.homeDir ?? ctx.defaultHomeDir ?? os.homedir(),
  );
  const workspaceDir = path.resolve(
    req.workspaceDir ?? ctx.defaultWorkspaceDir ?? process.cwd(),
  );
  const targetRoot = workspaceDir;
  const platform = ctx.platform ?? process.platform;

  // 1. Fail-Closed DLP gate for L1-public profiles
  let dlpResult: DlpScanResult | undefined;
  if (!req.skipDlp && profile.config.privacy_tier === 'L1-public') {
    const rawDlp = await scanDlp(profileDir, {
      allowedRoot: profileDir,
      envPrivatePath: req.envPrivatePath,
      blocklistPath: req.blocklistPath,
    });
    dlpResult = sanitizeDlpResultForOutbound(rawDlp, homeDir);

    if (!dlpResult.passed) {
      return {
        profile,
        targets,
        targetRoot,
        homeDir,
        workspaceDir,
        dlpResult,
        blockedByDlp: true,
        blockedByCompileErrors: false,
        compileResults: [],
        preview: {
          profileName: profile.config.name,
          targets,
          blockedByDlp: true,
          blockedByCompileErrors: false,
          dlpResult,
          degradationMatrix: [],
          diffs: [],
          conflicts: [],
          warnings: [],
          errors: [],
        },
      };
    }
  }

  // 2. Compile for every target & collect degradation matrix, diffs, conflicts, warnings, errors
  const compileResults: CompileResult[] = [];
  const degradationMatrix: SyncPreviewResult['degradationMatrix'] = [];
  const diffs: ApiFileDiff[] = [];
  const conflicts: SyncPreviewResult['conflicts'] = [];
  const warnings: SyncPreviewResult['warnings'] = [];
  const errors: SyncPreviewResult['errors'] = [];

  for (const target of targets) {
    ctx.eventBus?.publish({
      type: 'sync:progress',
      timestamp: new Date().toISOString(),
      target,
      stage: `Compiling CAP profile for ${target}`,
    });

    const adapter = getAdapter(target);
    const compiled = await adapter.compile(profile, {
      targetRoot,
      homeDir,
      workspaceDir,
      platform,
    });
    compileResults.push(compiled);
    degradationMatrix.push(...compiled.degradation);
    conflicts.push(
      ...compiled.conflicts.map((c) => ({
        ...c,
        conflictingPath: redactOutbound(c.conflictingPath, { homeDir })
          .redactedText,
        action: redactOutbound(c.action, { homeDir }).redactedText,
      })),
    );
    warnings.push(
      ...compiled.warnings.map((w) => ({
        target,
        code: w.code,
        message: redactOutbound(w.message, { homeDir }).redactedText,
        file: w.file,
      })),
    );
    errors.push(
      ...compiled.errors.map((e) => ({
        target,
        code: e.code,
        message: redactOutbound(e.message, { homeDir }).redactedText,
        file: e.file,
        recommendation: e.recommendation,
      })),
    );

    for (const file of compiled.files) {
      const existed = await pathExists(file.targetPath);
      const oldContent = existed
        ? await fs.readFile(file.targetPath, 'utf8')
        : '';

      let newContent = file.content;
      if (file.mode === 'json-merge') {
        const existingObj =
          existed && oldContent.trim()
            ? (JSON.parse(oldContent) as Record<string, unknown>)
            : {};
        const incomingObj = JSON.parse(file.content) as Record<string, unknown>;
        newContent = `${JSON.stringify(deepMergeSettingsJson(existingObj, incomingObj), null, 2)}\n`;
      }

      const status: ApiFileDiff['status'] = !existed
        ? 'create'
        : oldContent === newContent
          ? 'unchanged'
          : 'update';

      const patch =
        status === 'unchanged'
          ? ''
          : createUnifiedDiff(
              `a/${file.relativePath}`,
              `b/${file.relativePath}`,
              oldContent,
              newContent,
            );

      diffs.push({
        target,
        relativePath: file.relativePath,
        targetPath: file.targetPath,
        status,
        patch,
      });
    }
  }

  const blockedByCompileErrors = errors.length > 0;

  return {
    profile,
    targets,
    targetRoot,
    homeDir,
    workspaceDir,
    dlpResult,
    blockedByDlp: false,
    blockedByCompileErrors,
    compileResults,
    preview: {
      profileName: profile.config.name,
      targets,
      blockedByDlp: false,
      blockedByCompileErrors,
      dlpResult,
      degradationMatrix,
      diffs,
      conflicts,
      warnings,
      errors,
    },
  };
}

export async function previewSync(
  req: SyncPreviewRequest,
  ctx: SyncServiceContext = {},
): Promise<SyncPreviewResult> {
  const plan = await buildSyncPlan(req, ctx);
  return plan.preview;
}

export async function applySync(
  req: SyncApplyRequest,
  ctx: SyncServiceContext = {},
): Promise<SyncApplyResponse> {
  const plan = await buildSyncPlan(req, ctx);
  if (plan.blockedByDlp || plan.blockedByCompileErrors) {
    return {
      ...plan.preview,
      applied: false,
      appliedTargets: [],
    };
  }

  const snapshotDir = resolveSnapshotDir(req.snapshotDir, ctx, plan.homeDir);
  const pathsToSnapshot: string[] = [];

  for (const compiled of plan.compileResults) {
    const manifestPath =
      plan.compileResults.length === 1
        ? path.join(plan.targetRoot, MANIFEST_FILENAME)
        : path.join(plan.targetRoot, `.agentport-manifest.${compiled.target}.json`);
    pathsToSnapshot.push(manifestPath);

    const existingManifest = await readManifest(manifestPath);
    if (existingManifest) {
      for (const entry of Object.values(existingManifest.entries)) {
        pathsToSnapshot.push(path.resolve(plan.targetRoot, entry.path));
      }
    }
    for (const file of compiled.files) {
      pathsToSnapshot.push(file.targetPath);
    }
  }

  const snapshot = await createSnapshot({
    snapshotRoot: snapshotDir,
    profileName: plan.profile.config.name,
    targets: plan.targets,
    targetPaths: pathsToSnapshot,
  });

  const appliedTargets: SyncApplyResponse['appliedTargets'] = [];
  for (const compiled of plan.compileResults) {
    ctx.eventBus?.publish({
      type: 'sync:progress',
      timestamp: new Date().toISOString(),
      target: compiled.target,
      stage: `Applying manifest-tracked writes for ${compiled.target}`,
    });

    const adapter = getAdapter(compiled.target);
    const manifestPath =
      plan.compileResults.length === 1
        ? path.join(plan.targetRoot, MANIFEST_FILENAME)
        : path.join(plan.targetRoot, `.agentport-manifest.${compiled.target}.json`);

    const applied = await adapter.apply(plan.profile, compiled, { manifestPath });
    appliedTargets.push({
      target: compiled.target,
      writtenCount: applied.reconcile.written.length,
      unchangedCount: applied.reconcile.unchanged.length,
      deletedRetiredCount: applied.reconcile.deletedRetired.length,
      preservedUserModifiedCount: applied.reconcile.preservedUserModified.length,
    });
  }

  ctx.eventBus?.publish({
    type: 'sync:complete',
    timestamp: new Date().toISOString(),
    snapshotId: snapshot.id,
    targets: plan.targets,
  });

  return {
    ...plan.preview,
    applied: true,
    snapshotId: snapshot.id,
    snapshotDir,
    appliedTargets,
  };
}

export async function rollbackSync(
  req: SyncRollbackRequest,
  ctx: SyncServiceContext = {},
): Promise<SyncRollbackResponse> {
  const homeDir = path.resolve(ctx.defaultHomeDir ?? os.homedir());
  const snapshotDir = resolveSnapshotDir(req.snapshotDir, ctx, homeDir);
  return await rollbackSnapshot(snapshotDir, req.snapshotId);
}
