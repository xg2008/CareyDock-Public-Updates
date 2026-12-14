import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';

const base=process.env.CAREYDOCK_DATA_DIR?path.join(process.env.CAREYDOCK_DATA_DIR,'data','web-dispatch'):fileURLToPath(new URL('../../_hub/data/web-dispatch/',import.meta.url));
const digest=text=>createHash('sha256').update(text.replace(/\r\n/g,'\n').trim()).digest('hex');
const dir=id=>{
  if(!/^[a-f0-9-]{36}$/.test(id))throw Error('派单编号无效');
  return path.join(base,id);
};
function write(id,name,obj){
  const target=path.join(dir(id),name),tmp=target+'.'+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(obj),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,target);
}
const get=(id,name)=>JSON.parse(fs.readFileSync(path.join(dir(id),name),'utf8'));
export function issueTicket({station,account,profileId,scope='',text}){
  const id=randomUUID();
  const input='【CareyDock 网页任务 '+id+'】\n'+text.trim();
  if(input.length>18500)throw Error('任务过长，请拆成较小的交付项。');
  fs.mkdirSync(dir(id),{mode:0o700,recursive:true});
  write(id,'permit',{station,account,profileId,scope,hash:digest(input),expiresAt:Date.now()+120000});
  return {id,input};
}
export function claimTicket(input,tid,binding){
  const match=input.match(/^【CareyDock 网页任务 ([a-f0-9-]{36})】\r?\n/);
  if(!match)return null;
  const id=match[1],permit=get(id,'permit');
  if(permit.expiresAt<=Date.now()||digest(input)!==permit.hash||!tid||
     ['station','account','profileId','scope'].some(k=>(permit[k]||'')!==(binding[k]||'')))throw Error('派单已过期或工位、账号、内容已变更。');
  fs.renameSync(path.join(dir(id),'permit'),path.join(dir(id),'claimed'));
  const report=(status,extra={})=>write(id,'state',{tid,status,at:new Date().toISOString(),...extra});
  report('preparing');
  return {id,report,text:input.slice(match[0].length)};
}
export function ticketState(id){
  try{return get(id,'state')}catch(e){if(e.code!=='ENOENT')throw e;return null}
}
export function revokeTicket(id){
  fs.rmSync(path.join(dir(id),'permit'),{force:true});
}
export function clearTicket(id){
  for(const name of ['permit','claimed','state'])fs.rmSync(path.join(dir(id),name),{force:true});
  try{fs.rmdirSync(dir(id))}catch{}
}