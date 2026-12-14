import {recordBudget,dailyBudget,dispatchBlock} from './daily-budget.mjs';
import {localActive,usageReport,controlPolicy} from './local-usage.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildVideoDecisionOptions,
  decideImageRoute,
  matchesStation,
  mediaChannel,
  mediaFallback,
  pickMediaAccount,
} from './media-routing.mjs';

function getIsoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export const EXPIRY_ALERT_MACHINES = new Set(['office-b', 'home-main', 'hub-macmini']);

export function isExpiryAlertMachine(machineId) {
  return EXPIRY_ALERT_MACHINES.has(String(machineId || '').trim().toLowerCase());
}

export function getExpiryAlerts(state, leadDays = 10, machineId = null) {
  if (machineId !== null && machineId !== undefined && !isExpiryAlertMachine(machineId)) {
    return [];
  }
  const now = new Date();
  const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const alerts = [];
  for (const a of state?.assets || []) {
    const rawDate = a.promoExpiresAt || a.subscriptionExpiresAt ||
      (a.billingCycle === 'annual' && a.subscribedDate
        ? (() => {
            const p = String(a.subscribedDate).split('-').map(Number);
            return p.length === 3 && p.every(Number.isFinite) ? `${p[0] + 1}-${String(p[1]).padStart(2, '0')}-${String(p[2]).padStart(2, '0')}` : null;
          })()
        : null);
    if (!rawDate) continue;
    const parts = String(rawDate).split('-').map(Number);
    if (parts.length !== 3 || !parts.every(Number.isFinite)) continue;
    const expMid = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
    const daysLeft = Math.ceil((expMid - todayMid) / 86400000);
    const threshold = Number(a.remindDaysBeforeExpiry) || leadDays;
    if (daysLeft <= threshold) {
      alerts.push({
        accountId: a.accountId,
        email: a.email || '',
        expiresAt: rawDate,
        daysLeft,
        rotatePlanned: Boolean(a.rotatePlanned),
        urgent: daysLeft <= 3,
        message: daysLeft < 0
          ? `🚨 ${a.accountId} 订阅/优惠已于 ${rawDate} 到期（超期 ${Math.abs(daysLeft)} 天），请立即确认是否已关闭自动续费！`
          : daysLeft === 0
            ? `⏰ 今日到期：${a.accountId} 将于今天（${rawDate}）到期，请立即确认关闭订阅以免原价续费${a.rotatePlanned ? '（准备换新号领优惠）' : ''}！`
            : `⏰ 提前${threshold}天提醒：${a.accountId} 将在 ${daysLeft} 天后（${rawDate}）到期，请记得关闭订阅以免原价续费${a.rotatePlanned ? '（准备换新号领优惠）' : ''}！`,
      });
    }
  }
  return alerts.sort((x, y) => x.daysLeft - y.daysLeft);
}

export function getRedCardAccounts(state) {
  return (state?.buckets || [])
    .filter((b) => b.channel === 'antigravity' && Number.isFinite(b.weeklyRemainingPct) && b.weeklyRemainingPct <= 10)
    .map((b) => ({
      bucketId: b.id,
      accountId: b.accountId,
      homeMachineId: b.homeMachineId,
      weeklyRemainingPct: b.weeklyRemainingPct,
      weeklyResetsAt: b.weeklyResetsAt || null,
      remainingPct: b.remainingPct,
      message: `${b.accountId} Antigravity 周限仅剩 ${b.weeklyRemainingPct}%（红牌保护：非必须写代码/本机操控的任务强制改走 Gemini 网页端 / Flow / Colab）`
    }));
}

function uid(prefix) {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function quotaHeadroom(bucket) {
  if (bucket.channel !== 'gemini-web' || bucket.liveSource === 't3-official') {
    const session = Number(bucket.remainingPct) || 0;
    const weekly = bucket.weeklyRemainingPct;
    return bucket.liveSource === 't3-official' && Number.isFinite(weekly) ? Math.min(session, weekly) : session;
  }
  const web = bucket.geminiWebQuota;
  const capturedAt = Date.parse(web?.capturedAt);
  if (!Number.isFinite(capturedAt) || Date.now() - capturedAt > 6 * 60 * 60 * 1000) {
    return Math.min(Number(bucket.remainingPct) || 0, 15);
  }
  return Math.min(Number(web.session?.remainingPct ?? 0), Number(web.weekly?.remainingPct ?? 100));
}

export class OmniActions {
  constructor(store, syncRunner, workflowEngine = null) {
    this.store = store;
    this.syncRunner = syncRunner;
    this.workflowEngine = workflowEngine;
  }

  setWorkflowEngine(workflowEngine) {
    this.workflowEngine = workflowEngine;
  }

  getOverview() {
    const state = this.store.getState();
    const totals = (state.assets || []).reduce(
      (acc, a) => {
        const isOpenAi = a.provider === 'openai' || a.accountId === 'shared-gpt-pro';
        if (isOpenAi) {
          acc.chatgptApiRemaining += Number(a.apiCreditRemaining || 0);
          acc.chatgptApiMonthly += Number(a.apiCreditMonthly || a.subscriptionPriceUsd || 0);
          return acc;
        }
        acc.flowRemaining += Number(a.flowCreditsRemaining || 0);
        acc.flowMonthly += Number(a.flowCreditsMonthly || 0);
        acc.musicRemaining += Number(a.flowMusicRemaining || 0);
        acc.musicMonthly += Number(a.flowMusicMonthly || 0);
        acc.colabRemaining += Number(a.colabUnitsRemaining || 0);
        acc.colabMonthly += Number(a.colabUnitsMonthly || 0);
        acc.apiRemaining += Number(a.apiCreditRemaining || 0);
        acc.apiMonthly += Number(a.apiCreditMonthly || 0);
        acc.apiFixedCost += Number(a.apiCreditFixedCost || 0);
        acc.gcpTrialRemaining += Number(a.gcpTrialRemaining ?? 300);
        acc.gcpTrialTotal += Number(a.gcpTrialTotal ?? 300);
        acc.driveUsedGb += Number(a.driveUsedGb || 0);
        acc.driveTotalGb += Number(a.driveTotalGb || 0);
        return acc;
      },
      {
        flowRemaining: 0,
        flowMonthly: 0,
        musicRemaining: 0,
        musicMonthly: 0,
        colabRemaining: 0,
        colabMonthly: 0,
        apiRemaining: 0,
        apiMonthly: 0,
        apiFixedCost: 0,
        gcpTrialRemaining: 0,
        gcpTrialTotal: 0,
        chatgptApiRemaining: 0,
        chatgptApiMonthly: 0,
        driveUsedGb: 0,
        driveTotalGb: 0
      }
    );
    totals.apiRemaining = Math.round(totals.apiRemaining * 100) / 100;
    totals.apiFixedCost = Math.round(totals.apiFixedCost * 100) / 100;
    totals.gcpTrialRemaining = Math.round(totals.gcpTrialRemaining * 100) / 100;
    totals.chatgptApiRemaining = Math.round(totals.chatgptApiRemaining * 100) / 100;

    return {
      meta: state.meta,
      engine: this.store.engine,
      machines: state.machines.map(m=>({...m,status:m.id===this.machineId||Date.now()-Date.parse(m.lastSeen)<180000?'online':'offline'})),
      buckets: state.buckets,
      distribution: usageReport(state,this.machineId),
      assets: state.assets,
      assetTotals: totals,
      roles: state.roles,
      blackboard: state.blackboard.slice(0, 30),
      geminiWebQueue: state.geminiWebQueue.slice(0, 30),
      workflows: this.workflowEngine ? this.workflowEngine.listWorkflows() : (state.workflows || []),
      workflowBlueprints: this.workflowEngine ? this.workflowEngine.getBlueprints().blueprints : [],
      syncStatus: state.syncStatus,
      projects: this.syncRunner.listProjects(),
      gptAdvisory: this.store.computeGptAdvisory(),
      redCardAccounts: getRedCardAccounts(state),
      expiryAlertsEnabled: isExpiryAlertMachine(this.machineId),
      expiryAlertMachines: Array.from(EXPIRY_ALERT_MACHINES),
      expiryAlerts: getExpiryAlerts(state, 10, this.machineId),
      quotaIncidents: (state.quotaIncidents || []).slice(0, 50)
    };
  }

  heartbeat({ machineId, name, os, ipHint }) {
    const now = new Date().toISOString();
    return this.store.mutate((s) => {
      let m = s.machines.find((x) => x.id === machineId);
      if (!m) {
        m = {
          id: machineId,
          name: name || machineId,
          os: os || 'windows',
          role: 'worker',
          commanderMode: false,
          primaryAccount: 'custom',
          primaryBuckets: [],
          syncTier: 'L1',
          status: 'online',
          lastSeen: now,
          ipHint: ipHint || '',
          notes: ''
        };
        s.machines.push(m);
      } else {
        m.status = 'online';
        m.lastSeen = now;
        if (ipHint) m.ipHint = ipHint;
      }
      return m;
    }, 'machine_heartbeat');
  }

  pickRoute({ taskType = 'research', roleId = null, preferChannel = null, excludeBuckets = [], machineId = this.machineId }) {
    const state = this.store.getState();
    const control=controlPolicy(state,machineId);
    if(['control','orchestration','controller'].includes(taskType)){
      preferChannel=control.relayOnly?'gemini-web':'antigravity';
    }
    const media = preferChannel || mediaChannel(taskType);
    if (['flow', 'colab', 'flow-music'].includes(media)) {
      const route = pickMediaAccount(state, media, { excludeBuckets, machineId });
      const bucket = route ? state.buckets.find((item) => item.id === route.bucketId) : null;
      return { recommended: route ? { ...route, bucket } : null, mediaRoute: route,
        fallback: mediaFallback(state, media, machineId), alternatives: [], role: null,
        cuaAdvice: route ? `按指定账号打开 ${route.targetUrl}` : `${media} 台账没有符合条件的可用账号` };
    }
    const excludeSet = new Set(excludeBuckets || []);

    const channelPreferenceByTask = {
      research: ['gemini-web', 'antigravity', 'codex'],
      longdoc: ['gemini-web', 'antigravity', 'codex'],
      brainstorm: ['gemini-web', 'antigravity', 'codex'],
      multimodal: ['gemini-web', 'antigravity', 'codex'],
      aesthetic: ['gemini-web', 'antigravity', 'codex'],
      coding: ['codex', 'antigravity', 'gemini-web'],
      heavy_coding: ['codex', 'antigravity', 'gemini-web'],
      architecture: ['gemini-web', 'codex', 'antigravity'],
      review: ['gemini-web', 'codex', 'antigravity'],
      cua_gui: ['antigravity', 'codex', 'gemini-web'],
      vision_cua: ['codex', 'antigravity', 'gemini-web'],
      qa: ['codex', 'antigravity', 'gemini-web']
    };

    const preferredChannels = preferChannel
      ? [preferChannel, 'antigravity', 'gemini-web', 'codex']
      : channelPreferenceByTask[taskType] || ['gemini-web', 'codex', 'antigravity'];

    const role = roleId ? state.roles.find((r) => r.id === roleId) : null;
    const needsLocalExecution = !preferChannel && ['coding', 'heavy_coding', 'cua_gui', 'vision_cua', 'qa'].includes(taskType);

    const primaryChannel = preferChannel || (['coding','heavy_coding','qa','vision_cua'].includes(taskType)?'codex':preferredChannels[0]);
    const purpose=['control','orchestration','controller','review'].includes(taskType)?'review':'routine';

    const scored = state.buckets
      .filter((b) => matchesStation(state, machineId, b.accountId, b.homeMachineId) && !excludeSet.has(b.id) &&
        b.status !== 'cooldown' && !b.activeLease && quotaHeadroom(b) > 10 && !dispatchBlock(b,machineId,purpose) &&
        (!primaryChannel || primaryChannel === b.channel) && !(needsLocalExecution && b.channel === 'gemini-web'))
      .map((b) => {
        const headroom = quotaHeadroom(b);
        let score = headroom;
        const reasons = [];

        if (b.status === 'cooldown') {
          score -= 1000;
          reasons.push(`冷却中直到 ${b.cooldownUntil}`);
        }
        if (b.activeLease) {
          score -= 120;
          reasons.push(`正被 ${b.activeLease.machineId} 占用`);
        }
        const chIdx = preferredChannels.indexOf(b.channel);
        if (chIdx === 0) {
          score += b.channel === 'gemini-web' && headroom > 15 ? 180 : 40;
          reasons.push(`通道(${b.channel})最匹配 ${taskType}`);
        } else if (chIdx === 1) {
          score += 15;
        }
        if (headroom <= 15) score -= 150;
        if ((b.strengths || []).includes(taskType)) {
          score += 20;
          reasons.push(`专长匹配`);
        }
        if (role && role.boundBucketId === b.id) {
          score += 35;
          reasons.push(`角色 ${role.name} 当前绑定`);
        } else if (role && (role.fallbackBuckets || []).includes(b.id)) {
          score += 10;
          reasons.push(`角色备选通道`);
        }
        // Coding tasks always prefer local Codex CLI (gpt-6.3-astra high) to conserve Antigravity quota for orchestration & review
        if ((taskType === 'coding' || taskType === 'heavy_coding') && b.channel === 'codex') {
          score += 65;
          reasons.push('编程任务优先走本机 GPT 6.3 Astra High CLI，保留反重力做主控审核');
        }

        const homeMachine = state.machines.find((m) => m.id === b.homeMachineId);
        return {
          bucket: b,
          homeMachine: homeMachine ? { id: homeMachine.id, name: homeMachine.name, status: homeMachine.status } : null,
          score,
          reasons
        };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0] || null;
    const cuaAdvice =
      taskType === 'cua_gui'
        ? '建议优先用本机 cua-driver（无障碍树后台操控不抢鼠标）+ 网页用 T3 preview_* / chrome-devtools-mcp；纯画布视觉难题再转交工位 D 的 GPT。'
        : taskType === 'vision_cua'
          ? '纯视觉复杂界面建议由工位 D（Codex）视觉推理攻坚，常规元素仍优先 cua-driver。'
          : taskType === 'minimax_h3'
            ? (() => {
                const googleAssets = (state.assets || []).filter(
                  (a) => matchesStation(state, machineId, a.accountId, a.machineId) && a.provider !== 'openai' && a.accountId !== 'shared-gpt-pro'
                );
                const bestColab = [...googleAssets].sort(
                  (a, b) => (b.colabUnitsRemaining || 0) - (a.colabUnitsRemaining || 0)
                )[0];
                return bestColab
                  ? `Colab MiniMax H3 轮班推荐：优先使用 ${bestColab.displayName}（剩余 ${bestColab.colabUnitsRemaining}/${bestColab.colabUnitsMonthly} CCU，工位 ${machineId}），挂载共享 Drive 权重并确保末尾调用 runtime.unassign() 自动释放显卡！`
                  : null;
              })()
            : taskType === 'batch_api'
              ? (() => {
                  const googleAssets = (state.assets || []).filter(
                    (a) => matchesStation(state, machineId, a.accountId, a.machineId) && a.provider !== 'openai' && a.accountId !== 'shared-gpt-pro'
                  );
                  const bestGoogle = [...googleAssets].sort(
                    (a, b) => Number(b.apiCreditRemaining || 0) - Number(a.apiCreditRemaining || 0)
                  )[0];
                  const chatgptAsset = (state.assets || []).find(
                    (a) => matchesStation(state, machineId, a.accountId, a.machineId) && (a.provider === 'openai' || a.accountId === 'shared-gpt-pro')
                  );
                  const parts = [];
                  if (bestGoogle) {
                    parts.push(
                      `Google 推荐核验 ${bestGoogle.displayName}（API 赠金台账余 $${bestGoogle.apiCreditRemaining}）。GCP 赠金须按项目与服务资格单独核验`
                    );
                  }
                  if (chatgptAsset) {
                    parts.push(
                      `OpenAI API 台账余 $${chatgptAsset.apiCreditRemaining}，以 API 项目实际余额为准`
                    );
                  }
                  return parts.length > 0 ? `API 赠金推荐：${parts.join('；')}。` : null;
                })()
              : null;

    const redCards = getRedCardAccounts(state).filter((rc) =>
      matchesStation(state, machineId, rc.accountId, rc.homeMachineId)
    );
    const redCardWarning = redCards.length > 0 ? redCards[0].message : null;
    const codingCliAdvice = ['coding', 'heavy_coding'].includes(taskType)
      ? '编程铁律：默认调用本机 Codex CLI（gpt-6.3-astra · high，node _scripts/run-codex-coding.mjs）后台写代码并自检，反重力仅负责拆解分配与最终审核。'
      : null;

    return {
      recommended: best,control,
      budget: primaryChannel==='antigravity'?dailyBudget(state.buckets.find(b=>b.channel==='antigravity'&&matchesStation(state,machineId,b.accountId,b.homeMachineId)),machineId):null,
      alternatives: scored.slice(1, 4),
      role: role ? { id: role.id, name: role.name, boundBucketId: role.boundBucketId } : null,
      cuaAdvice: codingCliAdvice || cuaAdvice,
      redCardWarning
    };
  }

  getImageRoute(opts = {}) {
    return decideImageRoute(this.store.getState(), { machineId: opts.machineId || this.machineId || 'office-b', ...opts });
  }

  getVideoDecisionOptions(opts = {}) {
    return buildVideoDecisionOptions(this.store.getState(), { machineId: opts.machineId || this.machineId || 'office-b', ...opts });
  }

  acquireLease({ bucketId, machineId, taskSummary = '执行任务', ttlMinutes = 30 }) {
    return this.store.mutate((s) => {
      const b = s.buckets.find((x) => x.id === bucketId);
      if (!b) throw new Error(`未知额度桶: ${bucketId}`);
      const stop=dispatchBlock(b,machineId);if(stop)return {ok:false,reason:stop};
      if(!matchesStation(s,machineId,b.accountId,b.homeMachineId)||quotaHeadroom(b)<=10)return {ok:false,reason:'工位不匹配或可用额度不足'};
      if (b.status === 'cooldown') {
        return { ok: false, reason: `通道 ${b.label} 正在冷却中（至 ${b.cooldownUntil}），请换备用桶`, bucket: b };
      }
      if (b.activeLease && b.activeLease.machineId !== machineId) {
        return {
          ok: false,
          reason: `防撞号保护：${b.label} 正被 ${b.activeLease.machineId} 占用（任务：${b.activeLease.taskSummary}）`,
          bucket: b
        };
      }
      const now = new Date();
      const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000).toISOString();
      b.activeLease = {
        leaseId: uid('lease'),
        machineId,
        taskSummary,
        acquiredAt: now.toISOString(),
        expiresAt
      };
      return { ok: true, bucket: b, lease: b.activeLease };
    }, 'lease_updated');
  }

  releaseLease({ bucketId, machineId = null }) {
    return this.store.mutate((s) => {
      const b = s.buckets.find((x) => x.id === bucketId);
      if (!b) throw new Error(`未知额度桶: ${bucketId}`);
      if (machineId && b.activeLease && b.activeLease.machineId !== machineId) {
        return { ok: false, reason: `该锁属于 ${b.activeLease.machineId}，如需强制释放请省略 machineId` };
      }
      b.activeLease = null;
      return { ok: true, bucket: b };
    }, 'lease_updated');
  }

  logUsage({ bucketId, units = 3, machineId = 'home-main', note = '', source = 'manual' }) {
    return this.store.mutate((s) => {
      const b = s.buckets.find((x) => x.id === bucketId);
      if (!b) throw new Error(`未知额度桶: ${bucketId}`);
      const delta = Math.max(0, Number(units) || 0);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      const isHookOnOfficial =
        String(source).startsWith('hook:') && b.liveSource === 't3-official';
      b.totalCalls14d = (b.totalCalls14d || 0) + 1;
      if (!isHookOnOfficial) {
        b.usedUnitsInWindow = Math.round(((b.usedUnitsInWindow || 0) + delta) * 10) / 10;
        b.remainingPct = Math.max(0, Math.round((b.remainingPct - delta) * 10) / 10);
        b.rollingEvents = Array.isArray(b.rollingEvents) ? b.rollingEvents : [];
        if (delta > 0) {
          b.rollingEvents.push({ ts: nowMs, units: delta, source });
          const windowMs = (Number(b.windowHours) || 5) * 3600 * 1000;
          b.nextRecoverAt = new Date(b.rollingEvents[0].ts + windowMs).toISOString();
        }
      }

      if (b.id === 'gpt-codex') {
        const cutoff5h = nowMs - 5 * 3600 * 1000;
        const recent5h =
          (s.usageLogs || []).filter((l) => l.bucketId === 'gpt-codex' && Date.parse(l.timestamp) >= cutoff5h).length + 1;
        b.peak5hCalls = Math.max(b.peak5hCalls || 0, recent5h);
      }

      // Mark reporting machine online
      const m = s.machines.find((x) => x.id === machineId);
      if (m) {
        m.status = 'online';
        m.lastSeen = nowIso;
      }

      s.usageLogs.unshift({
        id: uid('use'),
        timestamp: nowIso,
        bucketId,
        machineId,
        units: delta,
        source,
        note
      });
      if (s.usageLogs.length > 1000) s.usageLogs.length = 1000;
      return b;
    }, 'quota_updated');
  }

  reportHookEvent({ bucketId = 'acc2-agy', machineId = 'home-main', event = 'PostInvocation', units = null, conversationId = '' }) {
    const defaultUnitsByEvent = {
      PostInvocation: 1.5,
      Stop: 0.5,
      codex_tool: 1.0
    };
    const cost = units !== null && units !== undefined ? Number(units) : defaultUnitsByEvent[event] ?? 1.0;
    const note = `官方 Hook 自动计量 (${event}${conversationId ? ` · ${String(conversationId).slice(0, 8)}` : ''})`;
    return this.logUsage({ bucketId, units: cost, machineId, note, source: `hook:${event}` });
  }

  calibrateQuota({ bucketId, remainingPct, clearCooldown = false, weeklyRemainingPct }) {
    return this.store.mutate((s) => {
      const b = s.buckets.find((x) => x.id === bucketId);
      if (!b) throw new Error(`未知额度桶: ${bucketId}`);
      if (weeklyRemainingPct !== undefined) {
        if (b.channel !== 'gemini-web') throw new Error('此入口仅用于记录 Gemini Web 周限额');
        if (weeklyRemainingPct === null) {
          delete b.manualWeeklyQuota;
        } else {
          if (!Number.isFinite(weeklyRemainingPct) || weeklyRemainingPct < 0 || weeklyRemainingPct > 100) {
            throw new Error('周限额剩余百分比必须在 0–100 之间');
          }
          b.manualWeeklyQuota = {
            remainingPct: Math.round(weeklyRemainingPct * 10) / 10,
            recordedAt: new Date().toISOString(),
          };
        }
        return b;
      }
      const pct = Math.max(0, Math.min(100, Number(remainingPct)));
      b.remainingPct = pct;
      b.usedUnitsInWindow = Math.round(((100 - pct) / 100) * (b.estimatedUnitsPerWindow || 100));
      if (pct >= 99) {
        b.rollingEvents = [];
        b.nextRecoverAt = null;
      }
      if (clearCooldown) {
        b.cooldownUntil = null;
      }
      return b;
    }, 'quota_updated');
  }

  calibrateAllQuotas() {
    return this.store.mutate((s) => {
      const nowMs = Date.now();
      const summary = [];
      for (const b of s.buckets) {
        const hasRecentLive =
          b.liveSource === 't3-official' &&
          b.liveSyncedAt &&
          nowMs - Date.parse(b.liveSyncedAt) < 10 * 60 * 1000;
        // 非官方实时桶才默认按 5h 滚动窗口估算，避免与 Codex 周窗口(168h)冲突
        if (!hasRecentLive && (b.channel === 'gemini-web' || b.channel === 'antigravity')) {
          b.windowHours = 5;
        }
        const windowMs = (Number(b.windowHours) || 5) * 3600 * 1000;
        const rawEvents = Array.isArray(b.rollingEvents) ? b.rollingEvents : [];
        const activeEvents = rawEvents.filter((ev) => nowMs - Number(ev.ts || 0) < windowMs);
        b.rollingEvents = activeEvents;
        if (!hasRecentLive && b.liveSource !== 't3-official') {
          const used = activeEvents.reduce((acc, ev) => acc + (Number(ev.units) || 0), 0);
          b.usedUnitsInWindow = Math.round(used * 10) / 10;
          b.remainingPct = Math.max(0, Math.min(100, Math.round((100 - used) * 10) / 10));
          b.nextRecoverAt = activeEvents.length > 0 ? new Date(activeEvents[0].ts + windowMs).toISOString() : null;
        }
        if (b.cooldownUntil && Date.parse(b.cooldownUntil) <= nowMs) {
          b.cooldownUntil = null;
        }
        b.status = b.cooldownUntil ? 'cooldown' : b.remainingPct <= 20 ? 'warning' : 'healthy';
        summary.push({ id: b.id, remainingPct: b.remainingPct, windowHours: b.windowHours });
      }
      return { ok: true, count: summary.length, buckets: summary };
    }, 'quota_updated');
  }

  syncT3ProviderQuotas({ snapshots = [] } = {}) {
    if (!Array.isArray(snapshots) || snapshots.length === 0) {
      return { ok: true, updated: 0 };
    }
    const autoIncidentCandidates = [];
    const result = this.store.mutate((s) => {
      let updated = 0;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      for (const snap of snapshots) {
        if (!snap || !snap.bucketId) continue;
        const b = s.buckets.find((x) => x.id === snap.bucketId);
        if (!b) continue;
        const prevRemaining = Number(b.remainingPct);
        const prevWeekly = Number(b.weeklyRemainingPct);
        if(b.liveSource==='t3-official')recordBudget(b,nowMs,this.machineId,localActive);
        if (Number.isFinite(Number(snap.remainingPct))) {
          b.remainingPct = Math.max(0, Math.min(100, Math.round(Number(snap.remainingPct) * 10) / 10));
        }
        if (Number.isFinite(Number(snap.windowHours)) && Number(snap.windowHours) > 0) {
          b.windowHours = Number(snap.windowHours);
        }
        if (Array.isArray(snap.windows)) {
          b.liveWindows = snap.windows;
        }
        const sessionWin = Array.isArray(b.liveWindows)
          ? b.liveWindows.find((w) => w.kind === 'session' && w.resetsAt)
          : null;
        const resolvedSessionReset = sessionWin?.resetsAt || (snap.resetsAt && b.windowHours <= 24 ? snap.resetsAt : null);
        if (resolvedSessionReset) {
          b.nextRecoverAt = resolvedSessionReset;
          b.sessionResetsAt = resolvedSessionReset;
          b.sessionResetPassed = Date.parse(resolvedSessionReset) <= nowMs;
        } else if (snap.resetsAt !== undefined && b.windowHours <= 24) {
          b.nextRecoverAt = snap.resetsAt || null;
          b.sessionResetsAt = snap.resetsAt || null;
          b.sessionResetPassed = Boolean(b.nextRecoverAt && Date.parse(b.nextRecoverAt) <= nowMs);
        }
        if (snap.weeklyRemainingPct !== undefined) {
          b.weeklyRemainingPct = snap.weeklyRemainingPct;
        }
        if (snap.weeklyResetsAt !== undefined) {
          b.weeklyResetsAt = snap.weeklyResetsAt || null;
        }
        if (snap.windowLabel) {
          b.liveLabel = snap.windowLabel;
        }
        // 检测官方不定时提前重置（剩余突然回升 ≥ 20%）
        if (
          (Number.isFinite(prevRemaining) && prevRemaining <= 70 && b.remainingPct - prevRemaining >= 20) ||
          (Number.isFinite(prevWeekly) && Number.isFinite(b.weeklyRemainingPct) && prevWeekly <= 70 && b.weeklyRemainingPct - prevWeekly >= 20)
        ) {
          b.lastResetDetectedAt = nowIso;
        }
        b.liveSource = 't3-official';
        b.liveSyncedAt = nowIso;
        if(b.channel==='antigravity'){
          if(!Number.isFinite(snap.weeklyRemainingPct)||!Number.isFinite(snap.remainingPct))b.weeklyRemainingPct=null;
          recordBudget(b,nowMs,this.machineId,localActive);
        }
        if (b.remainingPct <= 0 && b.nextRecoverAt) {
          b.cooldownUntil = b.nextRecoverAt;
          b.status = 'cooldown';
        } else {
          if (b.remainingPct > 0) b.cooldownUntil = null;
          b.status = b.remainingPct <= 20 ? 'warning' : 'healthy';
        }

        if (b.remainingPct <= 10) {
          autoIncidentCandidates.push({
            machineId: b.homeMachineId || this.machineId || 'office-b',
            accountId: b.accountId,
            bucketId: b.id,
            resourceType: b.channel === 'codex' && b.windowHours >= 24 ? 'codex-weekly' : `${b.channel}-5h`,
            remainingBefore: b.remainingPct,
            trigger: 'auto_low',
            note: `官方同步检测到 ${b.label} 短窗剩余仅 ${b.remainingPct}%`
          });
        }
        if (Number.isFinite(b.weeklyRemainingPct) && b.weeklyRemainingPct <= 10) {
          autoIncidentCandidates.push({
            machineId: b.homeMachineId || this.machineId || 'office-b',
            accountId: b.accountId,
            bucketId: b.id,
            resourceType: `${b.channel}-weekly`,
            remainingBefore: b.weeklyRemainingPct,
            trigger: 'auto_low',
            note: `官方同步检测到 ${b.label} 周限剩余仅 ${b.weeklyRemainingPct}%（触发周限红牌保护）`
          });
        }
        updated += 1;
      }
      return { ok: true, updated };
    }, 'quota_updated');

    for (const c of autoIncidentCandidates) {
      this.recordQuotaIncident({ ...c, dedupeMinutes: 120 });
    }
    return result;
  }

  markCooldown({ bucketId, minutes = 60, reason = '触发 429 限流', machineId = null, taskTitle = '' }) {
    const bucket = this.store.mutate((s) => {
      const b = s.buckets.find((x) => x.id === bucketId);
      if (!b) throw new Error(`未知额度桶: ${bucketId}`);
      const until = new Date(Date.now() + Math.max(1, Number(minutes) || 60) * 60 * 1000).toISOString();
      b.cooldownUntil = until;
      b.status = 'cooldown';
      b.remainingPct = Math.min(b.remainingPct, 5);
      b.activeLease = null;
      s.blackboard.unshift({
        id: uid('bb'),
        timestamp: new Date().toISOString(),
        project: 'system',
        fromMachine: machineId || b.homeMachineId || 'hub',
        fromBucket: bucketId,
        roleId: null,
        kind: 'alert',
        title: `${b.label} 进入限流冷却（${minutes} 分钟）`,
        summary: `${reason}。中枢已记录缺额事件并释放其租约锁（按隔离原则不自动跨号兜底，交人工确认调整）。`,
        files: [],
        status: 'open'
      });
      return b;
    }, 'quota_updated');

    this.recordQuotaIncident({
      machineId: machineId || bucket.homeMachineId || this.machineId || 'office-b',
      accountId: bucket.accountId,
      bucketId: bucket.id,
      resourceType: `${bucket.channel}-5h`,
      remainingBefore: bucket.remainingPct,
      taskTitle,
      trigger: 'auto_429',
      note: `${reason}（冷却 ${minutes} 分钟）`,
      dedupeMinutes: 15
    });
    return bucket;
  }

  recordQuotaIncident({
    machineId = null,
    accountId = '',
    bucketId = '',
    resourceType = 'antigravity-5h',
    remainingBefore = null,
    taskId = '',
    taskTitle = '',
    businessLine = '',
    trigger = 'manual_switch',
    manualAction = '',
    switchedToAccount = '',
    impactMinutes = 0,
    note = '',
    dedupeMinutes = 0
  } = {}) {
    const now = new Date();
    const nowIso = now.toISOString();
    const weekKey = getIsoWeekKey(now);
    const resolvedMachine = machineId || this.machineId || 'office-b';

    const recorded = this.store.mutate((s) => {
      if (!Array.isArray(s.quotaIncidents)) s.quotaIncidents = [];
      if (dedupeMinutes > 0) {
        const cutoff = now.getTime() - dedupeMinutes * 60 * 1000;
        const dup = s.quotaIncidents.find(
          (item) =>
            item.machineId === resolvedMachine &&
            item.accountId === accountId &&
            item.resourceType === resourceType &&
            item.trigger === trigger &&
            Date.parse(item.timestamp) >= cutoff
        );
        if (dup) return { deduped: true, incident: dup };
      }

      const b = bucketId
        ? (s.buckets || []).find((x) => x.id === bucketId)
        : (s.buckets || []).find((x) => x.accountId === accountId);
      const item = {
        id: uid('inc'),
        timestamp: nowIso,
        weekKey,
        machineId: resolvedMachine,
        accountId: accountId || b?.accountId || 'unknown',
        bucketId: bucketId || b?.id || '',
        resourceType: String(resourceType || 'antigravity-5h'),
        remainingBefore: remainingBefore !== null && remainingBefore !== undefined ? Number(remainingBefore) : (b?.remainingPct ?? null),
        taskId: String(taskId || ''),
        taskTitle: String(taskTitle || '').slice(0, 120),
        businessLine: String(businessLine || ''),
        trigger: String(trigger || 'manual_switch'),
        manualAction: String(manualAction || '').slice(0, 240),
        switchedToAccount: String(switchedToAccount || ''),
        impactMinutes: Math.max(0, Number(impactMinutes) || 0),
        note: String(note || '').slice(0, 500)
      };

      s.quotaIncidents.unshift(item);
      if (s.quotaIncidents.length > 1000) s.quotaIncidents.length = 1000;
      return { deduped: false, incident: item };
    }, 'quota_incident_recorded');

    if (!recorded.deduped && this.store?.hubDir) {
      try {
        const logsDir = path.join(this.store.hubDir, 'logs');
        fs.mkdirSync(logsDir, { recursive: true });
        const jsonlPath = path.join(logsDir, `quota-incidents-${weekKey}.jsonl`);
        fs.appendFileSync(jsonlPath, JSON.stringify(recorded.incident) + '\n', 'utf8');
      } catch {
        // non-fatal local log append error
      }
    }

    return { ok: true, ...recorded };
  }

  listQuotaIncidents({ weekKey = null, machineId = null, limit = 100 } = {}) {
    const s = this.store.getState();
    let list = Array.isArray(s.quotaIncidents) ? [...s.quotaIncidents] : [];
    if (weekKey) list = list.filter((x) => x.weekKey === weekKey);
    if (machineId && machineId !== 'all') list = list.filter((x) => x.machineId === machineId);
    return {
      ok: true,
      weekKey: weekKey || getIsoWeekKey(),
      total: list.length,
      items: list.slice(0, Math.max(1, Math.min(500, Number(limit) || 100)))
    };
  }

  generateWeeklyQuotaReview({ weekKey = null } = {}) {
    const s = this.store.getState();
    const targetWeek = weekKey || getIsoWeekKey();
    const incidents = (s.quotaIncidents || []).filter((x) => x.weekKey === targetWeek);
    const byMachine = {};
    const byResource = {};
    const byAccount = {};
    let manualSwitches = 0;
    let totalImpactMins = 0;

    for (const inc of incidents) {
      byMachine[inc.machineId] = (byMachine[inc.machineId] || 0) + 1;
      byResource[inc.resourceType] = (byResource[inc.resourceType] || 0) + 1;
      byAccount[inc.accountId] = (byAccount[inc.accountId] || 0) + 1;
      if (inc.trigger === 'manual_switch' || inc.manualAction) manualSwitches += 1;
      totalImpactMins += Number(inc.impactMinutes || 0);
    }

    const recommendations = [];
    const redCards = getRedCardAccounts(s);
    for (const rc of redCards) {
      recommendations.push(`⚠️ ${rc.accountId}（${rc.homeMachineId}）Antigravity 周限仅剩 ${rc.weeklyRemainingPct}%：下周将策划/方案/分镜/审片类任务全部前置改走 Gemini 网页端或 Colab/Flow。`);
    }
    const idleGemini = (s.buckets || []).filter((b) => {
      if (b.channel !== 'gemini-web') return false;
      const pct = b.geminiWebQuota?.weekly?.remainingPct ?? b.remainingPct;
      return Number(pct) >= 80;
    });
    if (idleGemini.length > 0) {
      recommendations.push(`💡 Gemini 消费端大量闲置（${idleGemini.map((b) => `${b.accountId}余${b.geminiWebQuota?.weekly?.remainingPct ?? b.remainingPct}%`).join('、')}）：继续把 UI 原型（Canvas）、长文档调研、全媒体审图审片导流给 Gemini 网页端。`);
    }
    const sortedMachines = Object.entries(byMachine).sort((a, b) => b[1] - a[1]);
    if (sortedMachines.length > 0) {
      recommendations.push(`📌 本周缺额/调整最高频工位：${sortedMachines.map(([m, c]) => `${m}(${c}次)`).join('、')}，下周排班优先平衡该工位负载。`);
    }
    if (recommendations.length === 0) {
      recommendations.push('✅ 本周各工位尚未发生严重缺额事件，继续保持 Gemini 网页优先策略。');
    }

    const lines = [
      `# CareyDock 四工位资源水位与缺额周报（${targetWeek}）`,
      '',
      `> 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })} · 本周共记录缺额/调整事件 **${incidents.length}** 次（含人工调整 **${manualSwitches}** 次，预估影响 **${totalImpactMins}** 分钟）`,
      '',
      '## 一、当前各账号核心水位快照',
      '| 账号 | 通道 | 5h/短窗剩余 | 周限剩余 | 说明 |',
      '|---|---|---|---|---|',
      ...(s.buckets || []).map((b) => {
        const sPct = b.channel === 'gemini-web' ? (b.geminiWebQuota?.session?.remainingPct ?? b.remainingPct) : b.remainingPct;
        const wPct = b.channel === 'gemini-web' ? (b.geminiWebQuota?.weekly?.remainingPct ?? '-') : (b.weeklyRemainingPct ?? '-');
        const flag = b.channel === 'antigravity' && Number.isFinite(b.weeklyRemainingPct) && b.weeklyRemainingPct <= 10 ? '🔴 周限红牌' : b.status;
        return `| ${b.accountId} | ${b.channel} | ${sPct}% | ${wPct === '-' ? '-' : `${wPct}%`} | ${flag} |`;
      }),
      '',
      '## 二、本周缺额与手动调整分布',
      `- **按工位**：${Object.entries(byMachine).map(([k, v]) => `${k}: ${v}次`).join(' · ') || '暂无'}`,
      `- **按资源类型**：${Object.entries(byResource).map(([k, v]) => `${k}: ${v}次`).join(' · ') || '暂无'}`,
      `- **按账号**：${Object.entries(byAccount).map(([k, v]) => `${k}: ${v}次`).join(' · ') || '暂无'}`,
      '',
      '## 三、下周账号与排班调整建议',
      ...recommendations.map((r) => `- ${r}`),
      '',
      '## 四、事件明细（最新 30 条）',
      ...(incidents.length === 0
        ? ['- （本周暂无缺额/人工调整记录）']
        : incidents.slice(0, 30).map((inc) =>
            `- [${inc.timestamp.slice(0, 16).replace('T', ' ')}] **${inc.machineId} / ${inc.accountId} / ${inc.resourceType}**（${inc.trigger}，余${inc.remainingBefore ?? '?'}%）${inc.taskTitle ? ` · 任务：${inc.taskTitle}` : ''}${inc.manualAction ? ` · 手动调整：${inc.manualAction}` : ''}${inc.switchedToAccount ? ` → ${inc.switchedToAccount}` : ''}${inc.note ? ` · ${inc.note}` : ''}`
          ))
    ];
    const markdown = lines.join('\n');
    let filePath = null;
    if (this.store?.snapshotsDir) {
      try {
        filePath = path.join(this.store.snapshotsDir, `quota-weekly-review-${targetWeek}.md`);
        fs.writeFileSync(filePath, markdown + '\n', 'utf8');
      } catch {}
    }

    return {
      ok: true,
      weekKey: targetWeek,
      totalIncidents: incidents.length,
      manualSwitches,
      totalImpactMins,
      byMachine,
      byResource,
      byAccount,
      redCards,
      recommendations,
      filePath,
      markdown
    };
  }

  listRoles() {
    const s = this.store.getState();
    return s.roles.map((r) => ({
      ...r,
      boundBucket: s.buckets.find((b) => b.id === r.boundBucketId) || null
    }));
  }

  getRole(roleId) {
    const s = this.store.getState();
    const role = s.roles.find((r) => r.id === roleId);
    if (!role) throw new Error(`未知角色: ${roleId}`);
    const bucket = s.buckets.find((b) => b.id === role.boundBucketId) || null;
    const compiledPrompt = [
      `# 角色身份：${role.name}`,
      role.systemPrompt,
      '',
      '## 不可违背红线：',
      ...(role.guardrails || []).map((g) => `- ${g}`),
      '',
      '## 累计项目实战经验记忆（必须遵守）：',
      ...(role.memories && role.memories.length
        ? role.memories.map((m) => `- [${m.project}] ${m.lesson}`)
        : ['- （暂无额外经验）'])
    ].join('\n');

    return { role, boundBucket: bucket, compiledPrompt };
  }

  upsertRole({ id, name, badge, boundBucketId, systemPrompt, guardrails }) {
    return this.store.mutate((s) => {
      let role = s.roles.find((r) => r.id === id);
      if (!role) {
        role = {
          id: id || uid('role'),
          name: name || '自定义角色',
          badge: badge || '专职成员',
          boundBucketId: boundBucketId || 'acc2-agy',
          fallbackBuckets: ['acc1-agy', 'acc3-agy'],
          systemPrompt: systemPrompt || '',
          guardrails: Array.isArray(guardrails) ? guardrails : [],
          memories: [],
          swapHistory: []
        };
        s.roles.push(role);
      } else {
        if (name) role.name = name;
        if (badge) role.badge = badge;
        if (boundBucketId) role.boundBucketId = boundBucketId;
        if (typeof systemPrompt === 'string') role.systemPrompt = systemPrompt;
        if (Array.isArray(guardrails)) role.guardrails = guardrails;
      }
      return role;
    }, 'roles_updated');
  }

  learnRoleMemory({ roleId, lesson, project = 'global', author = 'AI-Agent' }) {
    return this.store.mutate((s) => {
      const role = s.roles.find((r) => r.id === roleId);
      if (!role) throw new Error(`未知角色: ${roleId}`);
      const item = {
        id: uid('mem'),
        timestamp: new Date().toISOString(),
        project,
        lesson,
        author
      };
      role.memories = role.memories || [];
      role.memories.unshift(item);
      if (role.memories.length > 50) role.memories.length = 50;
      return { role, added: item };
    }, 'roles_updated');
  }

  swapRoles({ roleIdA, roleIdB = null, targetBucketId = null, reason = '手动/策略互换角色' }) {
    return this.store.mutate((s) => {
      const roleA = s.roles.find((r) => r.id === roleIdA);
      if (!roleA) throw new Error(`未知角色: ${roleIdA}`);
      const now = new Date().toISOString();

      if (roleIdB) {
        const roleB = s.roles.find((r) => r.id === roleIdB);
        if (!roleB) throw new Error(`未知角色: ${roleIdB}`);
        const prevA = roleA.boundBucketId;
        const prevB = roleB.boundBucketId;
        roleA.boundBucketId = prevB;
        roleB.boundBucketId = prevA;
        roleA.swapHistory.unshift({ timestamp: now, from: prevA, to: prevB, swappedWith: roleB.id, reason });
        roleB.swapHistory.unshift({ timestamp: now, from: prevB, to: prevA, swappedWith: roleA.id, reason });
        s.blackboard.unshift({
          id: uid('bb'),
          timestamp: now,
          project: 'global',
          fromMachine: 'hub',
          fromBucket: prevA,
          roleId: roleA.id,
          kind: 'role-swap',
          title: `角色互换：${roleA.name} ⇄ ${roleB.name}`,
          summary: `${roleA.name} 切换至 ${prevB}；${roleB.name} 切换至 ${prevA}（完整保留各自经验记忆，无需切换机器账号）。原因：${reason}`,
          files: [],
          status: 'open'
        });
        return { mode: 'swap', roleA, roleB };
      }

      if (!targetBucketId) throw new Error('必须指定 roleIdB 或 targetBucketId');
      const bucket = s.buckets.find((b) => b.id === targetBucketId);
      if (!bucket) throw new Error(`未知目标桶: ${targetBucketId}`);
      const prev = roleA.boundBucketId;
      roleA.boundBucketId = targetBucketId;
      roleA.swapHistory.unshift({ timestamp: now, from: prev, to: targetBucketId, reason });
      return { mode: 'rebind', roleA, from: prev, to: targetBucketId };
    }, 'roles_updated');
  }

  postBlackboard({ project = 'global', fromMachine = 'home-main', fromBucket = null, roleId = null, kind = 'handoff', title, summary, files = [] }) {
    return this.store.mutate((s) => {
      const entry = {
        id: uid('bb'),
        timestamp: new Date().toISOString(),
        project,
        fromMachine,
        fromBucket,
        roleId,
        kind,
        title: title || '跨端交接记录',
        summary: summary || '',
        files: Array.isArray(files) ? files : [],
        status: 'open'
      };
      s.blackboard.unshift(entry);
      if (s.blackboard.length > 200) s.blackboard.length = 200;
      return entry;
    }, 'blackboard_updated');
  }

  readBlackboard({ project = null, limit = 15 } = {}) {
    const s = this.store.getState();
    let rows = s.blackboard;
    if (project) rows = rows.filter((x) => x.project === project || x.project === 'global');
    return rows.slice(0, Math.min(50, Math.max(1, Number(limit) || 15)));
  }

  dispatchGeminiWeb({ machineId = this.machineId, targetBucketId = null, roleId = 'research-strategist', project = 'global', title = 'Gemini 消费端协同任务', prompt, driveHint = '',relayOnly:forceRelay=false },auto=false) {
    return this.store.mutate((s) => {
      const bucket = s.buckets.find((b) => b.channel === 'gemini-web' &&
        matchesStation(s, machineId, b.accountId, b.homeMachineId) && (!targetBucketId || b.id === targetBucketId) &&
        b.status !== 'cooldown' && !b.activeLease && quotaHeadroom(b) > 0);
      if (!bucket) throw new Error('当前工位没有可用的 Gemini 网页账号，请核对工位、账号和额度');
      const role = s.roles.find((r) => r.id === roleId);
      const relayOnly=auto&&(forceRelay||controlPolicy(s,machineId).relayOnly);
      const fullPayload = relayOnly ? prompt : [
        role ? `【角色设定：${role.name}】\n${role.systemPrompt}` : '',
        !auto && role && role.memories && role.memories.length
          ? `【历史沉淀经验】\n${role.memories.slice(0, 5).map((m) => `- ${m.lesson}`).join('\n')}`
          : '',
        driveHint ? `【Google Drive 参考路径】\n${driveHint}` : '',
        `【本次任务：${title}】\n${prompt}`
      ]
        .filter(Boolean)
        .join('\n\n');

      const job = {
        id: uid('gemjob'),
        createdAt: new Date().toISOString(),
        completedAt: null,
        targetBucketId: bucket.id,
        targetAccountId: bucket.accountId,
        targetMachineId: machineId,
        roleId,
        project,
        title,
        prompt,
        fullPayload,relayOnly,
        status: auto?'scheduling':'pending',
        response: null
      };
      s.geminiWebQueue.unshift(job);
      if(s.geminiWebQueue.length>100){
        const idx=s.geminiWebQueue.findLastIndex(j=>['completed','duplicate','failed'].includes(j.status));
        if(idx>=0)s.geminiWebQueue.splice(idx,1);
      }
      return job;
    }, 'gemini_web_updated');
  }

  completeGeminiWeb({ jobId, response, authorMachine = 'chrome-bridge' },internal=false) {
    return this.store.mutate((s) => {
      const job = s.geminiWebQueue.find((j) => j.id === jobId);
      if (!job) throw new Error(`未找到任务: ${jobId}`);
      if(job.auto&&!internal)throw Error('自动任务仅接受本机对应回执');
      if(job.status==='completed')return job;
      if(typeof response!=='string'||!response.trim())throw Error('回传为空');
      job.status = 'completed';
      job.completedAt = new Date().toISOString();
      job.response = response;

      const bucket = s.buckets.find((b) => b.id === job.targetBucketId);
      if (bucket) {
        bucket.totalCalls14d = (bucket.totalCalls14d || 0) + 1;
      }

      s.blackboard.unshift({
        id: uid('bb'),
        timestamp: job.completedAt,
        project: job.project,
        fromMachine: authorMachine,
        fromBucket: job.targetBucketId,
        roleId: job.roleId,
        kind: 'gemini-web-result',
        title: `Gemini 消费端回传：${job.title}`,
        summary: response.slice(0, 2000),
        files: [],
        status: 'open'
      });
      return job;
    }, 'gemini_web_updated');
  }

  updateAsset({
    accountId,
    flowCreditsRemaining,
    flowCreditsMonthly,
    flowResetDay,
    flowMusicRemaining,
    flowMusicMonthly,
    colabUnitsRemaining,
    colabUnitsMonthly,
    colabResetDay,
    apiCreditRemaining,
    apiCreditMonthly,
    apiCreditFixedCost,
    apiCreditFixedNote,
    gcpTrialRemaining,
    gcpTrialTotal,
    subscriptionPriceUsd,
    driveUsedGb,
    driveTotalGb,
    notes
  }) {
    return this.store.mutate((s) => {
      let a = s.assets.find((x) => x.accountId === accountId);
      if (!a && accountId === 'shared-gpt-pro') {
        a = {
          accountId: 'shared-gpt-pro',
          provider: 'openai',
          displayName: 'ChatGPT (Pro 5x)',
          machineId: 'office-d',
          planTier: 'ChatGPT Pro 5x ($100/月)',
          billingCycle: 'monthly',
          subscriptionPriceUsd: 100,
          promoExpiresAt: null,
          apiCreditMonthly: 100,
          apiCreditFixedCost: 0,
          apiCreditFixedNote: '每月与订阅金额一致的 OpenAI API 赠金',
          apiCreditRemaining: 100,
          notes: ''
        };
        s.assets.push(a);
      }
      if (!a) throw new Error(`未知账号资产: ${accountId}`);
      if (flowCreditsRemaining !== undefined) a.flowCreditsRemaining = Math.max(0, Number(flowCreditsRemaining));
      if (flowCreditsMonthly !== undefined) a.flowCreditsMonthly = Math.max(1, Number(flowCreditsMonthly));
      if (flowResetDay !== undefined) a.flowResetDay = Math.max(1, Math.min(28, Number(flowResetDay)));
      if (flowMusicRemaining !== undefined) a.flowMusicRemaining = Math.max(0, Number(flowMusicRemaining));
      if (flowMusicMonthly !== undefined) a.flowMusicMonthly = Math.max(1, Number(flowMusicMonthly));
      if (colabUnitsRemaining !== undefined) a.colabUnitsRemaining = Math.max(0, Number(colabUnitsRemaining));
      if (colabUnitsMonthly !== undefined) a.colabUnitsMonthly = Math.max(1, Number(colabUnitsMonthly));
      if (colabResetDay !== undefined) a.colabResetDay = Math.max(1, Math.min(28, Number(colabResetDay)));
      if (subscriptionPriceUsd !== undefined) {
        a.subscriptionPriceUsd = Math.max(0, Math.round(Number(subscriptionPriceUsd) * 100) / 100);
        if (apiCreditMonthly === undefined && (a.provider === 'openai' || a.accountId === 'shared-gpt-pro')) {
          a.apiCreditMonthly = a.subscriptionPriceUsd;
        }
      }
      if (apiCreditMonthly !== undefined) {
        a.apiCreditMonthly = Math.max(0, Math.round(Number(apiCreditMonthly) * 100) / 100);
        if (subscriptionPriceUsd === undefined && (a.provider === 'openai' || a.accountId === 'shared-gpt-pro')) {
          a.subscriptionPriceUsd = a.apiCreditMonthly;
        }
      }
      if (apiCreditFixedCost !== undefined) a.apiCreditFixedCost = Math.max(0, Number(apiCreditFixedCost));
      if (typeof apiCreditFixedNote === 'string') a.apiCreditFixedNote = apiCreditFixedNote;
      if (apiCreditRemaining !== undefined) a.apiCreditRemaining = Math.max(0, Math.round(Number(apiCreditRemaining) * 100) / 100);
      if (gcpTrialTotal !== undefined) a.gcpTrialTotal = Math.max(0, Math.round(Number(gcpTrialTotal) * 100) / 100);
      if (gcpTrialRemaining !== undefined) a.gcpTrialRemaining = Math.max(0, Math.round(Number(gcpTrialRemaining) * 100) / 100);
      if (driveUsedGb !== undefined) a.driveUsedGb = Math.max(0, Number(driveUsedGb));
      if (driveTotalGb !== undefined) a.driveTotalGb = Math.max(1, Number(driveTotalGb));
      if (typeof notes === 'string') a.notes = notes;
      return a;
    }, 'assets_updated');
  }
}
