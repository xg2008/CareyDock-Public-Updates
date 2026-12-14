const API_BASE = window.location.origin;
const $ = (sel) => document.querySelector(sel);

const STATION_STORAGE_KEY = 'careydock_wb_local_station';

let wbState = null;
let selectedDate = null;
let localStationId = null; // 本机选定工位（所有操作与提醒围绕此工位展开）
let othersExpanded = false; // 其他工位默认用下拉按钮隐藏
let activeCheckpointReport = null;
let forceComposerOpen = false;
let toastTimer = null;
let dispatchContext = null;
let powerGuardInfo = null;
let deliverableAuditMap = new Map();
let lastWeeklyMarkdown = '';

const SLOT_LABELS = {
  morning: '上午 09:00–12:00',
  afternoon: '下午 13:00–18:00',
  buffer: '待顺延 / 收尾',
  overnight: '夜班 18:00+ AI接力'
};

const SLOT_ORDER = ['morning', 'afternoon', 'buffer', 'overnight'];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg) {
  const el = $('#wbToast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

async function api(path, body = null) {
  const opts = body
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }
    : { method: 'GET' };
  const res = await fetch(`${API_BASE}${path}`, opts);
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function shiftDate(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function applyTheme(theme) {
  const resolved = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', resolved);
  localStorage.setItem('careydock_wb_theme', resolved);
}

function initTheme() {
  const saved = localStorage.getItem('careydock_wb_theme') || localStorage.getItem('careydock_theme');
  if (saved === 'light' || saved === 'dark') {
    applyTheme(saved);
  } else {
    const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    applyTheme(prefersLight ? 'light' : 'dark');
  }
}

function startClock() {
  const update = () => {
    const now = new Date();
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    const el = $('#wbClock');
    if (el) el.textContent = `${h}:${m}:${s}`;
  };
  update();
  setInterval(update, 1000);
}

function getWorkstationList(s) {
  const order = ['office-b', 'office-c', 'office-d', 'office-a', 'home-main', 'hub-macmini'];
  const list = (s?.machines || []).filter((m) => m.id !== 'laptop-show');
  return list.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

let stationLabels={};
function stationEnglish(id) { return stationLabels[id]?.[1] || ''; }
function getStationShortName(m) {
  if (!m) return '';
  if (stationLabels[m.id]) return stationLabels[m.id][0];
  return String(m.name || m.id).split(/[（(]/)[0].trim() || m.id;
}

function getStationNameById(id) {
  const m = (wbState?.machines || []).find((x) => x.id === id);
  return m ? getStationShortName(m) : id;
}

function computeLocalStats(items) {
  const total = items.length;
  const cancelled = items.filter((i) => i.status === 'cancelled').length;
  const delayed = items.filter((i) => i.status === 'delayed').length;
  const active = items.filter((i) => i.status !== 'cancelled');
  const done = active.filter((i) => i.status === 'done').length;
  const unfinished = active.length - done;
  const morning = active.filter((i) => i.slot === 'morning');
  const morningDone = morning.filter((i) => i.status === 'done').length;
  const afternoon = active.filter((i) => i.slot === 'afternoon' || i.slot === 'buffer');
  const afternoonDone = afternoon.filter((i) => i.status === 'done').length;
  const overnightApproved = active.filter((i) => i.status !== 'done' && i.overnightApproved).length;
  const completionPct = active.length > 0 ? Math.round((done / active.length) * 100) : 0;
  return {
    total,
    activeTotal: active.length,
    done,
    delayed,
    cancelled,
    unfinished,
    morningTotal: morning.length,
    morningDone,
    afternoonTotal: afternoon.length,
    afternoonDone,
    overnightApproved,
    completionPct
  };
}

function getBucketQuota(bucketId, accountId, channel) {
  const buckets = wbState?.buckets || [];
  return (
    buckets.find((b) => b.id === bucketId) ||
    buckets.find((b) => b.accountId === accountId && b.channel === channel) ||
    buckets.find((b) => b.accountId === accountId) ||
    null
  );
}

async function fetchWorkbench() {

  const params = new URLSearchParams();
  if (selectedDate) params.set('date', selectedDate);
  params.set('machineId', 'all');
  let data = await api(`/api/workbench?${params.toString()}`);


  // Keep an empty today visible so new conversation work is not filed under yesterday.
  if (!selectedDate) selectedDate = data.date;
  if (!localStationId) {
    const urlStation = new URLSearchParams(window.location.search).get('machine');
    const savedStation = localStorage.getItem(STATION_STORAGE_KEY);
    localStationId = data.localMachineId || urlStation || savedStation || 'office-b';
  }

  wbState = data;
  if (!activeCheckpointReport && data.reminderLog?.length) {
    const match =
      data.reminderLog.find((r) => r.date === data.date && r.machineId === localStationId) ||
      data.reminderLog.find((r) => r.date === data.date);
    if (match) activeCheckpointReport = match;
  }
  // 并行刷新目录产物巡检（轻量，不阻塞主渲染）
  api(`/api/workbench/audit-deliverables?date=${encodeURIComponent(data.date)}&machineId=${encodeURIComponent(localStationId)}`)
    .then((audit) => {
      deliverableAuditMap = new Map((audit?.items || []).map((x) => [x.taskId, x]));
      renderPrimaryStationCard(getWorkstationList(wbState));
    })
    .catch(() => {});
  if (!powerGuardInfo) {
    api('/api/workbench/power-guard')
      .then((pg) => {
        powerGuardInfo = pg;
        renderAside();
      })
      .catch(() => {});
  }
  renderAll();
}

function setLocalStation(machineId) {
  localStationId = machineId;
  try {
    localStorage.setItem(STATION_STORAGE_KEY, machineId);
  } catch {}
  activeCheckpointReport =
    (wbState?.reminderLog || []).find((r) => r.date === wbState?.date && r.machineId === localStationId) || null;
  toast(`已切换本机工位为：${getStationNameById(machineId)}`);
  renderAll();
}

function renderAll() {
  if (!wbState) return;
  const s = wbState;

  $('#wbDateInput').value = s.date;
  $('#chkWindowsToast').checked = Boolean(s.settings?.windowsToastEnabled);

  const stations = getWorkstationList(s);
  if (!stations.some((m) => m.id === localStationId) && stations.length > 0) {
    localStationId = stations[0].id;
  }

  // Sync pill text
  const syncEl = $('#wbSyncPill');
  if (s.plan?.syncedAt) {
    const t = new Date(s.plan.syncedAt).toLocaleTimeString('zh-CN', { hour12: false });
    syncEl.textContent = `全 CareyDock 已同步 · ${t}`;
  } else {
    syncEl.textContent = 'CareyDock 实时同步中';
  }

  renderStationPicker(stations);
  renderStationStrip(stations);
  renderAutoDivisionSection(stations);
  renderRhythmBar();
  renderPrimaryStationCard(stations);
  renderOtherStationsDrawer(stations);
  renderAside();
}

/* ① 最顶部：本机工位选择（仅保留下拉菜单）+ 已排期日期快捷切换 */
function renderStationPicker(stations) {
  const allItems = wbState.plan?.items || [];

  const selectEl = $('#wbLocalStationSelect');
  selectEl.innerHTML = stations
    .map((m) => {
      const shortName = getStationShortName(m);
      const st = computeLocalStats(allItems.filter((i) => i.machineId === m.id));
      const countText = st.activeTotal > 0 ? ` · ${st.unfinished}/${st.activeTotal}未完` : '';
      return `<option value="${escapeHtml(m.id)}" ${m.id === localStationId ? 'selected' : ''}>${escapeHtml(shortName)}（${escapeHtml(stationEnglish(m.id))}${escapeHtml(countText)}）</option>`;
    })
    .join('');

  const pillsEl = $('#wbPlanDatePills');
  if (pillsEl) {
    const summaries = wbState.availablePlanSummaries || [];
    const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const fmtDatePill = (d) => {
      const dt = new Date(`${d}T12:00:00`);
      const wk = weekdayNames[dt.getDay()] || '';
      const prefix = d === wbState.today ? '今天 ' : d === shiftDate(wbState.today, 1) ? '明天 ' : '';
      return `${prefix}${d.slice(5)} ${wk}`;
    };
    const itemsHtml = [];
    if (wbState.today && !summaries.some((x) => x.date === wbState.today)) {
      itemsHtml.push(
        `<button type="button" class="wb-date-pill ${wbState.date === wbState.today ? 'active' : ''}" data-plan-date="${escapeHtml(wbState.today)}">📅 今天 ${escapeHtml(wbState.today.slice(5))}（空排）</button>`
      );
    }
    for (const item of summaries) {
      itemsHtml.push(
        `<button type="button" class="wb-date-pill ${wbState.date === item.date ? 'active' : ''}" data-plan-date="${escapeHtml(item.date)}">📅 ${escapeHtml(fmtDatePill(item.date))} · ${item.count}项${item.status === 'confirmed' ? ' ✓' : ' (草案)'}</button>`
      );
    }
    pillsEl.innerHTML = itemsHtml.join('');
    pillsEl.querySelectorAll('[data-plan-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedDate = btn.dataset.planDate;
        activeCheckpointReport = null;
        fetchWorkbench().catch((e) => toast(e.message));
      });
    });
  }
}

/* ② 自动分工区（在选择工位之后、工位分工卡片之前） */
function renderAutoDivisionSection(stations) {
  const plan = wbState.plan;
  const isDraft = plan && plan.status === 'draft';
  const isConfirmed = plan && plan.status === 'confirmed';

  // Populate dropdowns
  for (const selId of ['#wbDraftDefaultMachine', '#addMachine']) {
    const el = $(selId);
    if (!el) continue;
    const prev = el.value;
    const firstOpt =
      selId === '#wbDraftDefaultMachine'
        ? '<option value="">自动按 CareyDock 角色与额度分配（推荐）</option>'
        : '';
    el.innerHTML =
      firstOpt +
      stations
        .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(getStationShortName(m))}（${escapeHtml(stationEnglish(m.id))}）</option>`)
        .join('');
    if (prev && stations.some((m) => m.id === prev)) el.value = prev;
    else if (selId === '#addMachine') el.value = localStationId;
  }

  $('#wbConfirmBanner').classList.toggle('hidden', !isDraft);
  if (isDraft) {
    const total = (plan.items || []).filter((i) => i.status !== 'cancelled').length;
    const myCount = (plan.items || []).filter((i) => i.machineId === localStationId && i.status !== 'cancelled').length;
    $('#wbConfirmText').textContent = `AI 已为 ${plan.date} 生成分工草案（共 ${total} 项，其中本机「${getStationNameById(localStationId)}」${myCount} 项），请核对下方卡片后点击确认发送并全 CareyDock 同步。`;
  }

  $('#wbConfirmedStrip').classList.toggle('hidden', !isConfirmed);
  if (isConfirmed) {
    const t = plan.confirmedAt ? new Date(plan.confirmedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '';
    const allSt = computeLocalStats(plan.items || []);
    $('#wbConfirmedTitle').textContent = `${plan.date} 今日分工已确认发送至各工位卡片并全 CareyDock 同步`;
    $('#wbConfirmedMeta').textContent = `全员 ${allSt.done}/${allSt.activeTotal} 完成${t ? ` · 确认于 ${t}` : ''}`;
  }

  const showComposer = !isConfirmed || forceComposerOpen;
  $('#wbComposer').classList.toggle('hidden', !showComposer);
  $('#btnCollapseComposer').classList.toggle('hidden', !isConfirmed);

  const rawEl = $('#wbRawBrief');
  if (plan?.rawBrief && !rawEl.value.trim()) {
    rawEl.value = plan.rawBrief;
  }
}

/* 5 节点节奏条（始终围绕本机工位） */
function renderRhythmBar() {
  const s = wbState;
  const activeId = activeCheckpointReport?.checkpointId || null;

  $('#wbRhythmBar').innerHTML = (s.checkpoints || [])
    .map((cp) => {
      const tagText = cp.triggered ? '已巡检' : cp.phase === 'due' ? '待查看' : '待触发';
      const tagCls = cp.triggered ? 'done' : cp.phase === 'due' ? 'due' : '';
      return `
        <button class="wb-cp-card ${cp.phase} ${activeId === cp.id ? 'active' : ''}" data-cp="${escapeHtml(cp.id)}">
          <div class="wb-cp-top">
            <span class="wb-cp-time">${escapeHtml(cp.shortLabel)}</span>
            <span class="wb-cp-tag ${tagCls}">${tagText}</span>
          </div>
          <div class="wb-cp-desc">${escapeHtml(cp.description)}</div>
        </button>
      `;
    })
    .join('');

  $('#wbRhythmBar')
    .querySelectorAll('[data-cp]')
    .forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cpId = btn.dataset.cp;
        try {
          const res = await api('/api/workbench/checkpoint', {
            checkpoint: cpId,
            date: wbState.date,
            machineId: localStationId,
            source: 'manual',
            sendToast: false
          });
          activeCheckpointReport = res.reminder;
          toast(`已生成「${getStationNameById(localStationId)}」${cpId} 节奏提醒`);
          await fetchWorkbench();
        } catch (err) {
          toast(`巡检失败：${err.message}`);
        }
      });
    });
}

/* ③ 本机工位主卡片（全功能可勾选：取消 / 延迟 / 完成） */
function importance(it){
  const n=it.stars??3;
  const starButtons=Array.from({length:5},(_,i)=>'<button type="button" class="cd-star '+(i<n?'lit':'')+'" data-id="'+escapeHtml(it.id)+'" data-stars="'+(i+1)+'" title="'+(i+1)+' 星" aria-label="'+(i+1)+' 星" aria-pressed="'+(n===i+1)+'">'+(i<n?'★':'☆')+'</button>').join('');
  let budget='';
  if(it.fixedTime)budget='时段已锁定';
  else if(['pending','delayed'].includes(it.status)&&Number.isFinite(it.todayMins))budget=(it.todayMins?'今天 '+it.todayMins+' 分钟':'今天暂缓')+(it.deferredMins?' · 待顺延 '+it.deferredMins+' 分钟':'');
  const linked=it.sourceProject?'<span class="wb-chip">'+escapeHtml(it.sourceProject)+'</span>':'';
  return '<div class="cd-budget">'+linked+'<span role="group" aria-label="项目重要程度">'+starButtons+'</span><span>'+budget+'</span>'+
    (['pending','delayed'].includes(it.status)?'<button class="cd-pin" data-pin="'+escapeHtml(it.id)+'">'+(it.fixedTime?'取消锁定':'锁定时段')+'</button>':'')+'</div>';
}
const byStar=(a,b)=>(b.stars??3)-(a.stars??3);
function renderPrimaryStationCard(stations) {
  const wrap = $('#wbPrimaryCardWrap');
  const station = stations.find((m) => m.id === localStationId) || {
    id: localStationId,
    name: localStationId,
    primaryAccount: ''
  };
  const allItems = wbState.plan?.items || [];
  const myItems = allItems.filter((i) => i.machineId === localStationId);
  const st = computeLocalStats(myItems);
  const cap=wbState.plan?.capacity?.[localStationId];
  const byImportance=localStorage.getItem('cd-sort-'+localStationId)==='stars';
  const roleMap = new Map((wbState.roles || []).map((r) => [r.id, r]));
  const isDraft = wbState.plan?.status === 'draft';

  const hasMorningUnfinished = myItems.some((i) => i.slot === 'morning' && i.status !== 'done' && i.status !== 'cancelled');

  // Group items by time slot in chronological order
  const groupedHtml =
    myItems.length === 0
      ? `<div class="wb-empty">当前本机工位「<strong>${escapeHtml(getStationShortName(station))}</strong>」今日暂无分配任务。<br/>可在上方「AI 自动分工」输入工作安排生成草案，或点击右上角「+ 添加任务」。</div>`
      : byImportance?[...myItems].sort(byStar).map(it=>renderEditableTaskRow(it,roleMap,stations,isDraft)).join(''): SLOT_ORDER.map((slotId) => {
          const slotItems = myItems.filter((i) => i.slot === slotId);
          if (slotItems.length === 0) return '';
          return `
            <div class="wb-slot-subhead">
              <span>${escapeHtml(SLOT_LABELS[slotId])}</span>
              <span>${slotItems.filter((x) => x.status === 'done').length}/${slotItems.filter((x) => x.status !== 'cancelled').length} 完成</span>
            </div>
            ${slotItems.map((it) => renderEditableTaskRow(it, roleMap, stations, isDraft)).join('')}
          `;
        }).join('');

  wrap.innerHTML = `
    <article class="wb-station-card is-primary">
      <div class="wb-station-card-head">
        <div class="wb-station-card-title">
          <span class="wb-step-num">3</span>
          <span class="wb-station-name">${escapeHtml(getStationShortName(station))}</span>
           ${cap&&wbState.date===wbState.today&&localStationId===wbState.localMachineId?'<button class="wb-btn-ghost" id="cd-budget-set">调整今日工时</button>':''}
          <button class="wb-btn-ghost" id="cd-sort"  title="切换星级或时段排序">${byImportance?'★ 星级优先':'按时段'} ⇅</button>
          ${cap?'<span class="wb-chip">剩余可排 '+cap.freeMins+' 分钟 · 已排 '+cap.assignedMins+' · 待顺延 '+cap.deferredMins+'</span>':''}
          ${station.primaryAccount ? `<span class="wb-chip">${escapeHtml(station.primaryAccount)}</span>` : ''}
          ${isDraft ? `<span class="wb-confirm-pill">草案预览</span>` : ''}
        </div>
        <div class="wb-station-metrics">
          <span class="wb-metric-chip done">完成 ${st.done}/${st.activeTotal}</span>
          ${st.delayed > 0 ? `<span class="wb-metric-chip delayed">延迟 ${st.delayed}</span>` : ''}
          ${st.cancelled > 0 ? `<span class="wb-metric-chip cancelled">取消 ${st.cancelled}</span>` : ''}
          <span class="wb-metric-chip">未完 ${st.unfinished}</span>
          ${hasMorningUnfinished ? `<button class="wb-btn-ghost js-rollover-local" style="padding:3px 9px;font-size:12px;">上午未完顺延下午</button>` : ''}
          <button class="wb-btn-ghost js-open-add-local" style="padding:3px 9px;font-size:12px;">+ 添加任务</button>
        </div>
      </div>
      <div class="wb-station-card-body">
        ${(wbState.waitingReplies||[]).filter(r=>localStationId===wbState.localMachineId).map(r=>'<div class="wb-chip">'+escapeHtml(r.title)+' <button class="wb-btn-primary" data-feedback="'+escapeHtml(r.id)+'">客户已回复 · 升至 5 星</button></div>').join('')}
        ${groupedHtml}
      </div>
    </article>
  `;

  for(const btn of wrap.querySelectorAll('[data-feedback]'))btn.onclick=async()=>{
    const feedback=prompt('填写客户反馈，将在本机今天的工作中插入 5 星跟进任务');
    if(!feedback?.trim())return;
    btn.disabled=true;
    try{
      const res=await fetch('/api/workbench/week-review',{method:'POST',headers:{'X-CareyDock-Week':'1','Content-Type':'application/json'},body:JSON.stringify({action:'reply',taskId:btn.dataset.feedback,feedback})});
      const data=await res.json();if(!res.ok)throw Error(data.error);
      toast('反馈已加入今天的 5 星优先队列');$('#btnToday').click();
    }catch(e){toast(e.message);btn.disabled=false}
  };
  bindPrimaryCardEvents(wrap);
}

function renderEditableTaskRow(it, roleMap, stations, isDraft) {
  const role = roleMap.get(it.roleId);
  const bucket = getBucketQuota(it.bucketId, it.accountId, it.channel);
  const remPct = bucket ? Number(bucket.remainingPct || 0) : null;
  const weeklyRemPct = bucket && Number.isFinite(Number(bucket.weeklyRemainingPct)) ? Number(bucket.weeklyRemainingPct) : null;
  const isAgyWeeklyRedCard = it.channel === 'antigravity' && weeklyRemPct !== null && weeklyRemPct <= 10;
  const auditInfo = deliverableAuditMap.get(it.id);
  const isDone = it.status === 'done';
  const isDelayed = it.status === 'delayed';
  const isCancelled = it.status === 'cancelled';
  const showGeminiPreBtn = !isDone && !isCancelled && ['antigravity', 'codex'].includes(it.channel);
  const rowCls = isCancelled
    ? 'st-cancelled'
    : isDone
      ? 'st-done'
      : isDelayed
        ? 'st-delayed'
        : it.overnightApproved
          ? 'st-overnight'
          : '';

  return `
    <div class="wb-work-row ${rowCls}" data-work-id="${escapeHtml(it.id)}">
      <div class="wb-work-main">
        <div class="wb-work-left">
          <div class="wb-work-title-line">
            <span class="wb-prio ${escapeHtml(it.priority)}">${escapeHtml(it.priority)}</span>
            <span class="wb-work-title">${escapeHtml(it.title)}</span>
          </div>
          ${importance(it)}
          ${it.launchError?'<p class="wb-work-desc">'+escapeHtml(it.launchError)+'</p>':''}
          ${it.description ? `<p class="wb-work-desc">${escapeHtml(it.description)}</p>` : ''}
          <div class="wb-work-meta">
            <span class="wb-chip">${escapeHtml(role?.badge || it.roleId)}</span>
            <span class="wb-chip">${escapeHtml(it.accountId)} · ${escapeHtml(it.channel)}${remPct !== null ? ` (${remPct}%)` : ''}${weeklyRemPct !== null ? ` · 周${weeklyRemPct}%` : ''}</span>
            ${isAgyWeeklyRedCard ? `<span class="wb-chip wb-chip-red" title="该账号 Antigravity 周限 ≤ 10%，强烈建议改走 Gemini 网页 / Flow / Colab">🚫 AGY周限红牌(${weeklyRemPct}%)·建议转网页</span>` : ''}
            ${auditInfo?.needsSync ? `<span class="wb-chip wb-chip-deliverable" title="桌面目录已检测到 ${auditInfo.detectedFilesCount} 个新产物，可直接勾选完成">📦 目录已有新产物(${auditInfo.detectedFilesCount})</span>` : ''}
            ${showGeminiPreBtn ? `<button type="button" class="wb-chip wb-chip-gem js-gemini-pre-design" data-id="${escapeHtml(it.id)}" title="先在同账号 Gemini 网页（Canvas）出设计与拆分清单，定稿后再写代码，省下 80% AGY 额度">💡 先让 Gemini 网页出设计/拆分</button>` : ''}
            ${it.workspaceFolder ? `<button type="button" class="wb-chip js-open-folder" data-folder="${escapeHtml(it.workspaceFolder)}" style="cursor:pointer;" title="打开桌面工作文件夹">📂 桌面文件夹</button>` : ''}
            ${it.aiReason ? `<span>${escapeHtml(it.aiReason)}</span>` : ''}
          </div>
        </div>

        <!-- 每项工作后边的勾选按钮（取消 / 延迟 / 完成）+ 一键布置按钮 -->
        <div class="wb-check-group">
          <button
            type="button"
            class="wb-chk-btn btn-cancel ${isCancelled ? 'checked' : ''} js-status-toggle"
            data-id="${escapeHtml(it.id)}"
            data-target="cancelled"
            title="勾选取消（不计入今日未完成）"
          >
            <span class="box">${isCancelled ? '✓' : ''}</span>
            <span>取消</span>
          </button>

          <button
            type="button"
            class="wb-chk-btn btn-delay ${isDelayed ? 'checked' : ''} js-status-toggle"
            data-id="${escapeHtml(it.id)}"
            data-target="delayed"
            title="勾选延迟（上午任务自动顺延至下午，保留在待跟进中）"
          >
            <span class="box">${isDelayed ? '✓' : ''}</span>
            <span>延迟</span>
          </button>

          <button
            type="button"
            class="wb-chk-btn btn-done ${isDone ? 'checked' : ''} js-status-toggle"
            data-id="${escapeHtml(it.id)}"
            data-target="done"
            title="勾选完成（进度自动设为 100%）"
          >
            <span class="box">${isDone ? '✓' : ''}</span>
            <span>完成</span>
          </button>

          <button
            type="button"
            class="wb-chk-btn btn-dispatch ${it.dispatchedAt ? 'dispatched' : ''} js-dispatch-task"
            data-id="${escapeHtml(it.id)}"
            title="立刻在桌面建立专属项目文件夹并写好提示词，审核后一键新开 T3 对话开展具体工作"
          >
            <span>${it.webReviewReady?'已回传 · 待审核':it.launchPending?'等待启动':it.dispatchedAt ? '🚀 已安排·续开' : '🚀 一键安排'}</span>
          </button>
        </div>
      </div>

      <div class="wb-work-footer">
        <div class="wb-work-footer-left">
          <select class="wb-mini-select js-field" data-id="${escapeHtml(it.id)}" data-field="slot" title="调整时段">
            <option value="morning" ${it.slot === 'morning' ? 'selected' : ''}>上午 09–12</option>
            <option value="afternoon" ${it.slot === 'afternoon' ? 'selected' : ''}>下午 13–17</option>
            <option value="buffer" ${it.slot === 'buffer' ? 'selected' : ''}>收尾 17–18</option>
            <option value="overnight" ${it.slot === 'overnight' ? 'selected' : ''}>夜班 18:00+</option>
          </select>

          ${
            isDraft
              ? `<select class="wb-mini-select js-field" data-id="${escapeHtml(it.id)}" data-field="machineId" title="草案阶段可改派工位">
                  ${stations
                    .map((m) => `<option value="${escapeHtml(m.id)}" ${it.machineId === m.id ? 'selected' : ''}>改派：${escapeHtml(getStationShortName(m))}</option>`)
                    .join('')}
                </select>`
              : ''
          }

          <input
            type="text"
            class="wb-note-input js-notes"
            data-id="${escapeHtml(it.id)}"
            value="${escapeHtml(it.notes || '')}"
            placeholder="填写进度备注 / 延迟原因 / 产物路径（回车保存）"
          />
        </div>

        ${
          !isCancelled && !isDone
            ? `
          <label class="wb-overnight-toggle ${it.overnightApproved ? 'on' : ''}">
            <input type="checkbox" class="js-overnight" data-id="${escapeHtml(it.id)}" ${it.overnightApproved ? 'checked' : ''} />
            <span>🌙 18:00后交AI续跑</span>
          </label>
        `
            : ''
        }
      </div>

      ${
        it.overnightApproved && !isDone && !isCancelled
          ? `
        <div>
          <input
            type="text"
            class="wb-note-input js-overnight-prompt"
            style="width:100%;"
            data-id="${escapeHtml(it.id)}"
            value="${escapeHtml(it.overnightPrompt || '')}"
            placeholder="给 18:00 夜班 AI 的续跑要求与边界（回车保存）"
          />
        </div>
      `
          : ''
      }
    </div>
  `;
}

function bindPrimaryCardEvents(wrap) {
  wrap.querySelector('#cd-budget-set')?.addEventListener('click',e=>{
    const form=document.createElement('form');
    form.className='cd-budget';
    form.innerHTML='<label>剩余 <input type="number" name="mins" aria-label="剩余工时" min="0" max="720" required style="width:67px" class="wb-select"> 分钟</label><button class="wb-btn-primary">重排</button><button type="button" class="wb-btn-ghost">恢复默认</button>';
    e.currentTarget.replaceWith(form);
    const field=form.elements.mins;field.focus();
    form.onsubmit=e=>{e.preventDefault();submitBudget(field.value)};
    form.querySelector('[type=button]').onclick=()=>submitBudget('');
  });
  async function submitBudget(minutes){
    try{
      const res=await fetch('/api/planner',{method:'POST',headers:{'Content-Type':'application/json','X-CareyDock-Plan':'1'},body:JSON.stringify({action:'budget',machineId:localStationId,date:wbState.date,minutes:minutes.trim()===''?null:Number(minutes)})});
      const value=await res.json();if(!res.ok)throw Error(value.error);
      await fetchWorkbench();toast('已重排本机今日工时');
    }catch(e){toast(e.message)}
  }
  wrap.querySelector('#cd-sort')?.addEventListener('click',()=>{
    const key='cd-sort-'+localStationId;
    localStorage.setItem(key,localStorage.getItem(key)==='stars'?'time':'stars');
    renderPrimaryStationCard(getWorkstationList(wbState));
  });
  for(const b of wrap.querySelectorAll('.cd-star'))b.onclick=()=>updateTaskPatch(b.dataset.id,{stars:Number(b.dataset.stars)},'已按项目重要程度重排本工位');
  for(const b of wrap.querySelectorAll('.cd-pin'))b.onclick=()=>updateTaskPatch(b.dataset.pin,{fixedTime:!wbState.plan.items.find(i=>i.id===b.dataset.pin)?.fixedTime},'本工位时间安排已更新');
  wrap.querySelectorAll('.js-status-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const target = btn.dataset.target;
      const item = (wbState.plan?.items || []).find((x) => x.id === id);
      if (!item) return;

      // Toggle off back to pending if already selected
      const nextStatus = item.status === target ? 'pending' : target;
      const patch = { status: nextStatus };
      if (nextStatus === 'done') patch.progressPct = 100;
      else if (nextStatus === 'pending') patch.progressPct = 0;
      else if (nextStatus === 'cancelled') patch.overnightApproved = false;

      const labelMap = {
        done: '已勾选「完成」',
        delayed: '已勾选「延迟」',
        cancelled: '已勾选「取消」',
        pending: '已恢复为「待办」'
      };
      updateTaskPatch(id, patch, labelMap[nextStatus]);
    });
  });

  wrap.querySelectorAll('.js-field').forEach((sel) => {
    sel.addEventListener('change', () => {
      updateTaskPatch(sel.dataset.id, { [sel.dataset.field]: sel.value }, '已更新分工项');
    });
  });

  wrap.querySelectorAll('.js-overnight').forEach((chk) => {
    chk.addEventListener('change', () => {
      updateTaskPatch(
        chk.dataset.id,
        { overnightApproved: chk.checked },
        chk.checked ? '已授权 18:00 后交 AI 续跑' : '已取消夜班 AI 续跑'
      );
    });
  });

  wrap.querySelectorAll('.js-notes').forEach((inp) => {
    const save = () => updateTaskPatch(inp.dataset.id, { notes: inp.value.trim() }, null);
    inp.addEventListener('blur', save);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        inp.blur();
      }
    });
  });

  wrap.querySelectorAll('.js-overnight-prompt').forEach((inp) => {
    const save = () => updateTaskPatch(inp.dataset.id, { overnightPrompt: inp.value.trim() }, null);
    inp.addEventListener('blur', save);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        inp.blur();
      }
    });
  });

  wrap.querySelector('.js-open-add-local')?.addEventListener('click', openAddModal);

  wrap.querySelectorAll('.js-dispatch-task').forEach((btn) => {
    btn.addEventListener('click', () => openDispatchModal(btn.dataset.id));
  });

  wrap.querySelectorAll('.js-open-folder').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api('/api/workbench/tasks/open-folder', { folderPath: btn.dataset.folder });
      } catch (err) {
        toast(`打开文件夹失败：${err.message}`);
      }
    });
  });

  wrap.querySelectorAll('.js-gemini-pre-design').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await api('/api/workbench/tasks/gemini-pre-design', {
          date: wbState.date,
          taskId: btn.dataset.id
        });
        await copyToClipboard(
          res.prompt,
          `已写入「00-Gemini网页前置设计提示词.md」并复制，去同账号(${res.accountId}) Gemini 网页粘贴即可`
        );
        window.open(res.targetUrl || 'https://gemini.google.com/app', '_blank', 'noopener');
      } catch (err) {
        toast(`生成 Gemini 前置设计失败：${err.message}`);
      } finally {
        btn.disabled = false;
      }
    });
  });

  wrap.querySelector('.js-rollover-local')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/workbench/rollover', {
        date: wbState.date,
        machineId: localStationId
      });
      toast(res.moved > 0 ? `已将上午 ${res.moved} 项未完成任务顺延至下午` : '上午暂无未完成任务');
      await fetchWorkbench();
    } catch (err) {
      toast(err.message);
    }
  });
}

/* ④ 其他工位分工卡片（默认用下拉按钮隐藏，点击可展开查看，但严格只读不可操作） */
function renderOtherStationsDrawer(stations) {
  const wrap = $('#wbOthersWrap');
  const allItems = wbState.plan?.items || [];
  const roleMap = new Map((wbState.roles || []).map((r) => [r.id, r]));

  const otherStations = stations.filter((m) => m.id !== localStationId);
  const summaryParts = otherStations
    .map((m) => {
      const cnt = allItems.filter((i) => i.machineId === m.id && i.status !== 'cancelled').length;
      return cnt > 0 ? `${getStationShortName(m)} ${cnt}项` : null;
    })
    .filter(Boolean);

  const totalOtherUnfinished = otherStations.reduce((acc, m) => {
    const st = computeLocalStats(allItems.filter((i) => i.machineId === m.id));
    return acc + st.unfinished;
  }, 0);

  const cardsHtml = otherStations
    .map((m) => {
      const mItems = allItems.filter((i) => i.machineId === m.id).sort(byStar);
      // Only show stations that have tasks OR core office workstations (office-a/b/c/d)
      if (mItems.length === 0 && !['office-a', 'office-b', 'office-c', 'office-d'].includes(m.id)) {
        return '';
      }
      const st = computeLocalStats(mItems);

      return `
        <article class="wb-station-card is-readonly" aria-readonly="true">
          <div class="wb-station-card-head">
            <div class="wb-station-card-title">
              <span class="wb-station-name">${escapeHtml(getStationShortName(m))}</span>
              <span class="wb-station-role-tag readonly">其他工位 · 仅查看不可操作</span>
              ${m.primaryAccount && m.primaryAccount !== 'all-low-freq' ? `<span class="wb-chip">${escapeHtml(m.primaryAccount)}</span>` : ''}
            </div>
            <div class="wb-station-metrics">
              <span class="wb-metric-chip done">完成 ${st.done}/${st.activeTotal}</span>
              ${st.delayed > 0 ? `<span class="wb-metric-chip delayed">延迟 ${st.delayed}</span>` : ''}
              ${st.cancelled > 0 ? `<span class="wb-metric-chip cancelled">取消 ${st.cancelled}</span>` : ''}
              <span class="wb-metric-chip">未完 ${st.unfinished}</span>
            </div>
          </div>
          <div class="wb-station-card-body">
            ${
              mItems.length === 0
                ? `<div class="wb-muted">该工位今日暂无分工</div>`
                : mItems
                    .map((it) => {
                      const role = roleMap.get(it.roleId);
                      const statusBadge = renderReadonlyStatusBadge(it);
                      const rowCls =
                        it.status === 'cancelled'
                          ? 'st-cancelled'
                          : it.status === 'done'
                            ? 'st-done'
                            : it.status === 'delayed'
                              ? 'st-delayed'
                              : '';
                      return `
                        <div class="wb-work-row ${rowCls}">
                          <div class="wb-work-main">
                            <div class="wb-work-left">
                              <div class="wb-work-title-line">
                                <span class="wb-prio ${escapeHtml(it.priority)}">${escapeHtml(it.priority)}</span>
                                <span class="cd-rating">${'★'.repeat(it.stars??3)}</span>
                                <span class="wb-slot-badge">${escapeHtml(SLOT_LABELS[it.slot] || it.slot)}</span>
                                <span class="wb-work-title">${escapeHtml(it.title)}</span>
                              </div>
                              ${it.description ? `<p class="wb-work-desc">${escapeHtml(it.description)}</p>` : ''}
                              <div class="wb-work-meta">
                                <span class="wb-chip">${escapeHtml(role?.badge || it.roleId)}</span>
                                <span class="wb-chip">${escapeHtml(it.accountId)} · ${escapeHtml(it.channel)}</span>
                                ${it.notes ? `<span>备注：${escapeHtml(it.notes)}</span>` : ''}
                              </div>
                            </div>
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              ${it.overnightApproved && it.status !== 'done' && it.status !== 'cancelled' ? `<span class="wb-ro-status overnight">🌙 18:00 AI续跑</span>` : ''}
                              ${statusBadge}
                            </div>
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </article>
      `;
    })
    .filter(Boolean)
    .join('');

  wrap.innerHTML = `
    <button type="button" class="wb-others-toggle" id="btnToggleOthers">
      <span>${othersExpanded ? '▾ 收起其他工位分工' : '▸ 查看其他工位分工（默认隐藏 · 点击展开只读查看）'}</span>
      <span class="wb-muted">${summaryParts.length ? `${summaryParts.join(' · ')}（共 ${totalOtherUnfinished} 项未完）` : '其他工位暂无任务'}</span>
    </button>
    <div class="wb-others-grid ${othersExpanded ? '' : 'hidden'}" id="wbOthersGrid">
      ${cardsHtml || `<div class="wb-empty">其他工位暂无任务</div>`}
    </div>
  `;

  $('#btnToggleOthers')?.addEventListener('click', () => {
    othersExpanded = !othersExpanded;
    renderOtherStationsDrawer(stations);
  });
}

function renderReadonlyStatusBadge(it) {
  if (it.status === 'done') return `<span class="wb-ro-status done">✓ 已完成</span>`;
  if (it.status === 'delayed') return `<span class="wb-ro-status delayed">⏳ 已延迟</span>`;
  if (it.status === 'cancelled') return `<span class="wb-ro-status cancelled">✕ 已取消</span>`;
  if (it.status === 'in_progress' || it.status === 'overnight_running') {
    return `<span class="wb-ro-status">进行中 ${it.progressPct || 0}%</span>`;
  }
  return `<span class="wb-ro-status">待推进</span>`;
}

/* 右侧栏：全部围绕当前本机工位统计与提醒 */
function renderAside() {
  const s = wbState;
  const stationName = getStationNameById(localStationId);
  const myItems = (s.plan?.items || []).filter((i) => i.machineId === localStationId);
  const st = computeLocalStats(myItems);

  $('#wbSummaryPanel').innerHTML = `
    <h3 class="wb-panel-title">
      <span>${escapeHtml(stationName)} · 今日进度</span>
      <span style="color:var(--accent)">${st.completionPct}%</span>
    </h3>
    <div class="wb-kpi-grid">
      <div class="wb-kpi">
        <div class="wb-kpi-val" style="color:var(--accent)">${st.done}/${st.activeTotal}</div>
        <div class="wb-kpi-label">已完成</div>
      </div>
      <div class="wb-kpi">
        <div class="wb-kpi-val" style="color:${st.unfinished > 0 ? 'var(--amber)' : 'var(--accent)'}">${st.unfinished}</div>
        <div class="wb-kpi-label">剩余未完成</div>
      </div>
      <div class="wb-kpi">
        <div class="wb-kpi-val" style="color:var(--amber)">${st.delayed}</div>
        <div class="wb-kpi-label">已延迟</div>
      </div>
      <div class="wb-kpi">
        <div class="wb-kpi-val" style="color:var(--night)">${st.overnightApproved}</div>
        <div class="wb-kpi-label">18:00 AI续跑</div>
      </div>
    </div>
    <div class="wb-muted">
      上午 ${st.morningDone}/${st.morningTotal} · 下午/收尾 ${st.afternoonDone}/${st.afternoonTotal}${st.cancelled ? ` · 已取消 ${st.cancelled}` : ''}
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
      <button class="wb-btn-ghost" id="btnAuditDeliverables" style="font-size:12px;padding:4px 9px;">📦 巡检桌面目录产物</button>
    </div>
  `;

  $('#btnAuditDeliverables')?.addEventListener('click', async () => {
    try {
      const audit = await api(`/api/workbench/audit-deliverables?date=${encodeURIComponent(wbState.date)}&machineId=${encodeURIComponent(localStationId)}`);
      deliverableAuditMap = new Map((audit?.items || []).map((x) => [x.taskId, x]));
      renderPrimaryStationCard(getWorkstationList(wbState));
      toast(
        audit.needsSyncCount > 0
          ? `检测到 ${audit.needsSyncCount} 项任务的桌面目录已有新产出，请核对后勾选完成`
          : '巡检完成：所有任务进度与桌面产物一致'
      );
    } catch (err) {
      toast(`巡检失败：${err.message}`);
    }
  });

  const rep = activeCheckpointReport;
  $('#wbCheckpointPanel').innerHTML = rep
    ? `
      <h3 class="wb-panel-title">
        <span>节奏提醒 · ${escapeHtml(rep.checkpointId)}</span>
        <span class="wb-muted">${escapeHtml(getStationNameById(rep.machineId))}</span>
      </h3>
      <div class="wb-rem-headline">${escapeHtml(rep.headline)}</div>
      <div class="wb-rem-summary">${escapeHtml(rep.summary)}</div>
      ${rep.actionItems?.length ? `<ul class="wb-rem-list">${rep.actionItems.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : ''}
      ${rep.lowBuckets?.length ? `<div class="wb-muted" style="color:var(--orange)">额度预警：${escapeHtml(rep.lowBuckets.join('；'))}</div>` : ''}
    `
    : `
      <h3 class="wb-panel-title"><span>节奏提醒（${escapeHtml(stationName)}）</span></h3>
      <div class="wb-muted">点击上方 09:00 / 12:00 / 13:00 / 17:00 / 18:00 任意节点，立即查看本机工位的进度与未完成提醒。</div>
    `;

  const unfinished = myItems.filter((i) => i.status !== 'done' && i.status !== 'cancelled');
  const approvedList = unfinished.filter((i) => i.overnightApproved);
  const evState = s.eveningHandoff || { mode: 'idle' };
  const evBadgeMap = {
    idle: '待 18:00 原对话询问',
    asked_1800: '已弹出 18:00 询问，待确认',
    overtime_deferred: '🧑‍💻 人工加班延迟中（下班口令唤醒）',
    woken_pending_confirm: '🔔 已下班唤醒，待确认清单',
    auto_running: '⚡ 全自动夜班运行中',
    waiting_quota_reset: `⏱️ 等 5h 限额重置续跑${evState.resumeAt ? `（${new Date(evState.resumeAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}）` : ''}`,
    completed: '✓ 夜班已完成',
    skipped: '今晚跳过，留明早 09:00'
  };

  $('#wbOvernightPanel').innerHTML = `
    <h3 class="wb-panel-title">
      <span>🌙 18:00 下班交接与夜班接力（${escapeHtml(stationName)}）</span>
      <span class="wb-muted">${approvedList.length}/${unfinished.length} 项</span>
    </h3>
    <div class="wb-chip" style="display:inline-block;width:fit-content;font-weight:600;">状态：${escapeHtml(evBadgeMap[evState.mode] || evState.mode)}</div>
    <div class="wb-muted">
      每天 18:00 在原对话先盘点成果与上下文习惯并询问确认；加班可延迟，下班后说「我要下班了，剩下的你自动运行」即唤醒；遇 5h 限额自动约时到点续跑。
    </div>
    ${powerGuardInfo?.warning ? `<div class="wb-power-warn">⚡ 防休眠提醒：${escapeHtml(powerGuardInfo.warning)}</div>` : ''}
    ${
      approvedList.length
        ? `<ul class="wb-rem-list">${approvedList.map((it) => `<li><strong>${escapeHtml(it.title)}</strong></li>`).join('')}</ul>`
        : `<div class="wb-muted">暂未勾选本机夜班续跑任务。</div>`
    }
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button class="wb-btn-ghost" id="btnOvertimeDefer">🧑‍💻 我今天加班（延迟夜班）</button>
      <button class="wb-btn-night" id="btnWakeOffwork">🌙 我要下班了，交 AI 自动运行</button>
      ${approvedList.length > 0 ? `<button class="wb-btn-primary" id="btnRunOvernightQueue" style="padding:6px 11px;">⚡ 立即串行启动夜班队列</button>` : ''}
      ${unfinished.length > 0 ? `<button class="wb-btn-ghost" id="btnBulkOvernight">本机未完成全加夜班</button>` : ''}
    </div>
  `;

  $('#btnRunOvernightQueue')?.addEventListener('click', async () => {
    const btn = $('#btnRunOvernightQueue');
    btn.disabled = true;
    try {
      const res = await api('/api/workbench/overnight/run', {
        date: wbState.date,
        machineId: localStationId
      });
      if (res.pausedForQuota) {
        toast(`主桶剩余 ≤ 10%，已自动暂停等待重置（${res.resumeAt}）并记入缺额台账`);
      } else if (res.dispatched) {
        toast(`⚡ 夜班队列已串行拉起第 1/${res.queueTotal} 项任务！`);
      } else {
        toast(res.message || '夜班队列已更新');
      }
      await fetchWorkbench();
    } catch (err) {
      toast(`启动夜班失败：${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  $('#btnOvertimeDefer')?.addEventListener('click', async () => {
    try {
      await api('/api/workbench/evening-control', {
        date: wbState.date,
        machineId: localStationId,
        action: 'defer_overtime',
        note: '负责人人工加班中，延迟夜班自动化，等待下班口令唤醒'
      });
      toast('已切换为「人工加班延迟」；加完班在对话说「我要下班了，剩下的你自动运行」即可唤醒');
      await fetchWorkbench();
    } catch (err) {
      toast(err.message);
    }
  });

  $('#btnWakeOffwork')?.addEventListener('click', async () => {
    try {
      await api('/api/workbench/evening-control', {
        date: wbState.date,
        machineId: localStationId,
        action: 'wake_offwork'
      });
      const wakeMsg = `我要下班了，剩下的你自动运行。请先盘点我刚才加班后的最新进度和桌面文件，总结好本对话已经形成的工作习惯、风格与口径红线（保证原汁原味不返工），列出今晚下一步工作清单等我确认后立刻转入全自动；如果遇到账号 5 小时限额，请落盘断点并按重置时间自动设定定时任务到点继续工作。`;
      await copyToClipboard(wakeMsg, '已切换下班唤醒并复制口令，直接发到原对话即可启动盘点与确认');
      await fetchWorkbench();
    } catch (err) {
      toast(err.message);
    }
  });

  $('#btnBulkOvernight')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/workbench/overnight/bulk', {
        date: wbState.date,
        machineId: localStationId,
        approved: true
      });
      toast(`已将「${stationName}」${res.updatedCount} 项未完成任务加入 18:00 AI 夜班`);
      await fetchWorkbench();
    } catch (err) {
      toast(err.message);
    }
  });

  const logs = (s.reminderLog || []).filter((l) => l.date === s.date).slice(0, 6);
  $('#wbLogPanel').innerHTML = `
    <h3 class="wb-panel-title"><span>今日提醒记录</span><span class="wb-muted">${logs.length} 条</span></h3>
    ${
      logs.length
        ? logs
            .map((l) => {
              const t = l.timestamp ? new Date(l.timestamp).toLocaleTimeString('zh-CN', { hour12: false }) : '';
              return `
                <div class="wb-log-item">
                  <div><strong>${escapeHtml(l.label)}</strong> · ${escapeHtml(l.headline)}</div>
                  <div class="wb-log-meta">${escapeHtml(t)} · 工位：${escapeHtml(getStationNameById(l.machineId))}</div>
                </div>
              `;
            })
            .join('')
        : `<div class="wb-muted">今日暂无已触发的提醒记录。</div>`
    }
  `;

  renderDailyReportBoxes(s, stationName, myItems);
}

function buildTodaySummaryText(s, stationName, myItems) {
  const active = myItems.filter((i) => i.status !== 'cancelled');
  const doneList = active.filter((i) => i.status === 'done');
  const ongoingList = active.filter((i) => i.status !== 'done');
  const lines = [`【${s.date} 今日工作总结 · ${stationName}】`];
  if (active.length === 0) {
    lines.push('今日暂无工作台排期任务。');
    return lines.join('\n');
  }
  const cleanTitle = (t) => String(t || '').replace(/【([^】]+?)·[\d.]+h】/, '【$1】').trim();
  if (doneList.length > 0) {
    lines.push(`一、已完成（${doneList.length}/${active.length}项）：`);
    doneList.forEach((it, idx) => {
      const note = it.notes ? `（${it.notes}）` : '';
      lines.push(`${idx + 1}. ${cleanTitle(it.title)}${note}`);
    });
  }
  if (ongoingList.length > 0) {
    lines.push(`${doneList.length > 0 ? '二' : '一'}、推进中 / 待收尾（${ongoingList.length}项）：`);
    ongoingList.forEach((it, idx) => {
      const tag =
        it.status === 'delayed'
          ? '已顺延'
          : it.overnightApproved
            ? '18:00后AI夜班续跑'
            : it.progressPct > 0
              ? `进度${it.progressPct}%`
              : '待推进';
      const note = it.notes ? ` - ${it.notes}` : '';
      lines.push(`${idx + 1}. ${cleanTitle(it.title)}【${tag}】${note}`);
    });
  }
  return lines.join('\n');
}

function buildTomorrowPlanText(s, stationName, myItems) {
  const nextDate = s.nextDate || shiftDate(s.date, 1);
  const nextItems = (s.nextPlanItems || []).filter((i) => i.machineId === localStationId && i.status !== 'cancelled');
  const carryOver = [...myItems].sort(byStar).filter((i) => i.status === 'delayed' || (i.status !== 'done' && i.status !== 'cancelled' && !i.overnightApproved));
  const cleanTitle = (t) => String(t || '').replace(/【([^】]+?)·[\d.]+h】/, '【$1】').trim();
  const lines = [`【${nextDate} 明日工作计划 · ${stationName}】`];
  let seq = 0;
  if (nextItems.length > 0) {
    for (const it of nextItems) {
      seq += 1;
      const slotTag = it.slot === 'morning' ? '上午' : it.slot === 'buffer' ? '收尾' : '下午';
      lines.push(`${seq}. [${slotTag}] ${cleanTitle(it.title)}`);
    }
  }
  if (carryOver.length > 0) {
    for (const it of carryOver) {
      if (nextItems.some((n) => n.title === it.title)) continue;
      seq += 1;
      lines.push(`${seq}. [${it.stars??3}星 · ${it.deferredMins?'待顺延 '+it.deferredMins+' 分钟':'延续收尾'}] ${cleanTitle(it.title)}`);
    }
  }
  if (seq === 0) {
    lines.push('明日暂未排期，待确认新任务后自动同步。');
  }
  return lines.join('\n');
}

function renderDailyReportBoxes(s, stationName, myItems) {
  const summaryPanel = $('#wbDailySummaryPanel');
  const tomorrowPanel = $('#wbTomorrowPlanPanel');
  if (!summaryPanel || !tomorrowPanel) return;

  const autoSummary = buildTodaySummaryText(s, stationName, myItems);
  const autoTomorrow = buildTomorrowPlanText(s, stationName, myItems);

  summaryPanel.innerHTML = `
    <h3 class="wb-panel-title">
      <span>📝 今日工作总结（日报）</span>
      <div style="display:flex;gap:6px;">
        <button type="button" class="wb-btn-ghost" id="btnResetTodaySummary" style="padding:3px 8px;font-size:12px;" title="按最新任务状态重新生成">↻ 刷新</button>
        <button type="button" class="wb-btn-primary" id="btnCopyTodaySummary" style="padding:3px 10px;font-size:12px;">📋 一键复制</button>
      </div>
    </h3>
    <textarea id="wbTodaySummaryBox" class="wb-textarea" rows="6" placeholder="自动汇总今日工作内容，可直接编辑微调后一键复制">${escapeHtml(autoSummary)}</textarea>
  `;

  tomorrowPanel.innerHTML = `
    <h3 class="wb-panel-title">
      <span>📅 明日工作计划（日报）</span>
      <div style="display:flex;gap:6px;">
        <button type="button" class="wb-btn-ghost" id="btnCopyFullDailyReport" style="padding:3px 8px;font-size:12px;" title="一次性复制今日总结+明日计划完整日报">📋 复制全套</button>
        <button type="button" class="wb-btn-primary" id="btnCopyTomorrowPlan" style="padding:3px 10px;font-size:12px;">📋 一键复制</button>
      </div>
    </h3>
    <textarea id="wbTomorrowPlanBox" class="wb-textarea" rows="6" placeholder="自动列出明日排期与延续项，可直接编辑微调后一键复制">${escapeHtml(autoTomorrow)}</textarea>
  `;

  $('#btnResetTodaySummary')?.addEventListener('click', () => {
    $('#wbTodaySummaryBox').value = buildTodaySummaryText(wbState, getStationNameById(localStationId), (wbState.plan?.items || []).filter((i) => i.machineId === localStationId));
    toast('已按最新任务状态刷新今日总结');
  });

  $('#btnCopyTodaySummary')?.addEventListener('click', () => {
    const txt = ($('#wbTodaySummaryBox')?.value || '').trim();
    if (!txt) return toast('总结内容为空');
    copyToClipboard(txt, '已复制「今日工作总结」到剪贴板');
  });

  $('#btnCopyTomorrowPlan')?.addEventListener('click', () => {
    const txt = ($('#wbTomorrowPlanBox')?.value || '').trim();
    if (!txt) return toast('明日计划内容为空');
    copyToClipboard(txt, '已复制「明日工作计划」到剪贴板');
  });

  $('#btnCopyFullDailyReport')?.addEventListener('click', () => {
    const a = ($('#wbTodaySummaryBox')?.value || '').trim();
    const b = ($('#wbTomorrowPlanBox')?.value || '').trim();
    const full = [a, b].filter(Boolean).join('\n\n');
    if (!full) return toast('日报内容为空');
    copyToClipboard(full, '已复制完整日报（今日总结 + 明日计划）');
  });
}

async function updateTaskPatch(taskId, patch, toastMsg) {
  try {
    await api('/api/workbench/tasks/update', {
      date: wbState.date,
      taskId,
      patch
    });
    if (toastMsg) toast(toastMsg);
    await fetchWorkbench();
  } catch (err) {
    toast(`更新失败：${err.message}`);
  }
}

async function copyToClipboard(text, okMsg) {
  let copied = false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {}
  }
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      copied = Boolean(document.execCommand('copy'));
      ta.remove();
    } catch {}
  }
  if (!copied) {
    try {
      const res = await api('/api/clipboard/copy', { text });
      copied = Boolean(res?.ok);
    } catch {}
  }
  toast(copied ? okMsg : '复制失败，请手动选中复制');
}

function openAddModal() {
  $('#wbAddModalTitle').textContent = `新增任务到「${getStationNameById(localStationId)}」卡片`;
  $('#addTitle').value = '';
  $('#addDesc').value = '';
  $('#addMachine').value = localStationId;
  $('#addStars').value='3';$('#addMinutes').value='60';$('#addFixed').checked=false;
  $('#addOvernight').checked = false;
  $('#wbAddModal').classList.remove('hidden');
  $('#addTitle').focus();
}

async function openDispatchModal(taskId) {
  try {
    toast('正在桌面建立文件夹并生成执行提示词...');
    const res = await api('/api/workbench/tasks/prepare-dispatch', {
      date: wbState.date,
      taskId
    });
    dispatchContext = res;
    $('#wbDispatchTitle').textContent = `🚀 一键安排：${res.task.title}`;
    $('#wbDispatchSubtitle').textContent = `工位：${getStationNameById(res.task.machineId)} · 账号：${res.task.accountId} / ${res.task.channel} · 桌面项目文件夹已建好，审核下方提示词后点击发送即新开 T3 对话开工`;
    $('#wbDispatchFolderPath').textContent = res.folderPath;
    $('#wbDispatchPrompt').value = res.prompt;
    $('#wbDispatchModal').classList.remove('hidden');
    await fetchWorkbench();
  } catch (err) {
    toast(`准备布置失败：${err.message}`);
  }
}

async function submitDispatch(launchThread) {
  if (!dispatchContext) return;
  const prompt = $('#wbDispatchPrompt').value.trim();
  if (!prompt) {
    toast('提示词不能为空');
    return;
  }
  const btnMain = $('#btnConfirmDispatch');
  const btnAlt = $('#btnDispatchOpenOnly');
  btnMain.disabled = true;
  btnAlt.disabled = true;
  const origText = btnMain.textContent;
  btnMain.textContent = launchThread ? '正在新开 T3 对话并发送...' : origText;
  try {
    const res = await api('/api/workbench/tasks/dispatch', {
      date: dispatchContext.date,
      taskId: dispatchContext.taskId,
      prompt,
      launchThread
    });
    if (!launchThread) {
      await copyToClipboard(prompt, `已在 T3 打开桌面文件夹「${res.folderTitle}」，提示词已复制，直接 Ctrl+V 发送即可`);
    } else if (res.webJobId) {
      toast(res.threadStarted?'Gemini 网页任务已启动，回复将回到 T3。':'已加入本机 Gemini 队列，等待启动。');
    } else if (res.threadStarted) {
      toast(`🚀 已在桌面文件夹「${res.folderTitle}」新开 T3 对话并开始工作！`);
    } else {
      await copyToClipboard(prompt, `桌面项目已注册并在 T3 打开；若未自动起跑，提示词已自动复制请直接 Ctrl+V 发送`);
    }
    $('#wbDispatchModal').classList.add('hidden');
    dispatchContext = null;
    await fetchWorkbench();
  } catch (err) {
    toast(`布置失败：${err.message}`);
  } finally {
    btnMain.disabled = false;
    btnAlt.disabled = false;
    btnMain.textContent = origText;
  }
}

function bindGlobalEvents() {
  $('#wbLocalStationSelect').addEventListener('change', (e) => {
    if (e.target.value) setLocalStation(e.target.value);
  });

  $('#btnPrevDay').addEventListener('click', () => {
    selectedDate = shiftDate(selectedDate || wbState.date, -1);
    activeCheckpointReport = null;
    fetchWorkbench().catch((e) => toast(e.message));
  });

  $('#btnNextDay').addEventListener('click', () => {
    selectedDate = shiftDate(selectedDate || wbState.date, 1);
    activeCheckpointReport = null;
    fetchWorkbench().catch((e) => toast(e.message));
  });

  $('#btnToday').addEventListener('click', () => {
    selectedDate = wbState?.today || null;
    activeCheckpointReport = null;
    fetchWorkbench().catch((e) => toast(e.message));
  });

  $('#wbDateInput').addEventListener('change', (e) => {
    if (e.target.value) {
      selectedDate = e.target.value;
      activeCheckpointReport = null;
      fetchWorkbench().catch((err) => toast(err.message));
    }
  });

  $('#chkWindowsToast').addEventListener('change', async (e) => {
    try {
      await api('/api/workbench/settings', { windowsToastEnabled: e.target.checked });
      toast(e.target.checked ? '已开启到点 Windows 桌面提醒' : '已关闭桌面弹窗（保留工作台与 T3 提醒）');
    } catch (err) {
      toast(err.message);
    }
  });

  // Both CareyDock surfaces use panel-update.js and the same local update lock.

  $('#btnTheme').addEventListener('click', () => {
    const curr = document.documentElement.getAttribute('data-theme');
    applyTheme(curr === 'light' ? 'dark' : 'light');
  });

  $('#btnReload').addEventListener('click', () => {
    fetchWorkbench().then(() => toast('已同步全部 CareyDock 最新状态')).catch((e) => toast(e.message));
  });

  $('#btnGenerateDraft').addEventListener('click', async () => {
    const rawBrief = $('#wbRawBrief').value.trim();
    if (!rawBrief) {
      toast('请先在输入框填写今日要安排的工作内容');
      return;
    }
    try {
      const defaultMachineId = $('#wbDraftDefaultMachine').value || null;
      const replaceExisting = !$('#chkAppendMode').checked;
      await api('/api/workbench/draft', {
        date: wbState.date,
        rawBrief,
        defaultMachineId,
        replaceExisting,
        autoConfirm: false
      });
      forceComposerOpen = false;
      toast('AI 分工草案已生成，请核对卡片后点「确认发送至卡片并同步全部 CareyDock」');
      await fetchWorkbench();
    } catch (err) {
      toast(`生成草案失败：${err.message}`);
    }
  });

  $('#btnCopyAiPrompt').addEventListener('click', async () => {
    const rawBrief = $('#wbRawBrief').value.trim() || '（请在此粘贴今日工作清单）';
    const prompt = [
      `请根据 CareyDock 当前工位（主控工作站/工位 B/工位 C/工位 A）与实时额度，将以下 ${wbState?.date || '今日'} 工作调用 careydock_workbench_draft 写入草案待我确认：`,
      '',
      rawBrief
    ].join('\n');
    await copyToClipboard(prompt, '已复制深度分工提示词，直接发给 T3 AI 即可');
  });

  $('#btnConfirmPlan').addEventListener('click', async () => {
    try {
      const res = await api('/api/workbench/confirm', { date: wbState.date });
      forceComposerOpen = false;
      const cloudNote = res.syncInfo?.cloudSyncTriggered ? '（含云端快照同步）' : '（实时广播 + 本地快照）';
      toast(`已确认发送到各工位卡片，并同步至全部 CareyDock ${cloudNote}`);
      await fetchWorkbench();
    } catch (err) {
      toast(`确认失败：${err.message}`);
    }
  });

  $('#btnToggleDraftEditor').addEventListener('click', () => {
    forceComposerOpen = true;
    renderAll();
    $('#wbRawBrief').focus();
  });

  $('#btnOpenComposer').addEventListener('click', () => {
    forceComposerOpen = true;
    renderAll();
    $('#wbRawBrief').focus();
  });

  $('#btnCollapseComposer').addEventListener('click', () => {
    forceComposerOpen = false;
    renderAll();
  });

  $('#btnQuickAddTask').addEventListener('click', openAddModal);

  // 📝 缺额与手动换号登记弹窗
  const closeIncident = () => $('#wbIncidentModal').classList.add('hidden');
  $('#btnLogIncidentWb')?.addEventListener('click', () => {
    const stations = getWorkstationList(wbState);
    const sel = $('#incMachine');
    if (sel) {
      sel.innerHTML = stations
        .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(getStationShortName(m))}（${escapeHtml(stationEnglish(m.id))}）</option>`)
        .join('');
      sel.value = localStationId;
    }
    const curStation = stations.find((m) => m.id === localStationId);
    if (curStation?.primaryAccount && $('#incAccount')) {
      const optExists = [...$('#incAccount').options].some((o) => o.value === curStation.primaryAccount);
      if (optExists) $('#incAccount').value = curStation.primaryAccount;
    }
    $('#incTaskTitle').value = '';
    $('#incManualAction').value = '';
    $('#incSwitchedTo').value = '';
    $('#incNote').value = '';
    $('#wbIncidentModal').classList.remove('hidden');
  });
  $('#btnCloseIncidentModal')?.addEventListener('click', closeIncident);
  $('#btnCancelIncident')?.addEventListener('click', closeIncident);
  $('#btnSubmitIncident')?.addEventListener('click', async () => {
    try {
      await api('/api/incidents/report', {
        machineId: $('#incMachine').value || localStationId,
        accountId: $('#incAccount').value || 'pro-2',
        resourceType: $('#incResource').value || 'antigravity-5h',
        taskTitle: $('#incTaskTitle').value.trim(),
        manualAction: $('#incManualAction').value.trim() || '人工手动调整',
        switchedToAccount: $('#incSwitchedTo').value.trim(),
        trigger: 'manual_switch',
        note: $('#incNote').value.trim() || '工作台人工登记'
      });
      closeIncident();
      toast('已写入本机 JSONL 与中枢缺额台账，将自动计入下周调优周报');
    } catch (err) {
      toast(`登记失败：${err.message}`);
    }
  });

  // 📊 周报生成与复制弹窗
  const closeWeekly = () => $('#wbWeeklyModal').classList.add('hidden');
  $('#btnWeeklyReviewWb')?.addEventListener('click', async () => {
    $('#wbWeeklyModal').classList.remove('hidden');
    $('#wbWeeklyContent').textContent = '正在汇总四工位缺额台账与各资源水位...';
    try {
      const res = await api('/api/incidents/weekly-review');
      lastWeeklyMarkdown = res.markdown || JSON.stringify(res, null, 2);
      $('#wbWeeklyTitle').textContent = `📊 ${res.weekKey || '本周'} 资源缺额与下周调优周报`;
      const saved = res.filePath || res.savedPath || '';
      $('#wbWeeklySubtitle').textContent = `共记录 ${res.totalIncidents ?? 0} 条缺额/手动换号事件${saved ? ` · 已自动落盘至 ${saved}` : ''}`;
      $('#wbWeeklyContent').textContent = lastWeeklyMarkdown;
    } catch (err) {
      $('#wbWeeklyContent').textContent = `生成周报失败：${err.message}`;
    }
  });
  $('#btnCloseWeeklyModal')?.addEventListener('click', closeWeekly);
  $('#btnDoneWeeklyModal')?.addEventListener('click', closeWeekly);
  $('#btnCopyWeeklyReport')?.addEventListener('click', () => {
    if (!lastWeeklyMarkdown) return;
    copyToClipboard(lastWeeklyMarkdown, '已复制 Markdown 周报到剪贴板');
  });

  const closeModal = () => $('#wbAddModal').classList.add('hidden');
  $('#btnCloseAddModal').addEventListener('click', closeModal);
  $('#btnCancelAdd').addEventListener('click', closeModal);

  const closeDispatch = () => {
    $('#wbDispatchModal').classList.add('hidden');
    dispatchContext = null;
  };
  $('#btnCloseDispatchModal').addEventListener('click', closeDispatch);
  $('#btnCancelDispatch').addEventListener('click', closeDispatch);
  $('#btnOpenDesktopFolder').addEventListener('click', async () => {
    if (!dispatchContext?.folderPath) return;
    try {
      await api('/api/workbench/tasks/open-folder', { folderPath: dispatchContext.folderPath });
    } catch (err) {
      toast(err.message);
    }
  });
  $('#btnConfirmDispatch').addEventListener('click', () => submitDispatch(true));
  $('#btnDispatchOpenOnly').addEventListener('click', () => submitDispatch(false));
  $('#btnSubmitAdd').addEventListener('click', async () => {
    const title = $('#addTitle').value.trim();
    if (!title) {
      toast('请填写任务标题');
      return;
    }
    try {
      await api('/api/workbench/tasks/add', {
        date: wbState.date,
        task: {
          title,
          description: $('#addDesc').value.trim(),
          machineId: $('#addMachine').value || localStationId,
          slot: $('#addSlot').value,
          priority: $('#addPriority').value,
          stars:Number($('#addStars').value),estimatedMins:Math.min(720,Math.max(5,Number($('#addMinutes').value)||60)),fixedTime:$('#addFixed').checked,
          overnightApproved: $('#addOvernight').checked
        }
      });
      closeModal();
      toast('已添加任务到卡片');
      await fetchWorkbench();
    } catch (err) {
      toast(`添加失败：${err.message}`);
    }
  });
}

window.addEventListener('careydock-work-added',()=>{selectedDate=wbState?.today;localStationId=wbState?.localMachineId;fetchWorkbench().catch(()=>{});toast('已添加到本机今日计划')});
let rerenderTimer;
function connectSse() {
  const orb = $('#wbOrb');
  try {
    const es = new EventSource(`${API_BASE}/api/events`);
    es.addEventListener('init', () => orb?.classList.remove('offline'));
    es.addEventListener('update', (ev) => {
      orb?.classList.remove('offline');
      try {
        const parsed = JSON.parse(ev.data);
        parsed.event=parsed.event||parsed.type;
        if(parsed.event&&!/^(workbench|station|quota|machine)/.test(parsed.event))return;
        if (parsed?.event === 'workbench:confirm') {
          toast('🔔 分工已更新并同步至全部 CareyDock');
        } else if (parsed?.event && String(parsed.event).startsWith('workbench:checkpoint:')) {
          const latest = parsed.workbench?.reminderLog?.[0];
          if (latest && (latest.machineId === localStationId || latest.machineId === 'all')) {
            activeCheckpointReport = latest;
            toast(`🔔 ${latest.label}：${latest.headline}`);
          }
        }
      } catch {}
      clearTimeout(rerenderTimer);
      rerenderTimer=setTimeout(function renew(){
        if(document.activeElement?.matches('textarea,input,select')){rerenderTimer=setTimeout(renew,1500);return}
        fetchWorkbench().catch(()=>{});
      },300);
    });
    es.onerror = () => orb?.classList.add('offline');
  } catch {
    orb?.classList.add('offline');
  }
}

fetch('/station-names.json').then(r=>r.json()).then(names=>{
  stationLabels=names;
  if(wbState)renderAll();
}).catch(()=>{});
initTheme();
startClock();
bindGlobalEvents();
fetchWorkbench().catch((e) => toast(`加载失败：${e.message}`));
connectSse();

function renderStationStrip(stations){
  const strip=document.getElementById('stationStrip');
  strip.replaceChildren();
  for(const m of stations){
    const items=(wbState.plan?.items||[]).filter(i=>i.machineId===m.id&&i.status!=='cancelled');
    const task=items.find(i=>i.status!=='done')||items[0];
    const card=document.createElement('article');
    const pct=Math.round(items.reduce((n,i)=>n+i.progressPct,0)/Math.max(1,items.length));
    card.classList.toggle('here',m.id===localStationId);
    card.innerHTML='<header><b>'+escapeHtml(getStationShortName(m))+'</b><em>'+'★'.repeat(task?.stars||0)+'</em></header><p>'+escapeHtml(task?.title||'尚未排期')+'</p><footer><progress max="100" value="'+pct+'"></progress>'+pct+'%</footer>';
    card.title=items.map(i=>i.title).join(' · ');
    strip.append(card);
  }
}
