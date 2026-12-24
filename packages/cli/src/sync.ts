import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import {
  MANIFEST_FILENAME,
  createSnapshot,
  loadCapProfile,
  parseTargetList,
  readManifest,
  scanDlp,
  type DlpScanResult,
  type ReconcileResult,
  type TargetId,
} from '@agentport/core';
import {
  deepMergeSettingsJson,
  getAdapter,
  pathExists,
  type CompileResult,
  type DegradationEntry,
} from '@agentport/adapters';

export interface FileDiffPreview {
  target: TargetId;
  relativePath: string;
  targetPath: string;
  status: 'create' | 'update' | 'unchanged';
  patch: string;
}

export interface SyncOptions {
  profileDir: string;
  targets?: string | TargetId[];
  targetRoot?: string;
  workspaceDir?: string;
  homeDir?: string;
  snapshotDir?: string;
  apply?: boolean;
  skipDlp?: boolean;
  platform?: NodeJS.Platform;
  envPrivatePath?: string;
  blocklistPath?: string;
}

export interface SyncReport {
  profileName: string;
  mode: 'dry-run' | 'apply';
  targets: TargetId[];
  dlpResult?: DlpScanResult;
  blockedByDlp: boolean;
  blockedByCompileErrors: boolean;
  compileResults: CompileResult[];
  degradationMatrix: DegradationEntry[];
  diffs: FileDiffPreview[];
  snapshotId?: string;
  snapshotDir?: string;
  appliedResults: Array<{
    target: TargetId;
    reconcile: ReconcileResult;
  }>;
}

export function defaultSnapshotDir(homeDir?: string): string {
  return path.join(homeDir ?? os.homedir(), '.agentport', 'snapshots');
}

export async function runSync(options: SyncOptions): Promise<SyncReport> {
  const profileDir = path.resolve(options.profileDir);
  const profile = await loadCapProfile(profileDir);
  const targets = options.targets
    ? parseTargetList(options.targets)
    : profile.config.targets;
  const targetRoot = path.resolve(
    options.targetRoot ?? options.workspaceDir ?? process.cwd(),
  );
  const homeDir = options.homeDir ? path.resolve(options.homeDir) : os.homedir();
  const workspaceDir = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : targetRoot;
  const platform = options.platform ?? process.platform;
  const mode: SyncReport['mode'] = options.apply ? 'apply' : 'dry-run';

  // 1. Fail-Closed DLP gate for L1-public profiles (unless explicitly skipped)
  let dlpResult: DlpScanResult | undefined;
  if (!options.skipDlp && profile.config.privacy_tier === 'L1-public') {
    dlpResult = await scanDlp(profileDir, {
      allowedRoot: profileDir,
      envPrivatePath: options.envPrivatePath,
      blocklistPath: options.blocklistPath,
    });
    if (!dlpResult.passed) {
      return {
        profileName: profile.config.name,
        mode,
        targets,
        dlpResult,
        blockedByDlp: true,
        blockedByCompileErrors: false,
        compileResults: [],
        degradationMatrix: [],
        diffs: [],
        appliedResults: [],
      };
    }
  }

  // 2. Compile for every selected target
  const compileResults: CompileResult[] = [];
  const degradationMatrix: DegradationEntry[] = [];
  for (const target of targets) {
    const adapter = getAdapter(target);
    const compiled = await adapter.compile(profile, {
      targetRoot,
      homeDir,
      workspaceDir,
      platform,
    });
    compileResults.push(compiled);
    degradationMatrix.push(...compiled.degradation);
  }

  // 3. Build unified file diffs
  const diffs: FileDiffPreview[] = [];
  for (const compiled of compileResults) {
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

      const status: FileDiffPreview['status'] = !existed
        ? 'create'
        : oldContent === newContent
          ? 'unchanged'
          : 'update';

      const patch =
        status === 'unchanged'
          ? ''
          : createTwoFilesPatch(
              `a/${file.relativePath}`,
              `b/${file.relativePath}`,
              oldContent,
              newContent,
              existed ? 'existing' : '(new file)',
              `compiled (${compiled.target})`,
            );

      diffs.push({
        target: compiled.target,
        relativePath: file.relativePath,
        targetPath: file.targetPath,
        status,
        patch,
      });
    }
  }

  const hasCompileErrors = compileResults.some((c) => c.errors.length > 0);
  if (hasCompileErrors || !options.apply) {
    return {
      profileName: profile.config.name,
      mode,
      targets,
      dlpResult,
      blockedByDlp: false,
      blockedByCompileErrors: hasCompileErrors,
      compileResults,
      degradationMatrix,
      diffs,
      appliedResults: [],
    };
  }

  // 4. Snapshot every file to be written, merged, or potentially retired + manifest files
  const snapshotDir = path.resolve(
    options.snapshotDir ?? defaultSnapshotDir(homeDir),
  );
  const pathsToSnapshot: string[] = [];

  for (const compiled of compileResults) {
    const manifestPath = path.join(
      targetRoot,
      `.agentport-manifest.${compiled.target}.json`,
    );
    pathsToSnapshot.push(manifestPath);
    const existingManifest = await readManifest(manifestPath);
    if (existingManifest) {
      for (const entry of Object.values(existingManifest.entries)) {
        pathsToSnapshot.push(path.resolve(targetRoot, entry.path));
      }
    }
    for (const file of compiled.files) {
      pathsToSnapshot.push(file.targetPath);
    }
  }
  // Also include default single-target manifest name if only 1 target
  if (compileResults.length === 1) {
    pathsToSnapshot.push(path.join(targetRoot, MANIFEST_FILENAME));
  }

  const snapshot = await createSnapshot({
    snapshotRoot: snapshotDir,
    profileName: profile.config.name,
    targets,
    targetPaths: pathsToSnapshot,
  });

  // 5. Apply each compiled target with manifest tracking
  const appliedResults: SyncReport['appliedResults'] = [];
  for (const compiled of compileResults) {
    const adapter = getAdapter(compiled.target);
    const manifestPath =
      compileResults.length === 1
        ? path.join(targetRoot, MANIFEST_FILENAME)
        : path.join(targetRoot, `.agentport-manifest.${compiled.target}.json`);

    const applied = await adapter.apply(profile, compiled, { manifestPath });
    appliedResults.push({
      target: compiled.target,
      reconcile: applied.reconcile,
    });
  }

  return {
    profileName: profile.config.name,
    mode,
    targets,
    dlpResult,
    blockedByDlp: false,
    blockedByCompileErrors: false,
    compileResults,
    degradationMatrix,
    diffs,
    snapshotId: snapshot.id,
    snapshotDir,
    appliedResults,
  };
}
