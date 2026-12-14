import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {getLocalDateStr} from './workbench-engine.mjs';

const key=x=>createHash('sha256').update(x).digest('hex').slice(0,32);
// Look across the whole thread, including messages before today's scan cursor.
const openingMessage = `m.rowid = (
  SELECT first.rowid FROM orchestration_v2_projection_messages first
  WHERE first.thread_id=m.thread_id AND first.role='user'
  ORDER BY first.created_at, first.rowid LIMIT 1
)`;
const plain=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/^(?:请|麻烦|帮我|今天|安排|给我|你|再|把|做一下|做个|做一份|制作|写一份)+/u,'').replace(/[^\p{L}\p{N}]/gu,'');
export function classify(text,project=''){
  if(typeof text!=='string'||!text.trim()||text.length>4800)return;
  const msg=text.trim().split(/<t3_context|<environment_context|<instructions|^\[Attached image|^\x60\x60\x60/im)[0].trim();
  if(!msg||/^(?:# AGENTS|Context handoff|系统提醒|日报提醒|Background command|测试|测速|继续$|谢谢|收到|可以了|先别|不要|不用|暂停|取消|停止)|不用加入|不加计划|不纳入|不需要做|密码|验证码|密钥|token\b|secret\b|-----BEGIN/i.test(msg))return;
  const line=msg.split(/\n/).find(x=>x.trim().length>=5)?.trim();
  if(!line||/^(在哪|为什么|怎么|如何|能否|是不是|是否|还有多久|进度|什么情况)/.test(line))return;
  const action=/制作|做个|做一|做下|帮我|给我|处理|设计|生成|编写|写个|写一|交付|安排|修复|排查|优化|升级|搭建|开发|整理|实现|创建|增加|新增|改成|修改|调整|调研|起草|剪辑|拍摄|输出|翻译|汇总|对接|准备|完成|绘制|拟定|跟进|核对|策划|排版|导出|出一|做[张套份]|撰写|建项|\b(?:build|create|draft|implement|fix|write|design|prepare|update)\b/i;
  const job=/海报|宣传片|活动方案|报价单|短视频|效果图|项目|策划案|脚本|工作台|合同|清单|报告|文案|方案|主视觉|设计稿|分镜|网站|小程序|PPT|PDF|视频|模型|表格|排期/i;
  if(!action.test(line)&&!(job.test(line)&&/今天|需要|加急|新任务|临时/.test(line)))return;
  if(/^(?:再|把|这|那|还是|刚才|接着|按你|按原|重新|上面|颜色|字体)/.test(line)&&!job.test(line))return;
  if(/[?？]$/.test(line)&&!/(请|帮我|给我|麻烦)/.test(line))return;
  const title=line.split(/[。；;]/)[0].replace(/https?:\/\/\S+|\S+@\S+|[A-Z]:[\\\/]\S+|\b[\w-]{30,}\b|1[3-9]\d{9}/gi,'…').replace(/\s+/g,' ').slice(0,72);
  if(plain(title).length<3)return;
  return {title,project:project.slice(0,60),stars:/加急|紧急|优先|马上|立刻/.test(line)?5:3};
}
export function overlaps(a,b){
  const x=plain(a),y=plain(b);
  if(!x||!y)return false;
  if(x===y||Math.min(x.length,y.length)>=4&&(x.includes(y)||y.includes(x)))return true;
  const grams=s=>new Set(Array.from(s.slice(1),(_,i)=>s.slice(i,i+2)));
  const u=grams(x),v=grams(y);
  return Math.min(u.size,v.size)>=4 && [...u].filter(z=>v.has(z)).length/Math.max(u.size,v.size)>=.78;
}
export function createPlanner({rootDir,workbench,config,dbPath=path.join(os.homedir(),'.t3','userdata','statev2.sqlite'),now=()=>new Date()}) {
  let state,file,db,scanned=0;
  function save(){
    const tmp=file+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(state),{flag:'wx',mode:0o600});fs.renameSync(tmp,file);
  }
  function reset(){
    const date=getLocalDateStr(now()), station=config.machineId;
    if(!station)throw Error('未设置工位');
    const id=key([station,config.primaryAccount,config.geminiBindingScope||''].join('/'));
    if(state?.date===date && state?.id===id)return;
    file=path.join(workbench.store.dataDir,'local-planner-'+id+'.json');
    const prev=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
    state=prev?.date===date?prev:{id,date,station,since:now().toISOString(),cursor:0,pending:[],ignored:[],openingOnly:true};
    scanned=0;if(state!==prev)save();
  }
  const mine=()=>workbench.store.getState().workbench?.plans?.[state.date]?.items?.filter(x=>x.machineId===state.station)||[];
  const covered=(q,items)=>items.some(i=>i.suggestionId===q.id||overlaps(i.title,q.title)||
      (q.project&&plain(q.project).length>=4&&plain(i.title)===plain(q.project)));
  async function scan(){
    reset();
    if(Date.now()-scanned<3000 || !fs.existsSync(dbPath))return;
    scanned=Date.now();
    if(!db){
      const {DatabaseSync}=await import('node:sqlite');
      db=new DatabaseSync(dbPath,{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=100');
    }
    const suggestionId=mid=>key(state.id+state.date+mid);
    if(!state.openingOnly){
      // Keep genuine opening reminders and explicit snoozes from the old queue.
      const openings=db.prepare(`SELECT m.message_id FROM orchestration_v2_projection_messages m
        WHERE m.created_at>=? AND m.role='user' AND ${openingMessage}`).all(state.since);
      const valid=new Set(openings.map(row=>suggestionId(row.message_id)));
      state.pending=state.pending.filter(q=>valid.has(q.id)||q.until);
      state.openingOnly=true;
      save();
    }
    // Advance the cursor past follow-ups without reading their text.
    const rows=db.prepare(`SELECT m.rowid AS pos,m.thread_id AS tid,m.message_id AS mid,
        t.project_id AS pid,CASE WHEN ${openingMessage} THEN m.payload_json END AS body,p.title AS project
      FROM orchestration_v2_projection_messages m
      JOIN orchestration_v2_projection_threads t ON m.thread_id=t.thread_id
      LEFT JOIN projection_projects p ON p.project_id=t.project_id
      WHERE m.rowid>? AND m.created_at>=? AND m.role='user'
        AND t.archived_at IS NULL AND t.deleted_at IS NULL AND json_extract(t.payload_json,'$.createdBy')='user'
      ORDER BY m.rowid LIMIT 60`).all(state.cursor,state.since);
    if(!rows.length && !state.cursor){
      // No new user message. Avoid scanning the full history again on the next tick.
      const last=db.prepare("SELECT max(rowid) AS n FROM orchestration_v2_projection_messages WHERE created_at<?").get(state.since);
      if(last?.n>state.cursor){state.cursor=last.n;save()}
      return;
    }
    if(!rows.length)return;
    const items=mine();
    for(const row of rows){
      state.cursor=row.pos;
      if(!row.body)continue;
      const m=JSON.parse(row.body);
      if(m.createdBy!=='user'||!['web','mobile'].includes(m.creationSource)||m.streaming)continue;
      const item=classify(m.text,row.project||'');
      if(!item)continue;
      const projectKey=row.project&&row.pid?key(row.pid):'';
      const saved=projectKey&&workbench.store.getState().workbench.ratings?.[state.station+'/'+projectKey];
      if(saved)item.stars=saved;
      const q={...item,projectKey,id:suggestionId(row.mid),sourceThread:key(row.tid),created:now().toISOString()};
      if(covered(q,items)||covered(q,state.pending)||state.ignored.includes(key(plain(q.title))))continue;
      state.pending.push(q);
    }
    save();
  }
  function list(){
    reset();
    if(!state.openingOnly)return {station:state.station,date:state.date,count:0,proposal:null};
    const items=mine(), ready=state.pending.filter(x=>!covered(x,items)&&(!x.until||x.until<=now().getTime()));
    const q=ready[0];
    return {station:state.station,date:state.date,count:ready.length,proposal:q?{id:q.id,title:q.title,project:q.project,stars:q.stars}:null};
  }
  function decide(input){
    reset();
    const {id,action,stars,title,minutes}=input;
    const q=state.pending.find(x=>x.id===id);
    if(!q||input.station!==state.station||input.date!==state.date)throw Error('此提醒已处理或工位、日期已变更，请刷新');
    if(action==='later'){q.until=now().getTime()+15*60000;save();return list()}
    if(action==='accept'){
      if(!Number.isInteger(stars)||stars<1||stars>5||typeof title!=='string'||!title.trim()||title.length>100||!Number.isInteger(minutes)||minutes<5||minutes>720)throw Error('请核对任务、星级和预计分钟数');
      const items=mine();
      if(!covered(q,items)&&!covered({...q,title},items)){
        const {item}=workbench.addTask({date:state.date,task:{machineId:state.station,title:title.trim(),slot:now().getHours()<12?'morning':'afternoon',stars,estimatedMins:minutes,priority:stars===5?'P0':'P1',overnightApproved:false,suggestionId:id,projectKey:q.projectKey,sourceProject:q.project,sourceThread:q.sourceThread}});
        if(item.machineId!==state.station)throw Error('工位不符');
      }
    } else if(action!=='ignore')throw Error('无效操作');
    state.ignored.push(key(plain(q.title)));
    state.pending=state.pending.filter(x=>x.id!==id); save();return list();
  }
  return {scan,list,decide,reset,close(){db?.close();db=null}};
}
