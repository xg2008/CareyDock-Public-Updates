(() => {
  const open = document.querySelector('[data-handoff-open]');
  if (!open) return;
  const panel = document.createElement('dialog');
  panel.id = 'handoff';
  panel.setAttribute('aria-labelledby','handoff-title');
  panel.innerHTML = `
    <header><strong id="handoff-title">项目交接</strong><button data-close aria-label="关闭">✕</button></header>
    <small data-source></small>
    <div data-form hidden>
      <nav><button data-save>保存交接</button><button data-receive>接收项目</button></nav>
      <div data-send>
        <label for="ho-thread">选择对话</label>
        <input type="search" id="ho-search" aria-label="按标题搜索对话" placeholder="搜索对话或项目" autocomplete="off">
        <select id="ho-thread"></select>
        <label class="check"><input id="ho-all" type="checkbox">交接整个项目的全部对话</label>
        <div data-project hidden><label for="ho-project">T3 项目</label><select id="ho-project"></select></div>
        <small data-path></small>
        <label class="check"><input id="ho-files" type="checkbox" checked>同时保存项目文件</label>
        <small data-scope></small>
        <label for="ho-target">接收主机</label><select id="ho-target"></select>
      </div>
      <section class="summary">
        <div class="row between"><b data-location-title>保存位置</b><button data-change>更改</button></div>
        <small data-destination></small>
        <div data-custom hidden>
          <label for="ho-location">交接盘或共享文件夹</label>
          <div class="row"><input id="ho-location"><button data-pick="location">选择</button></div>
          <button data-default>使用本机默认位置</button>
        </div>
      </section>
      <small data-hint></small>
      <div data-options>
        <label for="ho-note">交接备注（可选）</label>
        <textarea rows="2" maxlength="4000" id="ho-note" placeholder="记录做到哪一步，接下来做什么"></textarea>
        <label class="check"><input id="ho-power" type="checkbox">上传并校验成功后关闭本机</label>
        <small data-warning hidden>请先保存其他应用的工作。Google Drive 全部上传至云端并校验通过后，才会开始 60 秒关机倒计时，期间可随时取消。</small>
      </div>
      <div data-inbox hidden>
        <button data-list>查找发给本机的版本</button>
        <label for="ho-version">交接版本</label><select id="ho-version"></select>
        <label for="ho-output">还原到</label>
        <div class="row"><input id="ho-output" placeholder="选择已有的父目录"><button data-pick="output">选择</button></div>
        <small>自动新建还原目录，对话和附件保存在「对话」文件夹中。</small>
      </div>
      <button data-start class="primary">保存交接</button>
      <section data-ask class="summary" hidden>
        <p data-confirm-message></p>
        <div class="row"><button data-back>返回</button><button data-confirm class="danger">确认保存并关机</button></div>
      </section>
    </div>
    <section class="summary" data-summary hidden>
      <div class="row between"><b data-phase role="status"></b><b data-percent></b></div>
      <progress max="100" value="0" aria-label="交接进度"></progress>
      <small data-detail></small>
      <p data-result></p>
      <button data-cancel class="abort" hidden>取消交接</button>
      <button data-again class="primary" hidden>返回</button>
    </section>
    <p data-error class="danger" role="alert"></p>`;
  document.body.append(panel);
  const el = key => panel.querySelector('[data-'+key+']');
  const field = name => panel.querySelector('#ho-'+name);
  const power = field('power');
  const locationField = field('location');
  const versions = field('version');
  const all = field('all');
  const thread = field('thread');
  const project = field('project');
  const target = field('target');
  let settings, job, receiving = false, polling = false, submitting = false;
  const nameOf = id => settings?.targets.find(item=>item.id===id)?.name || '本机';
  const active = state => ['working','countdown','checking','cancelling','shutdown'].includes(state);
  const showError = error => { el('error').textContent = error.message; };
  async function request(action, params={}) {
    const response = await fetch('/api/handoff',{
      method:'POST',headers:{'Content-Type':'application/json','X-CareyDock-Handoff':'1'},
      body:JSON.stringify({action,...params}),signal:AbortSignal.timeout(action==='pick'?305000:60000)
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || '交接服务暂不可用');
    return data;
  }

  function updateLocation() {
    const base = locationField.value.trim();
    const station = receiving ? settings.source : target.value;
    const drive = Boolean(settings.driveLocation && base === settings.driveLocation);
    const local = !drive && base === (settings.homeLocation || settings.defaultLocation);
    el('location-title').textContent = receiving
      ? (drive ? '接收位置 · Google Drive' : '接收位置')
      : drive ? '保存位置 · Google Drive' : local ? '保存位置 · 本机' : '保存位置';
    el('destination').textContent = base ? [base.replace(/[\\/]+$/,''),'CareyDock交接',station && nameOf(station)]
      .filter(Boolean).join(settings.separator) : '请指定有效的位置';
    el('hint').textContent = receiving
      ? (drive ? '默认从 Google Drive 查找发给本机的最新交接版本。' : '查找交接包时，请选包含「CareyDock交接」的上级目录。')
      : drive ? '默认通过 Google Drive 跨机同步（全工位共用去重文件池，仅保留最新 1 份，未改动文件免重复上传；全部上传云端确认后才算完成并允许关机）。'
      : local ? '仅保存到本机（同一项目仅保留最新 1 份）。跨电脑交接时，点「更改」选择 Google Drive、共享盘或移动硬盘。'
      : '保存成功后会记住这台接收主机对应的位置（同一项目仅保留最新 1 份，自动清理旧备份）。';
    el('default').textContent = settings.driveLocation ? '使用 Google Drive 默认位置' : '使用本机默认位置';
  }
  function fillLocation() {
    const key = receiving ? 'inbox' : target.value;
    locationField.value = settings.paths[key] || settings.defaultLocation;
    el('custom').hidden = true;
    versions.replaceChildren();
    updateLocation();
  }
  function updateSelection() {
    const selected = settings.threads.find(t=>t.id===thread.value);
    if (!all.checked && selected) project.value = selected.projectId;
    const item = settings.projects.find(p=>p.id===project.value);
    const root = all.checked ? item?.root : selected?.root;
    el('path').textContent = root ? '所属项目 · '+item.title+' ｜ '+root : settings.warning || '请选择对话';
    el('scope').textContent = field('files').checked ?
      '会复制上方整个工作目录，跳过 Git 元数据、链接和常见密钥文件。' : '仅保存对话、工具记录、计划和消息附件。';
  }
  function filterThreads() {
    const query = field('search').value.trim().toLowerCase();
    const matches = settings.threads.filter(t=>(t.title+' '+settings.projects.find(p=>p.id===t.projectId)?.title).toLowerCase().includes(query));
    const previous = thread.value;
    thread.replaceChildren(...matches.map(t=>new Option((t.title || '未命名对话')+' · '+new Date(t.updated).toLocaleString(),t.id)));
    if (matches.some(t=>t.id===previous)) thread.value=previous;
    if (!matches.length) thread.add(new Option('没有匹配的对话',''));
    updateSelection();
    updateStart();
  }
  function updateStart() {
    el('ask').hidden = true;
    el('start').hidden = false;
    el('warning').hidden = !power.checked;
    el('start').textContent = receiving ? '校验并还原' : power.checked ? '保存并关机' :
      (settings.driveLocation && locationField.value.trim()===settings.driveLocation) ? '保存到 Google Drive' :
      locationField.value.trim()===(settings.homeLocation || settings.defaultLocation) ? '保存到本机' : '保存交接';
    el('start').disabled = submitting || !locationField.value.trim() ||
      (receiving ? !versions.value || !field('output').value.trim() : !(all.checked ? project.value : thread.value) || !target.value);
  }
  function mode(receive) {
    receiving = receive;
    el('send').hidden = el('options').hidden = receive;
    el('inbox').hidden = !receive;
    el('save').setAttribute('aria-pressed',String(!receive));
    el('receive').setAttribute('aria-pressed',String(receive));
    fillLocation();
    el('error').textContent = '';
    power.checked = false;
    updateStart();
  }
  function showForm() {
    el('summary').hidden = true;
    el('form').hidden = false;
    versions.replaceChildren();
    mode(receiving);
  }
  function render(next) {
    job = next;
    const running = active(job.state);
    const remaining = Math.max(0,Math.ceil((job.deadline-Date.now())/1000));
    const time = job.state==='countdown' ? remaining+' 秒后关机' : '';
    open.toggleAttribute('data-active',running);
    open.textContent = running ? '项目交接 · '+(time || job.percent+'%') : '项目交接';
    if (job.state==='idle') return;
    el('form').hidden = true;
    el('summary').hidden = false;
    el('phase').textContent = time || job.phase;
    el('percent').textContent = job.percent+'%';
    panel.querySelector('progress').value = job.percent;
    el('detail').textContent = job.name || (job.shutdown ? '全部上传并校验成功后才会进入关机倒计时，可在下方取消。' : '');
    el('cancel').hidden = !['working','checking','countdown'].includes(job.state);
    el('cancel').textContent = job.result ? '取消关机' : '取消交接';
    el('again').hidden = running;
    const r = job.result;
    if (r && settings) {
      if (job.action==='save') settings.paths[job.target]=r.path;
      else { settings.paths.inbox=locationField.value; settings.paths.output=field('output').value; }
    }
    el('result').textContent = r ? [r.title,
      job.action==='save'
        ? (r.skippedDuplicate ? '已是最新备份（免重复上传）' : r.cloudVerified ? '已为'+nameOf(job.target)+'上传至 Google Drive 云端' : '已为'+nameOf(job.target)+'保存')
        : '已还原',
      r.threads+' 条对话',r.messages+' 条消息',r.count+' 个文件',
      r.reused ? '复用 '+r.reused+' 个未变动文件' : '',
      r.prunedVersions ? '已清理 '+r.prunedVersions+' 份旧备份' : '',
      r.folder || r.path,r.warning].filter(Boolean).join(' · ') : '';
    if (running) void follow();
  }
  async function follow() {
    if (polling) return;
    polling = true;
    try {
      while (active(job.state)) {
        await new Promise(resolve=>setTimeout(resolve,650));
        if (!active(job.state)) break;
        try {
          const previous = job;
          const current = await request('status');
          if (previous!==job) continue;
          if (current.state==='idle') {
            render({...job,state:'error',phase:'交接服务已重启，请检查版本后重试。',shutdown:false});
          } else render(current);
          el('error').textContent = '';
        } catch (error) {
          showError(error);
          await new Promise(resolve=>setTimeout(resolve,1800));
        }
      }
    } finally { polling=false; }
  }

  async function initialize() {
    settings = await request('init');
    el('source').textContent = '本机 · '+nameOf(settings.source);
    for (const button of panel.querySelectorAll('[data-pick]')) button.hidden = !settings.windows;
    power.closest('label').hidden = !settings.windows;
    field('project').replaceChildren(...settings.projects.map(p=>new Option(p.title+' · '+p.threads+' 条对话',p.id)));
    field('target').replaceChildren(new Option('选择接收主机',''),
      ...settings.targets.filter(t=>t.id!==settings.source).map(t=>new Option(t.name,t.id)));
    field('output').value=settings.paths.output || settings.homeLocation || settings.defaultLocation;
    field('search').value='';
    all.checked=false;
    all.onchange();
    filterThreads();
    if (settings.job.state!=='idle') render(settings.job);
    else showForm();
  }
  open.onclick = async () => {
    if (!panel.open) panel.showModal();
    el('error').textContent = '';
    try { await initialize(); } catch (e) { showError(e); }
  };
  el('close').onclick = () => panel.close();
  el('save').onclick = () => mode(false);
  el('receive').onclick = () => mode(true);
  el('again').onclick = showForm;
  panel.oninput = updateStart;
  panel.onchange = updateStart;
  all.onchange = () => {
    el('project').hidden=!all.checked;
    thread.hidden=field('search').hidden=all.checked;
    panel.querySelector('label[for="ho-thread"]').hidden=all.checked;
    updateSelection();
  };
  field('search').oninput=filterThreads;
  thread.onchange=project.onchange=field('files').onchange=updateSelection;
  target.onchange=fillLocation;
  el('change').onclick=()=>{el('custom').hidden=!el('custom').hidden;};
  el('default').onclick=()=>{
    locationField.value=settings.defaultLocation;
    locationField.dispatchEvent(new Event('input',{bubbles:true}));
    el('custom').hidden=true;
  };
  locationField.oninput = () => {versions.replaceChildren();updateLocation();};
  for (const button of panel.querySelectorAll('[data-pick]')) {
    button.onclick = async () => {
      button.disabled = true;
      try {
        const picked = await request('pick');
        if (picked.path) {
          const input = field(button.dataset.pick);
          input.value = picked.path;
          input.dispatchEvent(new Event('input',{bubbles:true}));
          el('error').textContent = '';
        }
      } catch(e) { showError(e); }
      finally { button.disabled = false; }
    };
  }
  el('list').onclick = async () => {
    const location=locationField.value.trim();
    versions.replaceChildren();
    el('list').disabled=true;
    updateStart();
    try {
      el('error').textContent='正在查找…';
      const entries=await request('list',{location});
      if (location!==locationField.value.trim()) return;
      el('error').textContent=entries.length ? '' : '目录中没有发给'+nameOf(settings.source)+'的交接版本。';
      for (const entry of entries) {
        versions.add(new Option([entry.title,new Date(entry.created).toLocaleString(),nameOf(entry.source),entry.threads+' 条对话',entry.includeFiles?'含项目文件':'仅对话'].join(' · '),entry.id));
      }
    } catch (e) { showError(e); }
    finally { el('list').disabled=false; updateStart(); }
  };
  el('start').onclick = () => {
    if (receiving || !power.checked) return submit();
    el('confirm-message').textContent = '请确认其他工作已保存。全部文件上传至云端并校验通过 60 秒后，才会关闭「'+nameOf(settings.source)+'」这台电脑。';
    el('start').hidden = true;
    el('ask').hidden = false;
    el('confirm').scrollIntoView({block:'nearest'});
  };
  el('back').onclick = updateStart;
  el('confirm').onclick = () => submit();
  async function submit() {
    if (submitting) return;
    const shutdown = !receiving && power.checked;
    if (shutdown && el('ask').hidden) return;
    submitting=true;
    updateStart();
    try {
      el('error').textContent='';
      const next = await request(receiving?'restore':'save',{
        location:locationField.value.trim(),projectId:project.value,target:target.value,
        threadId:all.checked ? null : thread.value,includeFiles:field('files').checked,
        note:field('note').value,version:versions.value,output:field('output').value.trim(),
        shutdown,confirmStation:shutdown?settings.source:null
      });
      power.checked=false;
      field('note').value='';
      render(next);
    } catch (e) { showError(e); }
    finally { submitting=false; updateStart(); }
  }
  el('cancel').onclick = async () => {
    try { render(await request('cancel',{id:job.id})); }
    catch (e) { showError(e); }
  };
  request('status').then(current=>{
    if (!panel.open && active(current.state)) render(current);
  }).catch(()=>{});
})();
