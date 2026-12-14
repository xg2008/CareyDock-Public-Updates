import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const valid=x=>typeof x==='string'&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(x);
export function createRelay(worker,config,home=path.join(os.homedir(),'.t3','userdata')){
  const permits=new Map(),dir=path.join(home,'careydock-public-gemini','relay');
  function authorize(input,primary){
    const {environmentId,messageId,threadId,original}=input;
    if(!valid(messageId)||!valid(threadId)||!primary||primary!==original||
       fs.readFileSync(path.join(home,'environment-id'),'utf8').trim()!==environmentId)return false;
    if(permits.has(messageId))return permits.get(messageId).threadId===threadId;
    if(permits.size>=150)return false;
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,messageId);
    fs.writeFileSync(file,'1',{flag:'wx',mode:0o600});
    permits.set(messageId,{threadId,station:config.machineId,time:Date.now()});
    setTimeout(()=>{
      permits.delete(messageId);
      try{fs.unlinkSync(file)}catch{}
    },30*60000).unref();
    return true;
  }
  async function forward(messageId){
    const p=permits.get(messageId);
    if(!p||p.station!==config.machineId||Date.now()-p.time>1800000)throw Error('转发凭据已失效，请查看原对话。');
    if(!p.job){
      const db=new DatabaseSync(path.join(home,'statev2.sqlite'),{readOnly:true});
      try{
        const row=db.prepare("SELECT m.payload_json body,m.created_at at FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_runs r USING(thread_id,run_id) WHERE m.message_id=? AND m.thread_id=? AND m.role='user' AND r.status='running' AND r.provider_instance_id='codex'").get(messageId,p.threadId);
        const m=JSON.parse(row?.body||'{}');
        if(!row||!(Date.parse(row.at)>=p.time-10000)||m.createdBy!=='user'||m.creationSource!=='web'||m.streaming||
           m.attachments?.length||m.context?.records?.length||!m.text?.trim()||/^\s*\/|仅本地|不要转发|禁止转发|不外传|不要发给/i.test(m.text))throw Error('仅转交本轮、本人发送且无需附件的文本。');
        p.job=worker.submit({title:'Gemini 网页转发',prompt:m.text,roleId:null,project:'relay-'+p.threadId,relayOnly:true,machineId:p.station});
      }finally{db.close()}
    }
    return worker.wait(p.job);
  }
  return {authorize,forward};
}