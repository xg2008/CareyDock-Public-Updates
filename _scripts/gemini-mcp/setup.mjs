import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {stationScope} from './station-scope.mjs';
import {refreshMode} from './work-mode.mjs';
import {bindingNames,serviceName,profileBelongsToOtherStation} from './service-names.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const userdata=path.join(os.homedir(),'.t3','userdata');
const read=(file,fallback)=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')):fallback;
export function update(file, previous, data) {
  if (JSON.stringify(previous)===JSON.stringify(data)) return;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.'+crypto.randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
    if(JSON.stringify(read(file,null))!==JSON.stringify(previous)) throw Error('配置正在修改，请重试。');
    if (previous) fs.copyFileSync(file,file+'.careydock-'+Date.now()+'.bak',fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp,file);
  } finally {fs.rmSync(tmp,{force:true});}
}
export function registerProvider() {
  const settings=path.join(userdata,'settings.json');
  const old=read(settings,null);
  if(!old) throw Error('请先在本机打开一次 T3，再回到 CareyDock 选择工位。');
  const id='careydock_gemini_web';
  const existing=old.providerInstances?.[id];
  if(existing && existing.driver!=='acpRegistry') throw Error('已有其他提供方占用模型标识。');
  const provider={displayName:'Gemini 网页',enabled:true,...existing,driver:'acpRegistry',config:{...existing?.config,source:'local',commandPath:process.execPath,commandArgs:[path.join(root,'_scripts','gemini-mcp','t3-agent.mjs')]}};
  update(settings,old,{...old,providerInstances:{...old.providerInstances,[id]:provider}});
}
async function main() {
  const cfg=read(path.join(root,'_hub','config.local.json'),{});
  if(!cfg.machineId || !cfg.primaryAccount) throw Error('请先初始化 CareyDock 本机工位。');
  if(!fs.existsSync(path.join(userdata,'settings.json'))) {console.log('首次绑定请在 T3 打开 CareyDock 面板选择本机工位。');return;}
  refreshMode();
  if(cfg.machineId==='office-d'){
    cfg.primaryAccount='pro-4';
    if(!fs.existsSync(path.join(userdata,'careydock-public-gemini','binding.json'))){console.log('工位 C的 Gemini 已预留，请在本机面板绑定后启用。');return;}
  }
  registerProvider();
  const file=path.join(userdata,'careydock-public-gemini','binding.json');
  const before=read(file,null);
  const profiles=(read(path.join(userdata,'client-settings.json'),{}).browserProfiles??[]).filter(p=>p.kind==='persistent' && !profileBelongsToOtherStation(p,cfg.machineId));
  const scope=stationScope(cfg);
  const same=before?.station===cfg.machineId && (before?.account===cfg.primaryAccount||(cfg.machineId==='office-d'&&before?.account==='pro-4')) && (before.scope||'')===scope;
  const exact=profiles.filter(p=>[cfg.primaryAccount,serviceName(cfg.machineId)].includes(p.name));
  let profile=same?profiles.find(p=>p.id===before.profileId):undefined;
  if(!before && exact.length===1)profile=exact[0];
  const known=read(path.join(root,'_hub','profiles','gemini-quota.local.json'),{}).accounts?.[cfg.primaryAccount];
  let email=known || (same?before.email:'');
  if (process.argv.includes('--configure') && (!profile || !email || process.argv.includes('--rebind'))) {
    if(!profiles.length)throw Error('请在 T3 建立本工位专用浏览器配置后重试。');
    const ui=createInterface({input:process.stdin,output:process.stdout});
    try {
      console.log('工位 '+cfg.machineId+'，绑定账号 '+cfg.primaryAccount);
      profiles.forEach((p,i)=>console.log((i+1)+'. '+p.name));
      const pick=(await ui.question('选择已登录本工位账号的配置编号'+(profile?'（回车保留 '+profile.name+'）':'')+'：')).trim();
      if(pick)profile=profiles[Number(pick)-1];
      if(!profile)throw Error('未选择有效的本机配置。');
      if(!known)email=(await ui.question('本工位 Google 邮箱'+(email?'（回车保留）':'')+'：')).trim() || email;
    } finally {ui.close();}
  }
  if(!profile || !email){console.log('模型入口已注册。首次使用请运行 Start-Gemini-MCP 完成本机绑定。');if(process.argv.includes('--configure')) process.exitCode=1;return;}
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('本机邮箱格式不正确。');
  update(file,before,{...(same?before:{}),station:cfg.machineId,account:cfg.primaryAccount,profileId:profile.id,...bindingNames(cfg.machineId,same?before:{}),...(scope?{scope}:{}),...(!known?{email}:{})});
  console.log('Gemini 网页 · Task 已绑定本机 '+profile.name+' 配置。');
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(e=>{console.error(e.message);process.exitCode=1;});
