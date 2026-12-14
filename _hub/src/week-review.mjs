import {rating} from './schedule.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export function datesOf(monday) {
  if(!/^\d{4}-\d\d-\d\d$/.test(monday))throw Error('请选择周一日期');
  const first=new Date(monday+'T00:00:00Z');
  if(first.getUTCDay()!==1||first.toISOString().slice(0,10)!==monday)throw Error('周起始日必须为星期一');
  return Array.from({length:7},(_,i)=>new Date(+first+i*86400000).toISOString().slice(0,10));
}
export function createWeekReview(root,workbench) {
  const labels=JSON.parse(fs.readFileSync(path.join(root,'_dock-ui','station-names.json'),'utf8'));
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const published=read(path.join(root,'_installer','approved-week.json'));
  function validate(rows,dates) {
    if(!Array.isArray(rows)||rows.length>300) throw Error('每周最多 300 条');
    const ids=new Set();
    return rows.map(({id,machineId,date,title,minutes,priority,include,stars,projectKey,waitingReply,meeting,channel})=>{
      if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id||'')||ids.has(id)||!Object.hasOwn(labels,machineId)||!dates.includes(date)||
        typeof title!=='string'||!title.trim()||title.length>320||!Number.isInteger(minutes)||(waitingReply?minutes!==0:minutes<5)||minutes>720||
        !['P0','P1','P2'].includes(priority)||typeof include!=='boolean') throw Error('请检查任务名称、工位、日期和时长（5–720 分钟）');
      ids.add(id);
      return {id,machineId,date,title:title.trim(),minutes,priority,include,stars:rating(stars??(priority==='P0'?5:priority==='P2'?2:3)),
        ...(['gemini-web','antigravity','codex','colab'].includes(channel)?{channel}:{}),projectKey:String(projectKey||'').slice(0,64),waitingReply:waitingReply===true,meeting:meeting===true};
    });
  }
  // Only the release manifest can supply an approved week. Editor writes never dispatch.
  if(published.approved===true){
    const dates=datesOf(published.monday);
    const rows=validate(published.rows,dates);
    const wb=workbench.store.getState().workbench;
    for(const date of dates) {
      const plan=wb.plans[date];
      const items=rows.filter(r=>r.include&&r.date===date).map(r=>({
        id:'week-'+published.monday+'-'+r.id,machineId:r.machineId,title:r.title,
        priority:r.priority,estimatedMins:r.minutes,overnightApproved:false,stars:r.stars,projectKey:r.projectKey,
        ...(r.meeting?{meeting:true,slot:'morning',fixedTime:true}:{}),
        ...(r.waitingReply?{waitingReply:true,status:'done',slot:'buffer'}:{}),
        ...(r.machineId==='office-d'?{channel:'codex'}:r.channel?{channel:r.channel}:{})
      })).filter(t=>!plan?.items.some(x=>x.id===t.id||(x.title===t.title&&x.machineId===t.machineId)));
      if(!items.length||wb.importedWeeks?.[published.monday]?.includes(date))continue;
      workbench.draftPlan({date,items,autoConfirm:plan?.status!=='draft',replaceExisting:false,createdBy:'careydock-release'});
      workbench.store.mutate(s=>{
        const log=s.workbench.importedWeeks??={};
        (log[published.monday]??=[]).push(date);
      },'workbench:week-import');
    }
  }
  return ({action,monday,revision,rows,taskId,feedback})=>{
    if(action==='reply')return workbench.receiveFeedback(taskId,feedback);
    const dates=datesOf(monday);
    const file=path.join(workbench.store.dataDir,'week-review-'+monday+'.json');
    const plans=workbench.store.getState().workbench.plans;
    const current=dates.flatMap(date=>(plans[date]?.items||[]).map(t=>({date,machineId:t.machineId,title:t.title,status:t.status,stars:t.stars??3,waitingReply:t.waitingReply})));
    const before=fs.existsSync(file)?read(file):{revision:'',rows:[],history:[]};
    if(published.approved && monday===published.monday && before.basedOn!==published.version){
      const previous=before.rows;
      before.rows=validate(published.rows,dates);
      before.basedOn=published.version;
      if(previous.length && !before.priorRows)before.priorRows=previous;
    }
    if(action==='read')return {...before,labels,dates,current,release:published.monday===monday?published.version:null};
    if(action!=='save'||revision!==before.revision)throw Error('其他窗口已修改，请关闭后重新打开核对。');
    const draft={...before,monday,revision:randomUUID(),rows:validate(rows,dates)};
    const tmp=file+'.'+draft.revision+'.tmp';
    try{
      fs.writeFileSync(tmp,JSON.stringify(draft,null,2),{flag:'wx',mode:0o600});
      fs.renameSync(tmp,file);
    }finally{fs.rmSync(tmp,{force:true})}
    return {revision:draft.revision};
  };
}
