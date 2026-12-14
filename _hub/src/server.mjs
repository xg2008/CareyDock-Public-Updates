import {createRelay} from './relay.mjs';
import {createWebDispatch} from './web-dispatch.mjs';
import {recordBudget} from './daily-budget.mjs';
import {localActive,controlPolicy} from './local-usage.mjs';
import {startLocalServices} from './local-services.mjs';
import {createHandoff} from './handoff.mjs';
import {createWeekReview} from './week-review.mjs';
import { createMediaWorkbenchHost, isMediaWorkbenchMachine } from './media-workbench-host.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { fileURLToPath } from 'node:url';
import { OmniStore } from './db.mjs';
import { SyncRunner } from './sync-runner.mjs';
import { OmniActions } from './actions.mjs';
import { WorkflowEngine } from './workflow-engine.mjs';
import { handleMcpJsonRpc } from './mcp-handler.mjs';
import { GemBridgeManager } from './gembridge-manager.mjs';
import { WorkbenchEngine } from './workbench-engine.mjs';
import { GeminiQuota } from './gemini-quota.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const dockUiDir = path.join(rootDir, '_dock-ui');
const runtime = path.resolve(process.env.CAREYDOCK_DATA_DIR || path.join(rootDir,'_hub'));
const localConfigPath = path.join(runtime,'config.local.json');

function loadLocalConfig() {
  const defaultPrimaryByMachine = {
    'office-a': 'pro-1',
    'office-b': 'pro-2',
    'office-c': 'pro-3',
    'office-d': 'shared-gpt-pro',
    'home-main': 'pro-2',
    'hub-macmini': 'pro-2',
    'laptop-show': 'none'
  };
  const defaults = {
    machineId: 'office-b',
    machineName: 'Workstation-B',
    primaryAccount: 'pro-2',
    role: 'cockpit-worker',
    hubHost: '127.0.0.1',
    hubPort: 4399,
    hubUrl: 'http://127.0.0.1:4399',
    isHubHost: true
  };
  if (fs.existsSync(localConfigPath)) {
    try {
      const merged = { ...defaults, ...JSON.parse(fs.readFileSync(localConfigPath, 'utf8')) };
      if (!merged.primaryAccount) {
        merged.primaryAccount = defaultPrimaryByMachine[merged.machineId] || 'pro-2';
      }
      return merged;
    } catch {
      return defaults;
    }
  }
  return defaults;
}

function isValidRemoteMcpAuth(req, url, expectedToken) {
  if (expectedToken.length < 24) return false;
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const supplied = bearer;
  if (!supplied) return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function exportGeminiGemsPack(state, snapshotsDir) {
  const exportedAt = new Date().toISOString();
  const gems = (state.roles || []).map((role) => {
    const instructions = [
      `你是 Carey 工作室（Studio电影工坊 / 示例项目文旅）的「${role.name}」（角色标签：${role.badge}）。`,
      '',
      `【岗位职责】`,
      role.systemPrompt || '',
      '',
      `【不可违背红线】`,
      ...(role.guardrails || []).map((g, i) => `${i + 1}. ${g}`),
      '',
      `【工作室最新实战经验记忆】`,
      ...(role.memories || []).slice(0, 8).map((m) => `- [${m.project}] ${m.lesson}`),
      '',
      `【协作铁律】`,
      `- 优先输出可直接执行/落盘的成品、编号提示词、验收清单或 Canvas 交互原型；`,
      `- 涉及图片/视频/漫剧/配乐时，明确标出镜头或曲段编号与验收标准，便于生成后回传本对话做九宫格 Contact Sheet / 音频质检；`,
      `- 严禁虚构未知报价或擅自外发，需拍板事项集中列在文末。`
    ].join('\n');
    return {
      id: role.id,
      gemName: `CareyDock · ${role.badge}（${role.name.split('&')[0].trim()}）`,
      businessLabel: role.businessLabel || '',
      instructions
    };
  });

  const md = [
    `# CareyDock 10 大角色 · Gemini 网页端常驻 Gems 一键建卡包`,
    '',
    `> 导出时间：${exportedAt} · 用法：打开 https://gemini.google.com/gems/view → 新建 Gem → 分别复制下方名称与指令即可永久复用（零耗 Antigravity 额度）。`,
    '',
    ...gems.flatMap((g, idx) => [
      `## ${idx + 1}. ${g.gemName} (\`${g.id}\`)`,
      `- **业务归属**：${g.businessLabel || '全业务共享'}`,
      '',
      '```text',
      g.instructions,
      '```',
      ''
    ])
  ].join('\n');

  let filePath = null;
  if (snapshotsDir) {
    try {
      filePath = path.join(snapshotsDir, 'gemini-gems-pack.md');
      fs.writeFileSync(filePath, md, 'utf8');
    } catch {}
  }
  return { ok: true, exportedAt, count: gems.length, filePath, gems, markdown: md };
}

const config = loadLocalConfig();
fs.mkdirSync(runtime,{recursive:true});
if(!fs.existsSync(localConfigPath)) fs.writeFileSync(localConfigPath,JSON.stringify(config,null,2),{mode:0o600});
const REMOTE_MCP_TOKEN = process.env.CAREYDOCK_REMOTE_TOKEN || '';
const PORT = Number(process.env.CAREYDOCK_PORT || config.hubPort || 4399);
const HOST = process.env.CAREYDOCK_HOST || config.hubHost || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function setCors(res) {
  if(res.allowedOrigin)res.setHeader('Access-Control-Allow-Origin',res.allowedOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Session-Id, X-CareyDock-Node, X-CareyDock-Machine');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
}

function sendJson(res, status, data) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function getLanIps() { return []; }

function isStrictLoopbackRequest(req) {
  const remote = req.socket?.remoteAddress || '';
  const isLoopbackIp =
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote === '::ffff:127.0.0.1';
  if (!isLoopbackIp) return false;
  const proxyHeaders = [
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'forwarded',
    'via',
    'cf-connecting-ip',
    'tailscale-user-login',
  ];
  for (const h of proxyHeaders) {
    if (req.headers[h]) return false;
  }
  return true;
}

async function main() {
  const store = await new OmniStore(rootDir).init();
  const publicConfig=()=>({machineId:config.machineId,primaryAccount:config.primaryAccount,role:config.role,commanderMode:config.commanderMode,isHubHost:config.isHubHost});
  const syncRunner = new SyncRunner(rootDir, store);
  const actions = new OmniActions(store, syncRunner);
  actions.machineId = config.machineId;
  const workflowEngine = new WorkflowEngine(store, actions, rootDir);
  actions.setWorkflowEngine(workflowEngine);
  const gembridge = new GemBridgeManager(rootDir, config);
  const workbench = new WorkbenchEngine(store, actions, config);
  const mediaHost = createMediaWorkbenchHost({ rootDir, config });
  const geminiQuota = new GeminiQuota(rootDir, store);
  store.mutate(s=>{for(const b of s.buckets)if(b.liveSource==='t3-official')recordBudget(b,Date.now(),config.machineId,localActive)},'budget:init');
  const worker=actions.webWorker=createWebDispatch({workbench,config});
  actions.relay=createRelay(worker,config);
  worker.start();
  const localServices=startLocalServices({rootDir,workbench,config});
  const handoff=createHandoff(config);
  const weekReview=createWeekReview(rootDir,workbench);
  workbench.startClockWatcher();

  // Mark this host online & detect rclone asynchronously
  actions.heartbeat({
    machineId: config.machineId,
    name: config.machineName,
    os: process.platform === 'darwin' ? 'macos' : 'windows',
    ipHint: getLanIps()[0]?.address || '127.0.0.1'
  });
  if(process.env.CAREYDOCK_SYNC==='1') syncRunner.detectRclone().catch(() => {});

  const isT3PatchPending = () => false;
  const sseClients = new Set();
  store.subscribe((evt) => {
    if(!sseClients.size)return;
    const payload = `event: update\ndata: ${JSON.stringify({ ...evt, state: actions.getOverview(), workbench: workbench.getOverview() })}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const host=req.headers.host||'', origin=req.headers.origin;
    const local=isStrictLoopbackRequest(req)&&/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
    if(!local && !(pathname==='/mcp/remote' && isValidRemoteMcpAuth(req,url,REMOTE_MCP_TOKEN)))
      return sendJson(res,403,{error:'Local clients only'});
    if(origin && origin!=='http://'+host){
      const extension=/^chrome-extension:\/\/[a-p]{32}$/.test(origin)&&pathname==='/api/health';
      const google=origin==='https://gemini.google.com'&&['/api/gemini-web/queue','/api/gemini-web/complete','/api/blackboard'].includes(pathname);
      if(!extension&&!google&&origin!=='t3code://app')return sendJson(res,403,{error:'Origin not allowed'});
      res.allowedOrigin=origin;
    }
    if(pathname.startsWith('/api/gembridge/')&&pathname!=='/api/gembridge/status'&&process.env.CAREYDOCK_BRIDGE!=='1')
      return sendJson(res,403,{error:'Set CAREYDOCK_BRIDGE=1 to enable GemBridge'});

    if (pathname === '/media' || pathname.startsWith('/media/')) {
      if (!isStrictLoopbackRequest(req)) {
        sendJson(res, 403, { error: '新媒体工作台仅允许本机访问' });
        return;
      }
      await mediaHost.handleRequest(req, res, pathname);
      return;
    }

    if (req.method === 'OPTIONS') {
      setCors(res);
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // 1. Streamable HTTP MCP endpoints (/mcp local/LAN + /mcp/remote Bearer-token authenticated for Gemini Web Connected Apps)
      const isLocalRequest = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const callerMachineId = req.headers['x-careydock-machine'] || (isLocalRequest ? config.machineId : null);
      const trusted=isStrictLoopbackRequest(req)&&callerMachineId===config.machineId&&
        /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host||'')&&
        (!req.headers.origin||req.headers.origin==='http://'+req.headers.host);
      if (pathname === '/mcp' || pathname === '/mcp/remote') {
        if (pathname === '/mcp/remote' && !isValidRemoteMcpAuth(req, url, REMOTE_MCP_TOKEN)) {
          setCors(res);
          res.writeHead(401, {
            'Content-Type': 'application/json; charset=utf-8',
            'WWW-Authenticate': 'Bearer realm="careydock-remote-mcp"'
          });
          res.end(JSON.stringify({ error: 'Unauthorized: valid Bearer token required for /mcp/remote' }));
          return;
        }
        const sessionId = req.headers['mcp-session-id'] || `cd-${config.machineId}`;
        if (req.method === 'DELETE') {
          setCors(res);
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method === 'GET') {
          setCors(res);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Mcp-Session-Id': String(sessionId) });
          res.end(JSON.stringify({ name: 'careydock-hub', protocol: 'mcp-streamable-http', endpoint: pathname, status: 'ready' }));
          return;
        }
        if (req.method === 'POST') {
          const body = await readBody(req);
          if (Array.isArray(body)) {
            const responses = [];
            for (const item of body) {
              const r = await handleMcpJsonRpc(item, actions, syncRunner, gembridge, workflowEngine, workbench, callerMachineId, trusted&&pathname==='/mcp');
              if (r) responses.push(r);
            }
            if (responses.length === 0) {
              setCors(res);
              res.writeHead(202, { 'Mcp-Session-Id': String(sessionId) });
              res.end();
              return;
            }
            res.setHeader('Mcp-Session-Id', String(sessionId));
            sendJson(res, 200, responses);
            return;
          }
          const resp = await handleMcpJsonRpc(body, actions, syncRunner, gembridge, workflowEngine, workbench, callerMachineId, trusted&&pathname==='/mcp');
          if (!resp) {
            setCors(res);
            res.writeHead(202, { 'Mcp-Session-Id': String(sessionId) });
            res.end();
            return;
          }
          res.setHeader('Mcp-Session-Id', String(sessionId));
          sendJson(res, 200, resp);
          return;
        }
      }

      // 2. SSE live stream for Floating Docks & Chrome Bridge
      if (pathname === '/api/events' && req.method === 'GET') {
        setCors(res);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        res.write(`event: init\ndata: ${JSON.stringify({ state: actions.getOverview(), workbench: workbench.getOverview(), localConfig: publicConfig(), lanIps: getLanIps() })}\n\n`);
        sseClients.add(res);
        const keepalive = setInterval(() => {
          try {
            res.write(': keepalive\n\n');
          } catch {
            clearInterval(keepalive);
            sseClients.delete(res);
          }
        }, 25000);
        req.on('close', () => {
          clearInterval(keepalive);
          sseClients.delete(res);
        });
        return;
      }

      if(pathname==='/api/workbench/week-review'){
        const host=req.headers.host||'';
        res.setHeader('Cache-Control','no-store');
        if(!isStrictLoopbackRequest(req)||! /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)||
          req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['x-careydock-week']!=='1'){
          sendJson(res,403,{error:'请在本机 CareyDock 审阅周计划'});return;
        }
        try{sendJson(res,200,weekReview(await readBody(req)))}catch(e){sendJson(res,400,{error:e.message})}
        return;
      }
      if(pathname==='/api/planner'){
        const host=req.headers.host||'';
        res.setHeader('Cache-Control','no-store');
        if(!isStrictLoopbackRequest(req)||! /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)||
          req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['x-careydock-plan']!=='1'){
          sendJson(res,403,{error:'请从本机 CareyDock 操作'});return;
        }
        try{sendJson(res,200,await localServices(await readBody(req)))}catch(e){sendJson(res,400,{error:e.message})}
        return;
      }
      // 3. REST APIs
      if (pathname === '/api/handoff') {
        const host = req.headers.host || '';
        res.setHeader('Cache-Control','no-store');
        if (req.method !== 'POST' || !isStrictLoopbackRequest(req) ||
            !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
            req.headers.origin !== 'http://' + host || req.headers['x-careydock-handoff'] !== '1') {
          sendJson(res,403,{error:'请从本机 CareyDock 面板交接。'});
          return;
        }
        try { sendJson(res,200,await handoff(await readBody(req))); }
        catch (error) { sendJson(res,400,{error:error.message}); }
        return;
      }
      if (pathname === '/api/gemini/station-binding') {
        const host = req.headers.host || '';
        res.setHeader('Cache-Control', 'no-store');
        if (req.method !== 'POST' || !isStrictLoopbackRequest(req) ||
            !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
            req.headers.origin !== 'http://' + host || req.headers['x-careydock-binding'] !== '1') {
          sendJson(res, 403, {error:'请从本机 CareyDock 面板配置。'});
          return;
        }
        const { bindingRequest } = await import('../../_scripts/gemini-mcp/panel-binding.mjs');
        try {
          const result = await bindingRequest(await readBody(req), next => {
            Object.assign(config, next);
            actions.machineId = next.machineId;
            actions.heartbeat({machineId:next.machineId, os:process.platform==='darwin'?'macos':'windows', ipHint:getLanIps()[0]?.address});
          });
          sendJson(res, 200, result);
        }
        catch (err) { sendJson(res, 400, {error:err.message}); }
        return;
      }
      if(pathname==='/api/dispatch-policy'&&req.method==='POST'){
        const origin=req.headers.origin;
        if(!isStrictLoopbackRequest(req)||!/^127\.0\.0\.1(:\d+)?$/.test(req.headers.host||'')||
           origin!=='t3code://app'){
          sendJson(res,403,{error:'仅本机 T3 可读取调度状态'});return;
        }
        res.setHeader('Cache-Control','no-store');
        const input=await readBody(req);
        if(input.environmentId!==fs.readFileSync(path.join(os.homedir(),'.t3/userdata/environment-id'),'utf8').trim()){
          sendJson(res,403,{error:'仅限本机工位'});return;
        }
        const state=store.getState(),policy=controlPolicy(state,config.machineId);
        const primary=workbench._resolveT3ProviderBinding({machineId:config.machineId,accountId:policy.account,channel:'antigravity'});
        const codex=workbench._resolveT3ProviderBinding({machineId:config.machineId,accountId:'shared-gpt-pro',channel:'codex'});
        const ready=(await localServices({action:'status'})).ready;
        const gpt=state.buckets.find(b=>b.id==='gpt-codex');
        const canRelay=!!(policy.relayOnly&&policy.budget&&policy.budget.stage!=='unknown'&&ready&&!policy.webBlock&&codex?.provider==='codex'&&codex.model==='gpt-6.3-astra'&&
          gpt?.remainingPct>10&&(gpt.weeklyRemainingPct??100)>10&&gpt.status!=='cooldown'&&!gpt.activeLease&&actions.relay.authorize(input,primary?.provider));
        sendJson(res,200,{mode:policy.mode,station:policy.station,primary:primary?.provider,canRelay});return;
      }
      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, engine: store.engine, version:JSON.parse(fs.readFileSync(path.join(rootDir,'_installer/public-release.json'),'utf8').replace(/^\uFEFF/,'')).version, machineId: config.machineId, t3PanelPending: isT3PatchPending(), lanIps: getLanIps() });
        return;
      }
      if (pathname === '/api/state' && req.method === 'GET') {
        sendJson(res, 200, {
          ...actions.getOverview(), localConfig: publicConfig(), t3PanelPending: isT3PatchPending(), lanIps: getLanIps(),
          localMachineId: config.machineId, mediaWorkbenchAllowed: isMediaWorkbenchMachine(config.machineId)
        });
        return;
      }
      if (pathname === '/api/media-workbench/daily-audit' && req.method === 'POST') {
        if (!isStrictLoopbackRequest(req) || !isMediaWorkbenchMachine(config.machineId)) {
          sendJson(res, 403, { error: '请从已启用媒体服务的本机执行巡检' });
          return;
        }
        sendJson(res, 200, await mediaHost.triggerDailyGuestAudit());
        return;
      }
      if (pathname === '/api/machines/heartbeat' && req.method === 'POST') {
        sendJson(res, 200, actions.heartbeat(await readBody(req)));
        return;
      }
      if (pathname === '/api/route' && req.method === 'POST') {
        sendJson(res, 200, actions.pickRoute({ machineId: callerMachineId, ...(await readBody(req)) }));
        return;
      }
      if (pathname === '/api/leases/acquire' && req.method === 'POST') {
        sendJson(res, 200, actions.acquireLease(await readBody(req)));
        return;
      }
      if (pathname === '/api/leases/release' && req.method === 'POST') {
        sendJson(res, 200, actions.releaseLease(await readBody(req)));
        return;
      }
      if (pathname === '/api/quotas/log' && req.method === 'POST') {
        sendJson(res, 200, actions.logUsage(await readBody(req)));
        return;
      }
      if (pathname === '/api/hooks/report' && req.method === 'POST') {
        sendJson(res, 200, { ok: true, bucket: actions.reportHookEvent(await readBody(req)) });
        return;
      }
      if (pathname === '/api/quotas/calibrate' && req.method === 'POST') {
        sendJson(res, 200, actions.calibrateQuota(await readBody(req)));
        return;
      }
      if (pathname === '/api/quotas/calibrate-all' && req.method === 'POST') {
        sendJson(res, 200, actions.calibrateAllQuotas());
        return;
      }
      if (pathname === '/api/quotas/sync-t3' && req.method === 'POST') {
        sendJson(res, 200, actions.syncT3ProviderQuotas(await readBody(req)));
        return;
      }
      if (pathname === '/api/quotas/cooldown' && req.method === 'POST') {
        sendJson(res, 200, actions.markCooldown(await readBody(req)));
        return;
      }
      if (pathname === '/api/incidents' && req.method === 'GET') {
        sendJson(
          res,
          200,
          actions.listQuotaIncidents({
            weekKey: url.searchParams.get('weekKey') || null,
            machineId: url.searchParams.get('machineId') || null,
            limit: url.searchParams.get('limit') || 100
          })
        );
        return;
      }
      if (pathname === '/api/incidents/report' && req.method === 'POST') {
        sendJson(res, 200, actions.recordQuotaIncident({ machineId: callerMachineId, ...(await readBody(req)) }));
        return;
      }
      if (pathname === '/api/incidents/weekly-review' && req.method === 'GET') {
        sendJson(res, 200, actions.generateWeeklyQuotaReview({ weekKey: url.searchParams.get('weekKey') || null }));
        return;
      }
      if (pathname === '/api/gems/export' && req.method === 'GET') {
        sendJson(res, 200, exportGeminiGemsPack(store.getState(), store.snapshotsDir));
        return;
      }
      if (pathname === '/api/media/image/route' && req.method === 'POST') {
        sendJson(res, 200, actions.getImageRoute({ machineId: callerMachineId, ...(await readBody(req)) }));
        return;
      }
      if (pathname === '/api/media/image/fallback' && req.method === 'POST') {
        if (!isLocalRequest) {
          sendJson(res, 403, { error: '本机 CLI 出图仅限本机调用' });
          return;
        }
        const body = await readBody(req);
        const script = path.join(rootDir, '_scripts', 'generate-image-cli.mjs');
        const cliArgs = [script, '--prompt', String(body.prompt || '')];
        if (body.out) cliArgs.push('--out', String(body.out));
        if (body.model) cliArgs.push('--model', String(body.model));
        if (body.fast) cliArgs.push('--fast');
        if (body.size) cliArgs.push('--size', String(body.size));
        if (body.quality) cliArgs.push('--quality', String(body.quality));
        if (body.n) cliArgs.push('--n', String(body.n));
        if (body.reason) cliArgs.push('--reason', String(body.reason));
        cliArgs.push('--machine', String(body.machineId || callerMachineId || config.machineId));
        try {
          const { stdout } = await execFileAsync(process.execPath, cliArgs, { windowsHide: true, timeout: 210000, maxBuffer: 8 * 1024 * 1024 });
          sendJson(res, 200, JSON.parse(stdout));
        } catch (e) {
          try { sendJson(res, 200, JSON.parse(e.stdout || '{}')); }
          catch { sendJson(res, 500, { ok: false, error: String(e.stderr || e.message || e) }); }
        }
        return;
      }
      if (pathname === '/api/media/video/options' && req.method === 'POST') {
        sendJson(res, 200, actions.getVideoDecisionOptions({ machineId: callerMachineId, ...(await readBody(req)) }));
        return;
      }
      if (pathname === '/api/media/colab/dispatch' && req.method === 'POST') {
        if (!isLocalRequest) {
          sendJson(res, 403, { error: 'Colab 派单仅限本机调用' });
          return;
        }
        const body = await readBody(req);
        const script = path.join(rootDir, '_scripts', 'colab-video', 'colab_dispatch.mjs');
        const cliArgs = [
          script,
          '--account', String(body.accountId || config.primaryAccount || 'pro-2'),
          '--engine', String(body.engine || 'minimax_h3'),
          '--title', String(body.title || 'video-job'),
          '--prompt', String(body.prompt || ''),
          '--duration', String(body.durationSec || 15),
        ];
        if (body.dialogue) cliArgs.push('--dialogue', String(body.dialogue));
        if (body.shotsFile) cliArgs.push('--shots-file', String(body.shotsFile));
        if (body.confirmExternalApi === true) cliArgs.push('--confirm-external-api');
        const { stdout } = await execFileAsync(process.execPath, cliArgs, { windowsHide: true, timeout: 60000 });
        sendJson(res, 200, JSON.parse(stdout));
        return;
      }
      if (pathname === '/api/media/colab/deploy-pack' && req.method === 'POST') {
        if (!isLocalRequest) {
          sendJson(res, 403, { error: '仅限本机调用' });
          return;
        }
        const script = path.join(rootDir, '_scripts', 'colab-video', 'deploy-all-accounts-colab.mjs');
        const { stdout } = await execFileAsync(process.execPath, [script], { windowsHide: true, timeout: 90000 });
        sendJson(res, 200, JSON.parse(stdout));
        return;
      }
      if (pathname === '/api/coding/codex-run' && req.method === 'POST') {
        if (!isLocalRequest) {
          sendJson(res, 403, { error: '本机 Codex CLI 编程仅限本机调用' });
          return;
        }
        const body = await readBody(req);
        const script = path.join(rootDir, '_scripts', 'run-codex-coding.mjs');
        const cliArgs = [
          script,
          '--cwd', String(body.cwd || rootDir),
          '--prompt', String(body.prompt || ''),
          '--model', String(body.model || 'gpt-6.3-astra'),
          '--effort', String(body.effort || 'high'),
          '--machine', String(body.machineId || callerMachineId || config.machineId),
        ];
        if (body.sandbox) cliArgs.push('--sandbox', String(body.sandbox));
        try {
          const { stdout } = await execFileAsync(process.execPath, cliArgs, { windowsHide: true, timeout: 620000, maxBuffer: 16 * 1024 * 1024 });
          sendJson(res, 200, JSON.parse(stdout));
        } catch (e) {
          try { sendJson(res, 200, JSON.parse(e.stdout || '{}')); }
          catch { sendJson(res, 500, { ok: false, error: String(e.stderr || e.message || e) }); }
        }
        return;
      }
      if (pathname === '/api/roles' && req.method === 'GET') {
        sendJson(res, 200, actions.listRoles());
        return;
      }
      if (pathname === '/api/roles/upsert' && req.method === 'POST') {
        sendJson(res, 200, actions.upsertRole(await readBody(req)));
        return;
      }
      if (pathname === '/api/roles/learn' && req.method === 'POST') {
        sendJson(res, 200, actions.learnRoleMemory(await readBody(req)));
        return;
      }
      if (pathname === '/api/roles/swap' && req.method === 'POST') {
        sendJson(res, 200, actions.swapRoles(await readBody(req)));
        return;
      }
      if (pathname === '/api/blackboard' && req.method === 'GET') {
        sendJson(res, 200, actions.readBlackboard({ project: url.searchParams.get('project'), limit: url.searchParams.get('limit') }));
        return;
      }
      if (pathname === '/api/blackboard' && req.method === 'POST') {
        sendJson(res, 200, actions.postBlackboard(await readBody(req)));
        return;
      }
      if (pathname === '/api/gemini-web/quotas' || pathname === '/api/gemini-web/quotas/sync') {
        const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
        const trustedOrigin = !req.headers.origin || req.headers.origin === url.origin;
        if (!loopback || !trustedOrigin) {
          sendJson(res, 403, { error: 'Gemini quota collection is local only.' });
        } else if (pathname.endsWith('/sync') && req.method === 'POST') {
          sendJson(res, 200, geminiQuota.sync((await readBody(req)).samples));
        } else if (pathname.endsWith('/quotas') && req.method === 'POST') {
          sendJson(res, 202, geminiQuota.refresh());
        } else if (pathname.endsWith('/quotas') && req.method === 'GET') {
          sendJson(res, 200, geminiQuota.status());
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
        return;
      }

      if (pathname === '/api/gemini-web/queue' && req.method === 'GET') {
        const account = url.searchParams.get('account');
        let list = store.getState().geminiWebQueue;
        if (account) list = list.filter((j) => j.targetAccountId === account || j.targetBucketId === account);
        sendJson(res, 200, list);
        return;
      }
      if (pathname === '/api/gemini-web/dispatch' && req.method === 'POST') {
        if(!trusted){sendJson(res,403,{error:'仅可从本机提交 Gemini 任务'});return}
        const id=worker.submit(await readBody(req));
        sendJson(res,200,await worker.wait(id,0));
        return;
      }
      if (pathname === '/api/gemini-web/complete' && req.method === 'POST') {
        sendJson(res, 200, actions.completeGeminiWeb(await readBody(req)));
        return;
      }
      if (pathname === '/api/assets/update' && req.method === 'POST') {
        sendJson(res, 200, actions.updateAsset(await readBody(req)));
        return;
      }
      if (pathname === '/api/sync/snapshot' && req.method === 'POST') {
        sendJson(res, 200, { ok: true, ...store.exportSnapshots() });
        return;
      }
      if (pathname === '/api/sync/run' && req.method === 'POST') {
        sendJson(res, 200, await syncRunner.runSync(await readBody(req)));
        return;
      }

      // 3a. Automated Project Classification & Agent Workflow State Machine APIs
      if (pathname === '/api/workflows/blueprints' && req.method === 'GET') {
        sendJson(res, 200, workflowEngine.getBlueprints(url.searchParams.get('q')));
        return;
      }
      if (pathname === '/api/workflows' && req.method === 'GET') {
        const includeCompleted = url.searchParams.get('includeCompleted') !== '0';
        sendJson(res, 200, workflowEngine.listWorkflows({ includeCompleted }));
        return;
      }
      if (pathname === '/api/workflows/start' && req.method === 'POST') {
        sendJson(res, 200, workflowEngine.startWorkflow({ machineId: callerMachineId, ...(await readBody(req)) },trusted));
        return;
      }
      const wfMatch = pathname.match(/^\/api\/workflows\/([^/]+)(?:\/([^/]+))?$/);
      if (wfMatch) {
        const runId = decodeURIComponent(wfMatch[1]);
        const sub = wfMatch[2] || '';
        if (!sub && req.method === 'GET') {
          sendJson(res, 200, workflowEngine.getWorkflow(runId));
          return;
        }
        if (!sub && req.method === 'DELETE') {
          sendJson(res, 200, workflowEngine.deleteWorkflow(runId));
          return;
        }
        if (sub === 'approve-plan' && req.method === 'POST') {
          sendJson(res, 200, workflowEngine.approvePlan({ runId },trusted));
          return;
        }
        if (sub === 'advance' && req.method === 'POST') {
          const body = await readBody(req);
          sendJson(res, 200, workflowEngine.advanceStage({ ...body, runId },trusted));
          return;
        }
        if (sub === 'update-shots' && req.method === 'POST') {
          const body = await readBody(req);
          sendJson(res, 200, workflowEngine.updateShotPlan({ ...body, runId }));
          return;
        }
        if (sub === 'select-shot' && req.method === 'POST') {
          const body = await readBody(req);
          sendJson(res, 200, workflowEngine.selectActiveShot({ ...body, runId }));
          return;
        }
        if (sub === 'save-asset' && req.method === 'POST') {
          const body = await readBody(req);
          sendJson(res, 200, workflowEngine.saveConfirmedAsset({ ...body, runId }));
          return;
        }
      }

      // 3b. GemBridge Web-to-Local MCP Engine Control (严格仅限本机直连回环，带代理头返回 404)
      if (pathname === '/api/clipboard/copy' && req.method === 'POST') {
        if (!isStrictLoopbackRequest(req)) {
          res.writeHead(404);
          res.end();
          return;
        }
        const body = await readBody(req);
        const text = typeof body?.text === 'string' ? body.text : '';
        if (!text || text.length > 65536) {
          sendJson(res, 400, { ok: false, error: 'Invalid clipboard text' });
          return;
        }
        let copied = false;
        if (process.platform === 'win32') {
          const isAscii = /^[\x00-\x7F]*$/.test(text);
          const r = isAscii
            ? spawnSync('clip.exe', [], { input: Buffer.from(text, 'utf8'), windowsHide: true, timeout: 4000 })
            : spawnSync(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-Command', '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())'],
                { input: Buffer.from(text, 'utf8'), windowsHide: true, timeout: 6000 },
              );
          copied = r.status === 0;
        } else if (process.platform === 'darwin') {
          const r = spawnSync('pbcopy', [], { input: Buffer.from(text, 'utf8'), timeout: 4000 });
          copied = r.status === 0;
        } else {
          const r1 = spawnSync('wl-copy', [], { input: Buffer.from(text, 'utf8'), timeout: 4000 });
          if (r1.status === 0) {
            copied = true;
          } else {
            const r2 = spawnSync('xclip', ['-selection', 'clipboard'], { input: Buffer.from(text, 'utf8'), timeout: 4000 });
            copied = r2.status === 0;
          }
        }
        if (!copied) {
          sendJson(res, 500, { ok: false, error: 'System clipboard write failed' });
          return;
        }
        sendJson(res, 200, { ok: true, length: text.length });
        return;
      }

      if (pathname.startsWith('/api/gembridge/')) {
        if (!isStrictLoopbackRequest(req)) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (pathname === '/api/gembridge/status' && req.method === 'GET') {
          sendJson(res, 200, process.env.CAREYDOCK_BRIDGE==='1' ? await gembridge.getStatus() : {running:false,disabled:true});
          return;
        }
        if (pathname === '/api/gembridge/start' && req.method === 'POST') {
          sendJson(res, 200, await gembridge.start(await readBody(req)));
          return;
        }
        if (pathname === '/api/gembridge/stop' && req.method === 'POST') {
          sendJson(res, 200, await gembridge.stop());
          return;
        }
        if (pathname === '/api/gembridge/pair' && req.method === 'POST') {
          sendJson(res, 200, await gembridge.createPairingCode());
          return;
        }
        if (pathname === '/api/gembridge/pause' && req.method === 'POST') {
          const body = await readBody(req);
          sendJson(res, 200, await gembridge.setWritesPaused(Boolean(body.paused)));
          return;
        }
        if (pathname === '/api/gembridge/funnel' && req.method === 'POST') {
          const port = gembridge.getPort();
          const resFunnel = await gembridge.tryEnableTailscaleFunnel(port);
          sendJson(res, 200, { ...resFunnel, status: await gembridge.getStatus() });
          return;
        }
        if (pathname === '/api/gembridge/sync-mcp' && req.method === 'POST') {
          sendJson(res, 200, gembridge.ensureCareyDockMcpRegistered());
          return;
        }
        if (pathname === '/api/gembridge/doctor' && req.method === 'GET') {
          const live = url.searchParams.get('live') === '1';
          sendJson(res, 200, await gembridge.runDoctor({ live }));
          return;
        }
      }

      // 3c. CareyDock 每日分工节奏工作台 API（/api/workbench/*）
      if (pathname === '/api/workbench' && req.method === 'GET') {
        sendJson(
          res,
          200,
          workbench.getOverview({
            date: url.searchParams.get('date') || null,
            machineId: url.searchParams.get('machineId') || 'all'
          })
        );
        return;
      }
      if (pathname === '/api/workbench/draft' && req.method === 'POST') {
        sendJson(res, 200, workbench.draftPlan(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/confirm' && req.method === 'POST') {
        sendJson(res, 200, workbench.confirmPlan(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/clear' && req.method === 'POST') {
        sendJson(res, 200, workbench.clearPlan(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/tasks/add' && req.method === 'POST') {
        sendJson(res, 200, workbench.addTask(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/tasks/update' && req.method === 'POST') {
        sendJson(res, 200, workbench.updateTask(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/tasks/delete' && req.method === 'POST') {
        sendJson(res, 200, workbench.deleteTask(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/tasks/prepare-dispatch' && req.method === 'POST') {
        sendJson(res, 200, workbench.prepareTaskDispatch(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/tasks/dispatch' && req.method === 'POST') {
        if(!trusted){sendJson(res,403,{error:'请在对应工位本机安排'});return}
        sendJson(res, 200, await workbench.dispatchTaskToT3(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/tasks/start-web' && req.method === 'POST') {
        if (!isLocalRequest) {
          sendJson(res, 403, { error: '请在执行工位的本机 CareyDock 工作台启动任务' });
          return;
        }
        if(!trusted){sendJson(res,403,{error:'请在本机发起'});return}
        sendJson(res, 200, await workbench.startWebTask(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/tasks/open-folder' && req.method === 'POST') {
        const body = await readBody(req);
        sendJson(res, 200, workbench.openFolderInExplorer(body.folderPath));
        return;
      }
      if (pathname === '/api/workbench/tasks/gemini-pre-design' && req.method === 'POST') {
        sendJson(res, 200, workbench.prepareGeminiPreDesign(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/audit-deliverables' && req.method === 'GET') {
        sendJson(
          res,
          200,
          workbench.auditDeliverables({
            date: url.searchParams.get('date') || null,
            machineId: url.searchParams.get('machineId') || null
          })
        );
        return;
      }
      if (pathname === '/api/workbench/power-guard' && req.method === 'GET') {
        sendJson(res, 200, workbench.checkPowerSleepGuard());
        return;
      }
      if (pathname === '/api/workbench/overnight/run' && req.method === 'POST') {
        if (!isLocalRequest) {
          sendJson(res, 403, { error: '夜班串行执行器仅限本机调用' });
          return;
        }
        if(!trusted){sendJson(res,403,{error:'请在本机发起'});return}
        sendJson(res, 200, await workbench.runOvernightQueue(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/evening-control' && req.method === 'POST') {
        sendJson(res, 200, workbench.controlEveningHandoff(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/export-plans' && req.method === 'GET') {
        const s = store.getState();
        sendJson(res, 200, {
          ok: true,
          machineId: config.machineId,
          plans: s.workbench?.plans || {},
          machines: (s.machines || []).map((m) => ({ id: m.id, name: m.name, ipHint: m.ipHint }))
        });
        return;
      }

      if (pathname === '/api/workbench/rollover' && req.method === 'POST') {
        sendJson(res, 200, workbench.rolloverMorningToAfternoon(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/overnight/bulk' && req.method === 'POST') {
        sendJson(res, 200, workbench.approveAllUnfinishedForOvernight(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/checkpoint' && req.method === 'POST') {
        sendJson(res, 200, workbench.runCheckpoint(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/settings' && req.method === 'POST') {
        sendJson(res, 200, workbench.updateSettings(await readBody(req)));
        return;
      }
      if (pathname === '/api/workbench/machines/rename' && req.method === 'POST') {
        sendJson(res, 200, workbench.renameMachines(await readBody(req)));
        return;
      }

      // 4. Static Dock UI & Workbench UI
      let relPath =
        pathname === '/' || pathname === '/dock'
          ? '/index.html'
          : pathname === '/workbench'
            ? '/workbench.html'
            : pathname;
      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(dockUiDir, safePath);
      if (path.dirname(filePath)===dockUiDir && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        setCors(res);
        if(relPath==='/inbox.html')res.setHeader('Content-Security-Policy',"frame-ancestors 'self' http://127.0.0.1:* http://localhost:* t3: t3code:");
        res.setHeader('Cache-Control','no-cache');
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      sendJson(res, 404, { error: 'Not found', pathname });
    } catch (err) {
      sendJson(res, 500, { error: String(err.message || err) });
    }
  });

  server.listen(PORT, HOST, () => {
    if (process.env.CAREYDOCK_AUDIT==='1' && isMediaWorkbenchMachine(config.machineId)) {
      setTimeout(() => mediaHost.triggerDailyGuestAudit().catch(() => {}), 15000).unref();
    }
    const ips = getLanIps();
    console.log(`\n╔══════════════════════════════════════════════════════════╗`);
    console.log(`║   CareyDock 中枢服务 (CareyDock Hub) 已启动                 ║`);
    console.log(`╠══════════════════════════════════════════════════════════╣`);
    console.log(`║   存储引擎 : ${store.engine.padEnd(42)}║`);
    console.log(`║   本机机位 : ${config.machineId.padEnd(42)}║`);
    console.log(`║   指挥台UI : http://127.0.0.1:${PORT}/dock`.padEnd(59) + `║`);
    console.log(`║   工作台UI : http://127.0.0.1:${PORT}/workbench`.padEnd(59) + `║`);
    console.log(`║   MCP 端点 : http://127.0.0.1:${PORT}/mcp`.padEnd(59) + `║`);
    for (const ip of ips.slice(0, 2)) {
      console.log(`║   局域网   : http://${ip.address}:${PORT}`.padEnd(59) + `║`);
    }
    console.log(`╚══════════════════════════════════════════════════════════╝\n`);
  });
}

main().catch((err) => {
  console.error('[CareyDock Hub] 启动失败:', err);
  process.exit(1);
});
