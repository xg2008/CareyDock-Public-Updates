// This function runs only at the desktop composer's manual send entry point.
// Only local routing IDs are exchanged. The prompt stays in T3 until the relay is claimed.
export async function routeComposer(request){
  try {
    const {environmentId,input}=request;
    const {threadId,modelSelection:chosen,message}=input;
    const text=message?.text||'';
    if(!threadId||!chosen||message?.role!=='user'||!text.trim()||
       location.protocol!=='t3code:'||!globalThis.__cdDesktopPreview?.(environmentId)||
       input.dispatchMode==='queue'||input.dispatchMode==='steer'||input.sourceProposedPlan||
       message.attachments?.length||message.context?.records?.length||
       /^\s*\/|(?:不用|不要|禁用|跳过|退出|关闭|不使用)\s*(?:使用)?\s*careydock|仅本地|不要转发|禁止转发|不外传|不要发给/i.test(text))return request;
    const key='careydock:relay:v1:'+environmentId+':'+threadId;
    const held=JSON.parse(localStorage.getItem(key)||'null');
    const relay={instanceId:'codex',model:'gpt-6.3-astra'};
    const ours=held&&chosen.instanceId===relay.instanceId&&chosen.model===relay.model;
    if(held&&!ours&&chosen.instanceId!==held.original?.instanceId)localStorage.removeItem(key);
    if(!ours&&chosen.instanceId==='codex')return request;
    const original=ours?held.original.instanceId:chosen.instanceId;
    const response=await fetch('http://127.0.0.1:4399/api/dispatch-policy',{method:'POST',cache:'no-store',signal:AbortSignal.timeout(1200),
      body:JSON.stringify({environmentId,messageId:message.messageId,threadId,original})});
    if(!response.ok)return request;
    const p=await response.json();
    if(!p.primary||!p.station||!['antigravity','relay'].includes(p.mode))return request;
    let target;
    if(ours){
      if(held.station!==p.station||held.original?.instanceId!==p.primary||p.mode!=='antigravity')return request;
      target=held.original;
      localStorage.removeItem(key);
    }else{
      if(p.primary!==chosen.instanceId||p.mode!=='relay'||!p.canRelay)return request;
      localStorage.setItem(key,JSON.stringify({original:chosen,station:p.station}));
      target=relay;
    }
    const result={...input,modelSelection:target};
    if(input.bootstrap?.createThread)result.bootstrap={...input.bootstrap,createThread:{...input.bootstrap.createThread,modelSelection:target}};
    return {...request,input:result};
  }catch{return request}
}