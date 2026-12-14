(() => {
  const box = document.getElementById('geminiStationBinding');
  const workbench = document.getElementById('wbLocalStationSelect');
  const notice = box.querySelector('[role=status]');
  const fields = box.querySelector('form');
  const profile = fields.elements.profile, email = fields.elements.email;
  const picker = workbench || box.querySelector('[data-station]');
  const auth = box.querySelector('[data-auth]'), retry = box.querySelector('[data-retry]');
  const edit = box.querySelector('[data-edit]'), secret = box.querySelector('[data-url]');
  const assign=document.createElement('button');
  assign.type='button';
  assign.hidden=true;
  notice.after(assign);
  const copyName=document.createElement('button');
  copyName.type='button';
  copyName.hidden=true;
  secret.before(copyName);
  copyName.onclick=async()=>{
    try {await navigator.clipboard.writeText(local.app);say('已复制名称 '+local.app+'。下方是本机回传地址。');}
    catch {say('请复制名称：'+local.app+'。下方是本机回传地址。');}
  };
  let local, sequence = 0, shownStation;
  const say = text => {notice.textContent = text;};
  const call = async (action, values={}) => {
    const res = await fetch('/api/gemini/station-binding',{method:'POST',headers:{'Content-Type':'application/json','X-CareyDock-Binding':'1'},
      body:JSON.stringify({action,station:local?.station,...values}),cache:'no-store',signal:AbortSignal.timeout(10000)});
    const data = await res.json();
    if (!res.ok) throw Error(data.error || '工位配置暂不可用。');
    return data;
  };
  const hide = () => {
    for (const el of [fields,auth,retry,edit,secret,assign,copyName]) el.hidden=true;
    secret.value='';
  };
  function configure() {
    fields.hidden=false;

    profile.replaceChildren(new Option('选择已登录的专用配置',''),...local.profiles.map(p=>new Option(p.name,p.id)));
    profile.value=local.profileId;
    email.value=local.email; email.readOnly=local.fixedEmail;
    fields.querySelector('[type=submit]').disabled=!local.profiles.length;
    say(local.station==='office-d'&&!local.bound?'工位 C · Gemini 待开通。请先在 T3 建立专用浏览器配置，登录后填写新邮箱，原 Codex 保留。':!local.profiles.length ? '请先在 T3 浏览器中建立本工位专用配置，再重新打开面板。'
      : local.fixedEmail ? '下方是 '+local.account+' 的预设邮箱。请选择右上角 Gemini 头像显示该邮箱的浏览器配置。'
      : '请核对 '+local.account+' 的专用浏览器配置，并填写该配置登录的完整 Google 邮箱。');
  }
  async function watch(result, seq) {
    for(let i=0; seq===sequence; i++) {
      edit.hidden=false;
      if(result.ready) {auth.hidden=false; say('已绑定 '+local.account+' · '+local.app+' 已就绪'); return;}
      if(!result.starting || i>=150) {retry.hidden=false; say(result.error || '工位已绑定，可启动回传服务。'); return;}
      say('已绑定 '+local.account+'，正在启动回传服务…');
      await new Promise(resolve=>setTimeout(resolve,1500));
      if(seq!==sequence)return;
      result=await call('status');
    }
  }
  async function show(intent) {
    const seq=++sequence;
    shownStation=picker.value;
    hide();
    try {
      const settings=await call('settings');
      if(seq!==sequence)return;
      local=settings;
      const names=local.stations;
      if(!workbench && !picker.options.length) {
        picker.add(new Option('选择本机工位',''));
        for (const [id,name] of Object.entries(names)) picker.add(new Option(name.join(' · '),id));
        picker.value=local.bound || local.scope || !local.eligible ? local.station : '';
      }
      if(!picker.value) {say('请选择这台电脑的工位。'); return;}
      if(picker.value!==local.station) {
        if(!Object.hasOwn(names,picker.value)){say('请选择列表中的本机工位。');return;}
        say('当前登记为 '+(names[local.station]?.join(' · ')||local.station)+'。确认后会在这台电脑切换工位和对应账号。');
        assign.textContent='确认设为'+names[picker.value].join(' · ');
        assign.hidden=false;
        return;
      }
      if(!local.eligible) {say('该工位未配置 Gemini 专用账号。');return;}
      if(intent==='edit' || (!local.bound && (!local.profileId || !local.email))) {configure();return;}
      const action = intent==='select' ? (local.bound?'start':'bind') : 'status';
      if(!local.bound && action==='status') {configure();return;}
      const result=await call(action,{profileId:local.profileId,email:local.email});
      await watch(result,seq);
    } catch(e){if(seq===sequence){say(e.message);retry.hidden=false;}}
  }
  fields.addEventListener('submit',async e=>{
    e.preventDefault();
    const seq=++sequence;
    const values={profileId:profile.value,email:email.value};
    hide();
    try {const result=await call('bind',values);if(seq===sequence){local={...local,...values,bound:true};await watch(result,seq);}}
    catch(error){if(seq===sequence){configure();say(error.message);}}
  });
  picker.addEventListener('change',()=>void show('select'));
  assign.onclick=async()=>{
    const target=picker.value, seq=++sequence;
    hide(); picker.disabled=true;
    try {
      const result=await call('assign',{station:target,previous:local.station,previousScope:local.scope,confirmed:true});
      try {
        localStorage.setItem('careydock_wb_local_station',target);
        localStorage.setItem('careydock_primary_account',result.account);
      } catch {}
      if(seq===sequence) void show('select');
    } catch(error) {say(error.message);retry.hidden=false;}
    finally {picker.disabled=false;}
  };
  retry.onclick=()=>void show('select');
  edit.onclick=()=>void show('edit');
  auth.onclick=async()=>{
    const seq=sequence;
    try {
      const {url}=await call('authorize');
      if(seq!==sequence)return;
      secret.hidden=false;secret.value=url;secret.select();
      copyName.textContent='复制名称 '+local.app;copyName.hidden=false;
      let copied=false;
      try {await navigator.clipboard.writeText(url);copied=true;} catch {}
      if(seq!==sequence)return;
      const dest='https://gemini.google.com/apps?hl=en';
      if(window.parent!==window) window.parent.postMessage({type:'careydock:open-bound-account-url',url:dest,accountId:local.profileId},'*');
      say((copied?'回传地址已复制。':'请复制下方回传地址。')+'在所选 T3 浏览器配置中打开 gemini.google.com/apps，选 Custom，名称填 '+local.app+'，粘贴地址后点 Connect。');
    } catch(error){if(seq===sequence)say(error.message);}
  };
  if(!['127.0.0.1','localhost','[::1]'].includes(location.hostname)){box.hidden=true;return;}
  if(workbench) new MutationObserver(()=>{if(picker.value!==shownStation)void show('init');}).observe(picker,{childList:true});
  void show('init');
})();
