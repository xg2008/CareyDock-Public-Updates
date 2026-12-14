import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const MEDIA_WORKBENCH_MACHINES = new Set((process.env.CAREYDOCK_MEDIA_STATIONS ?? 'office-a,office-b,office-c,office-d,home-main,hub-macmini').split(',').map(x=>x.trim()));

export function isMediaWorkbenchMachine(machineId) {
  return MEDIA_WORKBENCH_MACHINES.has(String(machineId || '').trim());
}

const MEDIA_PORT = Number(process.env.CAREYDOCK_MEDIA_PORT || 4488);
const origin = 'http://127.0.0.1:' + MEDIA_PORT;
const frameAncestors = "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* t3: t3code:";

function sendError(res, status, error) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error }));
}

async function healthy(timeout = 1500) {
  try {
    const response = await fetch(origin + '/api/health', {
      signal: AbortSignal.timeout(timeout), redirect: 'error',
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

function proxyHeaders(headers) {
  const result = { ...headers };
  // Each HTTP connection manages its own framing and keep-alive.
  for (const name of ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding',
    'te', 'trailer', 'upgrade', ...(headers.connection || '').toLowerCase().split(',')]) {
    delete result[name.trim()];
  }
  return result;
}

function relaxCsp(value) {
  return value.split(',').map(policy => {
    const directives = policy.split(';').map(s => s.trim())
      .filter(s => s && !/^frame-ancestors(?:\s|$)/i.test(s));
    return [...directives, frameAncestors].join('; ');
  }).join(', ');
}

function proxyRequest(req, res, pathname) {
  const headers = proxyHeaders(req.headers);
  headers['x-mediadock-proxy'] = '1';
  const queryIndex = req.url.indexOf('?');
  const query = queryIndex < 0 ? '' : req.url.slice(queryIndex);
  const upstream = http.request({
    hostname: '127.0.0.1', port: MEDIA_PORT, method: req.method,
    path: pathname.slice('/media'.length) + query, headers,
  });

  const fail = () => {
    upstream.destroy();
    sendError(res, 502, '新媒体工作台代理连接中断');
  };
  upstream.on('error', fail);
  req.on('error', fail);
  res.on('error', () => upstream.destroy());
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });
  upstream.on('response', response => {
    response.on('error', fail);
    response.on('aborted', fail);
    if (res.destroyed) return response.destroy();
    const responseHeaders = proxyHeaders(response.headers);
    const csp = 'content-security-policy';
    responseHeaders[csp] = relaxCsp(response.headers[csp] || '');
    delete responseHeaders['x-frame-options'];
    res.writeHead(response.statusCode, responseHeaders);
    response.pipe(res);
  });
  req.pipe(upstream);
}

export function createMediaWorkbenchHost({ rootDir, config }) {
  const dataRoot = process.env.MEDIADOCK_DATA_ROOT || path.join(process.env.CAREYDOCK_DATA_DIR||path.join(rootDir,'_hub'),'data','media');
  let starting;

  async function startIfNeeded() {
    if (await healthy()) return true;
    await mkdir(dataRoot, { recursive: true });
    const localEntry = path.join(dataRoot, 'workbench', 'server.mjs');
    const serverEntry = existsSync(localEntry) ? localEntry
      : path.join(rootDir, '_dock-ui', 'media-workbench', 'workbench', 'server.mjs');
    if (!existsSync(serverEntry)) throw new Error('未找到新媒体工作台入口');

    const child = spawn(process.execPath, [serverEntry], {
      cwd: path.dirname(path.dirname(serverEntry)),
      env: { ...process.env, PORT: String(MEDIA_PORT), CAREYDOCK_PORT:String(process.env.CAREYDOCK_PORT||config.hubPort||4399), MEDIADOCK_DATA_ROOT: dataRoot },
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    let spawnError;
    child.once('error', error => { spawnError = error; });
    process.once('exit',()=>child.kill());
    child.unref();

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode) throw new Error('新媒体工作台启动失败');
      if (await healthy(Math.max(1, Math.min(1500, deadline - Date.now())))) return true;
      await delay(Math.min(200, Math.max(0, deadline - Date.now())));
    }
    throw new Error('新媒体工作台启动超时');
  }

  function ensureRunning() {
    if (!isMediaWorkbenchMachine(config.machineId)) throw new Error('当前工位未开放新媒体工作台');
    if (!starting) {
      starting = startIfNeeded().finally(() => { starting = undefined; });
    }
    return starting;
  }

  async function handleRequest(req, res, pathname) {
    if (!isMediaWorkbenchMachine(config.machineId)) {
      return sendError(res, 403, '当前工位未启用新媒体工作台');
    }
    if (pathname === '/media') {
      res.writeHead(302, { Location: '/media/' });
      return res.end();
    }
    if (!pathname.startsWith('/media/')) return sendError(res, 404, '未找到页面');
    try {
      await ensureRunning();
      if (!res.destroyed) proxyRequest(req, res, pathname);
    } catch {
      sendError(res, 502, '新媒体工作台暂时不可用');
    }
  }

  async function triggerDailyGuestAudit() {
    if (!isMediaWorkbenchMachine(config.machineId)) return { ok: false, skipped: true };
    try {
      await ensureRunning();
      const response = await fetch(origin + '/api/guest-audit/run', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: { 'x-mediadock-proxy': '1', 'x-space': 'live', 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoDaily: true }),
      });
      const result = await response.json();
      return response.ok ? result : { ok: false, error: result?.error || '访客巡检失败' };
    } catch {
      return { ok: false, error: '新媒体工作台每日巡检暂时不可用' };
    }
  }

  return { ensureRunning, handleRequest, triggerDailyGuestAudit };
}
