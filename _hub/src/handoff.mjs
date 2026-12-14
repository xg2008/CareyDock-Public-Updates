import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { stations } from '../../_scripts/gemini-mcp/service-names.mjs';
import { projects, conversations, busy } from './handoff-t3.mjs';
import { detectGoogleDrive, isInsideGoogleDrive } from './handoff-drive.mjs';
export { detectGoogleDrive };

const execute=promisify(execFile);
const windows=process.platform==='win32';
const systemFile = name => path.join(process.env.SystemRoot,'System32',name);
const powerOff = () => execute(systemFile('shutdown.exe'),['/s','/t','0'],{windowsHide:true});
const active = new Set(['working','countdown','checking','cancelling','shutdown']);

async function pickFolder() {
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$picker = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$picker.Description = "请选择交接盘或项目还原目录"',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    'try { if ($picker.ShowDialog($owner) -eq "OK") { [Console]::Write($picker.SelectedPath) } } finally { $picker.Dispose(); $owner.Dispose() }'
  ].join('\n');
  const {stdout}=await execute(systemFile('WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-STA','-NonInteractive','-Command',script],{windowsHide:true,timeout:300000});
  return stdout.trim();
}

function runWorker(options,signal,onProgress) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./handoff-files.mjs',import.meta.url),{
      workerData:{handoff:true,options,signal},execArgv:[]
    });
    worker.on('message',data=>{
      if (data.progress) onProgress(data.progress);
      else if (data.error) reject(Error(data.error));
      else resolve(data.result);
    });
    worker.once('error',reject);
    worker.once('exit',()=>reject(Error('交接进程中断，请重试。')));
  });
}

export function createHandoff(config, {
  userdata=path.join(os.homedir(),'.t3','userdata'), shutdown=powerOff,
  defaultLocation,
  delay=60000, run=runWorker, isBusy=busy
}={}) {
  const hasCustomDefault = defaultLocation !== undefined;
  const resolveDefaults = () => {
    const homeLocation = hasCustomDefault ? defaultLocation : os.homedir();
    const driveLocation = hasCustomDefault ? null : detectGoogleDrive();
    return { driveLocation, homeLocation, defaultLocation: driveLocation || homeLocation };
  };
  const targets=Object.entries(stations).filter(([id])=>id!=='laptop-show')
    .map(([id,[name]])=>({id,name}));
  let job={state:'idle'},timer,signal,picking=false;
  function readPaths(source) {
    const file=path.join(userdata,'careydock-handoff-'+source+'.json');
    if (!fs.existsSync(file)) return {};
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    return saved.account===config.primaryAccount && saved.scope===config.geminiBindingScope ? saved.paths : {};
  }
  function remember(options) {
    if (config.machineId!==options.source || options.account!==config.primaryAccount ||
        options.scope!==config.geminiBindingScope) return;
    const paths=readPaths(options.source);
    if (options.action==='restore') {
      paths.inbox=options.location;
      paths.output=options.output;
    } else paths[options.target]=options.location;
    const file=path.join(userdata,'careydock-handoff-'+options.source+'.json');
    const tmp=file+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,JSON.stringify({account:options.account,scope:options.scope,paths}),{flag:'wx',mode:0o600});
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
  }
  function finish(state,phase) {
    clearTimeout(timer);
    Object.assign(job,{state,phase,deadline:null,shutdown:false,name:''});
  }
  function checkSource() {
    if (job.source!==config.machineId) throw Error('本机工位已变更');
    if (isBusy(userdata)) throw Error('T3 有任务正在运行');
  }
  async function countdownEnd(options,signature) {
    job.state='checking';
    job.phase=job.result?.cloudVerified ? '关机前复核云端上传状态与项目变动' : '关机前核对变动';
    try {
      checkSource();
      const current=await run({...options,action:'check',version:job.result.version},signal,()=>{});
      if (current.signature!==signature) throw Error('项目或对话有新变动');
      checkSource();
      if (signal[0]) throw Error('已手动取消');
      job.state='shutdown';
      job.phase=job.result?.cloudVerified
        ? '云端上传已确认，正在请求 Windows 正常关机'
        : '已保存，正在请求 Windows 正常关机';
      await shutdown();
      finish('done',job.result?.cloudVerified
        ? '云端上传已确认并向 Windows 提交关机请求'
        : '已保存并向 Windows 提交关机请求');
    } catch (e) {
      finish('done','已取消关机。'+e.message);
    }
  }
  async function processJob(options) {
    try {
      const {signature,...result}=await run(options,signal,progress=>{
        if (job.state==='working') Object.assign(job,progress);
      });
      job.result=result;
      try { remember(options); }
      catch { result.warning='目录偏好保存失败，下次请核对位置。'; }
      job.percent=100;
      job.name='';
      if (options.action==='restore') return finish('done','还原完成，文件校验通过');
      const doneMsg = result.skippedDuplicate
        ? (result.cloudVerified ? '云端已是最新备份，已校验无变动（免重复上传）' : '已是最新备份，无变动（免重复写入）')
        : result.cloudVerified
          ? '已全部上传至 Google Drive 云端并校验通过（仅保留最新 1 份）'
          : '保存完成，文件校验通过（仅保留最新 1 份）';
      if (!job.shutdown || signal[0]) return finish('done',doneMsg);
      checkSource();
      job.state='countdown';
      job.phase=result.cloudVerified
        ? '云端上传并校验通过，等待关机'
        : '保存校验通过，等待关机';
      job.deadline=Date.now()+delay;
      timer=setTimeout(()=>countdownEnd(options,signature),delay);
    } catch (e) {
      if (job.result) finish('done','已取消关机。'+e.message);
      else if (signal[0]) {
        const msg = isInsideGoogleDrive(options.location)
          ? '已取消，Google Drive 云端上传尚未确认完成，请勿立即关机'
          : '已取消，未完成的版本不会列入交接记录';
        finish('cancelled',msg);
      }
      else finish('error',e.message);
    }
  }
  return async input=>{
    const source=config.machineId;
    if (!targets.some(t=>t.id===source)) throw Error('本机工位不支持交接。');
    const {action,target,version,threadId}=input;
    if (action==='status') return job;
    if (action==='init') {
      let available=[],threads=[],warning='';
      try {
        available=projects(userdata);
        threads=conversations(userdata);
      } catch { warning='未能读取本机 T3 数据，仍可接收项目。'; }
      const defaults = resolveDefaults();
      return {job,source,targets,projects:available,threads,windows,warning,
        defaultLocation:defaults.defaultLocation,driveLocation:defaults.driveLocation,
        homeLocation:defaults.homeLocation,paths:readPaths(source),separator:path.sep};
    }
    if (action==='cancel') {
      if (!job.id || job.id!==input.id || !['working','countdown','checking'].includes(job.state)) throw Error('任务状态已变化，请刷新。');
      Atomics.store(signal,0,1);
      job.shutdown=false;
      if (job.state==='countdown') finish('done','已取消关机，交接版本已保存');
      else Object.assign(job,{state:'cancelling',phase:'正在取消'});
      return job;
    }
    if (active.has(job.state) || picking) throw Error('已有交接操作，请稍候。');
    if (action==='pick' && windows) {
      picking=true;
      try { return {path:await pickFolder()}; } finally { picking=false; }
    }
    const paths=readPaths(source);
    const defaults=resolveDefaults();
    const location=input.location ?? paths[action==='save'?target:'inbox'] ?? defaults.defaultLocation;
    if (typeof location!=='string' || !path.isAbsolute(location)) throw Error('请检查保存位置。');
    const options={action,source,location,userdata,account:config.primaryAccount,scope:config.geminiBindingScope};
    if (action==='list') return run(options,new Int32Array(new SharedArrayBuffer(4)),()=>{});
    if (action==='restore') {
      const output=input.output ?? paths.output ?? defaults.homeLocation;
      if (!path.isAbsolute(output||'') || !version) throw Error('请选择版本和还原目录。');
      Object.assign(options,{version,output});
    } else if (action==='save') {
      if (!targets.some(t=>t.id===target) || target===source) throw Error('请选择其他接收工位。');
      const thread=threadId==null ? null : conversations(userdata).find(t=>t.id===threadId);
      if (threadId!=null && (!thread || (input.projectId && input.projectId!==thread.projectId))) {
        throw Error('对话与项目不匹配，请重新选择。');
      }
      const projectId=thread?.projectId ?? input.projectId;
      if (!projects(userdata).some(p=>p.id===projectId)) throw Error('请选择有效项目。');
      if (input.shutdown===true) {
        if (!windows || input.confirmStation!==source) throw Error('请先确认保存后关闭本机。');
        if (isBusy(userdata)) throw Error('T3 有任务正在运行，结束后再选保存并关机。');
      }
      Object.assign(options,{projectId,threadId,target,includeFiles:input.includeFiles!==false,
        note:String(input.note||'').slice(0,4000)});
    } else throw Error('未知的交接操作。');
    signal=new Int32Array(new SharedArrayBuffer(4));
    job={id:randomUUID(),source,target,action,state:'working',phase:'正在清点文件',percent:0,
      shutdown:action==='save' && input.shutdown===true};
    void processJob(options);
    return job;
  };
}
