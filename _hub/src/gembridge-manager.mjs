import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

const DEFAULT_PORT = 8787;
const DEFAULT_HOME = path.join(os.homedir(), '.local-agent-gateway');

function isWindows() {
  return process.platform === 'win32';
}

function fileExists(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function runProcess(bin, args, { timeoutMs = 15000, cwd = undefined, env = undefined } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(bin, args, {
      cwd,
      env: env || process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {}
      resolve({ code: -1, timedOut: true, stdout, stderr });
    }, timeoutMs);

    child.stdout?.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, timedOut: false, stdout, stderr: String(err.message || err) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 0, timedOut: false, stdout, stderr });
    });
  });
}

function execFileAsync(bin, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

function parseEnvFile(filePath) {
  const map = {};
  if (!fileExists(filePath)) return map;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    map[k] = v;
  }
  return map;
}

export class GemBridgeManager {
  constructor(rootDir, localConfig = {}) {
    this.rootDir = rootDir;
    this.localConfig = localConfig;
    this.homeDir = process.env.GEMBRIDGE_HOME || DEFAULT_HOME;
    this.logPath = path.join(rootDir, '_hub', 'data', 'gembridge.log');
    this.lastFunnelActionUrl = null;
  }

  resolveGemBridgeBin() {
    const candidates = isWindows()
      ? [
          path.join(os.homedir(), '.local', 'bin', 'gembridge.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'uv', 'bin', 'gembridge.exe'),
        ]
      : [
          path.join(os.homedir(), '.local', 'bin', 'gembridge'),
          '/opt/homebrew/bin/gembridge',
          '/usr/local/bin/gembridge',
        ];
    for (const c of candidates) {
      if (fileExists(c)) return c;
    }
    return isWindows() ? 'gembridge.exe' : 'gembridge';
  }

  resolveTailscaleBin() {
    const candidates = isWindows()
      ? ['C:\\Program Files\\Tailscale\\tailscale.exe', 'tailscale.exe']
      : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', 'tailscale'];
    for (const c of candidates) {
      if (c.includes(path.sep) ? fileExists(c) : false) return c;
    }
    return isWindows() ? 'tailscale.exe' : 'tailscale';
  }

  getPort() {
    const envMap = parseEnvFile(path.join(this.homeDir, 'gateway.env'));
    const p = Number(envMap.TASK_GATEWAY_PORT || envMap.GEMBRIDGE_PORT || DEFAULT_PORT);
    return Number.isFinite(p) && p > 0 ? p : DEFAULT_PORT;
  }

  getDefaultWorkspace() {
    if (this.localConfig?.gembridgeWorkspace && fs.existsSync(this.localConfig.gembridgeWorkspace)) {
      return this.localConfig.gembridgeWorkspace;
    }
    return this.rootDir;
  }

  getDefaultExtraRoots() {
    const extras = [];
    const desktop = path.dirname(this.rootDir);
    const geminiMovie = path.join(desktop, 'Gemini-movie');
    if (fs.existsSync(geminiMovie)) {
      extras.push(`gemini-movie=${geminiMovie}`);
    }
    const projectsDir = path.join(this.rootDir, 'projects');
    if (fs.existsSync(projectsDir)) {
      extras.push(`projects=${projectsDir}`);
    }
    return extras.join(';');
  }

  ensureCareyDockMcpRegistered() {
    fs.mkdirSync(this.homeDir, { recursive: true });
    const hubJsonPath = path.join(this.homeDir, 'mcp_hub.json');
    let doc = { servers: {} };
    if (fileExists(hubJsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(hubJsonPath, 'utf8').replace(/^\uFEFF/, ''));
        if (parsed && typeof parsed === 'object') {
          doc = parsed;
          if (!doc.servers || typeof doc.servers !== 'object') doc.servers = {};
        }
      } catch {
        doc = { servers: {} };
      }
    }

    const hubUrl = this.localConfig?.hubUrl || `http://127.0.0.1:${this.localConfig?.hubPort || 4399}`;
    const machineId = this.localConfig?.machineId || 'home-main';
    const bridgeScript = path.join(this.rootDir, '_hub', 'src', 'mcp-stdio-bridge.mjs');

    doc.servers.careydock = {
      command: process.execPath,
      args: [bridgeScript],
      env: {
        CAREYDOCK_HUB_URL: hubUrl,
        CAREYDOCK_NODE_ID: `${machineId}-gembridge`,
      },
      cwd: this.rootDir,
      enabled: true,
      mode: 'catalog',
      read_only: false,
      keep_alive: false,
      ...(doc.servers.careydock?.cached_tools ? { cached_tools: doc.servers.careydock.cached_tools } : {}),
    };

    fs.writeFileSync(hubJsonPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    return { ok: true, hubJsonPath, serverCount: Object.keys(doc.servers).length };
  }

  upsertGatewayEnv(key, value) {
    const envPath = path.join(this.homeDir, 'gateway.env');
    if (!fileExists(envPath)) return false;
    const raw = fs.readFileSync(envPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let replaced = false;
    const out = lines.map((line) => {
      if (new RegExp(`^\\s*${key}\\s*=`).test(line)) {
        replaced = true;
        return `${key}=${value}`;
      }
      return line;
    });
    if (!replaced) {
      while (out.length > 0 && out[out.length - 1] === '') out.pop();
      out.push(`${key}=${value}`);
    }
    fs.writeFileSync(envPath, out.join('\n') + '\n', 'utf8');
    return true;
  }

  async detectTailscaleInfo(port = this.getPort()) {
    const tsBin = this.resolveTailscaleBin();
    const statusRes = await execFileAsync(tsBin, ['status', '--json'], 4000);
    if (!statusRes.ok || !statusRes.stdout.trim()) {
      return { installed: false, dnsName: null, funnelActive: false, funnelUrl: null, port443OccupiedByOther: false };
    }
    let dnsName = null;
    try {
      const parsed = JSON.parse(statusRes.stdout);
      const raw = parsed?.Self?.DNSName || '';
      dnsName = raw ? raw.replace(/\.$/, '') : null;
    } catch {}

    const targetRe = new RegExp(`:(?:${port})(?:$|\\/)`);
    let funnelActive = false;
    let funnelUrl = null;
    let port443OccupiedByOther = false;

    const funnelJsonRes = await execFileAsync(tsBin, ['funnel', 'status', '--json'], 4000);
    if (funnelJsonRes.ok && funnelJsonRes.stdout.trim().startsWith('{')) {
      try {
        const cfg = JSON.parse(funnelJsonRes.stdout);
        const webMap = cfg?.Web && typeof cfg.Web === 'object' ? cfg.Web : {};
        const allowMap = cfg?.AllowFunnel && typeof cfg.AllowFunnel === 'object' ? cfg.AllowFunnel : {};
        for (const [hostPort, entry] of Object.entries(webMap)) {
          const handlers = entry?.Handlers && typeof entry.Handlers === 'object' ? Object.values(entry.Handlers) : [];
          const proxiesTarget = handlers.some((h) => targetRe.test(String(h?.Proxy || '')));
          const isPort443 = /:443$/.test(hostPort);
          if (isPort443 && !proxiesTarget && handlers.length > 0) {
            port443OccupiedByOther = true;
          }
          if (proxiesTarget && allowMap[hostPort]) {
            const clean = hostPort.replace(/:443$/, '');
            funnelActive = true;
            funnelUrl = `https://${clean}`;
          }
        }
      } catch {}
    } else {
      const funnelRes = await execFileAsync(tsBin, ['funnel', 'status'], 4000);
      const combined = `${funnelRes.stdout}\n${funnelRes.stderr}`;
      const hasFunnelOn = /\(Funnel on\)/i.test(combined) && targetRe.test(combined);
      if (funnelRes.ok && hasFunnelOn) {
        const urlMatch = combined.match(/https:\/\/[a-z0-9.-]+\.ts\.net(?::\d+)?(?=\s*\(Funnel on\))/i);
        funnelActive = true;
        funnelUrl = urlMatch ? urlMatch[0] : dnsName ? `https://${dnsName}` : null;
      }
      if (/https:\/\/[a-z0-9.-]+\.ts\.net\s*\(tailnet only\)/i.test(combined)) {
        port443OccupiedByOther = true;
      }
    }

    return {
      installed: true,
      dnsName,
      funnelActive,
      funnelUrl,
      port443OccupiedByOther,
      funnelActionUrl: funnelActive ? null : this.lastFunnelActionUrl,
    };
  }

  async tryEnableTailscaleFunnel(port) {
    const existingTs = await this.detectTailscaleInfo(port);
    if (existingTs.funnelActive && existingTs.funnelUrl) {
      this.lastFunnelActionUrl = null;
      this.upsertGatewayEnv('TASK_GATEWAY_PUBLIC_URL', existingTs.funnelUrl);
      return {
        ok: true,
        needsActivation: false,
        funnelUrl: existingTs.funnelUrl,
        message: `Tailscale Funnel 已启用：${existingTs.funnelUrl}`,
      };
    }

    const tsBin = this.resolveTailscaleBin();
    // If port 443 is already used by another service (e.g. T3 Code remote on 3773), use 8443 to avoid clobbering it
    const funnelArgs = existingTs.port443OccupiedByOther
      ? ['funnel', '--bg', '--https=8443', String(port)]
      : ['funnel', '--bg', String(port)];
    const res = await runProcess(tsBin, funnelArgs, { timeoutMs: 8000 });
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const authMatch = combined.match(/https:\/\/login\.tailscale\.com\/\S+/i);
    if (authMatch) {
      this.lastFunnelActionUrl = authMatch[0].replace(/[.,;)\]]+$/, '');
      return {
        ok: false,
        needsActivation: true,
        actionUrl: this.lastFunnelActionUrl,
        message: '需在 Tailscale 管理页一次性点击开通 Funnel',
      };
    }
    if (res.code === 0) {
      this.lastFunnelActionUrl = null;
      const tsInfo = await this.detectTailscaleInfo(port);
      if (tsInfo.funnelUrl) {
        this.upsertGatewayEnv('TASK_GATEWAY_PUBLIC_URL', tsInfo.funnelUrl);
      }
      return {
        ok: true,
        needsActivation: false,
        funnelUrl: tsInfo.funnelUrl,
        message: tsInfo.funnelUrl ? `Tailscale Funnel 已启用：${tsInfo.funnelUrl}` : 'Tailscale Funnel 已启用',
      };
    }
    return {
      ok: false,
      needsActivation: false,
      message: combined.split(/\r?\n/).find((l) => l.trim()) || 'Tailscale Funnel 启用未完成',
    };
  }

  async fetchOverview(port) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(`http://127.0.0.1:${port}/_local/api/overview`, {
        signal: ctrl.signal,
        headers: { Host: `127.0.0.1:${port}` },
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async fetchUiCsrf(port) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`http://127.0.0.1:${port}/ui`, {
      signal: ctrl.signal,
      headers: { Host: `127.0.0.1:${port}` },
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`GemBridge /ui HTTP ${res.status}`);
    const html = await res.text();
    const m =
      html.match(/csrf\s*[:=]\s*"([A-Za-z0-9_-]{20,})"/) ||
      html.match(/UI_CSRF\s*=\s*"([A-Za-z0-9_-]{20,})"/) ||
      html.match(/X-GemBridge-UI-CSRF[\s\S]{0,120}"([A-Za-z0-9_-]{20,})"/);
    if (!m) {
      throw new Error('未能从 GemBridge /ui 提取 CSRF 令牌');
    }
    return m[1];
  }

  async getStatus() {
    const bin = this.resolveGemBridgeBin();
    const verRes = await execFileAsync(bin, ['--version'], 3500);
    const installed = verRes.ok && /gembridge/i.test(`${verRes.stdout} ${verRes.stderr}`);
    const version = installed ? `${verRes.stdout} ${verRes.stderr}`.trim().replace(/^gembridge\s+/i, '') : null;

    const port = this.getPort();
    const overview = installed ? await this.fetchOverview(port) : null;
    const running = Boolean(overview);
    const tsInfo = await this.detectTailscaleInfo();

    const envMap = parseEnvFile(path.join(this.homeDir, 'gateway.env'));
    const publicBase = (
      overview?.public_url ||
      overview?.gateway?.public_url ||
      tsInfo.funnelUrl ||
      envMap.TASK_GATEWAY_PUBLIC_URL ||
      ''
    ).replace(/\/$/, '');

    const mcpUrl = publicBase ? `${publicBase}/mcp` : `http://127.0.0.1:${port}/mcp`;
    const localUiUrl = `http://127.0.0.1:${port}/ui`;

    const hubServers = overview?.mcp_hub?.servers || overview?.hub?.servers || [];
    const checkpoints = overview?.checkpoints || [];
    const writesPaused = Boolean(
      overview?.writes_paused ?? overview?.gateway?.writes_paused ?? overview?.safety?.writes_paused ?? false,
    );
    const workspace =
      overview?.workspace_root ||
      overview?.gateway?.workspace_root ||
      envMap.TASK_GATEWAY_WORKSPACE_ROOT ||
      this.getDefaultWorkspace();

    return {
      ok: true,
      installed,
      version,
      bin,
      running,
      port,
      homeDir: this.homeDir,
      localUiUrl,
      publicUrl: publicBase || null,
      mcpUrl,
      hasHttpsTunnel: /^https:\/\//i.test(publicBase),
      writesPaused,
      workspace,
      tailscale: tsInfo,
      funnelActionUrl: tsInfo.funnelActive ? null : this.lastFunnelActionUrl,
      mcpHubCount: Array.isArray(hubServers) ? hubServers.length : Object.keys(hubServers || {}).length,
      checkpointsCount: Array.isArray(checkpoints) ? checkpoints.length : Number(overview?.checkpoints_count || 0),
      mode: overview?.exec_mode || overview?.gateway?.exec_mode || (overview?.read_only ? 'read-only' : 'power'),
    };
  }

  async start({ workspace, extraRoots, tunnel = 'auto' } = {}) {
    const bin = this.resolveGemBridgeBin();
    const port = this.getPort();

    // Ensure careydock MCP is registered in GemBridge MCP Hub before starting
    this.ensureCareyDockMcpRegistered();

    // Probe Tailscale Funnel safely (without clobbering port 443 if occupied by T3 Code)
    let funnelResult = null;
    let effectiveTunnel = tunnel;
    let detectedFunnelUrl = null;
    if (tunnel === 'auto' || tunnel === 'funnel') {
      const tsInfo = await this.detectTailscaleInfo(port);
      if (tsInfo.installed) {
        if (tsInfo.funnelActive && tsInfo.funnelUrl) {
          detectedFunnelUrl = tsInfo.funnelUrl;
          this.upsertGatewayEnv('TASK_GATEWAY_PUBLIC_URL', detectedFunnelUrl);
          // Manage Funnel externally so `gembridge up` won't overwrite port 443
          effectiveTunnel = 'none';
        } else {
          funnelResult = await this.tryEnableTailscaleFunnel(port);
          detectedFunnelUrl = funnelResult?.funnelUrl || null;
          effectiveTunnel = 'none';
        }
      } else {
        effectiveTunnel = 'none';
      }
    }

    const existing = await this.fetchOverview(port);
    if (!existing) {
      const ws = workspace && fs.existsSync(workspace) ? workspace : this.getDefaultWorkspace();
      const extras = typeof extraRoots === 'string' ? extraRoots : this.getDefaultExtraRoots();
      const args = ['up', '--workspace', ws, '--home', this.homeDir, '--port', String(port), '--tunnel', effectiveTunnel];
      if (extras) {
        args.push('--extra-roots', extras);
      }

      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      const outFd = fs.openSync(this.logPath, 'a');
      const child = spawn(bin, args, {
        detached: true,
        windowsHide: true,
        stdio: ['ignore', outFd, outFd],
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          ...(detectedFunnelUrl ? { TASK_GATEWAY_PUBLIC_URL: detectedFunnelUrl } : {}),
        },
      });
      child.unref();
      fs.closeSync(outFd);

      // Wait up to 12 seconds for loopback /_local/api/overview to respond
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 450));
        const ov = await this.fetchOverview(port);
        if (ov) break;
      }
    } else if (funnelResult?.ok && funnelResult.funnelUrl) {
      // Gateway already running, Funnel just got activated -> sync public URL via restart or status
    }

    const status = await this.getStatus();
    return {
      ...status,
      funnelResult,
    };
  }

  async stop() {
    const bin = this.resolveGemBridgeBin();
    const port = this.getPort();
    await runProcess(bin, ['stop', '--home', this.homeDir], { timeoutMs: 8000 });

    // Verify if port is still listening; if so on Windows, stop listener cleanly
    const stillUp = await this.fetchOverview(port);
    if (stillUp && isWindows()) {
      await runProcess(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }`,
        ],
        { timeoutMs: 5000 },
      );
      await new Promise((r) => setTimeout(r, 400));
    }
    return await this.getStatus();
  }

  async createPairingCode() {
    const bin = this.resolveGemBridgeBin();
    const port = this.getPort();
    const ov = await this.fetchOverview(port);
    if (!ov) {
      await this.start();
    }
    const res = await runProcess(bin, ['pair', '--home', this.homeDir, '--port', String(port), '--json'], {
      timeoutMs: 10000,
    });
    const raw = (res.stdout || '').trim();
    if (res.code !== 0 || !raw) {
      throw new Error((res.stderr || res.stdout || '生成配对码失败').trim());
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const m = raw.match(/[A-Z0-9]{4}-[A-Z0-9]{4}/);
      if (!m) throw new Error(`无法解析配对码输出：${raw}`);
      parsed = { code: m[0], expires_in: 120 };
    }
    const status = await this.getStatus();
    return {
      ok: true,
      code: parsed.code || parsed.pairing_code,
      expiresInSec: Number(parsed.expires_in || parsed.expires_in_sec || 120),
      expiresAt: parsed.expires_at || new Date(Date.now() + 120000).toISOString(),
      mcpUrl: status.mcpUrl,
      publicUrl: status.publicUrl,
      hasHttpsTunnel: status.hasHttpsTunnel,
      funnelActionUrl: status.funnelActionUrl,
    };
  }

  async setWritesPaused(paused) {
    const port = this.getPort();
    const ov = await this.fetchOverview(port);
    if (!ov) {
      throw new Error('GemBridge 尚未运行，无法切换写入冻结状态');
    }
    const csrf = await this.fetchUiCsrf(port);
    const res = await fetch(`http://127.0.0.1:${port}/_local/api/pause`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        Referer: `http://127.0.0.1:${port}/ui`,
        'X-GemBridge-UI-CSRF': csrf,
      },
      body: JSON.stringify({ paused: Boolean(paused) }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return { ok: true, writesPaused: Boolean(data.writes_paused) };
  }

  async runDoctor({ live = false } = {}) {
    const bin = this.resolveGemBridgeBin();
    const args = ['doctor', '--home', this.homeDir, '--json'];
    if (live) args.push('--live');
    const res = await runProcess(bin, args, { timeoutMs: 15000 });
    const raw = (res.stdout || '').trim();
    try {
      const parsed = JSON.parse(raw);
      return { ok: true, report: parsed };
    } catch {
      return { ok: res.code === 0, raw: `${res.stdout}\n${res.stderr}`.trim() };
    }
  }
}
