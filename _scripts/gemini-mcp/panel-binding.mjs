import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registerProvider, update} from './setup.mjs';
import {randomUUID} from 'node:crypto';
import {runtimeDir, stationScope} from './station-scope.mjs';
import {serviceName,bindingNames,stations,profileBelongsToOtherStation} from './service-names.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const hub = process.env.CAREYDOCK_DATA_DIR || path.resolve(directory, '../../_hub');
const user = path.join(os.homedir(), '.t3', 'userdata');
const bindingFile = path.join(user, 'careydock-public-gemini', 'binding.json');
const accounts = {'office-d':'pro-4','office-a':'pro-1','office-b':'pro-2','office-c':'pro-3','home-main':'pro-2','hub-macmini':'pro-2'};
const assignments = {...accounts,'laptop-show':'none'};
const canonicalStudioEmails={}, profileAliases={};
const configFile = path.join(hub,'config.local.json');
const read = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')) : fallback;
let starting = false, lastError = '';

function localSettings() {
  const cfg = read(configFile, {});
  const scope = stationScope(cfg);
  const station=cfg.machineId, account=station==='office-d'?'pro-4':cfg.primaryAccount;
  if (!station || !account) throw Error('请先安装并初始化本机 CareyDock。');
  const eligible = process.env.CAREYDOCK_T3==='1' && Object.hasOwn(accounts,station) && accounts[station] === account;
  if (!eligible) return {station, account, eligible, scope};
  const before = read(bindingFile,null);
  const same = before?.station === station && (before.account === account || (station === 'office-d' && before.account === 'pro-4')) && (before.scope || '')===scope;
  const key = s => String(s).trim().toLowerCase();
  const aliasKeys = profileAliases[account] || [account];
  const profiles = (read(path.join(user,'client-settings.json'),{}).browserProfiles || [])
    .filter(p => p.kind === 'persistent' && p.id && p.name && !profileBelongsToOtherStation(p,station) && !Object.values(accounts).some(a => a !== account && [key(p.id),key(p.name)].includes(a)))
    .map(({name,id}) => ({name,id}));
  const matches = profiles.filter(p => [...aliasKeys, serviceName(station)].some(a=>key(p.name)===a || key(p.id)===a));
  const saved = same && profiles.find(p => p.id === before.profileId);
  const canonicalEmail = read(path.join(hub,'profiles/gemini-quota.local.json'),{}).accounts?.[account] || canonicalStudioEmails[account] || '';
  const email = canonicalEmail || (same && before.email) || '';
  const app = serviceName(station);
  return {station, account, eligible, scope, profiles, profileId:saved?.id || (matches.length===1 ? matches[0].id : ''), email,
    fixedEmail:Boolean(canonicalEmail), app, bound:Boolean(saved && email), before};
}

async function connector(station) {
  const runtime = runtimeDir(stationScope());
  const run = read(path.join(runtime,'running.json'),{});
  const keyFile = path.join(runtime,'reply.key');
  if (!Number.isInteger(run.port) || !run.url || !fs.existsSync(keyFile)) return null;
  const key = fs.readFileSync(keyFile,'utf8').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw Error('本机回传连接器密钥无效。');
  const base = new URL(run.url);
  if (base.protocol !== 'https:' || !base.hostname.endsWith('.ts.net') || base.username || base.password || base.pathname !== '/') throw Error('本机连接器地址无效。');
  let info;
  try {
    const response = await fetch('http://127.0.0.1:'+run.port+'/mcp/'+key,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{}}),signal:AbortSignal.timeout(1200)});
    info = (await response.json()).result?.serverInfo;
  } catch { return null; }
  if (!info) return null;
  if (info.name !== serviceName(station) && info.name !== 'T3 Replies '+station) throw Error('正在运行的连接器属于其他工位，请先核对本机工位。');
  return base.origin+'/mcp/'+key;
}

function startConnector() {
  if (starting) return;
  starting = true;
  lastError = '';
  const scope=stationScope();
  const child = spawn(process.execPath,[path.join(directory,'start.mjs'),'--quiet'],{
    detached:true, windowsHide:true, stdio:['ignore','ignore','pipe']
  });
  let detail = '';
  child.stderr.setEncoding('utf8').on('data',s => {detail = (detail+s).slice(-800);});
  child.on('error',()=>{if(stationScope()===scope){starting=false;lastError='无法启动本机连接器。';}});
  child.on('close',code=>{
    if(stationScope()!==scope)return;
    starting=false;
    if(code && !lastError) lastError = /tailscale|funnel|HTTPS/i.test(detail) ? '请确认本机 Tailscale 已登录，并已启用 Funnel，再重试。' :
      /github|curl|download|checksum/i.test(detail) ? '连接器组件下载或校验失败，请检查网络后重试。' : '连接器启动失败，请检查本机网络和 GemLatch 运行环境后重试。';
  });
  child.unref();
}

export async function bindingRequest(input, onAssignment=()=>{}) {
  const {action, station} = input;
  const {before, ...settings} = localSettings();
  if (action==='settings') return {...settings,stations};
  if (action==='assign') {
    if (!Object.hasOwn(assignments,station) || input.confirmed!==true) throw Error('请先确认这台电脑的新工位。');
    const cfg=read(configFile,{});
    if (input.previous!==cfg.machineId || input.previousScope!==stationScope(cfg)) throw Error('本机工位已变更，请重新打开面板确认。');
    if (station!==cfg.machineId || assignments[station]!==cfg.primaryAccount) {
      const commanderMode=['home-main','hub-macmini'].includes(station);
      const next={...cfg,machineId:station,machineName:stations[station][0],primaryAccount:assignments[station],
        role:station==='hub-macmini'?'hub':commanderMode?'commander':station==='laptop-show'?'showcase':'worker',
        commanderMode,geminiBindingScope:randomUUID().replaceAll('-','')};
      update(configFile,cfg,next);
      starting=false;lastError='';
      onAssignment(next);
    }
    return {station,account:assignments[station]};
  }
  if (!settings.eligible || station!==settings.station) throw Error('请选择这台电脑安装时绑定的工位：'+settings.station);
  if (action==='bind') {
    const profile = settings.profiles.find(p=>p.id===input.profileId);
    if (!profile) throw Error('请选择本工位已登录 Google 的专用浏览器配置。');
    const email = String(settings.fixedEmail ? settings.email : input.email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>254) throw Error('请输入本工位的 Google 邮箱。');
    const same=before?.station===station && before.account===settings.account && (before.scope||'')===settings.scope;
    const known=read(path.join(hub,'profiles','gemini-quota.local.json'),{}).accounts||{};
    if(Object.entries(known).some(([name,addr])=>name!==settings.account&&String(addr).trim().toLowerCase()===email.toLowerCase()))throw Error('该邮箱已属于其他工位');
    registerProvider();
    update(bindingFile,before,{...(same?before:{}),station,account:settings.account,profileId:profile.id,
      ...bindingNames(station,same?before:{}),...(settings.scope?{scope:settings.scope}:{}),...(!settings.fixedEmail?{email}:{})});
  } else if (!settings.bound) throw Error('请先完成本工位绑定。');
  if (!['bind','status','authorize','start'].includes(action)) throw Error('无效操作。');
  const url = await connector(station);
  if (stationScope()!==settings.scope) throw Error('本机工位已变更，请重新选择。');
  if ((action==='bind' || action==='start') && !url) startConnector();
  if (action==='authorize' && !url) throw Error('本机连接器尚未就绪。');
  return {bound:true, ready:Boolean(url), starting:!url && starting, error:url ? '' : lastError,
    ...(action==='authorize'?{url}:{})};
}
