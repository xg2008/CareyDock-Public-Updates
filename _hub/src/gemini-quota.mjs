import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REFRESH_TIMEOUT_MS = 240_000;

function quotaWindow(window) {
  if (!Number.isFinite(window?.remainingPct) || window.remainingPct < 0 || window.remainingPct > 100) return null;
  return {
    remainingPct: Math.round(window.remainingPct * 10) / 10,
    resetsAt: typeof window.resetsAt === 'string' && Number.isFinite(Date.parse(window.resetsAt))
      ? new Date(window.resetsAt).toISOString() : null,
    resetLabel: typeof window.resetLabel === 'string' ? window.resetLabel.slice(0, 96) : '',
  };
}

export class GeminiQuota {
  constructor(rootDir, store) {
    this.store = store;
    this.threadId = null;
    this.accounts = new Map();
    this.refreshStatus = { state: 'idle' };
    this.promptPath = path.join(rootDir, '_scripts', 'gemini-quota-refresh.txt');
    this.cliPath = path.join(os.homedir(), '.t3', 'bin', 't3.cmd');

    const configPath = path.join(store.hubDir, 'profiles', 'gemini-quota.local.json');
    if (!fs.existsSync(configPath)) return;
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      if (/^[\da-f-]{36}$/i.test(config.threadId)) this.threadId = config.threadId;
      for (const [accountId, email] of Object.entries(config.accounts || {})) {
        if (typeof email === 'string' && /^[^\s@]+@[^\s@]+$/.test(email)) {
          this.accounts.set(email.toLowerCase(), accountId);
        }
      }
    } catch {
      // The rest of the hub can start even when local quota configuration is invalid.
    }
  }

  status() {
    if (this.refreshStatus.state === 'pending' && Date.now() - this.refreshStatus.startedAt > REFRESH_TIMEOUT_MS) {
      this.refreshStatus = { ...this.refreshStatus, state: 'failed', error: 'T3 读取超时，已保留上次读数' };
    }
    return { enabled: Boolean(this.threadId && this.accounts.size && fs.existsSync(this.cliPath)),
      expected: new Set(this.accounts.values()).size, ...this.refreshStatus };
  }

  refresh() {
    const status = this.status();
    if (!status.enabled || !fs.existsSync(this.promptPath)) throw new Error('本机尚未配置 T3 Gemini 额度读取');
    if (status.state === 'pending') return status;

    const request = { state: 'pending', startedAt: Date.now() };
    this.refreshStatus = request;
    const script = "$OutputEncoding = [Text.UTF8Encoding]::new($false); Get-Content -Raw -Encoding UTF8 -LiteralPath $env:CAREYDOCK_QUOTA_PROMPT | & $env:CAREYDOCK_QUOTA_CLI thread send $env:CAREYDOCK_QUOTA_THREAD -; exit $LASTEXITCODE";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 15_000,
      env: { ...process.env, CAREYDOCK_QUOTA_PROMPT: this.promptPath, CAREYDOCK_QUOTA_CLI: this.cliPath,
        CAREYDOCK_QUOTA_THREAD: this.threadId },
    }, (error) => {
      if (error && this.refreshStatus === request) {
        this.refreshStatus = { ...request, state: 'failed', error: '无法在本机 T3 中启动读取，请确认 T3 已打开' };
      }
    });
    return this.status();
  }

  sync(samples) {
    if (!Array.isArray(samples) || samples.length > 10) throw new Error('Gemini 额度读数格式不正确');
    if(this.store.getState().officeGeminiReady){
      try{
        const b=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.t3','userdata','careydock-public-gemini','binding.json'),'utf8'));
        if(b.station==='office-d'&&['pro-4','pro-4'].includes(b.account)&&b.email)this.accounts.set(b.email.toLowerCase(),'pro-4');
      }catch{}
    }
    const accepted = new Map();
    const buckets = this.store.getState().buckets;
    for (const sample of samples) {
      const email = typeof sample?.email === 'string' ? sample.email.toLowerCase() : '';
      const accountId = this.accounts.get(email);
      const capturedAt = Date.parse(sample?.capturedAt);
      const session = quotaWindow(sample?.session);
      const weekly = quotaWindow(sample?.weekly);
      if (!accountId || !session || !weekly || !Number.isFinite(capturedAt) || Math.abs(Date.now() - capturedAt) > 10 * 60_000) continue;

      const bucket = buckets.find((b) => b.channel === 'gemini-web' && b.accountId === accountId);
      if (!bucket || Date.parse(bucket.geminiWebQuota?.capturedAt) >= capturedAt ||
          (accepted.get(bucket.id)?.capturedAtMs ?? 0) >= capturedAt) continue;
      accepted.set(bucket.id, { capturedAtMs: capturedAt, capturedAt: new Date(capturedAt).toISOString(), session, weekly });
    }

    if (accepted.size) {
      this.store.mutate((state) => {
        for (const b of state.buckets) {
          const quota = accepted.get(b.id);
          if (!quota) continue;
          const { capturedAt, session, weekly } = quota;
          b.geminiWebQuota = { capturedAt, session, weekly };
        }
      }, 'quota_updated');
    }
    const expected = new Set(this.accounts.values()).size;
    this.refreshStatus = {
      state: accepted.size ? 'complete' : 'failed',
      updated: accepted.size,
      finishedAt: Date.now(),
      ...(!accepted.size ? { error: '未读到匹配账号的 Gemini 用量，已保留上次读数' } : {}),
    };
    return { expected, ...this.refreshStatus };
  }
}
