(()=>{
  if(typeof document==='undefined'||document.getElementById('careydock-inbox-frame'))return;
  const base=location.hostname==='127.0.0.1'&&location.pathname.startsWith('/workbench')?location.origin:'http://127.0.0.1:4399';
  const f=document.createElement('iframe');
  f.title='CareyDock 今日计划提醒';f.id='careydock-inbox-frame';
  f.style.cssText='visibility:hidden;pointer-events:none;position:fixed;z-index:2147483500;top:52px;right:16px;width:min(365px,calc(100vw - 32px));height:245px;border:0;border-radius:16px;box-shadow:0 12px 35px #0003;background:transparent;color-scheme:light dark;-webkit-app-region:no-drag';
  let seen=0;
  window.addEventListener('message',e=>{
    if(e.source!==f.contentWindow||e.origin!==base||e.data?.source!=='careydock-planner')return;
    seen=Date.now();
    if(e.data.action==='unbound'){window.alert('请先在 CareyDock 确认本机 Gemini 绑定和回传状态。');return}
    if(e.data.accepted)window.dispatchEvent(new Event('careydock-work-added'));
    if(Number.isFinite(e.data.height)){
      f.style.height=Math.min(340,Math.max(210,e.data.height+2))+'px';
      f.style.visibility=e.data.height?'visible':'hidden';f.style.pointerEvents=e.data.height?'auto':'none';
    }
  });
  function attach(){if(!document.body)return;f.src=base+'/inbox.html';document.body.appendChild(f);seen=Date.now()}
  if(document.body)attach();else document.addEventListener('DOMContentLoaded',attach,{once:true});
  setInterval(()=>{if(!document.hidden&&Date.now()-seen>65000)attach()},30000);
})();
