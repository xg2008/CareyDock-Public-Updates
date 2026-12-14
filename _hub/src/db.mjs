import fs from 'node:fs';
import path from 'node:path';
import { createSeedState } from './seed-data.mjs';

export class OmniStore {
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.hubDir = path.resolve(process.env.CAREYDOCK_DATA_DIR || path.join(rootDir,'_hub'));
    this.dataDir = path.join(this.hubDir, 'data');
    this.snapshotsDir = path.join(this.hubDir, 'snapshots');
    this.sqlitePath = path.join(this.dataDir, 'careydock.sqlite');
    this.jsonFallbackPath = path.join(this.dataDir, 'careydock-store.json');
    this.listeners = new Set();
    this.db = null;
    this.engine = 'json';
    this.state = null;
    this._snapshotTimer = null;
  }

  async init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.snapshotsDir, { recursive: true });

    try {
      const sqliteMod = await import('node:sqlite');
      if (sqliteMod && typeof sqliteMod.DatabaseSync === 'function') {
        this.db = new sqliteMod.DatabaseSync(this.sqlitePath);
        this.db.exec('PRAGMA journal_mode = WAL;');
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS kv_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);
        this.engine = 'node:sqlite';
      }
    } catch {
      this.engine = 'json';
    }

    const loaded = this._loadPersistedState();
    if (loaded) {
      this.state = loaded;
    } else {
      const hydrated = this._tryHydrateFromSnapshots() || this._tryLoadPrivateProfile();
      this.state = hydrated || createSeedState();
      this._persist();
      this.exportSnapshots();
    }

    this._ensureAssetDefaults();
    this._cleanupExpiredLeasesAndCooldowns();
    return this;
  }

  _ensureAssetDefaults() {
    if (!this.state) return;
    let changed = false;
    if (!Array.isArray(this.state.assets)) this.state.assets = [];
    if (!Array.isArray(this.state.workflows)) this.state.workflows = [];
    if (!Array.isArray(this.state.quotaIncidents)) {
      this.state.quotaIncidents = [];
      changed = true;
    }
    if (changed) {
      this._persist();
      this.exportSnapshots();
    }
  }

  _loadPersistedState() {
    if (this.engine === 'node:sqlite' && this.db) {
      const row = this.db.prepare('SELECT value FROM kv_state WHERE key = ?').get('root');
      if (row && row.value) {
        try {
          return JSON.parse(row.value);
        } catch {
          return null;
        }
      }
      return null;
    }
    if (fs.existsSync(this.jsonFallbackPath)) {
      try {
        return JSON.parse(fs.readFileSync(this.jsonFallbackPath, 'utf8'));
      } catch {
        return null;
      }
    }
    return null;
  }

  _tryLoadPrivateProfile() {
    const privPath = path.join(this.hubDir, 'profiles', 'seed.local.json');
    if (fs.existsSync(privPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(privPath, 'utf8'));
        if (parsed && Array.isArray(parsed.buckets) && Array.isArray(parsed.roles)) {
          return parsed;
        }
      } catch {
        // ignore invalid private profile
      }
    }
    return null;
  }

  _tryHydrateFromSnapshots() {
    const fullSnap = path.join(this.snapshotsDir, 'state-snapshot.json');
    if (fs.existsSync(fullSnap)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(fullSnap, 'utf8'));
        if (parsed && Array.isArray(parsed.buckets) && Array.isArray(parsed.roles)) {
          return parsed;
        }
      } catch {
        // ignore corrupted snapshot
      }
    }
    return null;
  }

  _persist() {
    const now = new Date().toISOString();
    this.state.meta.updatedAt = now;
    const serialized = JSON.stringify(this.state);

    if (this.engine === 'node:sqlite' && this.db) {
      this.db
        .prepare(
          'INSERT INTO kv_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
        )
        .run('root', serialized, now);
    } else {
      const tmpPath = `${this.jsonFallbackPath}.tmp`;
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      fs.renameSync(tmpPath, this.jsonFallbackPath);
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(eventType = 'state_updated', detail = null) {
    for (const fn of this.listeners) {
      try {
        fn({ type: eventType, detail, timestamp: new Date().toISOString() });
      } catch {
        // ignore broken SSE stream
      }
    }
  }

  mutate(mutator, eventType = 'state_updated') {
    this._cleanupExpiredLeasesAndCooldowns();
    const result = mutator(this.state);
    this._persist();
    this._scheduleSnapshotExport();
    this._emit(eventType, result ?? null);
    return result;
  }

  getState() {
    this._cleanupExpiredLeasesAndCooldowns();
    return this.state;
  }

  _cleanupExpiredLeasesAndCooldowns() {
    if (!this.state) return;
    const nowMs = Date.now();
    for (const b of this.state.buckets) {
      if (b.activeLease && b.activeLease.expiresAt) {
        if (Date.parse(b.activeLease.expiresAt) <= nowMs) {
          b.activeLease = null;
        }
      }

      if (b.liveSource === 't3-official') {
        // 严禁清空官方同步桶的真实 5h 重置时间；若缺失则从 liveWindows 精确还原
        if (!b.nextRecoverAt && Array.isArray(b.liveWindows)) {
          const sessionWin = b.liveWindows.find((w) => w.kind === 'session' && w.resetsAt);
          if (sessionWin?.resetsAt) {
            b.nextRecoverAt = sessionWin.resetsAt;
          }
        }
        if (b.nextRecoverAt) {
          b.sessionResetsAt = b.nextRecoverAt;
          b.sessionResetPassed = Date.parse(b.nextRecoverAt) <= nowMs;
        } else {
          b.sessionResetPassed = false;
        }
      } else if (Array.isArray(b.rollingEvents) && b.rollingEvents.length > 0) {
        // 估算滚动窗口自动回血（仅用于非官方实时同步桶）
        const windowMs = (Number(b.windowHours) || 5) * 3600 * 1000;
        let recovered = 0;
        const kept = [];
        for (const ev of b.rollingEvents) {
          if (nowMs - ev.ts >= windowMs) {
            recovered += Number(ev.units) || 0;
          } else {
            kept.push(ev);
          }
        }
        if (recovered > 0) {
          b.rollingEvents = kept;
          b.remainingPct = Math.min(100, Math.round((Number(b.remainingPct) + recovered) * 10) / 10);
          b.usedUnitsInWindow = Math.max(0, Math.round(((b.usedUnitsInWindow || 0) - recovered) * 10) / 10);
        }
        b.nextRecoverAt = kept.length > 0 ? new Date(kept[0].ts + windowMs).toISOString() : null;
      } else {
        b.nextRecoverAt = null;
      }

      if (b.cooldownUntil) {
        if (Date.parse(b.cooldownUntil) <= nowMs) {
          b.cooldownUntil = null;
          b.status = b.channel==='gemini-web' && b.liveSource!=='t3-official' && !(nowMs-Date.parse(b.geminiWebQuota?.capturedAt)<21600000)
            ? 'unknown' : Math.min(b.remainingPct??0,b.weeklyRemainingPct??100)<=20 ? 'warning' : 'healthy';
        } else {
          b.status = 'cooldown';
        }
      } else {
        b.status = b.channel==='gemini-web' && b.liveSource!=='t3-official' && !(nowMs-Date.parse(b.geminiWebQuota?.capturedAt)<21600000)
            ? 'unknown' : Math.min(b.remainingPct??0,b.weeklyRemainingPct??100)<=20 ? 'warning' : 'healthy';
      }
    }
  }

  _scheduleSnapshotExport() {
    if (this._snapshotTimer) clearTimeout(this._snapshotTimer);
    this._snapshotTimer = setTimeout(() => {
      this.exportSnapshots();
    }, 300);
  }

  exportSnapshots() {
    const now = new Date().toISOString();
    this.state.syncStatus.lastSnapshotAt = now;

    const writeAtomic = (filename, content) => {
      const target = path.join(this.snapshotsDir, filename);
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, content, 'utf8');
      fs.renameSync(tmp, target);
    };

    writeAtomic('state-snapshot.json', JSON.stringify(this.state, null, 2));
    writeAtomic('roles.json', JSON.stringify(this.state.roles, null, 2));
    writeAtomic(
      'quota-ledger.json',
      JSON.stringify(
        {
          exportedAt: now,
          buckets: this.state.buckets,
          assets: this.state.assets,
          gptDowngradeAdvisory: this.computeGptAdvisory()
        },
        null,
        2
      )
    );
    writeAtomic('machines.json', JSON.stringify(this.state.machines, null, 2));
    writeAtomic('blackboard.json', JSON.stringify(this.state.blackboard.slice(0, 100), null, 2));
    writeAtomic('workflows.json', JSON.stringify((this.state.workflows || []).slice(0, 50), null, 2));
    writeAtomic('quota-incidents.json', JSON.stringify((this.state.quotaIncidents || []).slice(0, 500), null, 2));
    if (this.state.workbench) {
      writeAtomic('workbench.json', JSON.stringify(this.state.workbench, null, 2));
    }
    writeAtomic('ROLES-READABLE.md', this._renderRolesMarkdown(now));
    return { exportedAt: now, dir: this.snapshotsDir };
  }

  _renderRolesMarkdown(exportedAt) {
    const lines = [
      '# CareyDock 全局 AI 角色库与活经验档案',
      '',
      `> 自动导出时间：${exportedAt}（本文件随 CareyDock 同步至 Google Drive，可直接喂给 Gemini 消费端或新会话读取）`,
      ''
    ];
    for (const role of this.state.roles) {
      const bucket = this.state.buckets.find((b) => b.id === role.boundBucketId);
      lines.push(`## ${role.name} (\`${role.id}\`)`);
      lines.push(`- **标签**：${role.badge}`);
      lines.push(
        `- **当前绑定通道**：${bucket ? `${bucket.label} (\`${bucket.id}\` @ ${bucket.homeMachineId})` : role.boundBucketId}`
      );
      lines.push(`- **角色设定**：${role.systemPrompt}`);
      lines.push('- **红线守则**：');
      for (const g of role.guardrails || []) {
        lines.push(`  - ${g}`);
      }
      lines.push('- **沉淀经验记忆**：');
      if (!role.memories || role.memories.length === 0) {
        lines.push('  - （暂无新增项目经验）');
      } else {
        for (const m of role.memories) {
          lines.push(`  - [${m.project} · ${m.timestamp.slice(0, 10)}] ${m.lesson}`);
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  computeGptAdvisory() {
    const gpt = this.state.buckets.find((b) => b.id === 'gpt-codex');
    if (!gpt) return null;
    const cutoff14d = Date.now() - 14 * 24 * 3600 * 1000;
    const gptLogs = (this.state.usageLogs || []).filter(
      (l) => l.bucketId === 'gpt-codex' && Date.parse(l.timestamp) >= cutoff14d
    );
    const totalCalls = gptLogs.length;
    const heavyCalls = gptLogs.filter((l) => (l.units || 1) >= 8).length;

    let recommendation = '数据收集中（建议跑满 7~14 天后看真实负载决定是否从 Pro 降级 Plus）';
    if (totalCalls >= 5) {
      if ((gpt.peak5hCalls || 0) <= 12 && heavyCalls <= 6) {
        recommendation = '近 14 天峰值较低，GPT 主要用于攻坚/二审，大概率可安心降级 Plus ($20/月) 省钱';
      } else {
        recommendation = '近 14 天存在高强度连续 Codex 负载，保留 Pro 可避免 5 小时限流中断';
      }
    }

    return {
      planTier: gpt.planTier || 'pro-5x',
      totalCalls14d: totalCalls,
      heavyCalls14d: heavyCalls,
      peak5hCalls: gpt.peak5hCalls || 0,
      recommendation
    };
  }
}
