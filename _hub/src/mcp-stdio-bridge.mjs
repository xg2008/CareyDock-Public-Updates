#!/usr/bin/env node
/**
 * Stdio -> Streamable HTTP MCP Bridge for CareyDock
 * Allows Stdio-only MCP clients (e.g. Codex CLI, Claude Desktop, Orca) to share
 * the single central CareyDock Hub daemon running on Mac mini or localhost.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localConfigPath = path.resolve(process.env.CAREYDOCK_DATA_DIR||path.join(__dirname,'..'),'config.local.json');

function resolveHubUrl() {
  if (process.env.CAREYDOCK_HUB_URL) return process.env.CAREYDOCK_HUB_URL.replace(/\/$/, '');
  if (fs.existsSync(localConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(localConfigPath, 'utf8'));
      if (cfg.hubUrl) return String(cfg.hubUrl).replace(/\/$/, '');
    } catch {
      // fallback
    }
  }
  return 'http://127.0.0.1:4399';
}

const hubUrl = resolveHubUrl();
function readMachineId() {
  try {
    return JSON.parse(fs.readFileSync(localConfigPath, 'utf8')).machineId;
  } catch {
    return null;
  }
}

const machineId = readMachineId();
const endpoint = hubUrl.endsWith('/mcp') ? hubUrl : `${hubUrl}/mcp`;
const nodeId = process.env.CAREYDOCK_NODE_ID || 'stdio-client';
let lastCodexReportMs = 0;

function maybeReportCodexActivity(req) {
  if (!nodeId.includes('codex') || req?.method !== 'tools/call') return;
  const now = Date.now();
  if (now - lastCodexReportMs < 20000) return;
  lastCodexReportMs = now;
  const machineId = nodeId.replace(/-codex$/, '') || 'home-main';
  fetch(`${hubUrl}/api/hooks/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bucketId: 'gpt-codex', machineId, event: 'codex_tool' })
  }).catch(() => {});
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  try {
    maybeReportCodexActivity(req);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-CareyDock-Node': nodeId,
        ...(machineId ? { 'X-CareyDock-Machine': machineId } : {})
      },
      body: JSON.stringify(req)
    });

    if (res.status === 202 || res.status === 204) return;
    const text = await res.text();
    if (text && text.trim()) {
      process.stdout.write(`${text.trim()}\n`);
    }
  } catch (err) {
    if (req.id !== undefined) {
      const errorResp = {
        jsonrpc: '2.0',
        id: req.id,
        error: {
          code: -32000,
          message: `无法连接到 CareyDock Hub 中枢 (${endpoint})：${err.message}。请确认中枢已启动。`
        }
      };
      process.stdout.write(`${JSON.stringify(errorResp)}\n`);
    }
  }
});
