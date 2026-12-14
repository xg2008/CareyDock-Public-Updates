import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {matchesStation} from './media-routing.mjs';
import {quotaBlock} from './schedule.mjs';
import {dailyBudget} from './daily-budget.mjs';

const home=path.join(os.homedir(),'.t3','userdata');
const day=ms=>new Date(ms+28800000).toISOString().slice(0,10);
let cache;
export function localRuns(now=Date.now()){
  if(process.env.CAREYDOCK_T3!=='1') return {now,totals:null,latest:null};
  if(cache && now-cache.now>=0 && now-cache.now<15000 && day(cache.now)===day(now))return cache;
  let db;
  try{
    const settings=JSON.parse(fs.readFileSync(path.join(home,'settings.json'),'utf8').replace(/^\uFEFF/,''));
    db=new DatabaseSync(path.join(home,'statev2.sqlite'),{readOnly:true});
    const rows=db.prepare("SELECT provider_instance_id id,status,requested_at start,completed_at finish FROM orchestration_v2_projection_runs WHERE requested_at>=? OR (requested_at<? AND (completed_at>=? OR status='running'))")
      .all(...Array(3).fill(new Date(day(now)+'T00:00:00+08:00').toISOString()));
    const totals={antigravity:0,codex:0,web:0},latest={};
    for(const row of rows){
      const provider=settings.providerInstances?.[row.id];
      const channel=row.id==='careydock_gemini_web'?'web':provider?.driver;
      if(!Object.hasOwn(totals,channel))continue;
      if(row.status==='completed' && day(Date.parse(row.finish||row.start))===day(now))totals[channel]++;
      if(channel!=='antigravity')continue;
      const key=(provider.displayName||row.id).trim().toLowerCase().replace(/^antigravity[_-]/,'').replace(/-pro$/,'');
      const at=row.status==='running'?now:Date.parse(row.finish||row.start);
      if(Number.isFinite(at))latest[key]=Math.max(latest[key]||0,at);
    }
    return cache={now,totals,latest};
  }catch{return {now,totals:null,latest:null}}finally{db?.close()}
}
export function localActive(bucket,since,now=Date.now()){
  const {latest}=localRuns(now);
  if(!latest)return null;
  const last=latest[(bucket.accountId||'').toLowerCase().replace(/-pro$/,'')];
  if(!last&&Object.keys(latest).some(k=>!['pro-2','pro-1','pro-3','pro-4'].includes(k)))return null;
  return !!last && last>=since-120000;
}
// Re-evaluate on every new request. Never pin a fallback provider to a conversation.
export function controlPolicy(state,station,now=Date.now()){
  const bound=channel=>state.buckets.find(b=>b.channel===channel&&matchesStation(state,station,b.accountId,b.homeMachineId));
  const agy=bound('antigravity');
  const budget=dailyBudget(agy,station,now);
  const stop=!budget||budget.blocked||budget.stage==='reserve'||agy.status==='cooldown'||Date.parse(agy.cooldownUntil)>now;
  const webBlock=quotaBlock(bound('gemini-web'));
  return {mode:stop?'relay':'antigravity',station,account:agy?.accountId,reason:budget?.reason||'主控额度待同步',
    budget,webBlock,relayOnly:stop,executor:'gemini-web',nextCheck:'每次新任务按北京时间重新判断',
    instruction:stop?'只转交已授权的本轮文本给 Gemini 网页，原样回传答复。GPT 6.3 不拆解、不改写、不代审。网页不可用时保留任务并报告原因。':
      '反重力负责分配与审核，文本任务优先交 Gemini 网页，编程交本机 Codex。'};
}
export function usageReport(state,station,now=Date.now()){
  const jobs=(state.geminiWebQueue||[]).filter(j=>j.targetMachineId===station);
  const budgets=state.buckets.filter(b=>b.channel==='antigravity' && (station==='office-b'||b.homeMachineId===station||(['home-main','hub-macmini'].includes(station)&&b.accountId==='pro-2')))
    .map(b=>({account:b.accountId,...dailyBudget(b,station,now)}));
  return {control:controlPolicy(state,station,now),budgets,runs:localRuns(now).totals,web:{
    queued:jobs.filter(j=>j.auto&&['queued','launching','preparing'].includes(j.status)).length,
    legacy:jobs.filter(j=>!j.auto&&j.status==='pending').length,
    waiting:jobs.filter(j=>j.status==='sent').length,
    failed:jobs.filter(j=>['failed','unconfirmed'].includes(j.status)&&day(Date.parse(j.createdAt))===day(now)).length,
    completed:jobs.filter(j=>j.status==='completed'&&day(Date.parse(j.completedAt))===day(now)).length,
    issue:jobs.find(j=>j.error&&day(Date.parse(j.createdAt))===day(now))?.error
  }};
}