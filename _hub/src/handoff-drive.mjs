import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const windows = process.platform === 'win32';
const DRIVE_ROOT_NAMES = new Set(['我的云端硬盘', 'My Drive']);

function normalizePath(p) {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return windows ? resolved.toLowerCase() : resolved;
}

function listCandidateGoogleDrives() {
  const candidates = [];
  if (windows) {
    const letters = ['G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z','D','E','F'];
    for (const letter of letters) {
      candidates.push(`${letter}:\\我的云端硬盘`, `${letter}:\\My Drive`);
    }
    const home = os.homedir();
    candidates.push(
      path.join(home, 'Google Drive', '我的云端硬盘'),
      path.join(home, 'Google Drive', 'My Drive'),
      path.join(home, '我的云端硬盘'),
      path.join(home, 'My Drive')
    );
  } else if (process.platform === 'darwin') {
    const cloud = path.join(os.homedir(), 'Library', 'CloudStorage');
    try {
      for (const entry of fs.readdirSync(cloud, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith('GoogleDrive-')) {
          candidates.push(
            path.join(cloud, entry.name, 'My Drive'),
            path.join(cloud, entry.name, '我的云端硬盘')
          );
        }
      }
    } catch {}
    candidates.push(
      path.join(os.homedir(), 'Google Drive', 'My Drive'),
      path.join(os.homedir(), 'Google Drive', '我的云端硬盘')
    );
  }
  const found = [];
  const seen = new Set();
  for (const dir of candidates) {
    try {
      const stat = fs.lstatSync(dir);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        const real = fs.realpathSync.native(dir);
        const key = normalizePath(real);
        if (!seen.has(key)) {
          seen.add(key);
          found.push(real);
        }
      }
    } catch {}
  }
  return found;
}

export function detectGoogleDrive() {
  return listCandidateGoogleDrives()[0] || null;
}

export function resolveGoogleDriveRoot(location) {
  if (typeof location !== 'string' || !path.isAbsolute(location)) return null;
  let target;
  try {
    target = fs.realpathSync.native(location);
  } catch {
    target = path.resolve(location);
  }
  const normTarget = normalizePath(target);
  for (const root of listCandidateGoogleDrives()) {
    const normRoot = normalizePath(root);
    if (normTarget === normRoot || normTarget.startsWith(normRoot + path.sep)) {
      return root;
    }
  }
  return null;
}

export function isInsideGoogleDrive(location) {
  return Boolean(resolveGoogleDriveRoot(location));
}

function getDriveFsBaseDir() {
  if (windows) {
    return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'DriveFS') : null;
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'DriveFS');
  }
  return null;
}

export function listDriveFsMetadataDbs() {
  const base = getDriveFsBaseDir();
  if (!base || !fs.existsSync(base)) return [];
  const dbs = [];
  try {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
      for (const dbName of ['metadata_sqlite_db', 'mirror_metadata_sqlite.db']) {
        const dbPath = path.join(base, entry.name, dbName);
        try {
          if (fs.lstatSync(dbPath).isFile()) {
            dbs.push({ accountId: entry.name, dbName, dbPath, mtimeMs: fs.statSync(dbPath).mtimeMs });
          }
        } catch {}
      }
    }
  } catch {}
  return dbs.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function openDriveDb(dbPath, fn) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000');
    return fn(db);
  } finally {
    db.close();
  }
}

function findMyDriveRootIds(db) {
  // Primary: root items titled 我的云端硬盘 / My Drive (usually stable_id 101 or parentless)
  const rows = db.prepare(
    "SELECT stable_id, local_title FROM items WHERE is_folder = 1 AND trashed = 0 AND local_title IN ('我的云端硬盘', 'My Drive')"
  ).all();
  const rootIds = [];
  for (const row of rows) {
    const parent = db.prepare('SELECT parent_stable_id FROM stable_parents WHERE item_stable_id = ?').get(row.stable_id);
    if (!parent) rootIds.unshift(row.stable_id);
    else rootIds.push(row.stable_id);
  }
  return rootIds;
}

function lookupChild(db, parentId, name, isFolder) {
  const rows = db.prepare(`
    SELECT i.stable_id, i.id, i.local_title, i.file_size, i.is_folder,
           s.cloud_id,
           EXISTS(SELECT 1 FROM local_stable_ids l WHERE l.stable_id = i.stable_id) AS is_local_only,
           (SELECT cast(ip.value AS TEXT) FROM item_properties ip WHERE ip.item_stable_id = i.stable_id AND ip.key = 'local-content-size') AS local_content_size
    FROM stable_parents p
    JOIN items i ON i.stable_id = p.item_stable_id
    LEFT JOIN stable_ids s ON s.stable_id = i.stable_id
    WHERE p.parent_stable_id = ? AND i.local_title = ? AND i.trashed = 0 AND i.is_folder = ?
  `).all(parentId, name, isFolder ? 1 : 0);
  if (!rows.length) return null;
  if (rows.length === 1) return rows[0];
  // Prefer cloud-confirmed non-local entry if duplicates transiently exist
  return rows.find(r => r.id && !String(r.id).startsWith('local-') && !r.is_local_only) || rows[0];
}

function resolveFolderPath(db, rootId, segments) {
  let current = rootId;
  for (const seg of segments) {
    const child = lookupChild(db, current, seg, true);
    if (!child) return null;
    current = child.stable_id;
  }
  return current;
}

function isItemCloudConfirmed(row, expectedSize) {
  if (!row) return false;
  const id = String(row.id || '');
  if (!id || id.startsWith('local-')) return false;
  if (row.is_local_only) return false;
  if (!row.cloud_id || String(row.cloud_id) !== id) return false;
  if (Number(row.file_size) !== Number(expectedSize)) return false;
  // DriveFS keeps local-content-size='0' on some cloud-confirmed 0-byte items;
  // for any non-empty file, local-content-size MUST be cleared once cloud upload completes.
  if (Number(expectedSize) > 0 && row.local_content_size !== null && row.local_content_size !== undefined) {
    return false;
  }
  return true;
}

/**
 * Inspect whether a set of files inside a Google Drive folder have ALL finished
 * uploading to Google Drive cloud (confirmed by DriveFS metadata_sqlite_db).
 *
 * @param {string} baseFolder - Absolute path on Google Drive (e.g. G:\我的云端硬盘\CareyDock交接\主控工作站)
 * @param {Array<{relPath: string, size: number, label?: string}>} targets - Files relative to baseFolder
 */
export function inspectDriveFilesUploaded(baseFolder, targets) {
  const driveRoot = resolveGoogleDriveRoot(baseFolder);
  if (!driveRoot) {
    return { isDrive: false, verified: true, totalFiles: targets.length, uploadedFiles: targets.length, pendingFiles: 0, uploadedBytes: 0, totalBytes: 0, pendingBytes: 0 };
  }
  const dbs = listDriveFsMetadataDbs();
  if (!dbs.length) {
    return {
      isDrive: true,
      verified: false,
      totalFiles: targets.length,
      uploadedFiles: 0,
      pendingFiles: targets.length,
      totalBytes: targets.reduce((n, t) => n + t.size, 0),
      uploadedBytes: 0,
      pendingBytes: targets.reduce((n, t) => n + t.size, 0),
      error: '未找到 Google Drive 同步状态数据库，请确认 Google Drive 客户端已登录并运行。'
    };
  }

  let realBase;
  try { realBase = fs.realpathSync.native(baseFolder); } catch { realBase = path.resolve(baseFolder); }
  const relFromDrive = path.relative(driveRoot, realBase);
  const baseSegments = relFromDrive ? relFromDrive.split(/[\\/]+/).filter(Boolean) : [];

  let lastError = null;
  for (const candidate of dbs) {
    try {
      const result = openDriveDb(candidate.dbPath, db => {
        const rootIds = findMyDriveRootIds(db);
        let baseFolderId = null;
        for (const rootId of rootIds) {
          const resolved = resolveFolderPath(db, rootId, baseSegments);
          if (resolved !== null) {
            baseFolderId = resolved;
            break;
          }
        }
        if (baseFolderId === null) return null;

        const dirCache = new Map([['', baseFolderId]]);
        const resolveSubdir = dirRel => {
          if (dirCache.has(dirRel)) return dirCache.get(dirRel);
          const segs = dirRel.split('/').filter(Boolean);
          const id = resolveFolderPath(db, baseFolderId, segs);
          dirCache.set(dirRel, id);
          return id;
        };

        let uploadedFiles = 0;
        let uploadedBytes = 0;
        let totalBytes = 0;
        const pending = [];

        for (const item of targets) {
          totalBytes += item.size;
          const parts = item.relPath.split(/[\\/]+/).filter(Boolean);
          const fileName = parts.pop();
          const dirRel = parts.join('/');
          const parentId = resolveSubdir(dirRel);
          const row = parentId === null ? null : lookupChild(db, parentId, fileName, false);
          if (isItemCloudConfirmed(row, item.size)) {
            uploadedFiles++;
            uploadedBytes += item.size;
          } else {
            pending.push({
              relPath: item.relPath,
              label: item.label || item.relPath,
              size: item.size,
              state: !row ? '等待索引' : (String(row.id || '').startsWith('local-') ? '正在上传云端' : '正在确认云端大小')
            });
          }
        }

        const totalFiles = targets.length;
        const pendingFiles = pending.length;
        const pendingBytes = Math.max(0, totalBytes - uploadedBytes);
        return {
          isDrive: true,
          accountId: candidate.accountId,
          verified: pendingFiles === 0,
          totalFiles,
          uploadedFiles,
          pendingFiles,
          totalBytes,
          uploadedBytes,
          pendingBytes,
          pendingSample: pending.slice(0, 5),
          pendingAll: pending,
          currentPendingName: pending[0]?.label || ''
        };
      });
      if (result) return result;
    } catch (e) {
      lastError = e;
    }
  }

  return {
    isDrive: true,
    verified: false,
    totalFiles: targets.length,
    uploadedFiles: 0,
    pendingFiles: targets.length,
    totalBytes: targets.reduce((n, t) => n + t.size, 0),
    uploadedBytes: 0,
    pendingBytes: targets.reduce((n, t) => n + t.size, 0),
    error: lastError
      ? '读取 Google Drive 同步状态失败：' + lastError.message
      : 'Google Drive 尚未索引交接目录，请确认 Google Drive 客户端正在运行并同步。'
  };
}

export function buildHandoffTargets(stationDirName, versionFileName, versionSize, entries) {
  const seen = new Set();
  const targets = [];
  for (const entry of entries) {
    const relPath = entry.relPath || `files/${entry.hash.slice(0, 2)}/${entry.hash}`;
    if (seen.has(relPath)) continue;
    seen.add(relPath);
    targets.push({ relPath, size: entry.size, label: entry.name });
  }
  const manifestRel = stationDirName ? `${stationDirName}/${versionFileName}` : versionFileName;
  targets.push({ relPath: manifestRel, size: versionSize, label: '交接清单 ' + versionFileName.slice(0, 12) });
  return targets;
}

/**
 * Fast batch check: given a Drive base folder (e.g. G:\我的云端硬盘\CareyDock交接)
 * and a list of existing files already on disk, returns a Set of relPaths that
 * DriveFS already confirms in the cloud (or already queued locally with exact size),
 * avoiding downloading gigabytes back from Google Drive just to re-hash them.
 */
export function inspectDriveExistingObjects(baseFolder, relPathsWithSize) {
  const confirmed = new Set();
  if (!relPathsWithSize.length) return confirmed;
  const status = inspectDriveFilesUploaded(baseFolder, relPathsWithSize);
  if (!status.isDrive) return confirmed;
  if (status.verified) {
    for (const item of relPathsWithSize) confirmed.add(item.relPath);
    return confirmed;
  }
  const pendingSet = new Set((status.pendingAll || status.pendingSample || []).map(p => p.relPath));
  if (!status.error && status.pendingAll) {
    for (const item of relPathsWithSize) {
      if (!pendingSet.has(item.relPath)) confirmed.add(item.relPath);
    }
  }
  return confirmed;
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return bytes + ' B';
}

function sleepSync(ms, check) {
  const step = 200;
  const end = Date.now() + ms;
  const arr = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() < end) {
    check();
    const wait = Math.min(step, Math.max(1, end - Date.now()));
    Atomics.wait(arr, 0, 0, wait);
  }
}

/**
 * Wait until every file in a CareyDock handoff version is 100% confirmed uploaded
 * to Google Drive cloud. Reports live upload progress and honors cancellation.
 */
export function waitForHandoffCloudUpload(handoffBase, stationDirName, versionFileName, versionSize, entries, report, check, {
  pollMs = 2000,
  maxIndexWaitMs = 180000
} = {}) {
  if (!isInsideGoogleDrive(handoffBase)) return { isDrive: false, verified: true };
  const targets = buildHandoffTargets(stationDirName, versionFileName, versionSize, entries);
  const start = Date.now();
  let lastProgressAt = Date.now();
  let lastUploadedBytes = -1;
  let lastUploadedFiles = -1;

  while (true) {
    check();
    const status = inspectDriveFilesUploaded(handoffBase, targets);
    if (status.verified) {
      report({
        phase: 'Google Drive 云端上传已全部确认',
        percent: 99,
        name: `已确认 ${status.totalFiles}/${status.totalFiles} 个文件到达云端`
      });
      return status;
    }
    if (status.uploadedBytes !== lastUploadedBytes || status.uploadedFiles !== lastUploadedFiles) {
      lastUploadedBytes = status.uploadedBytes;
      lastUploadedFiles = status.uploadedFiles;
      lastProgressAt = Date.now();
    }
    if (status.error && Date.now() - start > maxIndexWaitMs) {
      throw Error(status.error + ' 未确认云端上传完毕前不会标记完成或关机。');
    }
    const ratio = status.totalBytes > 0
      ? status.uploadedBytes / status.totalBytes
      : status.uploadedFiles / Math.max(1, status.totalFiles);
    // Map cloud upload phase cleanly to 85%..99% so UI never reaches 100% early
    const percent = Math.min(99, Math.max(85, Math.floor(85 + ratio * 14)));
    const detail = status.error
      ? status.error
      : `已上传 ${status.uploadedFiles}/${status.totalFiles} 个文件 · 剩余 ${formatSize(status.pendingBytes)}` +
        (status.currentPendingName ? ` · 正在同步：${status.currentPendingName}` : '');
    report({
      phase: '正在等待 Google Drive 上传到云端（请勿关闭电脑）',
      percent,
      name: detail
    });
    sleepSync(pollMs, check);
  }
}
