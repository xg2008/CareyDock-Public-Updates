import {usageReport} from './local-usage.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createPlanner} from './planner.mjs';
import {bindingRequest} from '../../_scripts/gemini-mcp/panel-binding.mjs';
export function startLocalServices({rootDir,workbench,config}){
  const planner=createPlanner({rootDir,workbench,config});
  const version=JSON.parse(fs.readFileSync(path.join(rootDir,'_installer/public-release.json'),'utf8')).version;
  let status={version,station:config.machineId,service:'检查中'}, running=false,lastStart=0;
  let readError='';
  function readNew(){
    planner.scan().then(()=>{readError=''}).catch(()=>{readError='无法读取本机 T3 消息，请检查客户端版本'});
  }
  async function check(){
    if(running)return;
    running=true;
    const station=config.machineId;
    try{
      const cfg=await bindingRequest({action:'settings'});
      const base={version,station,checkedAt:new Date().toISOString()};
      if(process.env.CAREYDOCK_T3==='1')try{
        const settings=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.t3/userdata/settings.json'),'utf8'));
        base.codex=Object.values(settings.providerInstances||{}).some(p=>p.driver==='codex'&&p.enabled!==false);
      }catch{}
      const state=workbench.store.getState();
      state.officeGeminiReady=false;
      if(station==='office-d'&&cfg.bound&&cfg.eligible&&!state.buckets.some(b=>b.id==='acc4-gem')){
        workbench.store.mutate(s=>s.buckets.push({id:'acc4-gem',accountId:'pro-4',label:'pro-4 · Gemini 消费端',homeMachineId:'office-d',channel:'gemini-web',remainingPct:100,status:'healthy',rollingEvents:[],activeLease:null}),'station:gemini');
      }
      if(!cfg.eligible||!cfg.bound){status={...base,service:cfg.eligible?'未绑定':'未启用'};return}
      let r=await bindingRequest({station,action:'status'});
      if(!r.ready&&!r.starting&&Date.now()-lastStart>120000){
        lastStart=Date.now();
        r=await bindingRequest({station,action:'start'});
      }
      if(station==='office-d'&&station===config.machineId)state.officeGeminiReady=Boolean(r.ready);
      if(station===config.machineId)status={...base,service:r.ready?'本机回传服务正常':r.starting?'正在恢复回传':r.error||'回传服务待恢复',
        ready:r.ready,profile:r.ready?cfg.profileId:null};
    }catch{status={version,station,service:'请检查工位绑定和回传服务'}}
    finally{running=false}
  }
  planner.reset();
  check();
  setInterval(check,45000).unref();
  if(process.env.CAREYDOCK_T3==='1')setInterval(readNew,5000).unref();
  return async input=>{
    if(input.action==='status'){
      if(status.station!==config.machineId)await check();
      return {...status,distribution:usageReport(workbench.store.getState(),config.machineId),readError, ...planner.list()};
    }
    if(input.action==='refresh'){await check();return {...status,distribution:usageReport(workbench.store.getState(),config.machineId),readError,...planner.list()}}
    if(input.action==='budget')return workbench.changeBudget(input);
    return planner.decide(input);
  };
}
