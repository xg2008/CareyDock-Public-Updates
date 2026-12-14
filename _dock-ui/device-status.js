(()=>{
  const summary=document.querySelector('#cd-device-state'),content=document.querySelector('#cd-devices'),toggle=document.querySelector('#cd-health');
  if(!summary||!content)return;
  const row=(label,value)=>{
    const r=document.createElement('div'),b=document.createElement('strong'),s=document.createElement('span');
    r.style.cssText='display:flex;gap:8px;justify-content:space-between;padding:4px 0;flex-wrap:wrap';
    b.textContent=label;s.textContent=value;r.append(b,s);content.append(r);
  };
  let labels={};
  async function refresh(action='status'){
    try{
      const req=await fetch('/api/planner',{method:'POST',headers:{'Content-Type':'application/json','X-CareyDock-Plan':'1'},body:JSON.stringify({action}),signal:AbortSignal.timeout(7000)});
      if(!req.ok)throw Error('请用本机面板查看');
      const h=await req.json();
      if(!Object.keys(labels).length)labels=await (await fetch('/station-names.json')).json();
      const issue=h.readError||(!h.ready&&h.service!=='未启用'?h.service:'');
      summary.textContent=(issue?'● ':'✓ ')+(labels[h.station]?.[0]||h.station)+' · '+h.version+' · '+(issue||'服务正常')+(h.count?' · '+h.count+' 项待确认':'');
      summary.style.color=issue?'#cb8220':'inherit';
      content.replaceChildren();
      row('本机回传',h.service);row('CareyDock 更新','手动更新公开包');
      row('计划提醒',h.readError||'按设置读取本机计划');
      if(/^office-[abcd]$/.test(h.station)){
        row('Gemini',h.ready?'本机独立绑定':'待专用账号绑定');
        row('GPT / Codex',h.codex?'入口已配置 · 以本人登录为准':'待配置');
        row('订阅','同一账号多设备仅计一份额度');
      }
      if(h.distribution){
        const {runs,web,budgets,control}=h.distribution;
        if(control)row('今日分工',control.relayOnly?'Gemini 网页作答 · GPT 仅转发':'反重力主控 · Gemini 网页优先');
        if(control?.webBlock)row('网页通道',control.webBlock);
        if(web.legacy)row('旧待办',web.legacy+' 项，未自动重发');
        row('今日完成轮次',runs?'反重力 '+runs.antigravity+' · 网页 '+runs.web+' · Codex '+runs.codex:'暂不可读');
        row('网页派单','待发 '+web.queued+' · 等回传 '+web.waiting+' · 今日回传 '+web.completed+' · 异常 '+web.failed);
        if(web.issue)row('最近异常',web.issue);
        for(const b of budgets){
          row(b.account,b.limit?'本机估计 '+b.used+' / '+b.limit+'% · 账号观测 '+b.accountUsed+'%':'工作日暂停自动派单');
          if(b.limit)row(b.pace?'8 小时 · 参考每小时 '+b.pace+'%':'反重力',b.reason);
        }
      }
      const devices=(typeof currentState!=='undefined'?currentState?.machines:null)||[];
      for(const m of devices){
        const name=labels[m.id]?.[0]||m.id;
        row(name,m.id===h.station?'本机 · '+h.version:m.status==='online'?'最近在线':'暂无近期心跳');
      }
      const refreshBtn=document.createElement('button');refreshBtn.textContent='重新检查';refreshBtn.type='button';refreshBtn.onclick=()=>refresh('refresh');content.append(refreshBtn);
    }catch{summary.textContent='设备状态暂不可用 · 点此重试'}
  }
  toggle.addEventListener('toggle',()=>{if(toggle.open)refresh()});
  refresh();setInterval(()=>{if(!document.hidden)refresh()},45000);
})();
