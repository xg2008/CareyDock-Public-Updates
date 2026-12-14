import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {bindingRequest} from '../../_scripts/gemini-mcp/panel-binding.mjs';
import {issueTicket,ticketState,revokeTicket,clearTicket} from '../../_scripts/gemini-mcp/dispatch-ticket.mjs';
import {quotaBlock} from './schedule.mjs';
import {matchesStation} from './media-routing.mjs';

const waiting=new Set(['queued','launching','preparing','sent']);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const publicJob=({id,status,threadId,error,createdAt,sentAt,completedAt,response,relayOnly})=>({id,status,threadId,error,createdAt,sentAt,completedAt,response,relayOnly,
  instruction:relayOnly?'只原样呈现 response，禁止替写或审核。未完成仅按 id 查询，不得重发。':undefined});
export function createWebDispatch({workbench,config,binding=bindingRequest,clock=Date.now}){
  const {store,actions}=workbench;
  const queue=()=>store.getState().geminiWebQueue;
  const get=id=>queue().find(j=>j.id===id&&j.auto&&j.targetMachineId===config.machineId);
  const patch=(id,changes)=>store.mutate(s=>{
    const j=s.geminiWebQueue.find(j=>j.id===id);
    if(j)Object.assign(j,changes);
  },'gemini_web_updated');
  const fail=(j,error,uncertain=false)=>{
    if(j.ticket)revokeTicket(j.ticket);
    patch(j.id,{status:uncertain?'unconfirmed':'failed',error,endedAt:new Date(clock()).toISOString()});
    if(j.taskId)store.mutate(s=>{
      const it=s.workbench?.plans?.[j.date]?.items?.find(i=>i.id===j.taskId);
      if(it&&it.webJobId===j.id){it.status='blocked';it.launchPending=false;it.launchError=error}
    },'workbench:task:dispatch');
  };
  function accept(j,report){
    if(!report.answer?.trim())return fail(j,'Gemini 返回了空答复，请核对原任务。');
    actions.completeGeminiWeb({jobId:j.id,response:report.answer,authorMachine:config.machineId},true);
    if(j.workflowId)store.mutate(s=>{
      const run=s.workflows?.find(r=>r.id===j.workflowId);
      const stage=run?.stages?.[j.stageIndex];
      if(stage){stage.webJobId=j.id;stage.webReviewReady=true;stage.webThreadId=report.tid;}
    },'workflow_updated');
    if(j.taskId)store.mutate(s=>{
      const it=s.workbench?.plans?.[j.date]?.items?.find(i=>i.id===j.taskId);
      if(it?.webJobId===j.id){
        it.launchPending=false;
        it.webReviewReady=true;
        it.notes=(it.notes||'')+'\nGemini 已回传，待审核。';
        if(it.status!=='done')it.progressPct=Math.max(it.progressPct||0,90);
      }
    },'workbench:task:dispatch');
    clearTicket(j.ticket);
  }
  function check(j){
    const r=ticketState(j.ticket);
    if(r?.tid && j.threadId && r.tid!==j.threadId)return fail(j,'回传线程不符，请核对。',true);
    if(r?.tid&&!j.threadId)patch(j.id,{threadId:r.tid});
    if(r?.status==='received')return accept(j,r);
    if(r?.status==='failed')return fail(j,r.error||'网页执行失败',!!j.sentAt);
    if(r&&r.status!==j.status)patch(j.id,{status:r.status,...(r.status==='sent'?{sentAt:r.at}:{})});
    const age=clock()-Date.parse(j.startedAt);
    if((!r&&age>120000)||age>18*60000)fail(j,'未确认回传，请查看原 T3 对话，未自动重发。',true);
  }
  async function launch(j){
    if(j.workflowId){
      const run=store.getState().workflows?.find(r=>r.id===j.workflowId);
      if(run?.status!=='running'||run.currentStageIndex!==j.stageIndex)throw Error('流水线阶段已改变，未发送旧任务。');
    }
    const cfg=await binding({action:'settings'});
    const state=store.getState();
    const b=state.buckets.find(x=>x.id===j.targetBucketId&&x.channel==='gemini-web');
    if(!cfg.bound||!cfg.eligible||!cfg.profileId||cfg.station!==j.targetMachineId||
       cfg.station!==config.machineId||cfg.account!==j.targetAccountId||b?.accountId!==cfg.account||
       !matchesStation(state,cfg.station,cfg.account,b.homeMachineId))throw Error('本机账号或工位不匹配，请检查绑定。');
    const stop=quotaBlock(b);
    if(stop)throw Error(stop);
    if(!(await binding({action:'status',station:cfg.station})).ready)throw Error('本机 Gemini 回传通道未就绪，请检查连接。');
    const target=workbench._resolveT3ProviderBinding({channel:'gemini-web',accountId:cfg.account,machineId:cfg.station});
    if(target?.provider!=='careydock_gemini_web'||target.model!=='gemini-web-task')throw Error('T3 的 Gemini 网页模型未就绪。');
    let folder=path.join(os.homedir(),'Documents','T3-项目','Gemini 网页协作');
    if(j.taskId){
      const item=state.workbench?.plans?.[j.date]?.items?.find(it=>it.id===j.taskId);
      if(!item?.workspaceFolder||item.machineId!==config.machineId||item.webJobId!==j.id||
        !['pending','delayed','overnight_queued','in_progress','overnight_running'].includes(item.status))throw Error('工作台任务状态已经改变。');
      folder=item.workspaceFolder;
    }else{
      fs.mkdirSync(folder,{recursive:true});
      await workbench._runT3Cli(['project','add',folder,'--title','Gemini 网页协作']);
    }
    const current=store.getState().buckets.find(x=>x.id===b.id&&x.accountId===cfg.account&&x.channel==='gemini-web');
    if(cfg.station!==config.machineId||!get(j.id)||quotaBlock(current))throw Error('工位或额度已变更');
    const ticket=issueTicket({...cfg,text:j.fullPayload});
    patch(j.id,{status:'launching',startedAt:new Date(clock()).toISOString(),ticket:ticket.id});
    const res=await workbench._runT3Cli(['thread','start',folder,'-','--title',String(j.title).slice(0,72),'--provider',target.provider,'--model',target.model,'--json'],{stdinText:ticket.input,timeoutMs:30000});
    let threadId;
    try{const parsed=JSON.parse(res.stdout);threadId=parsed.threadId||parsed.thread?.id||parsed.id}catch{}
    if(threadId){
      patch(j.id,{threadId});
      if(j.taskId)store.mutate(s=>{
        const t=s.workbench?.plans?.[j.date]?.items?.find(i=>i.id===j.taskId);
        if(t?.webJobId===j.id){
          t.dispatchedThreadId=threadId;t.launchPending=false;t.dispatchedAt=new Date(clock()).toISOString();
          if(['pending','delayed'].includes(t.status))t.status='in_progress';
        }
      },'workbench:task:dispatch');
    }
    if(!res.ok&&!ticketState(ticket.id))return fail(j,'T3 未确认启动网页模型，已停止，请检查 T3 和工位绑定。',true);
    check(get(j.id));
  }
  let busy=false;
  async function tick(){
    if(busy)return;
    busy=true;
    try{
      const j=queue().filter(x=>x.auto&&x.targetMachineId===config.machineId&&waiting.has(x.status)).at(-1);
      if(!j)return;
      try{
        if(j.status==='queued'){
          if(clock()-Date.parse(j.createdAt)>30*60000)return fail(j,'排队超过 30 分钟，请重新确认。');
          await launch(j);
        }else check(j);
      }catch(e){fail(j,String(e.message).slice(0,220),!!j.ticket)}
    }finally{busy=false}
  }
  async function wait(id,ms=40000,untilStarted=false){
    const end=Date.now()+ms;
    do{
      const j=get(id);
      if(!j)throw Error('本工位没有这项网页任务。');
      if(!waiting.has(j.status)||Date.now()>=end||untilStarted&&j.threadId)return publicJob(j);
      await sleep(350);
    }while(true);
  }
  function schedule(job,task){
    if(!job||job.targetMachineId!==config.machineId||!['scheduling','pending'].includes(job.status))throw Error('任务工位或状态不符');
    const hash=createHash('sha256').update(JSON.stringify([job.targetMachineId,job.targetAccountId,job.project,job.prompt,task?.taskId,task?.date,job.workflowId,job.stageIndex])).digest('hex');
    const existing=queue().find(j=>j.auto&&j.hash===hash&&
      (waiting.has(j.status)||(['completed','unconfirmed'].includes(j.status)&&clock()-Date.parse(j.createdAt)<600000)));
    if(existing){
      patch(job.id,{status:'duplicate',duplicateOf:existing.id});
      return existing.id;
    }
    patch(job.id,{auto:true,status:'queued',hash,...task});
    if(task)store.mutate(s=>{
      const it=s.workbench.plans[task.date].items.find(i=>i.id===task.taskId);
      it.webJobId=job.id;it.launchPending=true;
    },'workbench:task:dispatch');
    setImmediate(()=>tick().catch(()=>{}));
    return job.id;
  }
  function submit(args,task){
    if(!args.prompt?.trim()||args.machineId&&args.machineId!==config.machineId)throw Error('仅可派发本机已明确的任务。');
    const job=actions.dispatchGeminiWeb({...args,machineId:config.machineId},true);
    return schedule(job,task);
  }
  function start(){
    setInterval(()=>tick().catch(()=>{}),1500).unref();
  }
  return {submit,wait,tick,start,schedule};
}