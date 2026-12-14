import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export class SyncRunner {
  constructor(rootDir, store) {
    this.rootDir = rootDir;
    this.store = store;
    this.ignoreFile = path.join(rootDir, '_sync', 'sync-ignore.txt');
  }

  async detectRclone() {
    try {
      const { stdout } = await execFileAsync('rclone', ['listremotes'], { timeout: 8000 });
      const remotes = stdout
        .split(/\r?\n/)
        .map((s) => s.trim().replace(/:$/, ''))
        .filter(Boolean);

      this.store.mutate((s) => {
        s.syncStatus.rcloneInstalled = true;
        s.syncStatus.remotes = remotes;
        s.syncStatus.lastError = null;
      }, 'sync_updated');

      return { installed: true, remotes };
    } catch (err) {
      const notFound = err && (err.code === 'ENOENT' || /not recognized|not found/i.test(String(err.message)));
      const msg = notFound
        ? '本机尚未安装 rclone（运行 winget install Rclone.Rclone 或 brew install rclone 即可安装）'
        : String(err.message || err);

      this.store.mutate((s) => {
        s.syncStatus.rcloneInstalled = !notFound;
        s.syncStatus.lastError = msg;
      }, 'sync_updated');

      return { installed: !notFound, remotes: [], error: msg };
    }
  }

  listProjects() {
    const projectsDir = path.join(this.rootDir, 'projects');
    if (!fs.existsSync(projectsDir)) return [];
    const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
    const list = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const projPath = path.join(projectsDir, ent.name);
      const manifestPath = path.join(projPath, '.careydock.json');
      let manifest = {
        projectId: ent.name,
        title: ent.name,
        ownerMachine: 'office-b',
        driveRemote: 'gdrive-pro-2',
        driveFolder: `CareyDock/projects/${ent.name}`,
        syncTier: 'L2',
        showcaseIncluded: false,
        showcasePaths: []
      };
      if (fs.existsSync(manifestPath)) {
        try {
          manifest = { ...manifest, ...JSON.parse(fs.readFileSync(manifestPath, 'utf8')) };
        } catch {
          // keep default
        }
      }
      list.push({ ...manifest, localPath: projPath, isTemplate: ent.name === '_template' });
    }
    return list;
  }

  async runSync({ tier = 'L1', remote = null, projectId = null, dryRun = false }) {
    if(!['L1','L2','L3'].includes(tier)||(tier==='L2'&&(!projectId||!this.store.getState().projects.some(p=>p.projectId===projectId)||/[\\/]|^\.{1,2}$/.test(projectId))))throw Error('请选择有效的项目和同步范围');
    if(process.env.CAREYDOCK_SYNC!=='1')throw Error('请先配置同步并启用 CAREYDOCK_SYNC');
    this.store.exportSnapshots();
    const detected = await this.detectRclone();
    if (!detected.installed) {
      return {
        ok: false,
        tier,
        snapshotExported: true,
        message: '已导出安全本地快照到 _hub/snapshots/，但本机未安装 rclone，无法自动上传 Google Drive。',
        setupHint: 'Windows: winget install Rclone.Rclone | macOS: brew install rclone，然后按 README.md 绑定授权账号。'
      };
    }

    const station=JSON.parse(fs.readFileSync(path.join(this.store.hubDir,'config.local.json'),'utf8').replace(/^\uFEFF/,''));
    const bound=this.store.getState().assets.find(x=>x.accountId===station.primaryAccount)?.driveRemote;
    const chosenRemote = bound&&(!remote||remote===bound)&&detected.remotes.includes(bound)?bound:null;
    if (!chosenRemote) {
      return {
        ok: false,
        tier,
        snapshotExported: true,
        message: 'rclone 已安装，但尚未绑定任何 Google Drive 账号（请先运行 rclone config，见 README.md）。'
      };
    }

    const args = ['copy'];
    let source = this.rootDir;
    let dest = `${chosenRemote}:CareyDock`;

    if (tier === 'L1') {
      source = this.store.snapshotsDir;
      dest = `${chosenRemote}:CareyDock/_hub/snapshots`;
    } else if (tier === 'L2' && projectId) {
      source = path.join(this.rootDir, 'projects', projectId);
      dest = `${chosenRemote}:CareyDock/projects/${projectId}`;
    } else if (tier === 'L3') {
      source = path.join(this.rootDir, 'dist');
      dest = `${chosenRemote}:CareyDock/dist`;
    }

    args.push(source, dest);
    if (fs.existsSync(this.ignoreFile)) {
      args.push('--exclude-from', this.ignoreFile);
    }
    args.push('--fast-list', '--transfers', '4');
    if (dryRun) args.push('--dry-run');

    try {
      const { stdout, stderr } = await execFileAsync('rclone', args, { timeout: 120000 });
      const now = new Date().toISOString();
      this.store.mutate((s) => {
        if (tier === 'L1') s.syncStatus.lastL1SyncAt = now;
        if (tier === 'L2') s.syncStatus.lastL2SyncAt = now;
        if (tier === 'L3') s.syncStatus.lastL3SyncAt = now;
        s.syncStatus.lastError = null;
      }, 'sync_updated');
      return { ok: true, tier, remote: chosenRemote, source, dest, dryRun, stdout: stdout.slice(-1500), stderr: stderr.slice(-1500) };
    } catch (err) {
      const msg = String(err.stderr || err.message || err).slice(-1000);
      this.store.mutate((s) => {
        s.syncStatus.lastError = msg;
      }, 'sync_updated');
      return { ok: false, tier, remote: chosenRemote, error: msg };
    }
  }
}
