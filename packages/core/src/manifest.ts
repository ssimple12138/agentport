import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { TargetId } from './schema.js';

export const MANIFEST_FILENAME = '.agentport-manifest.json';

export interface ManifestEntry {
  /** Normalized POSIX relative path inside the target root (or absolute when outside). */
  path: string;
  sha256: string;
  kind: 'file' | 'json-merge';
  managedKeys?: string[];
  updatedAt: string;
}

export interface AgentPortManifest {
  version: 1;
  profileName: string;
  target: TargetId;
  updatedAt: string;
  entries: Record<string, ManifestEntry>;
}

export interface DesiredWrite {
  /** Absolute path on disk to write. */
  targetPath: string;
  /** Logical manifest key (usually normalized relative path). */
  manifestKey: string;
  content: string;
  kind: 'file' | 'json-merge';
  managedKeys?: string[];
  executable?: boolean;
}

export interface ReconcileResult {
  written: string[];
  unchanged: string[];
  deletedRetired: string[];
  preservedUserModified: Array<{
    path: string;
    reason: string;
  }>;
  manifestPath: string;
  manifest: AgentPortManifest;
}

export interface SnapshotFileRecord {
  targetPath: string;
  existed: boolean;
  sha256?: string;
  backupFile?: string;
}

export interface SnapshotMetadata {
  id: string;
  createdAt: string;
  profileName: string;
  targets: TargetId[];
  files: SnapshotFileRecord[];
}

export interface RollbackResult {
  snapshotId: string;
  restoredFiles: string[];
  removedCreatedFiles: string[];
  verifiedBytes: boolean;
}

function sha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function normalizeKey(p: string): string {
  return p.replace(/\\/g, '/');
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return false;
    throw err;
  }
}

export async function readManifest(
  manifestPath: string,
): Promise<AgentPortManifest | null> {
  if (!(await fileExists(manifestPath))) {
    return null;
  }
  const raw = await fs.readFile(manifestPath, 'utf8');
  const parsed = JSON.parse(raw) as AgentPortManifest;
  if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') {
    throw new Error(`Invalid agentport manifest format at ${manifestPath}`);
  }
  return parsed;
}

async function pruneEmptyDirsUpTo(
  startDir: string,
  stopDir: string,
): Promise<void> {
  let current = path.resolve(startDir);
  const boundary = path.resolve(stopDir);
  while (current !== boundary && current.startsWith(boundary)) {
    try {
      const entries = await fs.readdir(current);
      if (entries.length > 0) break;
      await fs.rmdir(current);
      current = path.dirname(current);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EPERM') {
        break;
      }
      throw err;
    }
  }
}

/**
 * Reconciles desired writes against an existing .agentport-manifest.json:
 * - Writes updated/new managed files.
 * - Deletes retired projections ONLY if they were previously tracked in the manifest
 *   AND their current SHA-256 still matches the manifest hash.
 * - NEVER deletes untracked personal files or retired files that the user manually edited.
 */
export async function applyManifestReconcile(params: {
  targetRoot: string;
  manifestPath?: string;
  profileName: string;
  target: TargetId;
  desiredWrites: DesiredWrite[];
  resolvePath?: (manifestKey: string) => string;
}): Promise<ReconcileResult> {
  const manifestPath =
    params.manifestPath ?? path.join(params.targetRoot, MANIFEST_FILENAME);
  const existingManifest = await readManifest(manifestPath);
  const now = new Date().toISOString();

  const desiredByKey = new Map<string, DesiredWrite>();
  for (const w of params.desiredWrites) {
    desiredByKey.set(normalizeKey(w.manifestKey), w);
  }

  const written: string[] = [];
  const unchanged: string[] = [];
  const deletedRetired: string[] = [];
  const preservedUserModified: Array<{ path: string; reason: string }> = [];
  const nextEntries: Record<string, ManifestEntry> = {};

  // 1. Clean retired projections (in old manifest, absent from new desired writes)
  if (existingManifest) {
    for (const [key, oldEntry] of Object.entries(existingManifest.entries)) {
      const normKey = normalizeKey(key);
      if (desiredByKey.has(normKey)) continue;

      // Never delete json-merge files like settings.json!
      if (oldEntry.kind === 'json-merge') {
        preservedUserModified.push({
          path: oldEntry.path,
          reason:
            'Merged configuration file is preserved rather than deleted when hook/MCP entries retire.',
        });
        continue;
      }

      const fullPath = params.resolvePath
        ? params.resolvePath(normKey)
        : path.resolve(params.targetRoot, normKey);

      if (!(await fileExists(fullPath))) {
        continue;
      }

      const currentBytes = await fs.readFile(fullPath);
      const currentHash = sha256(currentBytes);

      if (currentHash === oldEntry.sha256) {
        await fs.unlink(fullPath);
        await pruneEmptyDirsUpTo(path.dirname(fullPath), params.targetRoot);
        deletedRetired.push(fullPath);
      } else {
        preservedUserModified.push({
          path: fullPath,
          reason: `Retired projection "${normKey}" was manually modified by user (sha256 mismatch); preserved safely.`,
        });
      }
    }
  }

  // 2. Write desired files & record updated manifest hashes
  for (const [normKey, write] of desiredByKey.entries()) {
    const newBuf = Buffer.from(write.content, 'utf8');
    const newHash = sha256(newBuf);

    let needsWrite = true;
    if (await fileExists(write.targetPath)) {
      const currentBuf = await fs.readFile(write.targetPath);
      if (sha256(currentBuf) === newHash) {
        needsWrite = false;
      }
    }

    if (needsWrite) {
      await fs.mkdir(path.dirname(write.targetPath), { recursive: true });
      await fs.writeFile(write.targetPath, newBuf);
      if (write.executable && process.platform !== 'win32') {
        await fs.chmod(write.targetPath, 0o755);
      }
      written.push(write.targetPath);
    } else {
      unchanged.push(write.targetPath);
    }

    nextEntries[normKey] = {
      path: normKey,
      sha256: newHash,
      kind: write.kind,
      managedKeys: write.managedKeys,
      updatedAt: now,
    };
  }

  const manifest: AgentPortManifest = {
    version: 1,
    profileName: params.profileName,
    target: params.target,
    updatedAt: now,
    entries: nextEntries,
  };

  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    written,
    unchanged,
    deletedRetired,
    preservedUserModified,
    manifestPath,
    manifest,
  };
}

/**
 * Creates a timestamped byte-level snapshot of all paths about to be touched
 * (including manifests and potential retired projections) before applying sync.
 */
export async function createSnapshot(params: {
  snapshotRoot: string;
  profileName: string;
  targets: TargetId[];
  targetPaths: string[];
}): Promise<SnapshotMetadata> {
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .replace('Z', '');
  const suffix = crypto.randomBytes(3).toString('hex');
  const id = `snap-${stamp}-${suffix}`;

  const snapDir = path.join(params.snapshotRoot, id);
  const filesDir = path.join(snapDir, 'files');
  await fs.mkdir(filesDir, { recursive: true });

  const uniquePaths = [...new Set(params.targetPaths.map((p) => path.resolve(p)))];
  const records: SnapshotFileRecord[] = [];

  for (let i = 0; i < uniquePaths.length; i += 1) {
    const targetPath = uniquePaths[i]!;
    if (await fileExists(targetPath)) {
      const rawBytes = await fs.readFile(targetPath);
      const hash = sha256(rawBytes);
      const backupFile = `${String(i).padStart(4, '0')}.bin`;
      await fs.writeFile(path.join(filesDir, backupFile), rawBytes);
      records.push({
        targetPath,
        existed: true,
        sha256: hash,
        backupFile,
      });
    } else {
      records.push({
        targetPath,
        existed: false,
      });
    }
  }

  const metadata: SnapshotMetadata = {
    id,
    createdAt: new Date().toISOString(),
    profileName: params.profileName,
    targets: params.targets,
    files: records,
  };

  await fs.writeFile(
    path.join(snapDir, 'snapshot.json'),
    `${JSON.stringify(metadata, null, 2)}\n`,
    'utf8',
  );

  return metadata;
}

/**
 * Restores every file recorded in the snapshot byte-for-byte, removes files
 * newly created after the snapshot, and verifies SHA-256 integrity.
 */
export async function rollbackSnapshot(
  snapshotRoot: string,
  snapshotId: string,
): Promise<RollbackResult> {
  const snapDir = path.join(snapshotRoot, snapshotId);
  const metaPath = path.join(snapDir, 'snapshot.json');
  if (!(await fileExists(metaPath))) {
    throw new Error(`Snapshot "${snapshotId}" not found under ${snapshotRoot}`);
  }

  const meta = JSON.parse(
    await fs.readFile(metaPath, 'utf8'),
  ) as SnapshotMetadata;

  const restoredFiles: string[] = [];
  const removedCreatedFiles: string[] = [];
  let verifiedBytes = true;

  for (const record of meta.files) {
    if (record.existed) {
      if (!record.backupFile) {
        throw new Error(
          `Corrupt snapshot "${snapshotId}": missing backupFile for ${record.targetPath}`,
        );
      }
      const backupBytes = await fs.readFile(
        path.join(snapDir, 'files', record.backupFile),
      );
      await fs.mkdir(path.dirname(record.targetPath), { recursive: true });
      await fs.writeFile(record.targetPath, backupBytes);

      const restoredBytes = await fs.readFile(record.targetPath);
      if (record.sha256 && sha256(restoredBytes) !== record.sha256) {
        verifiedBytes = false;
      }
      restoredFiles.push(record.targetPath);
    } else {
      if (await fileExists(record.targetPath)) {
        await fs.unlink(record.targetPath);
        removedCreatedFiles.push(record.targetPath);
      }
    }
  }

  return {
    snapshotId,
    restoredFiles,
    removedCreatedFiles,
    verifiedBytes,
  };
}

export async function listSnapshots(
  snapshotRoot: string,
): Promise<SnapshotMetadata[]> {
  if (!(await fileExists(snapshotRoot))) {
    return [];
  }
  const entries = await fs.readdir(snapshotRoot, { withFileTypes: true });
  const results: SnapshotMetadata[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(snapshotRoot, entry.name, 'snapshot.json');
    if (!(await fileExists(metaPath))) continue;
    const meta = JSON.parse(
      await fs.readFile(metaPath, 'utf8'),
    ) as SnapshotMetadata;
    results.push(meta);
  }
  return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
