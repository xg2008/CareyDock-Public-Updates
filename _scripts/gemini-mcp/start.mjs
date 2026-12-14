import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import {serviceName} from './service-names.mjs';
import { createBridge } from './bridge.mjs';
import {runtimeDir, stationScope} from './station-scope.mjs';

const win = process.platform === 'win32';
const scope = stationScope();
const state = runtimeDir(scope);
const config = fileURLToPath((process.env.CAREYDOCK_DATA_DIR?pathToFileURL(path.join(process.env.CAREYDOCK_DATA_DIR,'config.local.json')):new URL('../../_hub/config.local.json',import.meta.url)));
const localTest = process.argv.includes('--local-test');
const quiet = process.argv.includes('--quiet');
const version = 'v0.6.3';
const releases = {
  'win32-x64':['windows-x86_64','zip','3f19d5530b2ad83c08804da6aedffd13499d1bae517a6987de3efa6f2f620ca2'],
  'darwin-arm64':['macos-aarch64','tar.gz','dc1acaddbf74449c58d89250c89d470c76954145ed44bdd66228e4a9a5805006']
};
const children = [];
let temp, bridge, lease;
const lockFile = path.join(state,'running.json');
function stop() {
  bridge?.close();
  for (const child of children) child.kill();
  if (lease?.listening) { fs.rmSync(lockFile,{force:true}); lease.close(); }
  if (temp) { try { fs.rmSync(temp,{recursive:true,force:true,maxRetries:3,retryDelay:100}); } catch {} }
}
const run = (command,args) => execFileSync(command,args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:120000});
function makeFile(name, value) {
  const file = path.join(state,name);
  try { fs.writeFileSync(file, value, {mode:0o600,flag:'wx'}); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  return fs.readFileSync(file,'utf8').trim();
}
function listen(server, port = 0) {
  return new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(port,'127.0.0.1',()=>resolve(server.address().port));
  });
}
async function rpc(url, method, params = {}) {
  const res = await fetch(url,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(2000)});
  if (!res.ok) throw Error('MCP HTTP '+res.status);
  const msg = await res.json();
  if (!msg.result || msg.result.isError) throw Error('Unexpected MCP response');
  return msg.result;
}
function launch(cmd,args,options={}) {
  const child=spawn(cmd,args,{windowsHide:true,stdio:'ignore',...options});
  children.push(child);
  child.on('error',()=>{ console.error('A required local process could not start.'); process.exit(1); });
  return child;
}
async function main() {
  const release = releases[process.platform+'-'+process.arch];
  if (!release || Number(process.versions.node.split('.')[0])<20) throw Error('Requires Node 20+, Windows x64 or Apple Silicon macOS.');
  const station = JSON.parse(fs.readFileSync(config,'utf8').replace(/^\uFEFF/,'')).machineId;
  if (!/^[a-z0-9_-]{1,50}$/i.test(station)) throw Error('Install CareyDock and configure the workstation first.');
  fs.mkdirSync(state,{recursive:true,mode:0o700});
  const shared = path.join(state,'shared');
  fs.mkdirSync(shared,{recursive:true,mode:0o700});
  const root = fs.realpathSync.native(shared);
  const route = '/mcp/'+makeFile('connector.key',crypto.randomBytes(32).toString('base64url'));
  const pilotFile = path.join(state,'pilot.route');
  const pilotRoute = fs.existsSync(pilotFile) ? fs.readFileSync(pilotFile,'utf8').trim() : null;
  for (const value of [route,pilotRoute].filter(Boolean)) if (!/^\/mcp\/[a-zA-Z0-9_-]{43}$/.test(value)) throw Error('Invalid local connection key.');
  if (!localTest) {
    // An OS-owned listener is released even if the computer loses power.
    // Start from scratch if only yesterday's running.json survived a reboot.
    lease = net.createServer(socket=>socket.end());
    const stations=['office-a','office-b','office-c','home-main','hub-macmini'];
    const leasePort=scope ? 33180+stations.indexOf(station) : 33172;
    try { await listen(lease,leasePort); }
    catch (e) {
      if (e.code !== 'EADDRINUSE' || !fs.existsSync(lockFile)) throw e;
      const active=JSON.parse(fs.readFileSync(lockFile,'utf8'));
      if (!active.url || !active.port || !(await rpc('http://127.0.0.1:'+active.port+route,'tools/list')).tools?.some(t=>t.name==='batch_read')) throw Error('Connector is starting or unavailable.');
      console.log('Shared folder:',root);
      if (!quiet) {
        console.log(serviceName(station)+' 资料：',active.url+route);
        const replyFile=path.join(state,'reply.key');
        if(!fs.existsSync(replyFile)) throw Error('请关闭旧连接器窗口并重新启动。');
        const replyUrl=active.url+'/mcp/'+fs.readFileSync(replyFile,'utf8').trim();
        if(!(await rpc(replyUrl,'tools/list')).tools?.some(t=>t.name==='save_reply')) throw Error('请重新启动连接器以启用本机答复回传。');
        console.log(serviceName(station)+'：',replyUrl);
      }
      return;
    }
    fs.writeFileSync(lockFile,JSON.stringify({pid:process.pid}),{mode:0o600});
    setInterval(()=>{
      try { if(stationScope()===scope) return; } catch {}
      process.exit(0);
    },1000).unref();
  }
  const verify = path.join(root,'verify.txt');
  try { fs.writeFileSync(verify,crypto.randomBytes(16).toString('hex'),{flag:'wx',mode:0o600}); }
  catch(e){ if(e.code!=='EEXIST') throw e; }
  const [platform,ext,digest]=release;
  const base='gemlatch-'+version+'-'+platform;
  const archive=path.join(state,base+'.'+ext);
  const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  temp = fs.mkdtempSync(path.join(state,'run-'));
  if (!fs.existsSync(archive) || hash(archive)!==digest) {
    const downloaded=path.join(temp,'download');
    run(win?'curl.exe':'curl',['--fail','--location','--retry','2','--max-time','90','--output',downloaded,'https://github.com/DicSeek/gemlatch/releases/download/'+version+'/'+base+'.'+ext]);
    if (hash(downloaded)!==digest) throw Error('GemLatch archive checksum mismatch.');
    fs.copyFileSync(downloaded,archive);
  }
  if (hash(archive)!==digest) throw Error('Invalid cached archive.');
  run(win?'tar.exe':'tar',['-xf',archive,'-C',temp]);
  const exe=path.join(temp,base,win?'gemlatch.exe':'gemlatch');
  const backendKey=crypto.randomBytes(32).toString('base64url');
  const keyFile=path.join(temp,'local.key'), rules=path.join(temp,'allowlist.toml');
  fs.writeFileSync(keyFile,backendKey,{mode:0o600});
  fs.writeFileSync(rules,'max_timeout_ms = 8000\nmax_response_bytes = 16000\nallow_shell_exec = false\nenable_delegate = false\nallowed_write_globs = ["never-write-here/**"]\nforbidden_paths = ["verify.txt"]\n[presets.version_only]\nread_only = true\nprogram = "git"\nfixed_args = ["status", "--short"]\nallow_extra_args = false\n');
  const childEnv={...process.env};
  if (win) {
    const edge=path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)','Microsoft/Edge/Application');
    const dllDir=fs.existsSync(edge) && fs.readdirSync(edge).filter(d=>/^\d+[.\d]+$/.test(d)&&fs.existsSync(path.join(edge,d,'msvcp140.dll'))).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
    if(dllDir) childEnv.PATH=path.join(edge,dllDir)+';'+process.env.PATH;
  }
  const reservation=net.createServer();
  const port=await listen(reservation);
  await new Promise(resolve=>reservation.close(resolve));
  const backend=launch(exe,['--port',String(port),'--root',root,'--allowlist',rules,'--key-file',keyFile],{cwd:temp,env:childEnv});
  const upstream='http://127.0.0.1:'+port+'/mcp/'+backendKey;
  let ready=false;
  for(let i=0;i<50 && backend.exitCode===null;i++){
    try { ready=(await rpc(upstream,'tools/list')).tools.some(t=>t.name==='batch_read'); } catch {}
    if(ready) break;
    await delay(150);
  }
  if(!ready) throw Error('GemLatch startup failed. On Windows check the Microsoft Visual C++ x64 runtime.');
  const replyKey = makeFile('reply.key',crypto.randomBytes(32).toString('base64url'));
  if (!/^[a-zA-Z0-9_-]{43}$/.test(replyKey)) throw Error('Invalid local reply key.');
  bridge=createBridge({root,upstream,route,pilotRoute,replyRoute:'/mcp/'+replyKey,station,scope});
  const proxyPort=await listen(bridge);
  const proof=await rpc('http://127.0.0.1:'+proxyPort+route,'tools/call',{name:'batch_read',arguments:{items:[{path:'verify.txt'}]}});
  const expected=fs.readFileSync(verify,'utf8').trim();
  if(!expected || !proof.content?.some(c=>c.text?.includes(expected))) throw Error('Local readback failed.');
  if(localTest){ console.log('PASS: GemLatch readback'); return; }
  const ts=win?path.join(process.env.ProgramFiles,'Tailscale','tailscale.exe'):fs.existsSync('/Applications/Tailscale.app/Contents/MacOS/Tailscale')?'/Applications/Tailscale.app/Contents/MacOS/Tailscale':'tailscale';
  const status=JSON.parse(run(ts,['status','--json']));
  if(!status.Self?.Online || !status.Self.DNSName) throw Error('Connect Tailscale on this workstation first.');
  const funnelConfig=run(ts,['funnel','status','--json']);
  const httpsPort=[10000,8443,443].find(n=>!new RegExp('(?:\\x22|:)'+n+'\\x22').test(funnelConfig));
  if(!httpsPort) throw Error('All Tailscale HTTPS ports are already assigned.');
  const funnel=launch(ts,['funnel','--https='+httpsPort,'http://127.0.0.1:'+proxyPort]);
  const url='https://'+status.Self.DNSName.replace(/\.$/,'')+(httpsPort===443?'':':'+httpsPort);
  let online=false;
  for(let i=0;i<20 && funnel.exitCode===null;i++){
    try { online=(await rpc(url+route,'tools/list')).tools.length===1; } catch {}
    if(online) break;
    await delay(400);
  }
  if(!online) throw Error('HTTPS read-only endpoint unavailable. Check Tailscale Funnel on this workstation.');
  fs.writeFileSync(lockFile,JSON.stringify({pid:process.pid,port:proxyPort,url}),{mode:0o600});
  console.log('Ready. Shared folder:',root);
  if(!quiet) {
    console.log(serviceName(station)+' 资料：',url+route);
    console.log(serviceName(station)+'：',url+'/mcp/'+replyKey);
  }
  await Promise.race([backend,funnel].map(c=>new Promise(resolve=>c.once('exit',resolve))));
  throw Error('A connector process stopped.');
}
process.once('exit',stop);
for(const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>process.exit(0));
main().catch(e=>{console.error(e.message.replace(/\/mcp\/[\w-]+/g,'/mcp/[private]'));process.exitCode=1;}).finally(()=>{stop();});
