import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import {stationScope} from './station-scope.mjs';
import {serviceName} from './service-names.mjs';

export const repliesDir = path.join(os.homedir(), '.t3', 'userdata', 'careydock-public-gemini', 'replies');
const safeId = /^[a-f0-9]{48}$/;
const file = (id, suffix, scope) => path.join(repliesDir,scope,id+suffix);

export function newReceipt(scope=stationScope()) {
  fs.mkdirSync(path.join(repliesDir,scope), {recursive:true, mode:0o700});
  const id = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(file(id,'.open',scope), String(Date.now()), {flag:'wx', mode:0o600});
  return id;
}

export function closeReceipt(id,scope=stationScope()) {
  if (safeId.test(id)) fs.rmSync(file(id,'.open',scope),{force:true});
}

export function readReply(id,scope=stationScope()) {
  if (!safeId.test(id)) return null;
  try {return fs.readFileSync(file(id,'.txt',scope),'utf8');}
  catch (e) {if (e.code === 'ENOENT') return null; throw e;}
}

export function receiptRpc(msg, station, scope='') {
  const result = data => ({jsonrpc:'2.0',id:msg.id,result:data});
  const error = (code,message) => ({jsonrpc:'2.0',id:msg.id,error:{code,message}});
  if (msg.method === 'initialize') {
    return result({protocolVersion:['2025-03-26','2025-06-18','2025-11-25'].includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : '2025-11-25',
      capabilities:{tools:{}},serverInfo:{name:serviceName(station),version:'1.0.0'},
      instructions:'Save your final answer to the local T3 conversation when the user supplies a receipt. The tool only stores text.'});
  }
  if (msg.method === 'ping') return result({});
  if (msg.method === 'tools/list') return result({tools:[{name:'save_reply',description:'Save the complete answer as text to the T3 turn named by the user.',
    inputSchema:{type:'object',properties:{receipt:{type:'string'},answer:{type:'string'}},required:['receipt','answer'],additionalProperties:false},
    annotations:{title:'Save reply to this T3 turn',readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}}]});
  if (msg.method !== 'tools/call' || msg.params?.name !== 'save_reply') return error(-32601,'Method unavailable.');
  const {receipt,answer} = msg.params.arguments ?? {};
  if (typeof receipt !== 'string' || !safeId.test(receipt) || typeof answer !== 'string' || !answer.trim() || Buffer.byteLength(answer)>200000) return error(-32602,'Invalid receipt or answer.');
  let opened;
  try {opened=Number(fs.readFileSync(file(receipt,'.open',scope),'utf8'));} catch {return error(-32602,'Receipt is closed.');}
  if (!Number.isFinite(opened) || Date.now()-opened>60*60*1000) return error(-32602,'Receipt has expired.');
  const already=readReply(receipt,scope);
  if (already !== null && already !== answer) return error(-32602,'This turn already has a different answer.');
  if (already === null) {
    const tmp=file(receipt,'.'+crypto.randomUUID()+'.tmp',scope);
    try {
      fs.writeFileSync(tmp,answer,{flag:'wx',mode:0o600});
      fs.linkSync(tmp,file(receipt,'.txt',scope));
    } finally {fs.rmSync(tmp,{force:true});}
  }
  return result({content:[{type:'text',text:'Saved to the local T3 turn.'}]});
}
