const API_BASE = window.location.origin;
let currentState = null;

const $ = (sel) => document.querySelector(sel);

const ACCOUNT_URLS = {
  geminiHome: 'https://gemini.google.com/app',
  chatgptHome: 'https://chatgpt.com/',
  chatgptUsage: 'https://chatgpt.com/codex/settings/usage',
  openaiBilling: 'https://platform.openai.com/settings/organization/billing/overview',
  flow: 'https://labs.google/fx/tools/flow',
  music: 'https://labs.google/fx/tools/music-fx',
  colab: 'https://colab.research.google.com/',
  api: 'https://aistudio.google.com/',
  gcpBilling: 'https://console.cloud.google.com/billing',
  driveMaster: 'https://drive.google.com/drive/my-drive',
};

const SUB_EXPIRY_STORAGE_KEY = 'careydock_sub_expiry_map';
const PRIMARY_ACCOUNT_STORAGE_KEY = 'careydock_primary_account';
const EXPIRY_BANNER_COLLAPSED_KEY = 'careydock_expiry_banner_collapsed';

function isExpiryBannerCollapsed() {
  try {
    return localStorage.getItem(EXPIRY_BANNER_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

window.toggleExpiryBanner = () => {
  try {
    localStorage.setItem(EXPIRY_BANNER_COLLAPSED_KEY, isExpiryBannerCollapsed() ? '0' : '1');
  } catch {}
  renderAll();
};

const DEFAULT_PRIMARY_BY_MACHINE = {
  'office-a': 'pro-1',
  'office-b': 'pro-2',
  'office-c': 'pro-3',
  'office-d': 'pro-4',
  'home-main': 'pro-2',
  'hub-macmini': 'pro-2',
  'laptop-show': 'none',
};

const EXPIRY_ALERT_MACHINES = new Set(['office-b', 'home-main', 'hub-macmini']);

function shouldShowExpiryReminder(s) {
  const params = new URLSearchParams(window.location.search);
  const machineId = (params.get('machine')?.trim() || s?.localConfig?.machineId || '').toLowerCase();
  if (machineId) return EXPIRY_ALERT_MACHINES.has(machineId);
  if (typeof s?.expiryAlertsEnabled === 'boolean') return s.expiryAlertsEnabled;
  return false;
}

function resolveLocalPrimaryAccount(s) {
  const params = new URLSearchParams(window.location.search);
  const urlPrimary = params.get('primary')?.trim();
  if (urlPrimary) return urlPrimary === 'none' ? null : urlPrimary;

  try {
    const saved = localStorage.getItem(PRIMARY_ACCOUNT_STORAGE_KEY)?.trim();
    if (saved) return saved === 'none' ? null : saved;
  } catch {}

  const cfgPrimary = s?.localConfig?.primaryAccount;
  if (typeof cfgPrimary === 'string' && cfgPrimary.trim()) {
    const v = cfgPrimary.trim();
    if (v === 'none') return null;
    if (v !== 'all-low-freq') return v;
  }

  const machineId = params.get('machine')?.trim() || s?.localConfig?.machineId;
  if (machineId) {
    const m = (s?.machines || []).find((x) => x.id === machineId);
    if (m?.primaryAccount) {
      if (m.primaryAccount === 'none') return null;
      if (m.primaryAccount !== 'all-low-freq') return m.primaryAccount;
    }
    if (DEFAULT_PRIMARY_BY_MACHINE[machineId]) {
      return DEFAULT_PRIMARY_BY_MACHINE[machineId] === 'none' ? null : DEFAULT_PRIMARY_BY_MACHINE[machineId];
    }
  }
  return 'pro-2';
}

/* ==========================================================================
   T3 原生主题实时同步引擎（跟随 T3 任意深色 / 浅色 / 自定义主题色板）
   ========================================================================== */
function applyTheme(mode) {
  const resolved =
    mode === 'light' || mode === 'dark'
      ? mode
      : window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
  document.documentElement.setAttribute('data-theme', resolved);
  document.documentElement.style.colorScheme = resolved;
  return resolved;
}

function applyT3Tokens(tokens) {
  if (!tokens || typeof tokens !== 'object') return;
  const root = document.documentElement.style;
  if (tokens.cardBg) root.setProperty('--t3-card-bg', tokens.cardBg);
  if (tokens.foreground) root.setProperty('--t3-fg', tokens.foreground);
  if (tokens.mutedForeground) root.setProperty('--t3-muted', tokens.mutedForeground);
  if (tokens.border) root.setProperty('--t3-border', tokens.border);
  if (tokens.hoverBg) root.setProperty('--t3-hover', tokens.hoverBg);
  if (tokens.surfaceBg) root.setProperty('--t3-surface', tokens.surfaceBg);
  if (tokens.slotBg) root.setProperty('--t3-slot', tokens.slotBg);
  if (tokens.fontSans) root.setProperty('--t3-font', tokens.fontSans);
}

(function initThemeAndEmbed() {
  const params = new URLSearchParams(window.location.search);
  const urlTheme = params.get('theme');
  const savedTheme = localStorage.getItem('careydock_theme');
  applyTheme(urlTheme || savedTheme || 'dark');

  if (params.get('embed') === '1') {
    document.body.classList.add('embed-mode');
    try {
      window.parent?.postMessage({ type: 'careydock:request-theme' }, '*');
    } catch {}
  }

  window.matchMedia?.('(prefers-color-scheme: light)')?.addEventListener('change', () => {
    if (!localStorage.getItem('careydock_theme') && !new URLSearchParams(window.location.search).get('theme')) {
      applyTheme('auto');
    }
  });

  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'careydock:theme') {
      if (ev.data.theme === 'light' || ev.data.theme === 'dark') {
        applyTheme(ev.data.theme);
      }
      if (ev.data.tokens) {
        applyT3Tokens(ev.data.tokens);
      }
    }
  });
})();

function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function pulseOrb() {
  const orb = $('#connectionOrb');
  if (!orb) return;
  orb.classList.add('pulse');
  setTimeout(() => orb.classList.remove('pulse'), 320);
}

async function api(path, body = null) {
  const opts = body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { method: 'GET' };
  const res = await fetch(`${API_BASE}${path}`, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  pulseOrb();
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==========================================================================
   多账号隔离浏览器跳转：通知宿主 T3 使用对应账号的独立 Browser Profile 打开目标页
   ========================================================================== */
window.openAccountUrl = (url, accountId, label) => {
  const host = new URL(url, window.location.origin).hostname;
  const guarded = ['gemini.google.com', 'colab.research.google.com', 'labs.google', 'flow.google.com', 'flowmusic.app'].includes(host);
  if (guarded) {
    if (document.body.classList.contains('embed-mode') && window.parent !== window) {
      window.parent.postMessage({ type: 'careydock:open-bound-account-url', url, accountId }, '*');
    }
    toast(`仅允许以 ${accountId} 的独立配置打开。若未打开，请在该账号的浏览器配置中进入。`);
    return;
  }
  if (document.body.classList.contains('embed-mode') && window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'careydock:open-url', url, accountId }, '*');
    toast(`正在以 ${accountId} 打开 ${label || '页面'}...`);
  } else {
    window.open(url, '_blank', 'noopener');
  }
};

/* ==========================================================================
   连续动态额度色温引擎（核心保留）：
   100% 翡翠绿 (#34D399) → 60% 冰海蓝 (#38BDF8) → 45% 琥珀金 (#F59E0B) →
   30% 信号橙 (#F97316) → 10% 警戒红 (#EF4444)
   ========================================================================== */
function lerpRgb(c1, c2, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * k),
    Math.round(c1[1] + (c2[1] - c1[1]) * k),
    Math.round(c1[2] + (c2[2] - c1[2]) * k),
  ];
}

function rgbCss(rgb, a = 1) {
  return a >= 1 ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})` : `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

function getQuotaTheme(pctRaw, isCooldown = false) {
  if (isCooldown) {
    return {
      color: '#fb7185',
      glow: 'rgba(251, 113, 133, 0.5)',
      faderGrad: 'linear-gradient(90deg, rgba(153, 27, 27, 0.36), rgba(239, 68, 68, 0.48) 58%, rgba(251, 113, 133, 0.56) 100%)',
      barGrad: 'linear-gradient(90deg, #991b1b, #ef4444 60%, #fb7185 100%)',
    };
  }
  const p = Math.max(0, Math.min(100, Number(pctRaw) || 0));
  const GREEN = [52, 211, 153];
  const BLUE = [56, 189, 248];
  const GOLD = [245, 158, 11];
  const ORANGE = [249, 115, 22];
  const RED = [239, 68, 68];

  if (p >= 60) {
    const t = (p - 60) / 40;
    const rgb = lerpRgb(BLUE, GREEN, t);
    const startRgb = lerpRgb([37, 99, 235], [5, 150, 105], t);
    const endRgb = lerpRgb([125, 211, 252], [110, 231, 183], t);
    return {
      color: rgbCss(rgb),
      glow: rgbCss(rgb, 0.48),
      faderGrad: `linear-gradient(90deg, ${rgbCss(startRgb, 0.32)}, ${rgbCss(rgb, 0.48)} 58%, ${rgbCss(endRgb, 0.56)} 100%)`,
      barGrad: `linear-gradient(90deg, ${rgbCss(startRgb)}, ${rgbCss(rgb)} 58%, ${rgbCss(endRgb)} 100%)`,
    };
  }
  if (p >= 45) {
    const t = (p - 45) / 15;
    const rgb = lerpRgb(GOLD, BLUE, t);
    const startRgb = lerpRgb([180, 83, 9], [37, 99, 235], t);
    const endRgb = lerpRgb([252, 211, 77], [125, 211, 252], t);
    return {
      color: rgbCss(rgb),
      glow: rgbCss(rgb, 0.48),
      faderGrad: `linear-gradient(90deg, ${rgbCss(startRgb, 0.34)}, ${rgbCss(rgb, 0.5)} 58%, ${rgbCss(endRgb, 0.58)} 100%)`,
      barGrad: `linear-gradient(90deg, ${rgbCss(startRgb)}, ${rgbCss(rgb)} 58%, ${rgbCss(endRgb)} 100%)`,
    };
  }
  if (p >= 30) {
    const t = (p - 30) / 15;
    const rgb = lerpRgb(ORANGE, GOLD, t);
    const startRgb = lerpRgb([194, 65, 12], [180, 83, 9], t);
    const endRgb = lerpRgb([251, 146, 60], [252, 211, 77], t);
    return {
      color: rgbCss(rgb),
      glow: rgbCss(rgb, 0.5),
      faderGrad: `linear-gradient(90deg, ${rgbCss(startRgb, 0.34)}, ${rgbCss(rgb, 0.5)} 58%, ${rgbCss(endRgb, 0.58)} 100%)`,
      barGrad: `linear-gradient(90deg, ${rgbCss(startRgb)}, ${rgbCss(rgb)} 58%, ${rgbCss(endRgb)} 100%)`,
    };
  }
  const t = Math.max(0, (p - 10) / 20);
  const rgb = lerpRgb(RED, ORANGE, t);
  const startRgb = lerpRgb([153, 27, 27], [194, 65, 12], t);
  const endRgb = lerpRgb([252, 165, 165], [251, 146, 60], t);
  return {
    color: rgbCss(rgb),
    glow: rgbCss(rgb, 0.52),
    faderGrad: `linear-gradient(90deg, ${rgbCss(startRgb, 0.34)}, ${rgbCss(rgb, 0.5)} 58%, ${rgbCss(endRgb, 0.58)} 100%)`,
    barGrad: `linear-gradient(90deg, ${rgbCss(startRgb)}, ${rgbCss(rgb)} 58%, ${rgbCss(endRgb)} 100%)`,
  };
}

const VERNIER_TICKS = (() => {
  let html = '';
  for (let i = 0; i <= 20; i++) {
    html += `<span class="tick ${i % 5 === 0 ? 'major' : ''}"></span>`;
  }
  return html;
})();

function formatCompactNum(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`;
  return String(v);
}

function formatUsd(n) {
  const v = Number(n) || 0;
  return `$${v % 1 === 0 ? v.toFixed(0) : Number(v.toFixed(2))}`;
}

/* ==========================================================================
   精准倒计时格式化工具：
   1. 周重置倒计时：「X天X时X分后重置」（少于1天为「X时X分后重置」）
   2. 订阅到期倒计时：「X个月Y天后订阅到期」（少于1个月为「Y天后订阅到期」）
   ========================================================================== */
function formatResetCountdown(isoStr, { compact = false } = {}) {
  if (!isoStr) return '';
  const targetMs = Date.parse(isoStr);
  if (!Number.isFinite(targetMs)) return '';
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) return '已过重置·待刷新';
  if (diffMs <= 60000) return '即将重置';
  const totalMin = Math.floor(diffMs / 60000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return compact ? `${d}天${h}时后重置` : `${d}天${h}时${m}分后重置`;
  if (h > 0) return `${h}时${m}分后重置`;
  return `${m}分后重置`;
}

function getSavedExpiryMap() {
  try {
    return JSON.parse(localStorage.getItem(SUB_EXPIRY_STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function resolveSubscriptionExpiryDate(accountId, asset) {
  const customMap = getSavedExpiryMap();
  if (customMap[accountId]) return customMap[accountId];
  if (asset?.promoExpiresAt) return asset.promoExpiresAt;
  if (asset?.subscriptionExpiresAt) return asset.subscriptionExpiresAt;
  if (asset?.billingCycle === 'annual' && asset?.subscribedDate) {
    const parts = String(asset.subscribedDate).split('-').map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return `${parts[0] + 1}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`;
    }
  }
  return null;
}

function formatSubscriptionCountdown(dateStr) {
  if (!dateStr) return '设置订阅到期日';
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || !parts.every(Number.isFinite)) return '设置订阅到期日';

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (diffDays <= 0) return '⚠ 已到期·查续费';
  if (diffDays <= 10) return `⚠ ${diffDays}天后到期·关订阅`;

  let months = (target.getFullYear() - today.getFullYear()) * 12 + (target.getMonth() - today.getMonth());
  let anchor = new Date(today.getFullYear(), today.getMonth() + months, today.getDate());
  if (anchor > target) {
    months -= 1;
    anchor = new Date(today.getFullYear(), today.getMonth() + months, today.getDate());
  }
  const days = Math.round((target.getTime() - anchor.getTime()) / 86400000);

  if (months >= 1 && days > 0) return `${months}个月${days}天后订阅到期`;
  if (months >= 1 && days === 0) return `${months}个月后订阅到期`;
  return `${days}天后订阅到期`;
}

window.setLocalPrimaryAccount = (accountId) => {
  const cur = resolveLocalPrimaryAccount(currentState);
  const next = cur === accountId ? '' : accountId;
  try {
    if (next) localStorage.setItem(PRIMARY_ACCOUNT_STORAGE_KEY, next);
    else localStorage.removeItem(PRIMARY_ACCOUNT_STORAGE_KEY);
  } catch {}
  renderAll();
  toast(next ? `已将 ${next} 设为本机主号并置顶` : '已恢复按本机安装配置显示主号');
};

window.editSubscriptionExpiry = (accountId, currentDateStr) => {
  const input = window.prompt(
    `设置「${accountId}」订阅到期日期（格式 YYYY-MM-DD，留空恢复默认）：`,
    currentDateStr || '',
  );
  if (input === null) return;
  const trimmed = input.trim();
  const map = getSavedExpiryMap();
  if (!trimmed) {
    delete map[accountId];
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    map[accountId] = trimmed;
  } else {
    toast('日期格式请使用 YYYY-MM-DD（如 2030-01-01）');
    return;
  }
  localStorage.setItem(SUB_EXPIRY_STORAGE_KEY, JSON.stringify(map));
  renderAll();
  toast(`已更新 ${accountId} 订阅到期倒计时`);
};

/* ==========================================================================
   4 张账号一体化卡片：每个卡片 WEB 在顶上、AGY 在下方；完全自动校准不可手拖
   ========================================================================== */
function groupAccounts(s, primaryAccountId = null) {
  const buckets = s.buckets || [];
  const assets = s.assets || [];
  const assetByAccount = new Map(assets.map((a) => [a.accountId, a]));

  const orderedIds = [];
  for (const a of assets) {
    if (!orderedIds.includes(a.accountId)) orderedIds.push(a.accountId);
  }
  for (const b of buckets) {
    if (!orderedIds.includes(b.accountId)) orderedIds.push(b.accountId);
  }

  // 本机设定的「主号」自动置顶排第 1 张卡片
  if (primaryAccountId && orderedIds.includes(primaryAccountId)) {
    orderedIds.sort((a, b) => (a === primaryAccountId ? -1 : b === primaryAccountId ? 1 : 0));
  }

  return orderedIds.map((accountId) => {
    const acctBuckets = buckets
      .filter((b) => b.accountId === accountId)
      .sort((a, b) => {
        // WEB 置顶，AGY 在下，Codex 独立
        const rank = (ch) => (ch === 'gemini-web' ? 0 : ch === 'antigravity' ? 1 : 2);
        return rank(a.channel) - rank(b.channel);
      });
    const asset = assetByAccount.get(accountId) || null;
    const isCodex = acctBuckets.some((b) => b.channel === 'codex');
    return { accountId, buckets: acctBuckets, asset, isCodex };
  });
}

function renderChannelMeter(b) {
  const isGemini = b.channel === 'gemini-web';
  const isCodex = b.channel === 'codex';
  const hasT3Quota = b.liveSource === 't3-official';
  const webQuota = isGemini && !hasT3Quota && b.status!=='unknown' ? b.geminiWebQuota : null;
  const hasQuota = b.liveSource==="demo" || hasT3Quota || Boolean(webQuota);
  const pct = hasQuota ? Math.max(0, Math.min(100, Number(webQuota?.session?.remainingPct ?? b.remainingPct) || 0)) : 0;
  const isCd = webQuota ? pct === 0 : hasT3Quota && b.status === 'cooldown';
  const th = getQuotaTheme(pct, isCd);
  const chName = isGemini ? 'Gemini Web' : b.channel === 'antigravity' ? 'Antigravity' : 'Codex';
  const liveWindows = Array.isArray(b.liveWindows) ? b.liveWindows : [];
  const liveSessionWin = liveWindows.find((w) => w.kind === 'session' && w.resetsAt) || liveWindows.find((w) => w.kind === 'session');
  const liveWeeklyWin = liveWindows.find((w) => w.kind === 'weekly' && w.resetsAt) || liveWindows.find((w) => w.kind === 'weekly');

  const isCodexWeeklyOnly = isCodex && hasT3Quota && !liveSessionWin && (Number(b.windowHours) >= 24 || Boolean(liveWeeklyWin));
  const winHours = Number(b.windowHours) || 5;
  const sessionIso = webQuota
    ? webQuota.session?.resetsAt
    : isCodexWeeklyOnly
      ? (liveWeeklyWin?.resetsAt || b.weeklyResetsAt || null)
      : (liveSessionWin?.resetsAt || b.sessionResetsAt || b.nextRecoverAt || null);
  const weeklyIso = webQuota
    ? webQuota.weekly?.resetsAt
    : (liveWeeklyWin?.resetsAt || b.weeklyResetsAt || null);

  const webAgeMs = webQuota?.capturedAt ? Date.now() - Date.parse(webQuota.capturedAt) : 0;
  const webStaleTag = webQuota && Number.isFinite(webAgeMs) && webAgeMs > 4 * 3600 * 1000 ? '·旧读数' : '';
  const resetText = sessionIso ? `${formatResetCountdown(sessionIso)}${webStaleTag}` : (hasT3Quota && pct >= 99 ? '满额待触发' : '');

  const weeklyValue = webQuota ? webQuota.weekly?.remainingPct : (hasT3Quota || b.liveSource==="demo") ? b.weeklyRemainingPct : null;
  const hasWeekly = typeof weeklyValue === 'number' && Number.isFinite(weeklyValue) && !isCodexWeeklyOnly;
  const weeklyPct = hasWeekly ? Math.max(0, Math.min(100, Math.round(weeklyValue))) : null;
  const weeklyTh = hasWeekly ? getQuotaTheme(weeklyPct, weeklyPct <= 0) : null;
  const weeklyResetStr = weeklyIso ? formatResetCountdown(weeklyIso, { compact: true }) : '';
  const weeklyTitle = webQuota ? 'Gemini Web 周限' : '周限';
  const weeklyRedCard = b.channel === 'antigravity' && hasWeekly && weeklyPct <= 10;

  const detailTooltip = b.liveSource==="demo" ? "示例余额" : webQuota
    ? `Gemini 官方用量页 · 采集于 ${new Date(webQuota.capturedAt).toLocaleString('zh-CN')}${weeklyResetStr ? ` · 周窗${weeklyResetStr}` : ''}`
    : hasT3Quota
      ? `T3 官方实时同步${b.liveSyncedAt ? ` · ${new Date(b.liveSyncedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}${weeklyResetStr ? ` · 周窗${weeklyResetStr}` : ''}`
      : isGemini
        ? '等待 Gemini 网页用量'
        : 'T3 未提供用量';

  const mainLabelPrefix = isCodexWeeklyOnly ? '周限额' : `${winHours}h限额`;
  const mainQuotaReadout = !hasQuota ? `<span class="quota-desc">${detailTooltip}</span>` : isCd
    ? `<span class="quota-desc"><span class="q-hi mono" style="color:${th.color}">${mainLabelPrefix}</span><span class="q-hi mono" style="color:${th.color}">0%</span></span>`
    : `<span class="quota-desc"><span class="q-hi mono" style="color:${th.color}">${mainLabelPrefix}</span>剩余<span class="q-hi mono" style="color:${th.color}">${pct}%</span></span>`;

  const weeklyBarHtml = hasWeekly
    ? `<div class="window-meter" title="${escapeHtml(`${weeklyTitle}剩余 ${weeklyPct}%${weeklyResetStr ? ` · ${weeklyResetStr}` : ''}`)}">
        <div class="window-bar">
          <div class="window-bar-fill" style="width:${weeklyPct}%;background:${weeklyTh.barGrad};"></div>
          <span class="window-seg-ticks"><i></i><i></i><i></i><i></i><i></i><i></i></span>
        </div>
        <span class="window-time">${weeklyRedCard ? '<strong style="color:#f43f5e">红牌·导流Gemini </strong>' : ''}${weeklyTitle} ${weeklyPct}%${weeklyResetStr ? ` · ${escapeHtml(weeklyResetStr)}` : ''}</span>
      </div>`
    : '';

  return `<div class="ch-meter" data-bucket="${b.id}" style="--ch-color:${th.color};--ch-grad:${th.faderGrad};--ch-bar:${th.barGrad};--ch-glow:${th.glow};">
    <div class="ch-meter-head">
      <span class="ch-meter-name">
        <span class="ch-dot ${isCd ? 'cooldown' : ''}"></span>
        <span class="ch-title-text">${chName}</span>
        ${resetText ? `<span class="ch-reset-tag mono">${escapeHtml(resetText)}</span>` : ''}
      </span>
      <span class="fader-readout">${mainQuotaReadout}</span>
    </div>
    <div class="vernier-track" title="${escapeHtml(detailTooltip)}">
      <div class="vernier-fill ${isCd ? 'cooldown' : ''}" style="width:${pct}%"></div>
      <div class="vernier-needle ${isCd ? 'cooldown' : ''}" style="left:${pct}%"></div>
      ${VERNIER_TICKS}
    </div>
    ${weeklyBarHtml}
  </div>`;
}

function renderAccountAssets(a) {
  const acct = escapeHtml(a.accountId);
  const flowRem = Number(a.flowCreditsRemaining ?? 0);
  const flowMax = Number(a.flowCreditsMonthly ?? 1000);
  const musicRem = Number(a.flowMusicRemaining ?? 10000);
  const musicMax = Number(a.flowMusicMonthly ?? 10000);
  const colabRem = Number(a.colabUnitsRemaining ?? 0);
  const colabMax = Number(a.colabUnitsMonthly ?? 200);
  const apiMonthly = Number(a.apiCreditMonthly ?? 10);
  const apiFixed = Number(a.apiCreditFixedCost ?? 0);
  const apiRem = Number(a.apiCreditRemaining ?? Math.max(0, apiMonthly - apiFixed));
  const gcpTotal = Number(a.gcpTrialTotal ?? 300);
  const gcpRem = Number(a.gcpTrialRemaining ?? gcpTotal);
  const driveUsed = Number(a.driveUsedGb ?? 0);
  const driveTotal = Number(a.driveTotalGb ?? 5120);
  const driveTotalTb = (driveTotal / 1024).toFixed(0);
  const driveLabel = driveUsed >= 1024 ? `${(driveUsed / 1024).toFixed(1)}/${driveTotalTb}T` : `${driveUsed}G/${driveTotalTb}T`;

  const flowPct = flowMax > 0 ? Math.round((flowRem / flowMax) * 100) : 100;
  const musicPct = musicMax > 0 ? Math.round((musicRem / musicMax) * 100) : 100;
  const colabPct = colabMax > 0 ? Math.round((colabRem / colabMax) * 100) : 100;
  const apiPct = apiMonthly > 0 ? Math.round((apiRem / apiMonthly) * 100) : 100;
  const gcpPct = gcpTotal > 0 ? Math.round((gcpRem / gcpTotal) * 100) : 100;
  const driveFreePct = driveTotal > 0 ? Math.max(0, Math.min(100, Math.round(((driveTotal - driveUsed) / driveTotal) * 100))) : 100;

  return `<div class="acct-assets google-grid" oncontextmenu="event.preventDefault();editAsset('${acct}', ${flowRem}, ${musicRem}, ${colabRem}, ${apiRem}, ${gcpRem}, ${driveUsed})" title="点击按钮直达对应账号页面 · 右键可更新月度与赠金台账">
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.flow}', '${acct}', 'Flow')" title="以 ${acct} 打开 Google Flow 视频工坊">
      <span class="ap-k">Flow</span>
      <span class="ap-v mono" style="color:${getQuotaTheme(flowPct).color}">${formatCompactNum(flowRem)}</span>
    </button>
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.music}', '${acct}', 'Music')" title="以 ${acct} 打开 Google Flow Music">
      <span class="ap-k">Music</span>
      <span class="ap-v mono" style="color:${getQuotaTheme(musicPct).color}">${formatCompactNum(musicRem)}</span>
    </button>
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.colab}', '${acct}', 'Colab')" title="以 ${acct} 打开 Google Colab">
      <span class="ap-k">Colab</span>
      <span class="ap-v mono" style="color:${getQuotaTheme(colabPct).color}">${colabRem}</span>
    </button>
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.api}', '${acct}', 'AI Studio')" title="以 ${acct} 打开 Google AI Studio（月度 $${apiMonthly} API 赠金）">
      <span class="ap-k">API</span>
      <span class="ap-v mono" style="color:${getQuotaTheme(apiPct).color}">${formatUsd(apiRem)}</span>
    </button>
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.gcpBilling}', '${acct}', 'GCP $300 赠金')" title="以 ${acct} 打开 Google Cloud 结算页（$${gcpTotal} 新号云赠金）">
      <span class="ap-k">GCP赠金</span>
      <span class="ap-v mono" style="color:${getQuotaTheme(gcpPct).color}">${formatUsd(gcpRem)}</span>
    </button>
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.driveMaster}', 'pro-2', '主盘 Drive')" title="打开 demo-pro-2@example.com 共享主盘 Google Drive">
      <span class="ap-k">Drive</span>
      <span class="ap-v mono" style="color:${getQuotaTheme(driveFreePct).color}">${driveLabel}</span>
    </button>
  </div>`;
}

function renderCodexFooter(codexAsset, codexBucket) {
  const apiMonthly = Number(codexAsset?.apiCreditMonthly ?? 0);
  const apiRem = Number(codexAsset?.apiCreditRemaining ?? apiMonthly);
  const apiPct = apiMonthly > 0 ? Math.round((apiRem / apiMonthly) * 100) : 100;
  const apiValText = apiRem < apiMonthly ? `${formatUsd(apiRem)}/${formatUsd(apiMonthly)}` : formatUsd(apiRem);
  const isOfficialSynced = codexBucket?.liveSource === 't3-official';
  const statusText = isOfficialSynced ? '官方同步 ↗' : '用量页 ↗';

  return `<div class="acct-assets codex-grid" oncontextmenu="event.preventDefault();editCodexAsset(${apiRem}, ${apiMonthly})" title="点击按钮直达对应页面 · 右键可修改独立 API 预算">
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.openaiBilling}', 'shared-gpt-pro', 'OpenAI API 赠金')" title="每月与 ChatGPT 订阅金额一致的 OpenAI API 赠金（${formatUsd(apiMonthly)}/月）· 点击打开账单页 · 右键修改">
      <span class="ap-k">API赠金（订阅等额）</span>
      <span class="ap-v mono" style="color:${getQuotaTheme(apiPct).color}">${apiValText}</span>
    </button>
    <button type="button" class="asset-pill" onclick="openAccountUrl('${ACCOUNT_URLS.chatgptUsage}', 'shared-gpt-pro', 'Codex 用量')" title="打开 ChatGPT Codex 实时用量页">
      <span class="ap-k">Codex 用量</span>
      <span class="ap-v" style="color:${isOfficialSynced ? getQuotaTheme(100).color : 'var(--t3-fg)'}">${statusText}</span>
    </button>
  </div>`;
}

function renderAll() {
  if (!currentState) return;
  const s = currentState;
  const primaryAccountId = resolveLocalPrimaryAccount(s);
  const accounts = groupAccounts(s, primaryAccountId);
  const container = $('#accountCards');
  if (!container) return;

  const showExpiryReminder = shouldShowExpiryReminder(s);
  const activeExpiryAlerts = showExpiryReminder && Array.isArray(s.expiryAlerts) ? s.expiryAlerts : [];
  const expiryCollapsed = isExpiryBannerCollapsed();
  const expiryBannerHtml = activeExpiryAlerts.length
    ? `<section class="acct-card" style="border-color:rgba(245,158,11,.55);background:rgba(245,158,11,.08);padding:7px 10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;${expiryCollapsed ? '' : 'margin-bottom:5px;'}" title="仅主控工作站 / 家里 / Mac 显示">
          <div style="font-size:12px;font-weight:600;color:#d97706;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">⏰ 订阅到期提醒 (${activeExpiryAlerts.length})</div>
          <button type="button" onclick="toggleExpiryBanner()" aria-expanded="${expiryCollapsed ? 'false' : 'true'}" title="${expiryCollapsed ? '展开订阅到期提醒' : '隐藏订阅到期提醒'}" style="display:inline-flex;align-items:center;gap:3px;border:1px solid rgba(217,119,6,.32);background:rgba(255,255,255,.55);color:#b45309;border-radius:6px;padding:1px 7px;font-size:11px;line-height:1.5;cursor:pointer;flex-shrink:0;">
            <span>${expiryCollapsed ? '展开' : '隐藏'}</span>
            <span>${expiryCollapsed ? '▾' : '▴'}</span>
          </button>
        </div>
        ${expiryCollapsed ? '' : activeExpiryAlerts.map((a) => `<div style="font-size:11.5px;line-height:1.45;color:var(--t3-fg);">${escapeHtml(a.message)}</div>`).join('')}
      </section>`
    : '';

  container.innerHTML =

    expiryBannerHtml +
    accounts
    .map((acct) => {
      const acctEsc = escapeHtml(acct.accountId);
      const homeUrl = acct.isCodex ? ACCOUNT_URLS.chatgptHome : ACCOUNT_URLS.geminiHome;
      const homeLabel = acct.isCodex ? 'ChatGPT 首页' : 'Gemini 首页';
      const expiryDate = resolveSubscriptionExpiryDate(acct.accountId, acct.asset);
      const expiryText = formatSubscriptionCountdown(expiryDate);
      const isLocalPrimary = Boolean(primaryAccountId && acct.accountId === primaryAccountId);

      return `<section class="acct-card" data-account="${acctEsc}">
        <div class="acct-card-head">
          <div class="acct-card-title-wrap">
            <button type="button" class="acct-name-btn" onclick="openAccountUrl('${homeUrl}', '${acctEsc}', '${homeLabel}')" oncontextmenu="event.preventDefault();setLocalPrimaryAccount('${acctEsc}')" title="点击以 ${acctEsc} 独立配置打开${homeLabel} · 右键可设为本机主号">
              <span>${acctEsc}</span>
              <span class="acct-jump-arrow">↗</span>
            </button>
            ${isLocalPrimary ? '<span class="master-tag" title="当前电脑设定主号（安装时按机位自动配置）">主</span>' : ''}
          </div>
          ${showExpiryReminder ? `<button type="button" class="acct-expiry-btn" onclick="editSubscriptionExpiry('${acctEsc}', '${escapeHtml(expiryDate || '')}')" title="点击修改 ${acctEsc} 的订阅到期日期">${escapeHtml(expiryText)}</button>` : ''}
        </div>
        ${acct.buckets.map(b=>renderChannelMeter(b)).join("")}
        ${renderDailyUsage(s.distribution,acct.accountId)}
        ${acct.isCodex ? renderCodexFooter(acct.asset, acct.buckets[0]) : acct.asset ? renderAccountAssets(acct.asset) : ''}
      </section>`;
    })
    .join('');
}

window.editAsset = async (accountId, flowRem, musicRem, colabRem, apiRem, gcpRem, driveUsed) => {
  const input = window.prompt(
    `更新「${accountId}」资产台账（逗号分隔：Flow视频, FlowMusic, ColabCCU, 月度API余$, GCP300赠金余$, Drive已用GB）：`,
    `${flowRem},${musicRem},${colabRem},${apiRem},${gcpRem},${driveUsed}`,
  );
  if (!input) return;
  const [f, m, c, apiVal, gcpVal, d] = input.split(',').map((x) => Number(x.trim()));
  await api('/api/assets/update', {
    accountId,
    flowCreditsRemaining: Number.isFinite(f) ? f : flowRem,
    flowMusicRemaining: Number.isFinite(m) ? m : musicRem,
    colabUnitsRemaining: Number.isFinite(c) ? c : colabRem,
    apiCreditRemaining: Number.isFinite(apiVal) ? apiVal : apiRem,
    gcpTrialRemaining: Number.isFinite(gcpVal) ? gcpVal : gcpRem,
    driveUsedGb: Number.isFinite(d) ? d : driveUsed,
  });
  toast(`已更新 ${accountId} 资产台账`);
};

window.editCodexAsset = async (apiRem, apiMonthly) => {
  const input = window.prompt(
    `更新独立 API 台账（逗号分隔，当前剩余美元、月预算美元）：`,
    `${apiRem},${apiMonthly}`,
  );
  if (!input) return;
  const [remVal, monthlyVal] = input.split(',').map((x) => Number(x.trim()));
  const nextMonthly = Number.isFinite(monthlyVal) && monthlyVal > 0 ? monthlyVal : apiMonthly;
  const nextRem = Number.isFinite(remVal) ? remVal : apiRem;
  await api('/api/assets/update', {
    accountId: 'shared-gpt-pro',
    subscriptionPriceUsd: nextMonthly,
    apiCreditMonthly: nextMonthly,
    apiCreditRemaining: nextRem,
  });
  toast(`已更新 chatgpt API 赠金（$${nextRem}/$${nextMonthly}）`);
};

async function refreshGeminiWebUsage() {
  const url = '/api/gemini-web/quotas';
  const response = await fetch(API_BASE + url);
  if (response.status === 403) return null;
  if (!response.ok) throw new Error('Gemini 额度服务暂不可用');
  if (!(await response.json()).enabled) return null;
  let status = await api(url, {});
  const deadline = Date.now() + 245000;
  while (status.state === 'pending' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    status = await api(url);
  }
  if (status.state !== 'complete') throw new Error(status.error || 'Gemini 额度读取超时');
  return status;
}

$('#btnRefresh')?.addEventListener('click', async () => {
  const btn = $('#btnRefresh');
  if (btn) btn.disabled = true;
  btn?.classList.add('spinning');
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'careydock:refresh-all' }, '*');
    }
    const pullState = async () => {
      const data = await api('/api/state');
      currentState = data;
      renderAll();
    };
    await pullState();
    void refreshGemBridgeStatus();
    setTimeout(() => { void pullState().catch(() => {}); }, 1500);
    setTimeout(() => { void pullState().catch(() => {}); }, 3800);
    if (currentState?.buckets?.some((b) => b.channel === 'gemini-web' && b.liveSource !== 't3-official')) {
      const result = await refreshGeminiWebUsage();
      if (result) {
        await pullState();
        toast(`Gemini 已更新 ${result.updated}/${result.expected} 个账号`);
      }
    }
  } catch (err) {
    toast(`刷新失败：${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
    setTimeout(() => btn?.classList.remove('spinning'), 500);
  }
});

$('#btnThemeToggle')?.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = cur === 'light' ? 'dark' : 'light';
  localStorage.setItem('careydock_theme', next);
  applyTheme(next);
});

async function bootstrap() {
  try {
    const data = await api('/api/state');
    currentState = data;
    renderAll();
  } catch (err) {
    toast(`连接中枢失败：${err.message}`);
  }

  void refreshGemBridgeStatus();

  try {
    const es = new EventSource(`${API_BASE}/api/events`);
    const onHubPush = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.state) {
          currentState = { ...currentState, ...msg.state };
          renderAll();
        }
      } catch {}
    };
    es.onmessage = onHubPush;
    es.addEventListener('update', onHubPush);
    es.addEventListener('init', onHubPush);
  } catch {}

  setInterval(() => {
    if (currentState) renderAll();
  }, 60000);

  setInterval(() => {
    if (gemBridgeExpanded || gemBridgePairInfo) {
      void refreshGemBridgeStatus();
    }
  }, 15000);
}

/* ==========================================================================
   Web MCP 网页端代码接管引擎（GemBridge 集成控制模块）
   ========================================================================== */
const WEBMCP_EXPANDED_KEY = 'careydock_webmcp_expanded';
let gemBridgeState = null;
let gemBridgeBusy = false;
let gemBridgeExpanded = (() => {
  try {
    return localStorage.getItem(WEBMCP_EXPANDED_KEY) === '1';
  } catch {
    return false;
  }
})();
let gemBridgePairInfo = null;
let gemBridgePairTimer = null;

async function copyText(text, okMsg) {
  let copied = false;

  // 1. 优先尝试浏览器 Clipboard API
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {}
  }

  // 2. 跨源 iframe 下 Clipboard API 常被策略拦截，回退到 textarea + execCommand
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      copied = Boolean(document.execCommand('copy'));
      ta.remove();
    } catch {}
  }

  // 3. 终极兜底：通过本机 CareyDock Hub 回环接口直写操作系统剪贴板（100% 不受 iframe 权限策略限制）
  if (!copied) {
    try {
      const res = await api('/api/clipboard/copy', { text });
      copied = Boolean(res?.ok);
    } catch {}
  }

  if (copied) {
    if (okMsg) toast(okMsg);
    return true;
  }
  toast('复制失败，请手动复制');
  return false;
}

function updateHeadDot() {
  const dot = $('#webMcpHeadDot');
  if (!dot) return;
  dot.classList.remove('on', 'paused');
  if (!gemBridgeState?.running) return;
  if (gemBridgeState.writesPaused) dot.classList.add('paused');
  else dot.classList.add('on');
}

function renderGemBridgeCard() {
  const container = $('#webMcpCard');
  if (!container) return;
  updateHeadDot();

  const s = gemBridgeState;
  const installed = s ? Boolean(s.installed) : true;
  const running = Boolean(s?.running);
  const paused = Boolean(s?.writesPaused);
  const dotCls = running ? (paused ? 'paused' : 'on') : '';
  const stateLabel = !s
    ? '检测中'
    : !installed
      ? '未安装'
      : running
        ? paused
          ? '写入已冻结'
          : s.hasHttpsTunnel
            ? 'HTTPS 已就绪'
            : '仅本机运行'
        : '已停止';

  const nowMs = Date.now();
  const pairRemainSec =
    gemBridgePairInfo && gemBridgePairInfo.expiresAtMs > nowMs
      ? Math.ceil((gemBridgePairInfo.expiresAtMs - nowMs) / 1000)
      : 0;
  if (gemBridgePairInfo && pairRemainSec <= 0) {
    gemBridgePairInfo = null;
  }

  const headerHtml = `<div class="webmcp-bar">
    <button type="button" class="webmcp-title-btn" onclick="toggleWebMcpPanel()" title="展开 / 收起 Web MCP（GemBridge）网页端代码接管面板">
      <span class="webmcp-dot ${dotCls}"></span>
      <span>Web MCP</span>
      <span class="webmcp-state-tag ${dotCls}">${escapeHtml(stateLabel)}</span>
    </button>
    <div class="webmcp-bar-actions">
      <button type="button" class="webmcp-mini-btn ${running ? 'accent' : ''}" ${gemBridgeBusy ? 'disabled' : ''} onclick="gemBridgeQuickPair()" title="一键生成 2 分钟一次性 OAuth 配对码（若未运行将自动启动）">配对码</button>
      <button type="button" class="webmcp-mini-btn" onclick="toggleWebMcpPanel()" title="${gemBridgeExpanded ? '收起' : '展开'}">${gemBridgeExpanded ? '▴' : '▾'}</button>
    </div>
  </div>`;

  if (!gemBridgeExpanded) {
    const pairInline =
      gemBridgePairInfo && pairRemainSec > 0
        ? `<div class="webmcp-pair-box" style="margin-top:2px;">
            <span class="webmcp-pair-code mono">${escapeHtml(gemBridgePairInfo.code)}</span>
            <span class="webmcp-pair-meta mono">${pairRemainSec}s · 已复制</span>
          </div>`
        : '';
    container.innerHTML = headerHtml + pairInline;
    return;
  }

  const mcpUrl = s?.mcpUrl || 'http://127.0.0.1:8787/mcp';
  const wsName = s?.workspace ? String(s.workspace).split(/[/\\]/).filter(Boolean).pop() : 'CareyDock';
  const funnelNeedsAction = Boolean(s?.tailscale?.installed && !s?.hasHttpsTunnel);
  const funnelUrl = s?.funnelActionUrl || '';

  const funnelTipHtml = funnelNeedsAction
    ? `<div class="webmcp-funnel-tip">
        <span>${funnelUrl ? 'Tailscale 需一次性开通 Funnel' : '未激活 HTTPS Funnel（网页端必需）'}</span>
        ${
          funnelUrl
            ? `<button type="button" class="webmcp-mini-btn warn" onclick="openAccountUrl('${escapeHtml(funnelUrl)}', 'pro-2', '开通 Tailscale Funnel')">去开通 ↗</button>`
            : `<button type="button" class="webmcp-mini-btn warn" ${gemBridgeBusy ? 'disabled' : ''} onclick="gemBridgeEnableFunnel()">激活 Funnel</button>`
        }
      </div>`
    : '';

  const pairBoxHtml =
    gemBridgePairInfo && pairRemainSec > 0
      ? `<div class="webmcp-pair-box">
          <div>
            <div class="webmcp-pair-code mono">${escapeHtml(gemBridgePairInfo.code)}</div>
            <div class="webmcp-pair-meta">一次性 OAuth 配对码 · ${pairRemainSec}s 后失效</div>
          </div>
          <button type="button" class="webmcp-mini-btn accent" onclick="copyGemBridgeText('${escapeHtml(gemBridgePairInfo.code)}', '已复制配对码')">复制</button>
        </div>`
      : '';

  const bodyHtml = `<div class="webmcp-body">
    <div class="webmcp-meta-line">
      <span class="webmcp-meta-ws" title="${escapeHtml(s?.workspace || '')}">工作区: ${escapeHtml(wsName)} · Hub ${Number(s?.mcpHubCount || 0)} · 快照 ${Number(s?.checkpointsCount || 0)}</span>
      <span class="mono">${s?.version ? `v${escapeHtml(s.version)}` : ''}</span>
    </div>
    <div class="webmcp-url-row">
      <span class="webmcp-url-text mono" title="${escapeHtml(mcpUrl)}">${escapeHtml(mcpUrl)}</span>
      <button type="button" class="webmcp-mini-btn" onclick="copyGemBridgeText('${escapeHtml(mcpUrl)}', '已复制 /mcp 地址')">复制</button>
    </div>
    ${funnelTipHtml}
    ${pairBoxHtml}
    <div class="acct-assets google-grid">
      <button type="button" class="asset-pill" ${gemBridgeBusy ? 'disabled' : ''} onclick="gemBridgeToggleRun()" title="${running ? '停止 GemBridge 引擎' : '启动 GemBridge 并同步 CareyDock MCP'}">
        <span class="ap-k">引擎开关</span>
        <span class="ap-v" style="color:${running ? '#34d399' : 'var(--t3-fg)'}">${running ? '停止服务' : '一键启动'}</span>
      </button>
      <button type="button" class="asset-pill" ${gemBridgeBusy || !running ? 'disabled' : ''} onclick="gemBridgeTogglePause()" title="紧急冻结/恢复网页端对本机文件的写入权限（423 Locked）">
        <span class="ap-k">写保护</span>
        <span class="ap-v" style="color:${paused ? '#f59e0b' : 'var(--t3-fg)'}">${paused ? '已冻结·恢复' : '冻结写入'}</span>
      </button>
      <button type="button" class="asset-pill" onclick="openAccountUrl('${escapeHtml(s?.localUiUrl || 'http://127.0.0.1:8787/ui')}', 'pro-2', 'GemBridge 控制台')" title="打开 GemBridge 完整控制台（快照回滚 / MCP Hub / 审计日志）">
        <span class="ap-k">快照 / Hub</span>
        <span class="ap-v">控制台 ↗</span>
      </button>
    </div>
  </div>`;

  container.innerHTML = headerHtml + bodyHtml;
}

async function refreshGemBridgeStatus() {
  try {
    gemBridgeState = await api('/api/gembridge/status');
  } catch {
    // 兼容旧版 Hub 或暂时离线
  }
  renderGemBridgeCard();
}

window.toggleWebMcpPanel = () => {
  gemBridgeExpanded = !gemBridgeExpanded;
  try {
    localStorage.setItem(WEBMCP_EXPANDED_KEY, gemBridgeExpanded ? '1' : '0');
  } catch {}
  renderGemBridgeCard();
  if (gemBridgeExpanded) void refreshGemBridgeStatus();
};

window.copyGemBridgeText = (text, okMsg) => {
  void copyText(text, okMsg);
};

window.gemBridgeToggleRun = async () => {
  if (gemBridgeBusy) return;
  gemBridgeBusy = true;
  renderGemBridgeCard();
  try {
    if (gemBridgeState?.running) {
      gemBridgeState = await api('/api/gembridge/stop', {});
      toast('已停止 GemBridge Web MCP 引擎');
    } else {
      toast('正在启动 GemBridge 引擎...');
      gemBridgeState = await api('/api/gembridge/start', {});
      toast(gemBridgeState.running ? 'GemBridge 已启动并挂载 CareyDock MCP' : '启动未完成，请检查日志');
    }
  } catch (err) {
    toast(`操作失败：${err.message}`);
  } finally {
    gemBridgeBusy = false;
    renderGemBridgeCard();
  }
};

window.gemBridgeQuickPair = async () => {
  if (gemBridgeBusy) return;
  gemBridgeBusy = true;
  renderGemBridgeCard();
  try {
    toast('正在生成 2 分钟配对码...');
    const res = await api('/api/gembridge/pair', {});
    gemBridgePairInfo = {
      code: res.code,
      expiresAtMs: Date.now() + (Number(res.expiresInSec) || 120) * 1000,
    };
    if (gemBridgePairTimer) clearInterval(gemBridgePairTimer);
    gemBridgePairTimer = setInterval(() => {
      if (!gemBridgePairInfo || gemBridgePairInfo.expiresAtMs <= Date.now()) {
        clearInterval(gemBridgePairTimer);
        gemBridgePairTimer = null;
        gemBridgePairInfo = null;
      }
      renderGemBridgeCard();
    }, 1000);
    await copyText(res.code, `配对码 ${res.code} 已复制（2 分钟有效）`);
    await refreshGemBridgeStatus();
  } catch (err) {
    toast(`生成配对码失败：${err.message}`);
  } finally {
    gemBridgeBusy = false;
    renderGemBridgeCard();
  }
};

window.gemBridgeTogglePause = async () => {
  if (gemBridgeBusy || !gemBridgeState?.running) return;
  gemBridgeBusy = true;
  renderGemBridgeCard();
  try {
    const nextPaused = !gemBridgeState.writesPaused;
    const res = await api('/api/gembridge/pause', { paused: nextPaused });
    gemBridgeState = { ...gemBridgeState, writesPaused: res.writesPaused };
    toast(res.writesPaused ? '已紧急冻结网页端写入（423 Locked）' : '已恢复网页端写入权限');
  } catch (err) {
    toast(`切换写保护失败：${err.message}`);
  } finally {
    gemBridgeBusy = false;
    renderGemBridgeCard();
  }
};

window.gemBridgeEnableFunnel = async () => {
  if (gemBridgeBusy) return;
  gemBridgeBusy = true;
  renderGemBridgeCard();
  try {
    toast('正在检测并尝试启用 Tailscale Funnel...');
    const res = await api('/api/gembridge/funnel', {});
    if (res.status) gemBridgeState = res.status;
    if (res.ok) {
      toast(res.message || 'Tailscale Funnel 已开通');
    } else if (res.actionUrl) {
      toast('请在弹出的 Tailscale 页面点击开通 Funnel');
      window.openAccountUrl(res.actionUrl, 'pro-2', '开通 Tailscale Funnel');
    } else {
      toast(res.message || '未能启用 Funnel');
    }
  } catch (err) {
    toast(`Funnel 检测失败：${err.message}`);
  } finally {
    gemBridgeBusy = false;
    renderGemBridgeCard();
  }
};

$('#btnLogIncident')?.addEventListener('click', async () => {
  const defaultAccount = resolveLocalPrimaryAccount(currentState) || 'pro-2';
  const machineId = currentState?.localConfig?.machineId || 'office-b';
  const raw = window.prompt(
    `记一笔缺额/手动换号（逗号分隔：账号, 耗尽资源[antigravity-5h/antigravity-weekly/gemini-web/codex/flow/flow-music/colab/api], 当前任务, 手动调整方式）：`,
    `${defaultAccount}, antigravity-5h, , 改走Gemini网页端`,
  );
  if (!raw) return;
  const [accountId, resourceType, taskTitle, manualAction] = raw.split(/[,，]/).map((x) => x.trim());
  try {
    await api('/api/incidents/report', {
      machineId,
      accountId: accountId || defaultAccount,
      resourceType: resourceType || 'antigravity-5h',
      taskTitle: taskTitle || '',
      manualAction: manualAction || '手动调整',
      trigger: 'manual_switch',
      note: 'CareyDock 侧栏人工登记'
    });
    toast(`已记入缺额与调号台账（${machineId} / ${accountId || defaultAccount}）`);
  } catch (err) {
    toast(`登记失败：${err.message}`);
  }
});

if (window.parent !== window && new URLSearchParams(window.location.search).get('workbenchToolbar') === '1') {
  $('#btnOpenWorkbench')?.remove();
}

$('#btnOpenWorkbench')?.addEventListener('click', () => {
  const wbUrl = `${API_BASE}/workbench`;
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'careydock:open-url', url: wbUrl }, '*');
    toast('正在 T3 内打开每日分工节奏工作台...');
  } else {
    window.open(wbUrl, '_blank', 'noopener');
  }
});

$('#btnWebMcpToggle')?.addEventListener('click', () => {
  window.toggleWebMcpPanel();
});

bootstrap();

function renderDailyUsage(report,id){
  const b=report?.budgets?.find(item=>item.account===id);
  if(!b)return '';
  const active=report.control?.account===id;
  const mode=!active?'':report.control.relayOnly?' · 仅转发':' · 反重力主控';
  const text=!b.limit?'周末启用 · 每天 5%':b.stage==='unknown'?'今日预算 '+b.limit+'% · 待同步':
    '今日估计 '+b.used+'% / '+b.limit+'% · '+(b.blocked?'已暂停':b.stage==='reserve'?'应急预留':b.stage==='review'?'仅审核':b.stage==='save'?'节省':'余 '+b.left+'%');
  return '<div style="margin:5px 0;font-size:12px;color:'+(b.blocked?'#d98b27':'inherit')+'" title="'+escapeHtml(b.reason+'。按周额度百分点统计，同账号并发只能估算。')+'">'+escapeHtml(text+mode)+'</div>';
}
