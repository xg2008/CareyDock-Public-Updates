import {pathToFileURL} from 'node:url';
import {claimTicket} from './dispatch-ticket.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import {newReceipt,closeReceipt,readReply,repliesDir} from './replies.mjs';
import {sendWebTurn} from './web-turn.mjs';
import {replyNames} from './service-names.mjs';
import {stationScope} from './station-scope.mjs';

const model='gemini-web-task';
const modelInfo={currentModelId:model,availableModels:[{modelId:model,name:'Gemini 网页 · Task'}]};
const home=path.join(os.homedir(),'.t3','userdata','careydock-public-gemini','sessions');
const sessions=new Map();
const send=msg=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
const readJson=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
function store(id,data) {
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const file=path.join(home,id+'.json'), tmp=file+'.'+crypto.randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
}
function previewOpenError(detail) {
  const cases=[
    [/TabNotFound|tab (?:does not exist|not found)|unknown tab/i,'tab-gone','标签页已关闭或已经失效。'],
    [/NoAvailableHost|RemoteUnavailable|ClientDisconnected|UnsupportedClient|no available.*host|desktop.*(offline|disconnected)|agent session is missing/i,'host','桌面浏览器连接不可用，请在本工位打开 T3 右侧浏览器并重新连接。'],
    [/dialogPending|dialog is pending|human control|control.*(interrupted|human)|owned by another/i,'control','请处理当前标签页的弹窗或结束手动控制后重试。'],
    [/profile.*(not found|does not exist|unknown|invalid)|unknown.*profile/i,'profile','绑定的浏览器配置已失效，请在 CareyDock 的「编辑绑定」中重新选择。'],
    [/timed?\s*out|deadline|ERR_(?:CONNECTION|PROXY|TUNNEL|NAME_|NETWORK)|navigation failed/i,'network','浏览器连接或网页加载失败，请在该配置中确认 Gemini 可以打开。'],
    [/denied|forbidden|not allowed|unauthorized|permission/i,'denied','T3 拒绝了这次操作，请检查浏览器控制权限。']
  ];
  const match=cases.find(([pattern])=>pattern.test(detail));
  const code=detail.match(/\b(?:PreviewAutomation\w{1,65}Error|ERR_[A-Z_]{2,60}|E(?:CONNRESET|CONNREFUSED|TIMEDOUT))\b/)?.[0];
  const message=match?.[2] || 'T3 未报告可识别的原因。请在同工位浏览器配置中打开 Gemini 主页后重试。';
  return Object.assign(Error(message+(code?'（'+code+'）':'')),{kind:match?.[1]});
}
function client(servers) {
  const server=servers?.find(s=>s.name==='t3-code');
  const env=Object.fromEntries((server?.env??[]).map(v=>[v.name,v.value]));
  const endpoint=server?.url || env.T3_ACP_MCP_ENDPOINT || process.env.T3_ACP_MCP_ENDPOINT;
  const auth=server?.headers?.find(h=>h.name.toLowerCase()==='authorization')?.value || env.T3_ACP_MCP_AUTHORIZATION || process.env.T3_ACP_MCP_AUTHORIZATION;
  let sessionId,initialized=false,counter=0;
  async function rpc(method,params,notification=false) {
    if(!endpoint||!auth||!['127.0.0.1','localhost','[::1]'].includes(new URL(endpoint).hostname)) throw Error('当前 T3 会话没有本机浏览器工具连接。');
    const headers={authorization:auth,'content-type':'application/json',accept:'application/json, text/event-stream'};
    if(sessionId)headers['mcp-session-id']=sessionId;
    const id=notification?undefined:++counter;
    const res=await fetch(endpoint,{method:'POST',headers,redirect:'error',body:JSON.stringify({jsonrpc:'2.0',id,method,params}),signal:AbortSignal.timeout(90000)});
    if(!res.ok)throw Error('T3 工具连接返回 HTTP '+res.status);
    sessionId=res.headers.get('mcp-session-id') || sessionId;
    if(notification)return;
    const body=await res.text();
    const msg=body.trimStart().startsWith('{')?JSON.parse(body):body.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>JSON.parse(l.slice(5))).find(v=>v.id===id);
    if(msg?.error && params?.name==='preview_open')throw previewOpenError(JSON.stringify(msg.error));
    if(!msg||msg.error)throw Error('T3 未能执行 '+method+'。');
    return msg.result;
  }
  return async function tool(name,args) {
    if(!initialized){
      await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'CareyDock T3 human chat',version:'1.0'}});
      await rpc('notifications/initialized',{},true);
      initialized=true;
    }
    const result=await rpc('tools/call',{name,arguments:args});
    if(result.isError && name==='preview_open')throw previewOpenError(JSON.stringify([result.structuredContent,...(result.content??[]).filter(c=>c.type==='text').map(c=>c.text)]));
    if(result.isError)throw Error('T3 工具 '+name+' 未完成，请查看当前标签页。');
    if(result.structuredContent)return result.structuredContent;
    const payloads=(result.content??[]).filter(c=>c.type==='text').flatMap(c=>{try{return [JSON.parse(c.text)];}catch{return [];}});
    return payloads.find(v=>v.thread||v.tabId||v.tabs||Object.hasOwn(v,'value'))??payloads[0]??{};
  };
}
function waitForReply(receipt,scope,signal) {
  return new Promise((resolve,reject)=>{
    let watcher;
    const deadline=Date.now()+15*60000;
    const cancel=()=>finish(signal.reason);
    const fallback=setInterval(check,1000);
    function finish(error,answer) {
      clearInterval(fallback);
      watcher?.close();
      signal.removeEventListener('abort',cancel);
      if(error)reject(error);
      else resolve(answer);
    }
    function check() {
      try {
        signal.throwIfAborted();
        if(stationScope()!==scope)throw Error('本机工位已切换，请重发当前消息。');
        const answer=readReply(receipt,scope);
        if(answer!==null)return finish(null,answer);
        if(Date.now()>=deadline)throw Error('等待 Gemini 保存答复超时。请检查当前 Task 的确认卡和网页回复。');
      } catch(error) {finish(error);}
    }
    signal.addEventListener('abort',cancel,{once:true});
    try {
      watcher=fs.watch(path.join(repliesDir,scope),(_,filename)=>{
        if(!filename || filename===receipt+'.txt')check();
      });
      watcher.on('error',()=>watcher.close());
    } catch { /* The timer also covers filesystems without change notifications. */ }
    check();
  });
}

async function prompt(p) {
  const ctx=sessions.get(p.sessionId);
  if(!ctx || ctx.abort)throw Error('会话不存在或上一轮尚未结束。');
  const tid=process.env.T3CODE_THREAD_ID;
  if(!tid)throw Error('仅支持从 T3 主对话发送。');
  ctx.abort=new AbortController();
  const signal=ctx.abort.signal;
  const startedAt=Date.now();
  let ticket;
  try {
    const history=await ctx.tool('t3_thread_read',{threadId:tid,view:'messages',limit:12,maxCharsPerItem:20000,runLimit:1});
    const runId=history.thread.activeRunId;
    const human=history.items.findLast(i=>i.runId===runId && i.type==='user_message');
    if(!runId||history.thread.delegatedFrom||!human?.text||human.textTruncated||!p.prompt?.some(b=>b.type==='text' && b.text.includes(human.text))) throw Error('仅接收本轮由本人输入的完整 T3 文本。');
    if(p.prompt.some(b=>['image','audio','resource','resource_link'].includes(b.type))) throw Error('此版本支持文本。请在 Gemini 网页选择要共享的附件。');
    const bindingFile=path.join(os.homedir(),'.t3','userdata','careydock-public-gemini','binding.json');
    if(human.text.startsWith('【CareyDock 网页任务 ')){
      if(ctx.data.turns.length)throw Error('派单必须使用独立会话。');
      const registered=readJson(bindingFile);
      if(registered.station==='office-d'&&registered.account==='pro-4')registered.account='pro-4';
      ticket=claimTicket(human.text,tid,registered);
      if(!ticket)throw Error('派单格式错误。');
    }else if(human.createdBy!=='user'||!['web','mobile'].includes(human.creationSource))throw Error('仅接受本人输入或已核对的本机派单。');
    const data=ctx.data;
    if(data.thread && data.thread!==tid)throw Error('会话所属 T3 线程不匹配。');
    data.thread=tid;store(p.sessionId,data);
    const scope=stationScope();
    if ((data.scope||'')!==scope) {delete data.web;data.scope=scope;}
    let turn=data.turns.find(t=>(t.scope||'')===scope && t.message===human.messageId && t.item===human.itemId);
    if(!turn) {
      turn={scope,message:human.messageId,item:human.itemId,prompt:human.text,receipt:newReceipt(scope),sent:false};
      data.turns.push(turn);store(p.sessionId,data);
    }
    if(!turn.sent && !readReply(turn.receipt,scope)) {
      const cfg=readJson((process.env.CAREYDOCK_DATA_DIR?pathToFileURL(path.join(process.env.CAREYDOCK_DATA_DIR,'config.local.json')):new URL('../../_hub/config.local.json',import.meta.url)));
      if(cfg.machineId==='office-d')cfg.primaryAccount='pro-4';
      if (!fs.existsSync(bindingFile)) throw Error('请在本机 CareyDock 面板的「本机工位」下拉框选择工位，完成 Gemini 绑定后重试。');
      const binding=readJson(bindingFile);
      if(cfg.machineId==='office-d' && binding.account==='pro-4')binding.account='pro-4';
      if(binding.station!==cfg.machineId || binding.account!==cfg.primaryAccount || (binding.scope||'')!==scope)throw Error('工位已变更，请在 CareyDock 面板完成新工位的绑定。');
      const accountsFile=new URL('../../_hub/profiles/gemini-quota.local.json',import.meta.url);
      const email=(fs.existsSync(accountsFile) && readJson(accountsFile).accounts?.[cfg.primaryAccount]) || binding.email;
      if(typeof email!=='string'||!email.includes('@'))throw Error('工位未配置 Gemini 账号。');
      const stationTool=async(name,args)=>{
        signal.throwIfAborted();
        if(stationScope()!==scope)throw Error('本机工位已切换，请重发当前消息。');
        if(name==='preview_act'){
          const current=readJson(bindingFile);
          if(current.station!==binding.station||current.profileId!==binding.profileId||current.email!==binding.email||(current.scope||'')!==scope)throw Error('工位或浏览器绑定已变更。');
        }
        const result=await ctx.tool(name,args);
        if(name==='preview_act' && args.action==='press'){turn.sentAt=Date.now();ticket?.report('sent');}
        return result;
      };
      const [app,...aliases]=replyNames(cfg.machineId,binding);
      const prior=data.turns.filter(t=>t!==turn && (t.scope||'')===scope && t.sent);
      const restoredHistory=()=>{
        const pairs=[];
        for (const t of prior) {
          const answer=readReply(t.receipt,scope);
          if(answer!==null) pairs.push({question:t.prompt,answer});
        }
        return pairs.length ? '以下是本 T3 对话此前已经完成的问答，仅供理解上下文，无需重新执行。\n'+JSON.stringify(pairs.slice(-12))+'\n\n当前消息：\n' : '';
      };
      await sendWebTurn({tool:stationTool,profile:binding.profileId,account:email,app,aliases,
        previous:data.web,lastReceipt:prior.at(-1)?.receipt,restoredHistory,text:ticket?.text??human.text,receipt:turn.receipt,signal,persist:(web,sent)=>{data.web=web;turn.sent=sent;store(p.sessionId,data);}});
    }
    const answer=await waitForReply(turn.receipt,scope,signal);
    signal.throwIfAborted();
    if(stationScope()!==scope)throw Error('本机工位已切换，请重发当前消息。');
    closeReceipt(turn.receipt,scope);
    ticket?.report('received',{answer,sentAt:turn.sentAt});
    if(turn.sentAt>=startedAt && !turn.timing) {
      turn.timing={beforeSendMs:turn.sentAt-startedAt,untilReplyMs:Date.now()-turn.sentAt};
      store(p.sessionId,data);
    }
    send({method:'session/update',params:{sessionId:p.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:answer}}}});
    return {stopReason:'end_turn'};
  }catch(e){ticket?.report('failed',{error:String(e.message).slice(0,240)});if(signal.aborted)return {stopReason:'cancelled'}; throw e;}
  finally{ctx.abort=null;}
}
async function dispatch(method,p) {
  if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'CareyDock Gemini Web',version:'1.0.0'},agentCapabilities:{loadSession:true,mcpCapabilities:{http:true}},authMethods:[]};
  if(method==='session/new' || method==='session/load' || method==='session/resume'){
    const fresh=method==='session/new', id=fresh?crypto.randomUUID():p.sessionId;
    if(!/^[a-f0-9-]{36}$/.test(id))throw Error('会话编号无效。');
    const data=fresh?{turns:[]}:sessions.get(id)?.data??readJson(path.join(home,id+'.json'));
    // Persist on first actual message, not transient provider checks.
    sessions.set(id,{data,tool:client(p.mcpServers)});
    return {...(fresh?{sessionId:id}:{}),models:modelInfo};
  }
  if(method==='session/prompt')return prompt(p);
  if(method==='session/cancel'){sessions.get(p.sessionId)?.abort?.abort();return {};}
  if(method==='session/set_model' && p.modelId===model)return {};
  if(method==='authenticate')return {};
  throw Object.assign(Error('Unsupported ACP method'),{code:-32601});
}
readline.createInterface({input:process.stdin}).on('line',line=>{
  let msg;try{msg=JSON.parse(line);}catch{return;}
  dispatch(msg.method,msg.params??{}).then(result=>{if(msg.id!==undefined)send({id:msg.id,result});},
    err=>{if(msg.id!==undefined)send({id:msg.id,error:{code:Number.isInteger(err.code)?err.code:-32000,message:err.message}});});
}).on('close',()=>{for(const ctx of sessions.values())ctx.abort?.abort();});
