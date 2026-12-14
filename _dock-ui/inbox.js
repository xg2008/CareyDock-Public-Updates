(()=>{
  // CareyDock preloads this reminder frame on desktop startup even with the panel closed.
  if (parent!==window && ['127.0.0.1','localhost','[::1]'].includes(location.hostname)) {
    const check = async () => {
      try {
        const r=await fetch('/api/update/personal',{method:'POST',cache:'no-store',
          headers:{'X-CareyDock-Update':'1','X-CareyDock-Trigger':'startup'},signal:AbortSignal.timeout(6000)});
        if(r.status===409) setTimeout(check,60000);
      } catch { /* The visible panel also checks on load. */ }
    };
    void check();
  }
  const el=id=>document.getElementById(id);
  let current=null,star=3,busy=false;
  function notify(data){if(parent!==window)parent.postMessage({source:'careydock-planner',...data},'*')}
  function paint(){
    [...el('stars').children].forEach((b,i)=>{b.className=i<star?'on':'';b.textContent=i<star?'★':'☆';b.setAttribute('aria-pressed',i+1===star)});
    el('info').textContent=star+' 星 · '+(star>=4?'优先安排本项目，同工位低星任务可顺延。':star<=2?'工时紧张时减少今天的投入，保留剩余工作。':'本机按星级排期，正在执行和锁定时段不变。');
  }
  for(let i=1;i<=5;i++){
    const b=document.createElement('button');b.title=i+' 星';b.setAttribute('aria-label',b.title);b.onclick=()=>{star=i;paint()};el('stars').append(b);
  }
  window.addEventListener('message',async e=>{
    if(e.source!==parent||parent===window||(e.origin!=='t3code://app'&&!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(e.origin)))return;
    if(!['open-bound','warm-bound'].includes(e.data?.action))return;
    try{
      const r=await fetch('/api/planner',{method:'POST',headers:{'X-CareyDock-Plan':'1','Content-Type':'application/json'},body:JSON.stringify({action:'status'})});
      const data=await r.json();
      if(r.ok&&data.ready&&data.profile)e.source.postMessage({source:'careydock-planner',profile:data.profile,action:e.data.action},e.origin);
      else if(e.data.action==='open-bound')e.source.postMessage({source:'careydock-planner',action:'unbound'},e.origin);
    }catch{}
  });
  async function request(action='status'){
    if(busy)return;
    busy=true;el('ok').disabled=true;
    try{
      const args=action==='status'?{action}:{action,id:current.proposal.id,station:current.station,date:current.date,title:el('title').value.trim(),stars:star,minutes:Number(el('mins').value)};
      const r=await fetch('/api/planner',{method:'POST',headers:{'X-CareyDock-Plan':'1','Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(4500)});
      const data=await r.json();
      if(!r.ok)throw Error(data.error||'请稍后重试');
      if(action==='accept')notify({accepted:true});
      const q=data.proposal;
      if(q&&q.id!==current?.proposal?.id){
        star=q.stars;el('title').value=q.title;el('mins').value='60';el('error').textContent='';
        el('project').textContent=q.project||'计划外工作';el('project').title=q.project;
        el('heading').textContent='加入今天的工作计划？'+(data.count>1?' ('+data.count+')':'');paint();
      }
      current=data;el('card').hidden=!q;
      notify({height:q?el('card').offsetHeight||238:0,ready:true});
    }catch(e){el('error').textContent=e.message;notify({height:el('card').offsetHeight})}
    finally{busy=false;el('ok').disabled=false}
  }
  for(const b of document.querySelectorAll('[data-action]'))b.onclick=()=>request(b.dataset.action);
  request();setInterval(()=>{if(!document.hidden||window!==parent)request()},4500);
})();
