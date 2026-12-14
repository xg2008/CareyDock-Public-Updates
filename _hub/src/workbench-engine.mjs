import {examples} from './seed-data.mjs';
import {dispatchBlock,dailyBudget} from './daily-budget.mjs';
import {rating,reschedule,compareWork,quotaBlock} from './schedule.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { MEDIA_CHANNELS, isCognitiveGeminiTask, mediaChannel, needsLocalCodingOrGui, pickMediaAccount } from './media-routing.mjs';
import { getExpiryAlerts, getRedCardAccounts, isExpiryAlertMachine } from './actions.mjs';
import { webHandoffInstructions } from './web-handoff.mjs';
import {withMode,mode} from '../../_scripts/gemini-mcp/work-mode.mjs';

function sanitizeFolderName(name, fallback = 'task') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/[【】\[\]]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .trim();
  return cleaned.slice(0, 48) || fallback;
}

function uid(prefix) {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

export function getLocalDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTimeHHMM(date = new Date()) {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

export const RHYTHM_CHECKPOINTS = [
  {
    id: '09:00',
    code: 'morning_kickoff',
    time: '09:00',
    label: '09:00 开工定节奏',
    shortLabel: '09:00 开工',
    description: '查看本台电脑今日已确认分工、账号额度与上午重点'
  },
  {
    id: '12:00',
    code: 'noon_check',
    time: '12:00',
    label: '12:00 午间进度巡检',
    shortLabel: '12:00 午检',
    description: '核对上午完成度与卡点，决定未完成项是否顺延下午'
  },
  {
    id: '13:00',
    code: 'afternoon_kickoff',
    time: '13:00',
    label: '13:00 下午开工提醒',
    shortLabel: '13:00 下午',
    description: '进入下午工作节奏，提醒 13:00–17:00 必保交付项'
  },
  {
    id: '17:00',
    code: 'eod_warning',
    time: '17:00',
    label: '17:00 未完成工作提醒',
    shortLabel: '17:00 盘点',
    description: '盘点剩余未完成数量，确认收尾冲刺或勾选 18:00 AI 续跑'
  },
  {
    id: '18:00',
    code: 'overnight_handoff',
    time: '18:00',
    label: '18:00 下班 AI 接力',
    shortLabel: '18:00 夜班',
    description: '将已勾选允许夜班续跑的未完成工作交给 AI 开机继续完成'
  }
];

const ROLE_CLASSIFIER_RULES = [
  {
    roleId: 'pr-event-planner',
    keywords: ['活动策划', '方案', '提案', 'PPT', 'ppt', '发布会', '年会', '盛典', 'brief', 'Brief', '策划', '公关', '投标', '招标']
  },
  {
    roleId: 'art-director',
    keywords: ['视觉', 'KV', 'kv', '海报', '效果图', '美陈', 'UI', 'ui', '界面', '设计', '配色', '排版', '门头', '展板', '画册', '案例册']
  },
  {
    roleId: 'ip-video-director',
    keywords: ['视频', 'MV', 'mv', '短视频', '分镜', '剪映', '播控', '炸场', '回顾片', '成片', 'Flow', 'flow', '音频', '配音', '音效']
  },
  {
    roleId: 'original-ip-designer',
    keywords: ['原创故事', '童话', 'IP', 'ip', '星际小熊', '主题园区', '花礼', '联名', '周边', '衍生品']
  },
  {
    roleId: 'enterprise-fde-architect',
    keywords: ['工作台', '排班', '小程序', '园区', '数字园区', '创业社群', '协会', '医美', 'FDE', 'fde', '管理台', 'AI增效']
  },
  {
    roleId: 'lead-coder',
    keywords: ['代码', '开发', '编程', '接口', 'API', 'api', '数据库', '部署', '宝塔', '修复', 'bug', 'BUG', '官网', '网站', '前端', '后端', '脚本', 'MCP', 'mcp', 'CareyDock', 'T3']
  },
  {
    roleId: 'supply-chain-estimator',
    keywords: ['BOM', 'bom', '舞美', '搭建', '物料', '采购', '报价', '清单', '预算', '供应商', '灯光', 'LED', '尺寸']
  },
  {
    roleId: 'talent-booking-agent',
    keywords: ['艺人', '明星', '网红', '达人', '演出', '档期', '邀约', '经纪']
  },
  {
    roleId: 'bounty-growth-ops',
    keywords: ['宣发', '悬赏', '小红书', '抖音', '朋友圈', '自媒体', '开源社区', '传播', '舆情', '推广', '文案']
  },
  {
    roleId: 'qa-auditor',
    keywords: ['质检', '验收', '脱敏', '核对', '审核', '归档', '复核', '检查', '整理交付']
  },
  {
    roleId: 'research-strategist',
    keywords: ['调研', '研究', '分析', '竞品', '资料', '文档', '复盘', '总结', '报告', 'Deep Research']
  }
];

const DEFAULT_PRIMARY_ACCOUNT_BY_MACHINE = {
  'office-a': 'pro-1',
  'office-b': 'pro-2',
  'office-c': 'pro-3',
  'office-d': 'shared-gpt-pro',
  'home-main': 'pro-2',
  'hub-macmini': 'pro-2',
  'laptop-show': 'none'
};

export function createDefaultWorkbenchState() {
  return {
    plans: {},
    reminderLog: [],
    triggeredKeys: {},
    settings: {
      windowsToastEnabled: false,
      weekdaysOnly: false,
      autoOvernightDispatch: false,
      defaultMachineId: null
    }
  };
}

const DAILY_MEDIA_TASK = {...examples[0],projectKey:'open-source-0'};

function isDailyMediaTask(task) {
  return task.machineId === DAILY_MEDIA_TASK.machineId && task.projectKey === DAILY_MEDIA_TASK.projectKey;
}

export class WorkbenchEngine {
  constructor(store, actions, localConfig) {
    this.store = store;
    this.actions = actions;
    this.localConfig = localConfig || {};
    this._clockTimer = null;
    this._ensureWorkbenchState();
  }

  _ensureWorkbenchState() {
    const state = this.store.getState();
    if (!state.workbench || typeof state.workbench !== 'object') {
      this.store.mutate((s) => {
        s.workbench = createDefaultWorkbenchState();
      }, 'workbench:init');
      return;
    }
    let changed = false;
    const wb = state.workbench;
    if (!wb.plans || typeof wb.plans !== 'object') {
      wb.plans = {};
      changed = true;
    }
    if (!Array.isArray(wb.reminderLog)) {
      wb.reminderLog = [];
      changed = true;
    }
    if (!wb.triggeredKeys || typeof wb.triggeredKeys !== 'object') {
      wb.triggeredKeys = {};
      changed = true;
    }
    if (!wb.settings || typeof wb.settings !== 'object') {
      wb.settings = createDefaultWorkbenchState().settings;
      changed = true;
    }
    if (!wb.eveningHandoff || typeof wb.eveningHandoff !== 'object') {
      wb.eveningHandoff = {};
      changed = true;
    }
    if (changed) {
      this.store.mutate(() => {}, 'workbench:migrate');
    }
  }

  _resolveMachineId(machineId) {
    if (machineId && machineId !== 'local') return machineId;
    return this.localConfig.machineId || 'office-b';
  }

  _classifyRoleForText(text, state) {
    const hay = String(text || '');
    let bestRoleId = 'research-strategist';
    let bestScore = 0;
    let matchedKeywords = [];

    for (const rule of ROLE_CLASSIFIER_RULES) {
      const hits = rule.keywords.filter((kw) => hay.includes(kw));
      if (hits.length > bestScore) {
        bestScore = hits.length;
        bestRoleId = rule.roleId;
        matchedKeywords = hits;
      }
    }
    const role = (state.roles || []).find((r) => r.id === bestRoleId) || (state.roles || [])[0] || null;
    return {
      roleId: role ? role.id : bestRoleId,
      roleName: role ? role.name : bestRoleId,
      roleBadge: role ? role.badge : '通用分工',
      boundBucketId: role ? role.boundBucketId : 'acc2-agy',
      matchedKeywords
    };
  }

  _pickBucketAndMachine(roleInfo, machineId, preferredChannel, textForClassify = '') {
    const mustCodeLocally = needsLocalCodingOrGui(textForClassify) || (roleInfo?.roleId === 'lead-coder' && !isCognitiveGeminiTask(textForClassify));
    const taskType = mustCodeLocally ? 'coding' : 'research';
    const { recommended } = this.actions.pickRoute({
      machineId,
      taskType,
      roleId: roleInfo?.roleId,
      preferChannel: preferredChannel,
    });
    const bucket = recommended?.bucket;
    return {
      machineId,
      accountId: bucket?.accountId ?? null,
      bucketId: bucket?.id ?? null,
      channel: preferredChannel || bucket?.channel || 'gemini-web',
      remainingPct: bucket?.remainingPct ?? null,
    };
  }

  _parseRawBriefLines(rawBrief) {
    const lines = String(rawBrief || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^[-=]{3,}$/.test(l));

    const tasks = [];
    for (const line of lines) {
      const cleaned = line
        .replace(/^(\d+[\.\)、\s]+|[-*•·]\s*|\[\s?[xX]?\s?\]\s*)/, '')
        .trim();
      if (!cleaned) continue;
      let priority = 'P1';
      if (/紧急|加急|必须今天|今天必完|P0|p0|急件|重要/.test(cleaned)) priority = 'P0';
      else if (/有空|顺手|可选|P2|p2|低优先/.test(cleaned)) priority = 'P2';

      let explicitSlot = null;
      if (/上午|早上|9点|10点|11点|12点前/.test(cleaned)) explicitSlot = 'morning';
      else if (/下午|13点|14点|15点|16点/.test(cleaned)) explicitSlot = 'afternoon';
      else if (/收尾|17点|下班前/.test(cleaned)) explicitSlot = 'buffer';
      else if (/晚上|下班后|夜班|通宵|18点后|挂机/.test(cleaned)) explicitSlot = 'overnight';

      let explicitMachine = null;
      if (/工位\s*A|office-a|pro-1/i.test(cleaned)) explicitMachine='office-a';
      else if (/主控|office-b|pro-2/i.test(cleaned)) explicitMachine='office-b';
      else if (/工位\s*B|office-c|pro-3/i.test(cleaned)) explicitMachine='office-c';
      else if (/工位\s*C|office-d|pro-4/i.test(cleaned)) explicitMachine='office-d';
      else if (/家里|home-main/i.test(cleaned)) explicitMachine = 'home-main';
      else if (/mac\s*mini|hub-macmini/i.test(cleaned)) explicitMachine = 'hub-macmini';

      const overnightApproved = /下班后|夜班|AI继续|AI续跑|挂机做完|自动做完/.test(cleaned);

      tasks.push({
        title: cleaned.slice(0, 72),
        description: cleaned.length > 72 ? cleaned : '',
        priority,
        slot: explicitSlot,
        machineId: explicitMachine,
        overnightApproved
      });
    }
    return tasks;
  }

  _normalizeTaskItem(input, state, idx = 0, existing = null) {
    // Weekly imports carry scheduling fields only. Keep any explicit edits.
    if (!existing && isDailyMediaTask(input) && String(input.id).startsWith('week-')) {
      input = { ...DAILY_MEDIA_TASK, ...input };
    }
    const now = new Date().toISOString();
    const textForClassify = `${input.title || ''} ${input.description || ''}`;
    const roleInfo = input.roleId
      ? (() => {
          const r = (state.roles || []).find((x) => x.id === input.roleId);
          return r
            ? { roleId: r.id, roleName: r.name, roleBadge: r.badge, boundBucketId: r.boundBucketId, matchedKeywords: [] }
            : this._classifyRoleForText(textForClassify, state);
        })()
      : this._classifyRoleForText(textForClassify, state);

    const requestedMachine = this._resolveMachineId(input.machineId || existing?.machineId);
    const requestedChannel = input.channel || existing?.channel || null;
    const textBrief=/文案|脚本|大纲|策划|提示词|分镜表|调研|总结|方案|审稿|审阅|提案/.test(textForClassify)&&!/直接出片|生成视频|生成图片|生成海报/.test(textForClassify);
    const inferredMedia = mediaChannel(input.taskType, needsLocalCodingOrGui(textForClassify)||textBrief ? '' : textForClassify);
    const hasStationGemini = (requestedMachine==='office-d'&&state.officeGeminiReady===true) || (state.buckets || []).some((b) => b.channel === 'gemini-web' && b.homeMachineId === requestedMachine) ||
      ['office-a', 'office-b', 'office-c', 'home-main', 'hub-macmini'].includes(requestedMachine);
    const inferredCognitive = !requestedChannel && !inferredMedia && hasStationGemini && isCognitiveGeminiTask(textForClassify)
      ? 'gemini-web'
      : null;
    const channel = requestedChannel || inferredMedia || inferredCognitive;
    const media = MEDIA_CHANNELS[channel] ? pickMediaAccount(state, channel, { machineId: requestedMachine }) : null;
    const allocation = MEDIA_CHANNELS[channel]
      ? { machineId: requestedMachine, accountId: media?.accountId ?? null, bucketId: media?.bucketId ?? null, channel }
      : this._pickBucketAndMachine(roleInfo, requestedMachine, channel, textForClassify);

    const validSlots = new Set(['morning', 'afternoon', 'buffer', 'overnight']);
    let slot = input.slot || existing?.slot;
    if (!validSlots.has(slot)) {
      if (input.priority === 'P0') slot = 'morning';
      else slot = idx % 2 === 0 ? 'morning' : 'afternoon';
    }

    const validStatuses = new Set(['pending', 'in_progress', 'delayed', 'cancelled', 'blocked', 'done', 'overnight_queued', 'overnight_running']);
    const requestedStatus = validStatuses.has(input.status) ? input.status : existing?.status || 'pending';
    const status = !allocation.accountId && requestedStatus === 'pending' ? 'blocked' : requestedStatus;

    let progressPct =
      input.progressPct !== undefined && input.progressPct !== null
        ? Math.max(0, Math.min(100, Math.round(Number(input.progressPct))))
        : existing?.progressPct ?? (status === 'done' ? 100 : status === 'in_progress' ? 35 : 0);
    if (status === 'done') progressPct = 100;

    const aiReason =
      input.aiReason ||
      existing?.aiReason ||
      (media ? `${media.channel} · ${media.accountId}（台账余额 ${media.remaining}）`
        : MEDIA_CHANNELS[channel] ? `${channel} 的可用账号待核验`
        : `匹配「${roleInfo.roleBadge}」→ ${allocation.machineId}（${allocation.accountId} / ${allocation.channel} 余 ${allocation.remainingPct}%）${roleInfo.matchedKeywords?.length ? ` · 关键词：${roleInfo.matchedKeywords.slice(0, 3).join('、')}` : ''}`);

    return {
      id: existing?.id || input.id || uid('wb'),
      title: String(input.title || existing?.title || '未命名任务').trim(),
      description: String(input.description ?? existing?.description ?? '').trim(),
      machineId: allocation.machineId,
      accountId: allocation.accountId,
      bucketId: allocation.bucketId,
      roleId: roleInfo.roleId,
      channel: channel && MEDIA_CHANNELS[channel] ? channel : input.channel || allocation.channel,
      slot,
      stars: rating(input.stars ?? existing?.stars ?? (input.priority==='P0'?5:input.priority==='P2'?2:3)),
      projectKey: String(input.projectKey||existing?.projectKey||'').slice(0,64),
      fixedTime:!!(input.fixedTime??existing?.fixedTime),
      ...(input.suggestionId?{suggestionId:input.suggestionId,sourceProject:input.sourceProject,sourceThread:input.sourceThread}:{}),
      priority: ['P0', 'P1', 'P2'].includes(input.priority) ? input.priority : existing?.priority || 'P1',
      status,
      progressPct,
      ...(input.meeting===true?{meeting:true}:{}),
      ...(input.waitingReply===true?{waitingReply:true}:{}),
      estimatedMins: input.waitingReply===true?0:Number(input.estimatedMins ?? existing?.estimatedMins ?? 60) || 60,
      deliverablePath: String(input.deliverablePath ?? existing?.deliverablePath ?? '').trim(),
      overnightApproved:
        input.overnightApproved !== undefined ? Boolean(input.overnightApproved) : Boolean(existing?.overnightApproved),
      overnightPrompt: String(input.overnightPrompt ?? existing?.overnightPrompt ?? '').trim(),
      aiReason,
      notes: String(input.notes ?? existing?.notes ?? '').trim(),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
  }

  _ensureStandingDailyTasks(targetDate) {
    if (typeof targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) return;
    const day = new Date(targetDate + 'T00:00:00Z');
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== targetDate) return;

    const state = this.store.getState();
    const wb = state.workbench;
    if(wb.plans[targetDate] || targetDate!==getLocalDateStr() || process.env.CAREYDOCK_EXAMPLES==='0')return;
    const items=examples.map((x,i)=>this._normalizeTaskItem({...x,id:'demo-'+i+'-'+targetDate},state,i));
    const now=new Date().toISOString();
    this.store.mutate(s=>{
      s.workbench.plans[targetDate]={id:'plan-'+targetDate,date:targetDate,status:'confirmed',rawBrief:'',
        createdBy:'demo',createdAt:now,confirmedAt:now,updatedAt:now,items};
    },'workbench:standing:daily');
  }

  getOverview({ date = null, machineId = null } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    this._ensureStandingDailyTasks(targetDate);
    const state = this.store.getState();
    const wb = state.workbench;
    const basePlan=wb.plans[targetDate];
    const plan=basePlan?{...basePlan,capacity:{},items:basePlan.items.map(x=>({...x,stars:x.stars??3}))}:null;
    const localMachineId = this.localConfig.machineId || 'office-b';
    const filterMachine = machineId || 'all';

    if(plan&&targetDate===getLocalDateStr()){
      for(const station of new Set(plan.items.map(t=>t.machineId)))reschedule(plan,station,targetDate);
    }
    const items = plan ? plan.items || [] : [];
    const filteredItems =
      filterMachine === 'all' ? items : items.filter((it) => it.machineId === filterMachine);

    const stats = this._computeStats(filteredItems);
    const machineSummary = (state.machines || []).map((m) => {
      const mItems = items.filter((it) => it.machineId === m.id);
      const mStats = this._computeStats(mItems);
      return {
        id: m.id,
        name: m.name,
        primaryAccount: m.primaryAccount,
        status: m.status,
        ...mStats
      };
    });

    const availableDates = Object.keys(wb.plans || {}).sort().reverse().slice(0, 14);
    if (!availableDates.includes(targetDate)) availableDates.unshift(targetDate);

    const nowHHMM = getLocalTimeHHMM();
    const checkpointsState = RHYTHM_CHECKPOINTS.map((cp) => {
      const key = `${targetDate}|${cp.id}`;
      const latestLog = (wb.reminderLog || []).find(
        (log) => log.date === targetDate && log.checkpointId === cp.id
      );
      let phase = 'upcoming';
      if (targetDate < getLocalDateStr()) phase = 'passed';
      else if (targetDate === getLocalDateStr()) {
        if (nowHHMM >= cp.time) phase = latestLog ? 'done' : 'due';
      }
      return {
        ...cp,
        phase,
        triggered: Boolean(wb.triggeredKeys?.[key] || latestLog),
        latestLog: latestLog || null
      };
    });

    const availablePlanSummaries = availableDates
      .map((d) => {
        const p = wb.plans?.[d];
        const activeCount = (p?.items || []).filter((i) => i.status !== 'cancelled').length;
        return { date: d, count: activeCount, status: p?.status || 'empty' };
      })
      .filter((x) => x.count > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    const nextDateObj = new Date(`${targetDate}T12:00:00`);
    nextDateObj.setDate(nextDateObj.getDate() + 1);
    const nextDate = `${nextDateObj.getFullYear()}-${String(nextDateObj.getMonth() + 1).padStart(2, '0')}-${String(nextDateObj.getDate()).padStart(2, '0')}`;
    const nextPlanItems = wb.plans?.[nextDate]?.items || [];

    return {
      today: getLocalDateStr(),
      nowTime: nowHHMM,
      date: targetDate,
      nextDate,
      nextPlanItems,
      waitingReplies:Object.values(wb.plans).flatMap(p=>p.items.filter(t=>t.waitingReply&&t.status==='done'&&t.machineId===localMachineId).map(t=>({id:t.id,title:t.title,stars:t.stars}))),
      localMachineId,
      filterMachine,
      plan,
      filteredItems,
      stats,
      machineSummary,
      checkpoints: checkpointsState,
      reminderLog: (wb.reminderLog || []).slice(0, 30),
      settings: wb.settings,
      eveningHandoff: wb.eveningHandoff?.[targetDate] || {
        date: targetDate,
        mode: 'idle',
        updatedAt: null
      },
      availableDates,
      availablePlanSummaries,
      machines: state.machines || [],
      roles: state.roles || [],
      buckets: state.buckets || []
    };
  }

  _computeStats(items) {
    const total = items.length;
    const cancelled = items.filter((i) => i.status === 'cancelled').length;
    const delayed = items.filter((i) => i.status === 'delayed').length;
    const activeItems = items.filter((i) => i.status !== 'cancelled');
    const activeTotal = activeItems.length;
    const done = activeItems.filter((i) => i.status === 'done').length;
    const inProgress = activeItems.filter((i) => i.status === 'in_progress' || i.status === 'overnight_running').length;
    const blocked = activeItems.filter((i) => i.status === 'blocked').length;
    const pending = activeItems.filter((i) => i.status === 'pending' || i.status === 'overnight_queued').length;
    const unfinished = activeTotal - done;
    const morningItems = activeItems.filter((i) => i.slot === 'morning');
    const morningDone = morningItems.filter((i) => i.status === 'done').length;
    const afternoonItems = activeItems.filter((i) => i.slot === 'afternoon' || i.slot === 'buffer');
    const afternoonDone = afternoonItems.filter((i) => i.status === 'done').length;
    const overnightApproved = activeItems.filter((i) => i.status !== 'done' && i.overnightApproved).length;
    const avgProgress =
      activeTotal > 0 ? Math.round(activeItems.reduce((acc, i) => acc + Number(i.progressPct || 0), 0) / activeTotal) : 0;

    return {
      total,
      activeTotal,
      cancelled,
      delayed,
      done,
      inProgress,
      blocked,
      pending,
      unfinished,
      morningTotal: morningItems.length,
      morningDone,
      morningUnfinished: morningItems.length - morningDone,
      afternoonTotal: afternoonItems.length,
      afternoonDone,
      afternoonUnfinished: afternoonItems.length - afternoonDone,
      overnightApproved,
      completionPct: activeTotal > 0 ? Math.round((done / activeTotal) * 100) : 0,
      avgProgress
    };
  }

  draftPlan({ date = null, rawBrief = '', items = null, createdBy = 'ai', autoConfirm = false, defaultMachineId = null, replaceExisting = true } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const state = this.store.getState();

    let rawItems = Array.isArray(items) && items.length > 0 ? items : this._parseRawBriefLines(rawBrief);
    if (rawItems.length === 0) {
      throw new Error('请至少提供 1 条要安排的工作内容（支持换行或编号列表）');
    }

    // Respect optional defaultMachineId only when task didn't specify a machine and caller asked to focus one machine
    const normalizedItems = rawItems.map((item, idx) =>
      this._normalizeTaskItem(
        {
          ...item,
          machineId: item.machineId || defaultMachineId || null
        },
        state,
        idx
      )
    );

    const now = new Date().toISOString();
    const savedPlan = this.store.mutate((s) => {
      const existing = s.workbench.plans[targetDate];
      const mergedItems =
        !replaceExisting && existing && Array.isArray(existing.items)
          ? [...existing.items, ...normalizedItems]
          : normalizedItems;

      s.workbench.plans[targetDate] = {
        id: existing?.id || `plan-${targetDate}`,
        date: targetDate,
        status: autoConfirm ? 'confirmed' : 'draft',
        rawBrief: rawBrief || existing?.rawBrief || normalizedItems.map((x, i) => `${i + 1}. ${x.title}`).join('\n'),
        createdBy,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        confirmedAt: autoConfirm ? now : existing?.status === 'confirmed' && !replaceExisting ? existing.confirmedAt : null,
        items: mergedItems
      };
      for(const id of new Set(normalizedItems.map(t=>t.machineId)))reschedule(s.workbench.plans[targetDate],id,targetDate);
      return s.workbench.plans[targetDate];
    }, 'workbench:draft');

    this.exportWorkbenchMarkdown();

    return {
      ok: true,
      date: targetDate,
      status: savedPlan.status,
      plan: savedPlan,
      divisionMarkdown: this._renderPlanMarkdown(savedPlan, state),
      nextStep:
        savedPlan.status === 'draft'
          ? '分工草案已写入工作台，请负责人审阅（可在聊天里回复「确认」，或在工作台微调机位/时段后点击「确认分工并上墙」）。'
          : '分工已确认上墙，本机将按 09:00 / 12:00 / 13:00 / 17:00 / 18:00 节奏执行提醒。'
    };
  }

  confirmPlan({ date = null, note = '' } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const now = new Date().toISOString();

    const plan = this.store.mutate((s) => {
      const p = s.workbench.plans[targetDate];
      if (!p) throw new Error(`未找到 ${targetDate} 的分工草案，请先生成分工`);
      p.status = 'confirmed';
      p.confirmedAt = now;
      p.syncedAt = now;
      p.updatedAt = now;
      if (note) p.confirmNote = note;
      return p;
    }, 'workbench:confirm');

    const state = this.store.getState();
    const machineMap = new Map((state.machines || []).map((m) => [m.id, m.name]));
    const stats = this._computeStats(plan.items || []);
    const byMachine = {};
    for (const it of plan.items || []) {
      if (it.status === 'cancelled') continue;
      const label = String(machineMap.get(it.machineId) || it.machineId).split(/[（(]/)[0].trim();
      byMachine[label] = (byMachine[label] || 0) + 1;
    }
    const distText = Object.entries(byMachine)
      .map(([m, c]) => `${m}: ${c}项`)
      .join(' / ');

    this.actions.postBlackboard({
      project: `workbench-${targetDate}`,
      fromMachine: this.localConfig.machineId || 'office-b',
      kind: 'decision',
      title: `[工作台已确认并全端同步] ${targetDate} 今日分工上墙（有效 ${stats.activeTotal} 项）`,
      summary: `各工位卡片分配：${distText}。已授权 18:00 夜班续跑：${stats.overnightApproved} 项。${note ? `备注：${note}` : ''}`
    });

    const snapshotInfo = this.store.exportSnapshots();
    let cloudSyncTriggered = false;
    try {
      if (this.actions?.syncRunner && state.syncStatus?.rcloneAvailable) {
        cloudSyncTriggered = true;
        this.actions.syncRunner.runSync({ tier: 'L1' }).catch(() => {});
      }
    } catch {
      // non-blocking cloud sync
    }

    return {
      ok: true,
      date: targetDate,
      confirmedAt: now,
      syncedAt: now,
      syncInfo: {
        sseBroadcast: true,
        snapshotExportedAt: snapshotInfo?.exportedAt || now,
        cloudSyncTriggered
      },
      stats,
      plan
    };
  }

  addTask({ date = null, task = {} } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const state = this.store.getState();
    const now = new Date().toISOString();

    const result = this.store.mutate((s) => {
      if (!s.workbench.plans[targetDate]) {
        s.workbench.plans[targetDate] = {
          id: `plan-${targetDate}`,
          date: targetDate,
          status: 'draft',
          rawBrief: '',
          createdBy: 'user',
          createdAt: now,
          updatedAt: now,
          confirmedAt: null,
          items: []
        };
      }
      const plan = s.workbench.plans[targetDate];
      const item = this._normalizeTaskItem(task, state, plan.items.length);
      plan.items.push(item);
      this._rebalance(s,plan,item,targetDate);
      plan.updatedAt = now;
      return { plan, item };
    }, 'workbench:task:add');

    this.exportWorkbenchMarkdown();
    return { ok: true, ...result };
  }

  receiveFeedback(taskId,feedback){
    const note=String(feedback||'').trim().slice(0,1000);
    if(!note)throw Error('请填写客户反馈');
    const date=getLocalDateStr(),machineId=this._resolveMachineId(),state=this.store.getState();
    const source=Object.values(state.workbench.plans).flatMap(p=>p.items).find(t=>t.id===taskId&&t.machineId===machineId&&t.waitingReply&&t.status==='done');
    if(!source)throw Error('没有待接收的反馈，或已处理');
    const task=this._normalizeTaskItem({title:source.title.split('已完成')[0]+'客户反馈处理',description:note,
      machineId,channel:source.channel,projectKey:source.projectKey,priority:'P0',stars:5,estimatedMins:60,overnightApproved:false},state);
    const now=new Date().toISOString();
    return this.store.mutate(s=>{
      const plan=s.workbench.plans[date]??={id:'plan-'+date,date,status:'confirmed',items:[],createdBy:'user',rawBrief:'',createdAt:now,confirmedAt:now};
      source.waitingReply=false;source.feedbackTaskId=task.id;source.updatedAt=now;
      plan.items.unshift(task);
      this._rebalance(s,plan,task,date);
      plan.updatedAt=now;
      return {date,taskId:task.id};
    },'workbench:customer-feedback');
  }

  changeBudget({machineId,date,minutes}){
    if(machineId!==this._resolveMachineId()||date!==getLocalDateStr())throw Error('只可调整本机今日工时');
    if(minutes!==null&&(!Number.isInteger(minutes)||minutes<0||minutes>720))throw Error('请输入 0 到 720 分钟');
    return this.store.mutate(s=>{
      const plan=s.workbench.plans[date];
      if(!plan)throw Error('今日还没有计划');
      plan.budgets??={};
      if(minutes===null)delete plan.budgets[machineId];
      else plan.budgets[machineId]={minutes,at:new Date().toISOString()};
      reschedule(plan,machineId,date);
      plan.updatedAt=new Date().toISOString();
      return plan.capacity[machineId];
    },'workbench:budget');
  }

  _rebalance(s,plan,item,date){
    if(item.projectKey){
      const id=item.machineId+'/'+item.projectKey;
      (s.workbench.ratings??={})[id]=item.stars;
      for(const other of plan.items)if(other.machineId===item.machineId&&other.projectKey===item.projectKey&&!['done','cancelled'].includes(other.status))other.stars=item.stars;
    }
    reschedule(plan,item.machineId,date);
  }

  updateTask({ date = null, taskId, patch = {} } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const state = this.store.getState();
    const now = new Date().toISOString();

    const updated = this.store.mutate((s) => {
      const plan = s.workbench.plans[targetDate];
      if (!plan) throw new Error(`未找到 ${targetDate} 的工作台计划`);
      const idx = (plan.items || []).findIndex((x) => x.id === taskId);
      if (idx === -1) throw new Error(`未找到任务 ${taskId}`);
      const existing = plan.items[idx];
      const nextPatch = { ...patch };
      if(patch.machineId&&patch.machineId!==existing.machineId){
        nextPatch.projectKey='';nextPatch.sourceProject='';nextPatch.sourceThread='';
      }
      if (Object.hasOwn(patch,'stars')) nextPatch.stars=rating(patch.stars);

      // If machineId changed and accountId not explicitly provided, auto-align account & bucket to new machine
      if (patch.machineId && patch.machineId !== existing.machineId && !patch.accountId) {
        const machine = (state.machines || []).find((m) => m.id === patch.machineId);
        const matchingBucket = (state.buckets || []).find(
          (b) => b.homeMachineId === patch.machineId && b.status !== 'cooldown'
        );
        nextPatch.accountId =
          matchingBucket?.accountId ||
          (machine?.primaryAccount && machine.primaryAccount !== 'all-low-freq' && machine.primaryAccount !== 'none'
            ? machine.primaryAccount
            : DEFAULT_PRIMARY_ACCOUNT_BY_MACHINE[patch.machineId] || existing.accountId);
        if (matchingBucket) {
          nextPatch.bucketId = matchingBucket.id;
          if (!patch.channel) nextPatch.channel = matchingBucket.channel;
        }
      }

      if (patch.status === 'done' && patch.progressPct === undefined) {
        nextPatch.progressPct = 100;
      } else if (patch.status === 'cancelled') {
        nextPatch.overnightApproved = false;
      } else if (patch.status === 'delayed' && existing.slot === 'morning' && !patch.slot) {
        nextPatch.slot = 'afternoon';
      } else if (patch.status === 'pending' && patch.progressPct === undefined && existing.progressPct === 100) {
        nextPatch.progressPct = 0;
      }

      const merged = {
        ...existing,
        ...nextPatch,
        id: existing.id,
        updatedAt: now
      };
      if (merged.progressPct !== undefined) {
        merged.progressPct = Math.max(0, Math.min(100, Math.round(Number(merged.progressPct))));
      }
      plan.items[idx] = merged;
      if(['stars','fixedTime','estimatedMins','status','progressPct'].some(k=>Object.hasOwn(patch,k)))this._rebalance(s,plan,merged,targetDate);
      plan.updatedAt = now;
      return merged;
    }, 'workbench:task:update');

    this.exportWorkbenchMarkdown();
    return { ok: true, date: targetDate, item: updated };
  }

  deleteTask({ date = null, taskId } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const now = new Date().toISOString();

    this.store.mutate((s) => {
      const plan = s.workbench.plans[targetDate];
      if (!plan) throw new Error(`未找到 ${targetDate} 的工作台计划`);
      const removed = plan.items.find((x) => x.id === taskId);
      if (!removed) throw new Error(`未找到任务 ${taskId}`);
      if (String(taskId).startsWith('daily-media-') || isDailyMediaTask(removed)) {
        const dismissed = (s.workbench.dismissedStanding ??= {})[targetDate] ??= [];
        const id = 'daily-media-' + targetDate;
        if (!dismissed.includes(id)) dismissed.push(id);
      }
      plan.items = plan.items.filter((x) => x.id !== taskId);
      plan.updatedAt = now;
    }, 'workbench:task:delete');

    this.exportWorkbenchMarkdown();
    return { ok: true, date: targetDate, taskId };
  }

  clearPlan({ date = null } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    this.store.mutate((s) => {
      if (s.workbench?.plans && s.workbench.plans[targetDate]) {
        delete s.workbench.plans[targetDate];
      }
      if (Array.isArray(s.workbench?.reminderLog)) {
        s.workbench.reminderLog = s.workbench.reminderLog.filter((r) => r.date !== targetDate);
      }
    }, 'workbench:plan:clear');
    return { ok: true, clearedDate: targetDate };
  }

  rolloverMorningToAfternoon({ date = null, machineId = 'all' } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const now = new Date().toISOString();
    let moved = 0;

    this.store.mutate((s) => {
      const plan = s.workbench.plans[targetDate];
      if (!plan) return;
      for (const item of plan.items || []) {
        if (machineId !== 'all' && item.machineId !== machineId) continue;
        if (item.slot === 'morning' && item.status !== 'done') {
          item.slot = 'afternoon';
          item.notes = item.notes ? `${item.notes}；[12:00顺延至下午]` : '[12:00顺延至下午]';
          item.updatedAt = now;
          moved += 1;
        }
      }
      if (moved > 0) plan.updatedAt = now;
    }, 'workbench:rollover');

    this.exportWorkbenchMarkdown();
    return { ok: true, date: targetDate, moved };
  }

  approveAllUnfinishedForOvernight({ date = null, machineId = 'all', approved = true } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const now = new Date().toISOString();
    let updatedCount = 0;

    this.store.mutate((s) => {
      const plan = s.workbench.plans[targetDate];
      if (!plan) return;
      for (const item of plan.items || []) {
        if (machineId !== 'all' && item.machineId !== machineId) continue;
        if (!['done','cancelled'].includes(item.status)) {
          item.overnightApproved = Boolean(approved);
          if (approved && item.status === 'pending') {
            item.status = 'overnight_queued';
          } else if (!approved && item.status === 'overnight_queued') {
            item.status = 'pending';
          }
          item.updatedAt = now;
          updatedCount += 1;
        }
      }
      if (updatedCount > 0) plan.updatedAt = now;
    }, 'workbench:overnight:bulk');

    this.exportWorkbenchMarkdown();
    return { ok: true, date: targetDate, updatedCount, approved: Boolean(approved) };
  }

  updateSettings(patch = {}) {
    this._ensureWorkbenchState();
    const settings = this.store.mutate((s) => {
      s.workbench.settings = {
        ...s.workbench.settings,
        ...(patch.windowsToastEnabled !== undefined ? { windowsToastEnabled: Boolean(patch.windowsToastEnabled) } : {}),
        ...(patch.weekdaysOnly !== undefined ? { weekdaysOnly: Boolean(patch.weekdaysOnly) } : {}),
        ...(patch.autoOvernightDispatch !== undefined ? { autoOvernightDispatch: Boolean(patch.autoOvernightDispatch) } : {})
      };
      return s.workbench.settings;
    }, 'workbench:settings');
    return { ok: true, settings };
  }

  renameMachines(updates = {}) {
    const entries = Object.entries(updates || {});
    if (entries.length === 0) return { ok: true, updated: [] };
    const updated = this.store.mutate((s) => {
      const changed = [];
      for (const [id, info] of entries) {
        const m = (s.machines || []).find((x) => x.id === id);
        if (!m) continue;
        if (typeof info === 'string') {
          m.name = info;
        } else if (info && typeof info === 'object') {
          if (info.name) m.name = info.name;
          if (info.ipHint) m.ipHint = info.ipHint;
          if (info.notes) m.notes = info.notes;
          if (info.primaryAccount) m.primaryAccount = info.primaryAccount;
          if (Array.isArray(info.primaryBuckets)) m.primaryBuckets = info.primaryBuckets;
        }
        changed.push({ id: m.id, name: m.name });
      }
      return changed;
    }, 'workbench:machines:rename');
    return { ok: true, updated };
  }

  runCheckpoint({ checkpoint = null, date = null, machineId = null, source = 'manual', sendToast = true } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const targetMachine = machineId || this.localConfig.machineId || 'office-b';
    const state = this.store.getState();
    const plan = state.workbench.plans[targetDate] || null;

    // Determine checkpoint definition
    let cpDef = RHYTHM_CHECKPOINTS.find((c) => c.id === checkpoint || c.code === checkpoint);
    if (!cpDef) {
      const hhmm = getLocalTimeHHMM();
      cpDef =
        [...RHYTHM_CHECKPOINTS].reverse().find((c) => hhmm >= c.time) ||
        RHYTHM_CHECKPOINTS[0];
    }

    // 自动去重：同一工位同一时间节点 10 分钟内若已由另一自动源（hub-clock / t3-schedule）触发过，直接复用避免双弹提醒
    if (source !== 'manual') {
      const existingRecent = (state.workbench.reminderLog || []).find(
        (r) =>
          r.date === targetDate &&
          r.checkpointId === cpDef.id &&
          r.machineId === targetMachine &&
          Date.now() - Date.parse(r.timestamp) < 10 * 60 * 1000
      );
      if (existingRecent) {
        return {
          ok: true,
          deduped: true,
          checkpoint: cpDef,
          reminder: existingRecent,
          markdown: this._renderCheckpointMarkdown(existingRecent)
        };
      }
    }

    const allItems = plan?.items || [];
    const items = targetMachine === 'all' ? allItems : allItems.filter((it) => it.machineId === targetMachine);
    const stats = this._computeStats(items);
    const deliverableAudit = this.auditDeliverables({ date: targetDate, machineId: targetMachine });
    const machineObj = (state.machines || []).find((m) => m.id === targetMachine);
    const machineLabel = targetMachine === 'all' ? '全部电脑' : `${machineObj?.name || targetMachine} (${targetMachine})`;

    const redCards = getRedCardAccounts(state);
    const alertScopeMachine = targetMachine === 'all' ? (this.localConfig?.machineId || 'office-b') : targetMachine;
    const expiryAlerts = isExpiryAlertMachine(alertScopeMachine) ? getExpiryAlerts(state, 10, alertScopeMachine) : [];
    const lowBuckets = [
      ...expiryAlerts.map((e) => e.message),
      ...(state.buckets || [])
        .filter((b) => b.status === 'cooldown' || Number(b.remainingPct || 0) <= 25 || (b.channel === 'antigravity' && Number.isFinite(b.weeklyRemainingPct) && b.weeklyRemainingPct <= 10))
        .map((b) => {
          const wTag = b.channel === 'antigravity' && Number.isFinite(b.weeklyRemainingPct) && b.weeklyRemainingPct <= 10 ? ` [周限红牌${b.weeklyRemainingPct}%·导流Gemini]` : '';
          return `${b.accountId}/${b.channel}: ${b.status === 'cooldown' ? '冷却中' : `余 ${b.remainingPct}%`}${wTag}`;
        }),
    ];

    const activeItems = items.filter((i) => i.status !== 'cancelled');
    const morningItems = activeItems.filter((i) => i.slot === 'morning');
    const morningUnfinished = morningItems.filter((i) => i.status !== 'done');
    const afternoonItems = activeItems.filter((i) => i.slot === 'afternoon' || i.slot === 'buffer');
    const afternoonUnfinished = afternoonItems.filter((i) => i.status !== 'done');
    const allUnfinished = activeItems.filter((i) => i.status !== 'done');
    const overnightQueue = allUnfinished.filter((i) => i.overnightApproved);
    const overnightUnapproved = allUnfinished.filter((i) => !i.overnightApproved);

    let headline = '';
    let summary = '';
    let actionItems = [];

    if (!plan || items.length === 0) {
      headline = `${cpDef.label} · ${machineLabel} 暂无已排任务`;
      summary = plan
        ? `${targetDate} 已有全盘计划（共 ${allItems.length} 项），但分配到 ${machineLabel} 的任务为 0 项。`
        : `${targetDate} 尚未建立分工计划，请先在 T3 或工作台输入今日安排并确认上墙。`;
      actionItems = ['在 T3 对话或工作台输入今日工作安排 → 生成 AI 分工 → 确认上墙'];
    } else if (plan.status !== 'confirmed') {
      headline = `${cpDef.label} · 今日分工草案待确认（${items.length} 项）`;
      summary = `AI 已为 ${machineLabel} 排好 ${items.length} 项工作，目前仍为「待确认草案」，确认后即可按节奏推进。`;
      actionItems = ['核对机位/时段/夜班开关后，点击「确认分工并上墙」'];
    } else if (cpDef.id === '09:00') {
      // 附带昨夜 AI 夜班成果与卡点晨报
      const yDate = new Date(Date.parse(`${targetDate}T00:00:00`) - 86400000);
      const yesterdayStr = getLocalDateStr(yDate);
      const yPlan = state.workbench?.plans?.[yesterdayStr];
      const yNightItems = (yPlan?.items || []).filter((it) => (targetMachine === 'all' || it.machineId === targetMachine) && it.overnightApproved);
      const yEv = state.workbench?.eveningHandoff?.[yesterdayStr];
      const nightDigest = yNightItems.length > 0
        ? `昨夜夜班(${yesterdayStr})：已完成 ${yNightItems.filter((x) => x.status === 'done').length}/${yNightItems.length} 项（状态：${yEv?.mode || '已记录'}）。`
        : '';
      headline = `09:00 开工定节奏 · ${machineLabel} 今日共 ${stats.total} 项（上午 ${stats.morningTotal} 项）`;
      summary = `${nightDigest}上午必推 ${stats.morningTotal} 项，下午 ${stats.afternoonTotal} 项。${lowBuckets.length ? `额度预警：${lowBuckets.join('；')}。` : '全部账号桶额度健康，可直接按节奏开工。'}`;
      actionItems = [
        ...yNightItems.filter((x) => x.status !== 'done').map((x) => `🌙昨夜未完待核：${x.title}（${x.progressPct}%）`),
        ...morningItems.slice(0, 6).map((i) => `[${i.priority}] ${i.title}（${i.accountId} · ${i.channel}）`)
      ];
    } else if (cpDef.id === '12:00') {
      headline = `12:00 午间巡检 · 上午已完成 ${stats.morningDone}/${stats.morningTotal} 项（总进度 ${stats.avgProgress}%）`;
      summary =
        morningUnfinished.length === 0
          ? `上午任务已全部完成！下午还有 ${stats.afternoonUnfinished} 项待推进。`
          : `上午仍有 ${morningUnfinished.length} 项未完成，建议评估是否一键顺延至下午时段。`;
      actionItems = morningUnfinished.map((i) => `未完：${i.title}（进度 ${i.progressPct}%${i.notes ? ` · ${i.notes}` : ''}）`);
    } else if (cpDef.id === '13:00') {
      headline = `13:00 下午开工 · 下午待推进 ${afternoonUnfinished.length} 项${morningUnfinished.length ? `（另含上午未完 ${morningUnfinished.length} 项）` : ''}`;
      summary = `聚焦 13:00–17:00 核心交付，17:00 将自动盘点全天剩余未完成工作。`;
      actionItems = [...morningUnfinished, ...afternoonUnfinished]
        .slice(0, 8)
        .map((i) => `[${i.priority}] ${i.title}（当前 ${i.progressPct}%）`);
    } else if (cpDef.id === '17:00') {
      headline = `17:00 盘点提醒 · 今日还剩 ${stats.unfinished} 项未完成（已完成 ${stats.done}/${stats.total}）`;
      summary =
        stats.unfinished === 0
          ? '太棒了！本台电脑今日全部任务已 100% 完成，18:00 可安心下班。'
          : `剩余 ${stats.unfinished} 项未完成，其中 ${overnightQueue.length} 项已勾选「18:00 后交 AI 续跑」。请决定 18:00 前冲刺收尾项，并勾选其余需要 AI 开机续跑的任务。`;
      actionItems = allUnfinished.map(
        (i) =>
          `${i.overnightApproved ? '🌙[已选夜班AI]' : '⏳[待定]'} ${i.title}（进度 ${i.progressPct}%）`
      );
    } else if (cpDef.id === '18:00') {
      if (stats.unfinished === 0) {
        headline = `18:00 下班收工 · ${machineLabel} 今日任务已全部完成`;
        summary = `全部 ${stats.total} 项任务已完成，无需开启夜间 AI 续跑。`;
        actionItems = [];
      } else {
        headline = `18:00 下班交接 · 未完成 ${stats.unfinished} 项，其中 ${overnightQueue.length} 项已授权 AI 续跑`;
        summary =
          overnightQueue.length > 0
            ? `已进入 AI 夜班接力队列：${overnightQueue.map((x) => x.title).join('；')}。${overnightUnapproved.length ? `另有 ${overnightUnapproved.length} 项未勾选自动续跑，保持待办等待明早处理。` : ''}`
            : `仍有 ${stats.unfinished} 项未完成，但均未勾选「允许 18:00 后 AI 续跑」，系统不越权自动执行；如需 AI 挂机完成，请在工作台勾选对应任务。`;
        actionItems = overnightQueue.map(
          (i) => `🌙 AI接力：${i.title}（${i.accountId}/${i.channel} · 当前 ${i.progressPct}%）`
        );
      }
    }

    const syncHint = deliverableAudit.needsSyncCount > 0
      ? `（检测到 ${deliverableAudit.needsSyncCount} 项桌面目录已有新产出文件但工作台进度未回写，请及时核对勾选）`
      : '';
    if (syncHint && ['12:00', '17:00', '18:00'].includes(cpDef.id)) {
      summary = `${summary}${syncHint}`;
    }

    const now = new Date().toISOString();
    const logEntry = {
      id: uid('rem'),
      date: targetDate,
      checkpointId: cpDef.id,
      checkpointCode: cpDef.code,
      label: cpDef.label,
      machineId: targetMachine,
      source,
      timestamp: now,
      headline,
      summary,
      actionItems,
      stats,
      lowBuckets,
      overnightQueue: overnightQueue.map((i) => ({
        id: i.id,
        title: i.title,
        description: i.description,
        machineId: i.machineId,
        accountId: i.accountId,
        roleId: i.roleId,
        channel: i.channel,
        progressPct: i.progressPct,
        deliverablePath: i.deliverablePath,
        overnightPrompt: i.overnightPrompt || `继续完成「${i.title}」：${i.description || '按既有目标推进并落盘交付'}。严格遵守红线：不擅自外发客户、不产生未授权付费、成果落盘后更新工作台进度与黑板交接单。`
      })),
      read: false
    };

    this.store.mutate((s) => {
      s.workbench.reminderLog.unshift(logEntry);
      s.workbench.reminderLog = s.workbench.reminderLog.slice(0, 60);
      s.workbench.triggeredKeys[`${targetDate}|${cpDef.id}`] = now;
      if (cpDef.id === '18:00' && plan && overnightQueue.length > 0) {
        const p = s.workbench.plans[targetDate];
        if (p) {
          for (const it of p.items || []) {
            if (overnightQueue.some((q) => q.id === it.id) && it.status === 'pending') {
              it.status = 'overnight_queued';
              it.updatedAt = now;
            }
          }
        }
      }
    }, `workbench:checkpoint:${cpDef.id}`);

    if (sendToast && state.workbench.settings?.windowsToastEnabled) {
      this._sendWindowsNotification(cpDef.label, `${headline}\n${summary}`);
    }

    return {
      ok: true,
      checkpoint: cpDef,
      reminder: logEntry,
      markdown: this._renderCheckpointMarkdown(logEntry)
    };
  }

  _sendWindowsNotification(title, body) {
    if (process.platform !== 'win32') return;
    try {
      const safeTitle = String(title || 'CareyDock 工作台提醒').replace(/'/g, "''").slice(0, 80);
      const safeBody = String(body || '').replace(/\r?\n/g, ' ').replace(/'/g, "''").slice(0, 220);
      const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::Information
$n.BalloonTipIcon = 'Info'
$n.BalloonTipTitle = '${safeTitle}'
$n.BalloonTipText = '${safeBody}'
$n.Visible = $true
$n.ShowBalloonTip(8000)
Start-Sleep -Seconds 9
$n.Dispose()
`;
      const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psScript], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    } catch {
      // Never block hub if notification fails
    }
  }

  startClockWatcher() {
    if (this._clockTimer) clearInterval(this._clockTimer);
    const tick = () => {
      try {
        const now = new Date();
        const state = this.store.getState();
        const wb = state.workbench;
        if (!wb) return;
        if (wb.settings?.weekdaysOnly) {
          const day = now.getDay();
          if (day === 0 || day === 6) return;
        }
        const dateStr = getLocalDateStr(now);
        const hhmm = getLocalTimeHHMM(now);
        const matched = [...RHYTHM_CHECKPOINTS].reverse().find(c => c.time<=hhmm);
        if(matched&&hhmm!==matched.time&&now.getHours()-Number(matched.time.slice(0,2))>2)return;
        if (!matched) return;
        const triggerKey = `${dateStr}|${matched.id}`;
        if (wb.triggeredKeys && wb.triggeredKeys[triggerKey]) return;

        this.runCheckpoint({
          checkpoint: matched.id,
          date: dateStr,
          machineId: this.localConfig.machineId || 'office-b',
          source: 'hub-clock',
          sendToast: true
        });
      } catch {
        // swallow clock watcher errors
      }
    };
    this._clockTimer = setInterval(tick, 30 * 1000);
    setTimeout(tick,5000).unref();
    if (typeof this._clockTimer.unref === 'function') this._clockTimer.unref();
  }

  _renderPlanMarkdown(plan, state) {
    const slotNames = {
      morning: '上午 09:00–12:00',
      afternoon: '下午 13:00–17:00',
      buffer: '收尾 17:00–18:00',
      overnight: '夜间 18:00+ AI接力'
    };
    const statusNames = {
      pending: '待开始',
      in_progress: '进行中',
      blocked: '卡点',
      done: '已完成',
      overnight_queued: '夜班排队',
      overnight_running: 'AI夜班执行中'
    };
    const roleMap = new Map((state.roles || []).map((r) => [r.id, r]));
    const lines = [
      `### CareyDock 每日分工表（${plan.date} · ${plan.status === 'confirmed' ? '已确认上墙' : '待负责人确认草案'}）`,
      '',
      '| 序号 | 时段 | 任务 | 电脑机位 | 账号/通道 | AI 角色 | 优先级 | 状态 | 18:00 AI续跑 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
    ];
    (plan.items || []).forEach((it, idx) => {
      const role = roleMap.get(it.roleId);
      lines.push(
        `| ${idx + 1} | ${slotNames[it.slot] || it.slot} | ${it.title} | \`${it.machineId}\` | ${it.accountId} / ${it.channel} | ${role?.badge || it.roleId} | ${it.priority} | ${statusNames[it.status] || it.status} (${it.progressPct}%) | ${it.overnightApproved ? '🌙 已允许' : '—'} |`
      );
    });
    return lines.join('\n');
  }

  _renderCheckpointMarkdown(rem) {
    const lines = [
      `## ${rem.headline}`,
      `> 时间：${rem.date} · 节点：${rem.label} · 视角：\`${rem.machineId}\``,
      '',
      rem.summary,
      ''
    ];
    if (rem.actionItems && rem.actionItems.length > 0) {
      lines.push('### 重点清单');
      for (const a of rem.actionItems) lines.push(`- ${a}`);
      lines.push('');
    }
    if (rem.lowBuckets && rem.lowBuckets.length > 0) {
      lines.push(`### 额度预警`);
      for (const lb of rem.lowBuckets) lines.push(`- ${lb}`);
      lines.push('');
    }
    if (rem.overnightQueue && rem.overnightQueue.length > 0 && rem.checkpointId === '18:00') {
      lines.push('### 18:00 已授权 AI 夜间续跑队列');
      for (const q of rem.overnightQueue) {
        lines.push(`- **${q.title}**（\`${q.id}\` · ${q.accountId}/${q.channel} · 进度 ${q.progressPct}%）：${q.overnightPrompt}`);
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  _resolveT3CliInvocation() {
    const home = os.homedir();
    const t3Home = process.env.T3CODE_HOME || path.join(home, '.t3');
    if (process.platform === 'win32') {
      const cmdPath = process.env.T3CODE_CLI_PATH || path.join(t3Home, 'bin', 't3.cmd');
      if (fs.existsSync(cmdPath)) {
        try {
          const content = fs.readFileSync(cmdPath, 'utf8');
          const m = content.match(/"([^"]+T3 Code[^"]*\.exe)"\s+"([^"]+bin\.mjs)"/i);
          if (m && fs.existsSync(m[1])) {
            return {
              executable: m[1],
              prefixArgs: [m[2]],
              env: {
                ...process.env,
                T3CODE_CLI_PATH: cmdPath,
                T3CODE_HOME: t3Home,
                ELECTRON_RUN_AS_NODE: '1',
                T3CODE_DESKTOP_CLI_LAUNCHER: '1'
              }
            };
          }
        } catch {
          // fallback below
        }
      }
      const defaultExe = path.join(home, 'AppData', 'Local', 'Programs', 't3code', 'T3 Code (Beta).exe');
      const defaultBin = path.join(home, 'AppData', 'Local', 'Programs', 't3code', 'resources', 'server.asar', 'apps', 'server', 'dist', 'bin.mjs');
      if (fs.existsSync(defaultExe)) {
        return {
          executable: defaultExe,
          prefixArgs: [defaultBin],
          env: {
            ...process.env,
            T3CODE_HOME: t3Home,
            ELECTRON_RUN_AS_NODE: '1',
            T3CODE_DESKTOP_CLI_LAUNCHER: '1'
          }
        };
      }
    }
    return {
      executable: 't3',
      prefixArgs: [],
      env: { ...process.env, T3CODE_HOME: t3Home }
    };
  }

  _runT3Cli(args, { stdinText = null, timeoutMs = 25000 } = {}) {
    const inv = this._resolveT3CliInvocation();
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let done = false;
      const child = spawn(inv.executable, [...inv.prefixArgs, ...args], {
        env: inv.env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          try {
            child.kill();
          } catch {}
          resolve({ ok: false, code: -1, stdout, stderr: `${stderr}\nCLI timeout after ${timeoutMs}ms`.trim() });
        }
      }, timeoutMs);

      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
      });
      child.on('error', (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve({ ok: false, code: -1, stdout, stderr: String(err.message || err) });
        }
      });
      child.on('close', (code) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve({ ok: code === 0, code, stdout: stdout.trim(), stderr: stderr.trim() });
        }
      });

      child.stdin.on('error',err=>{stderr+=' '+err.message});
      if (stdinText !== null && stdinText !== undefined) {
        child.stdin.write(String(stdinText), 'utf8');
      }
      child.stdin.end();
    });
  }

  _buildTaskPrompt({ date, task, folderPath, state }) {
    const machine = (state.machines || []).find((m) => m.id === task.machineId);
    const stationName = machine ? String(machine.name || machine.id).split(/[（(]/)[0].trim() : task.machineId;
    const role = (state.roles || []).find((r) => r.id === task.roleId);
    if(task.channel==='gemini-web')return [
      task.title,task.description,task.overnightApproved?task.overnightPrompt:'',
      '请直接给出完整交付正文。缺少的原始材料请列出，禁止自行外发、付费或执行本机操作。'
    ].filter(Boolean).join('\n\n');
    const slotMap = {
      morning: '上午 09:00–12:00',
      afternoon: '下午 13:00–17:00',
      buffer: '收尾 17:00–18:00',
      overnight: '夜间 18:00+ AI接力'
    };

    const lines = [
      `请立即在这个桌面工作目录（${folderPath}）中开始执行以下 CareyDock 确认分工任务：`,
      '',
      `## 一、任务信息`,
      `- **任务名称**：${task.title}`,
      `- **执行日期与时段**：${date} · ${slotMap[task.slot] || task.slot}（优先级 ${task.priority}，预估 ${Math.round(((task.estimatedMins || 60) / 60) * 10) / 10} 小时）`,
      `- **负责工位与通道**：${stationName}（\`${task.machineId}\` · 账号 \`${task.accountId}\` / \`${task.channel}\`）`,
      `- **交付落盘目录**：\`${folderPath}\`（全部文档、代码、样图、清单请直接保存于此目录）`,
      '',
      `## 二、具体目标与交付标准`,
      task.description || task.title,
      '项目重要程度 '+(task.stars??3)+' 星。'+(Number.isFinite(task.todayMins)&&!task.overnightApproved?'本日可投入 '+task.todayMins+' 分钟，未完成请保留断点并汇报剩余量。':''),
      '对话中新要求先回执并继续执行。如遇账号不符、付费或外发，记录断点等待确认。',
      ''
    ];

    const media = MEDIA_CHANNELS[task.channel];
    if (media || task.channel === 'gemini-web') {
      lines.push('## 网页执行与交接', task.accountId
        ? webHandoffInstructions(task.channel, task.accountId)
        : '该工位的账号或额度待核验。暂停网页执行，记录卡点。', '');
    }

    if (task.notes) {
      lines.push(`- **当前备注/卡点**：${task.notes}`);
      lines.push('');
    }

    if (role) {
      lines.push(`## 三、启用 CareyDock 角色设定（${role.name} · ${role.badge}）`);
      if (role.systemPrompt) lines.push(`- **岗位职责**：${role.systemPrompt}`);
      if (Array.isArray(role.guardrails) && role.guardrails.length > 0) {
        lines.push('- **必须遵守的红线**：');
        for (const g of role.guardrails.slice(0, 6)) lines.push(`  - ${g}`);
      }
      if (Array.isArray(role.memories) && role.memories.length > 0) {
        lines.push('- **历史沉淀经验**：');
        for (const m of role.memories.slice(0, 4)) lines.push(`  - [${m.project}] ${m.lesson}`);
      }
      lines.push('');
    }

    lines.push('## 四、执行纪律与进度回写（严格遵守）');
    lines.push('1. **直接开工交付实货**：先用 1–2 句话确认目标和关键约束，然后立刻开始落地执行（建文件、写方案/代码/测试/核验），不要停在“可以做”的泛泛回复。');
    lines.push('2. 项目资料以当前工作区 README.md 和已确认的版本为准。');
    lines.push('3. **安全与商业红线**：绝不擅自对外发送客户消息、绝不擅自覆盖宝塔线上生产容器、绝不产生未授权付费调用；报价未知项留空待负责人填写。');
    lines.push(
      `4. **强制进度回写与缺额记录**：关键里程碑或全部完成后，**必须**调用 \`careydock_workbench_update_task\`（\`date: "${date}"\`，\`taskId: "${task.id}"\`）更新 \`progressPct\`、\`status\` 与 \`deliverablePath\`；若过程中触发 429 或任一资源余量 ≤ 10%，**必须**调用 \`careydock_incident_record\` 记入本机与本周调优台账。`
    );

    if (task.channel === 'antigravity' || task.channel === 'codex') {
      lines.push('5. **省额黄金分工纪律（默认强制）**：');
      lines.push('   - **文案/方案/原型/审稿**：全部交给同工位 Gemini 网页端全自动完成并回传 T3；');
      lines.push('   - **编程/开发/重构/调试**：一律调用本机 Codex CLI（`gpt-6.3-astra` · `high`，可执行 `careydock_coding_cli_run` 或 `node _scripts/run-codex-coding.mjs`）后台写代码并跑测试，Antigravity 专注任务分配与最终审核；');
      lines.push('   - **图片**：优先本工位 Flow，额度不足/限流自动走 `careydock_image_route_or_fallback`（本机 CLI `gpt-image-2.6-sunburst`/`flare`）后台出图；');
      lines.push('   - **视频**：开拍前**必须**先调 `careydock_video_plan_options` 并带各平台优劣势弹窗询问用户拍板（≤90s无说话走 Flow；含说话/多集走 Colab）。');
    }

    if (task.overnightApproved && task.overnightPrompt) {
      lines.push(`6. **18:00 夜班续跑要求**：${task.overnightPrompt}`);
    }

    return lines.join('\n');
  }

  prepareTaskDispatch({ date = null, taskId } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const state = this.store.getState();
    const plan = state.workbench?.plans?.[targetDate];
    if (!plan) throw new Error(`未找到 ${targetDate} 的工作台计划`);
    const task = (plan.items || []).find((x) => x.id === taskId);
    if (!task) throw new Error(`未找到任务 ${taskId}`);

    if(task.machineId!==this._resolveMachineId())throw Error('请在任务所属工位准备工作目录');
    const desktopDir = path.join(os.homedir(), 'Desktop');
    const baseRoot = fs.existsSync(desktopDir) ? desktopDir : os.homedir();

    let folderPath = task.workspaceFolder && String(task.workspaceFolder).trim() ? task.workspaceFolder : null;
    if (!folderPath) {
      const mmdd = targetDate.slice(5);
      const shortTitle = sanitizeFolderName(task.title, task.id);
      const folderName = `${mmdd}-${shortTitle}`;
      folderPath = path.join(baseRoot, folderName);
    }

    fs.mkdirSync(folderPath, { recursive: true });

    const compiledPrompt =
      task.compiledPrompt && String(task.compiledPrompt).trim() && !(task.channel==='gemini-web'&&task.compiledPrompt.includes('网页执行与交接'))
        ? task.compiledPrompt
        : this._buildTaskPrompt({ date: targetDate, task, folderPath, state });

    const briefPath = path.join(folderPath, '00-任务说明与提示词.md');
    const metaPath = path.join(folderPath, '.careydock-task.json');
    if (!fs.existsSync(briefPath)) {
      fs.writeFileSync(briefPath, `# ${task.title}\n\n${compiledPrompt}\n`, 'utf8');
    }
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          date: targetDate,
          taskId: task.id,
          title: task.title,
          machineId: task.machineId,
          accountId: task.accountId,
          roleId: task.roleId,
          channel: task.channel,
          folderPath,
          updatedAt: new Date().toISOString()
        },
        null,
        2
      ),
      'utf8'
    );

    const now = new Date().toISOString();
    this.store.mutate((s) => {
      const p = s.workbench.plans[targetDate];
      const item = p?.items?.find((x) => x.id === taskId);
      if (item) {
        item.workspaceFolder = folderPath;
        item.deliverablePath = item.deliverablePath || folderPath;
        item.updatedAt = now;
      }
    }, 'workbench:task:prepare');

    return {
      ok: true,
      date: targetDate,
      taskId: task.id,
      folderPath,
      folderTitle: path.basename(folderPath),
      briefPath,
      prompt: compiledPrompt,
      task: {
        ...task,
        workspaceFolder: folderPath
      }
    };
  }

  _resolveT3ProviderBinding(task) {
    try {
      const userdataDir = path.join(os.homedir(), '.t3', 'userdata');
      const settingsPath = path.join(userdataDir, 'settings.json');
      if (!fs.existsSync(settingsPath)) return null;
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const instances = settings?.providerInstances || {};
      const entries = Object.entries(instances).filter(([, v]) => v && v.enabled !== false);
      if (entries.length === 0) return null;

      let currentModels = {};
      try {
        const manifestPath = path.join(userdataDir, 'model-manifest.json');
        if (fs.existsSync(manifestPath)) {
          const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          currentModels = m?.manifest?.currentModels || m?.currentModels || {};
        }
      } catch {}

      const web=task.channel==='gemini-web'||Boolean(MEDIA_CHANNELS[task.channel]);
      const slot=task.machineId==='office-d'?'pro-4':this.localConfig.primaryAccount;
      if(web && task.accountId!==slot && task.channel!=='gpt-image-cli')return null;
      if(task.channel==='gemini-web'){
        const match=entries.find(([id,v])=>id==='careydock_gemini_web'&&v.driver==='acpRegistry');
        return match?{provider:match[0],model:'gemini-web-task'}:null;
      }
      if ((task.accountId==='shared-gpt-pro'&&task.channel==='codex') || task.channel==='gpt-image-cli') {
        const match = entries.find(([id, v]) => v.driver === 'codex' || id === 'codex');
        if (!match) return null;
        const codexModel =
          (Array.isArray(currentModels.codex) && currentModels.codex.find((m) => /gpt-6\.3-astra/i.test(m))) ||
          match[1]?.defaultModel ||
          'gpt-6.3-astra';
        return { provider: match[0], model: codexModel, options: ['reasoningEffort=high'] };
      }

      if(!web&&task.channel!=='antigravity')return null;
      const acctKey = String(task.accountId || '').toLowerCase().replace(/-pro$/, '');
      if (!acctKey) return null;
      const bound = entries.filter(([id,v])=>v.driver==='antigravity' &&
        String(v.displayName||id).trim().toLowerCase().replace(/-pro$/,'')===acctKey);
      const agyMatch = bound.length===1?bound[0]:null;
      if (!agyMatch) return null;
      const agyModel =
        (settings?.defaultModelSelection?.instanceId === agyMatch[0] && settings.defaultModelSelection.model) ||
        agyMatch[1]?.defaultModel ||
        'gemini-4-neon';
      return { provider: agyMatch[0], model: agyModel };
    } catch {
      return null;
    }
  }

  prepareGeminiPreDesign({ date = null, taskId } = {}) {
    const prepared = this.prepareTaskDispatch({ date, taskId });
    const t = prepared.task;
    const prePrompt = [
      `【Gemini 网页端前置设计/架构拆分 · 零耗 Antigravity 额度】`,
      `- 任务：${t.title}`,
      `- 工位账号：${t.accountId}（请在同账号 Gemini 网页端提交，涉及界面/前端请开启 Canvas 直接预览）`,
      `- 交付目录：${prepared.folderPath}`,
      '',
      `请先帮我完成以下前置设计定稿（我定稿后再交给本机代码助手照单开发）：`,
      `1. 核心信息架构 / 模块拆分 / 状态流转与边界条件清单；`,
      `2. 若涉及页面/UI，直接在 Canvas 输出高审美交互原型与组件结构（配色、字级、响应式断点 1265px 与宽屏）；`,
      `3. 输出逐条可执行的开发步骤与验收测试清单（Checklist），方便后续代码助手 1 次写对不返工。`,
      '',
      `原始任务要求：\n${t.description || t.title}`
    ].join('\n');
    const preFile = path.join(prepared.folderPath, '00-Gemini网页前置设计提示词.md');
    fs.writeFileSync(preFile, prePrompt + '\n', 'utf8');
    return {
      ok: true,
      date: prepared.date,
      taskId: t.id,
      accountId: t.accountId,
      targetUrl: 'https://gemini.google.com/app',
      folderPath: prepared.folderPath,
      preFile,
      prompt: prePrompt
    };
  }

  auditDeliverables({ date = null, machineId = null } = {}) {
    const targetDate = date || getLocalDateStr();
    const state = this.store.getState();
    const plan = state.workbench?.plans?.[targetDate];
    if (!plan) return { ok: true, date: targetDate, items: [], needsSyncCount: 0 };
    const ignored = new Set(['00-任务说明与提示词.md', '00-Gemini网页前置设计提示词.md', '.careydock-task.json']);
    const items = [];
    let needsSyncCount = 0;
    for (const it of plan.items || []) {
      if (machineId && machineId !== 'all' && it.machineId !== machineId) continue;
      if (it.status === 'cancelled') continue;
      let detectedFiles = [];
      if (it.workspaceFolder && fs.existsSync(it.workspaceFolder)) {
        try {
          detectedFiles = fs.readdirSync(it.workspaceFolder).filter((name) => !ignored.has(name) && !name.startsWith('.'));
        } catch {}
      }
      const needsSync = detectedFiles.length > 0 && it.status !== 'done' && Number(it.progressPct || 0) <= 15;
      if (needsSync) needsSyncCount += 1;
      items.push({
        taskId: it.id,
        title: it.title,
        status: it.status,
        progressPct: it.progressPct,
        workspaceFolder: it.workspaceFolder || '',
        detectedFilesCount: detectedFiles.length,
        detectedFiles: detectedFiles.slice(0, 8),
        needsSync
      });
    }
    return { ok: true, date: targetDate, needsSyncCount, items };
  }

  checkPowerSleepGuard() {
    if (process.platform !== 'win32') return { ok: true, platform: process.platform, warning: null };
    try {
      const r = spawnSync('powercfg', ['/q', 'SCHEME_CURRENT', 'SUB_SLEEP', 'STANDBYIDLE'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000
      });
      const m = String(r.stdout || '').match(/0x([0-9a-fA-F]{8})\s*$/m) || String(r.stdout || '').match(/AC.*0x([0-9a-fA-F]+)/i);
      // Extract Current AC Power Setting Index (usually the first 0x value near bottom)
      const hexes = [...String(r.stdout || '').matchAll(/0x([0-9a-fA-F]{8})/g)].map((x) => parseInt(x[1], 16));
      const acSeconds = hexes.length >= 2 ? hexes[hexes.length - 2] : (m ? parseInt(m[1], 16) : 0);
      if (Number.isFinite(acSeconds) && acSeconds > 0) {
        return {
          ok: true,
          acSleepSeconds: acSeconds,
          warning: `本机接通电源休眠时间为 ${Math.round(acSeconds / 60)} 分钟，夜班挂机前建议设为「从不休眠」（powercfg /change standby-timeout-ac 0）`
        };
      }
      return { ok: true, acSleepSeconds: 0, warning: null };
    } catch {
      return { ok: true, warning: null };
    }
  }

  async runOvernightQueue({ date = null, machineId = null, habitSummary = '' } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const targetMachine = this._resolveMachineId(machineId);
    const state = this.store.getState();
    const plan = state.workbench?.plans?.[targetDate];
    if (!plan) return { ok: false, error: `未找到 ${targetDate} 的工作台计划` };

    const powerGuard = this.checkPowerSleepGuard();
    const handoff=state.workbench.eveningHandoff?.[targetDate];
    if(targetMachine!==this._resolveMachineId()||handoff?.machineId!==targetMachine||!['auto_running','waiting_quota_reset'].includes(handoff.mode)
      ||(handoff.mode==='waiting_quota_reset'&&!(Date.parse(handoff.resumeAt)<=Date.now())))return {ok:false,error:'本机夜班未获确认、已延期或等待额度恢复'};
    if(plan.items.some(t=>t.machineId===targetMachine&&t.status==='overnight_running'))return {ok:false,error:'已有任务正在执行'};
    const queue = (plan.items || [])
      .filter((it) => it.machineId === targetMachine && it.overnightApproved && ['pending','delayed','overnight_queued'].includes(it.status) && !it.dispatchedThreadId)
      .sort(compareWork);

    if (queue.length === 0) {
      if(plan.items.some(t=>t.machineId===targetMachine&&t.overnightApproved&&!['done','cancelled'].includes(t.status)))return {ok:false,error:'仍有待核对或进行中的夜班任务'};
      this.controlEveningHandoff({ date: targetDate, machineId: targetMachine, action: 'finish_auto', note: '本机无剩余授权夜班任务' });
      return { ok: true, dispatched: null, remainingCount: 0, powerGuard, message: '本机无剩余授权夜班任务，已标记夜班完成。' };
    }

    const nextTask = queue[0];
    // 核查本机目标通道额度：若 AGY 5h ≤ 10% 或周限红牌且非网页任务，自动暂停等待重置并记缺额台账
    const bucket = (state.buckets || []).find((b) => b.id === nextTask.bucketId&&b.accountId===nextTask.accountId) ||
      (state.buckets || []).find((b) => b.accountId === nextTask.accountId && b.channel === nextTask.channel);
    const budget=dailyBudget(bucket,targetMachine);
    const budgetStop=dispatchBlock(bucket,targetMachine);
    const reason=budgetStop||quotaBlock(bucket);
    if(reason&&!bucket)return {ok:false,error:reason};
    if(reason){
      const weekly=Number(bucket.weeklyRemainingPct??100)<=10;
      const times=[weekly&&bucket.weeklyResetsAt,Number(bucket.remainingPct)<=10&&bucket.nextRecoverAt,bucket.cooldownUntil].filter(Boolean).map(Date.parse).filter(t=>t>Date.now());
      if(budgetStop&&['stop','reserve','review'].includes(budget?.stage)){
        times.push(new Date(budget.date+'T00:00:00+08:00').getTime()+86400000);
      }
      const resumeAt=new Date(times.length?Math.max(...times):Date.now()+305*60000).toISOString();
      this.actions.recordQuotaIncident({
        machineId: targetMachine,
        accountId: bucket.accountId,
        bucketId: bucket.id,
        resourceType: bucket.channel+(weekly?'-week':'-session'),
        remainingBefore: bucket.remainingPct,
        taskId: nextTask.id,
        taskTitle: nextTask.title,
        trigger: 'auto_overnight_pause',
        note: `夜班暂停，${reason}（余 ${bucket.remainingPct}%），预计 ${resumeAt} 恢复续跑`,
        dedupeMinutes: 60
      });
      this.controlEveningHandoff({
        date: targetDate,
        machineId: targetMachine,
        action: 'pause_for_quota_reset',
        resumeAt,
        note: `等待 ${bucket.label} 恢复后继续「${nextTask.title}」`
      });
      return { ok: false, pausedForQuota: true, resumeAt, nextTaskId: nextTask.id, powerGuard };
    }

    const prepared = this.prepareTaskDispatch({ date: targetDate, taskId: nextTask.id });
    const nightPrefix = [
      `【18:00 确认授权夜班全自动接力（串行队列第 1/${queue.length} 项）】`,
      habitSummary ? `- **本对话既有习惯与风格红线（严禁跑偏）**：${habitSummary}` : '',
      nextTask.overnightPrompt ? `- **夜班专项要求**：${nextTask.overnightPrompt}` : '',
      `- **无人值守纪律**：严禁外发客户、严禁推生产上线、严禁未授权付费；如触发 429 或主桶 ≤ 10%，落盘断点并按真实 \`nextRecoverAt\` 约时续跑；完成后立刻回写 \`careydock_workbench_update_task\`。`,
      ''
    ].filter(Boolean).join('\n');

    const dispatchRes = await this.dispatchTaskToT3({
      date: targetDate,
      taskId: nextTask.id,
      prompt: nextTask.channel==='gemini-web'?prepared.prompt:`${nightPrefix}\n${prepared.prompt}`,
      launchThread: true
    });

    if (dispatchRes.ok) {
      this.store.mutate((s) => {
        const it = s.workbench?.plans?.[targetDate]?.items?.find((x) => x.id === nextTask.id);
        if (it) {
          it.status = 'overnight_running';
          it.updatedAt = new Date().toISOString();
        }
      }, 'workbench:overnight:running');
    }

    return {
      ok: dispatchRes.ok,
      dispatched: dispatchRes,
      queueTotal: queue.length,
      powerGuard
    };
  }

  async dispatchTaskToT3(input={}) {
    const {date,taskId,launchThread=true}=input;
    const task=this.store.getState().workbench.plans[date||getLocalDateStr()]?.items.find(x=>x.id===taskId);
    if(!task||task.machineId!==this._resolveMachineId())throw Error('请在对应工位操作');
    if(this.busyDispatch)throw Error('正在安排上一项，请稍后再试');
    if(launchThread){
      if(task.dispatchedThreadId||task.launchPending||!['pending','delayed','overnight_queued'].includes(task.status))throw Error('已有执行记录或任务未就绪，请核对原对话');
      const web=task.channel==='gemini-web'||Boolean(MEDIA_CHANNELS[task.channel]);
      const account=web&&task.machineId==='office-d'?'pro-4':this.localConfig.primaryAccount;
      if(task.accountId!==account && task.accountId!=='shared-gpt-pro')throw Error('任务账号与本机绑定不符');
      if(web && task.channel!=='gpt-image-cli'){
        const selected=this.actions.pickRoute({machineId:task.machineId,preferChannel:task.channel}).recommended;
        if(selected?.bucket?.accountId!==account||selected.bucket.id!==task.bucketId)throw Error('网页工位、额度或绑定状态已变化，请重新核对');
        const controller=this.store.getState().buckets.find(b=>b.accountId===account&&b.channel==='antigravity') || this.store.getState().buckets.find(b=>b.accountId==='shared-gpt-pro'&&b.channel==='codex');
        const reason=task.channel==='gemini-web'?'':dispatchBlock(controller,task.machineId)||quotaBlock(controller);
        if(reason)throw Error('本机网页调度暂不可用，'+reason+'。可直接在 T3 选择 Gemini 网页。');
      }
      if(!this._resolveT3ProviderBinding(task))throw Error('未匹配本机专属模型，请核对绑定或使用对应网页入口');
      const bucket=this.store.getState().buckets.find(b=>b.id===task.bucketId&&b.channel===(web?'gemini-web':task.channel)&&b.accountId===task.accountId);
      const stop=dispatchBlock(bucket,task.machineId);if(stop)throw Error(stop);
      const wait=MEDIA_CHANNELS[task.channel]&&bucket&&!bucket.activeLease&&bucket.status!=='cooldown'?'':quotaBlock(bucket);
      if(wait)throw Error(wait);
    }
    this.busyDispatch=true;
    try{return await this._dispatchLocked(input)}finally{this.busyDispatch=false}
  }

  async _dispatchLocked({ date = null, taskId, prompt = null, launchThread = true } = {}) {
    const prepared = this.prepareTaskDispatch({ date, taskId });
    const finalPrompt = prompt && String(prompt).trim() ? String(prompt).trim() : prepared.prompt;

    // Save the final human-reviewed prompt into the desktop workspace folder
    const briefPath = path.join(prepared.folderPath, '00-任务说明与提示词.md');
    fs.writeFileSync(briefPath, `# ${prepared.task.title}\n\n${finalPrompt}\n`, 'utf8');

    // 1. Register folder as a T3 project (idempotent; ignore "already exists")
    const addRes = await this._runT3Cli(['project', 'add', prepared.folderPath, '--title', prepared.folderTitle]);
    const projectRegistered =
      addRes.ok || /already|exist|duplicate|registered/i.test(`${addRes.stdout} ${addRes.stderr}`);

    if(launchThread && prepared.task.channel==='gemini-web'){
      const worker=this.actions.webWorker;
      if(!worker)throw Error('网页派单服务尚未就绪');
      const j=prepared.task;
      const id=worker.submit({prompt:finalPrompt,title:j.title,machineId:j.machineId,project:prepared.folderTitle,roleId:j.roleId,targetBucketId:j.bucketId},{taskId,date:prepared.date});
      const result=await worker.wait(id,8000,true);
      if(result.error)throw Error(result.error);
      return {ok:true,date:prepared.date,taskId,folderPath:prepared.folderPath,folderTitle:prepared.folderTitle,
        projectRegistered,threadStarted:!!result.threadId,threadId:result.threadId,webJobId:id,webStatus:result.status};
    }

    // 2. Optionally launch a brand-new T3 thread bound to this desktop folder with station-locked provider/model
    let threadId = null;
    let threadRes = null;
    const providerBinding = this._resolveT3ProviderBinding(prepared.task);
    if (launchThread) {
      const baseArgs = ['thread', 'start', prepared.folderPath, '-', '--title', prepared.task.title.slice(0, 72)];
      if(!providerBinding?.provider||!providerBinding.model||this._resolveT3ProviderBinding(prepared.task)?.provider!==providerBinding.provider||prepared.task.machineId!==this._resolveMachineId())throw Error('执行前工位或模型已改变，已停止');
      const current=this.store.getState().buckets;
      const control=current.find(b=>b.channel==='antigravity'&&b.accountId===prepared.task.accountId);
      if(prepared.task.channel==='antigravity'||(MEDIA_CHANNELS[prepared.task.channel]&&prepared.task.channel!=='gpt-image-cli')){
        const stop=dispatchBlock(control,prepared.task.machineId)||quotaBlock(control);
        if(stop)throw Error(stop)
      }
      const optionArgs = Array.isArray(providerBinding.options) ? providerBinding.options.flatMap((opt) => ['--option', opt]) : [];
      const cliArgs=[...baseArgs,'--provider',providerBinding.provider,'--model',providerBinding.model,...optionArgs,'--json'];
      this.updateTask({date:prepared.date,taskId,patch:{launchPending:true}});
      threadRes=await this._runT3Cli(cliArgs,{stdinText:withMode(finalPrompt,mode),timeoutMs:30000});
      if (threadRes.ok && threadRes.stdout) {
        try {
          const parsed = JSON.parse(threadRes.stdout);
          threadId = parsed.threadId || parsed.id || parsed.thread?.id || null;
        } catch {
          const idMatch = threadRes.stdout.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
          if (idMatch) threadId = idMatch[0];
        }
      }
    }

    // 3. Focus/open the desktop project inside the running T3 desktop app
    const appRes = await this._runT3Cli(['app', prepared.folderPath], { timeoutMs: 15000 });

    const now = new Date().toISOString();
    this.store.mutate((s) => {
      const p = s.workbench.plans[prepared.date];
      const item = p?.items?.find((x) => x.id === taskId);
      if (item) {
        item.workspaceFolder = prepared.folderPath;
        item.deliverablePath = prepared.folderPath;
        item.compiledPrompt = finalPrompt;
        if(threadId){item.dispatchedAt=now;item.launchPending=false;}
        else if(launchThread){item.status='blocked';item.launchError='未确认启动结果，请核对 T3 原对话后再安排';}
        if (threadId) item.dispatchedThreadId = threadId;
        if (launchThread && threadId && threadRes?.ok && (item.status === 'pending' || item.status === 'delayed')) {
          item.status = 'in_progress';
          item.progressPct = Math.max(Number(item.progressPct || 0), 10);
        }
        item.updatedAt = now;
      }
    }, 'workbench:task:dispatch');

    return {
      ok: launchThread ? Boolean(threadRes?.ok && threadId) : Boolean(projectRegistered || appRes.ok),
      date: prepared.date,
      taskId,
      folderPath: prepared.folderPath,
      folderTitle: prepared.folderTitle,
      briefPath,
      projectRegistered,
      openedInT3: appRes.ok,
      threadStarted: Boolean(launchThread && threadRes?.ok && threadId),
      threadId,
      cliDetails: {
        projectAdd: addRes.ok ? 'ok' : addRes.stderr || addRes.stdout,
        threadStart: threadRes ? (threadRes.ok ? 'ok' : threadRes.stderr || threadRes.stdout) : 'skipped',
        appOpen: appRes.ok ? 'ok' : appRes.stderr || appRes.stdout
      }
    };
  }

  async startWebTask({ date = getLocalDateStr(), taskId } = {}) {
    const task = this.store.getState().workbench?.plans?.[date]?.items?.find((item) => item.id === taskId);
    if (!task || task.machineId !== this._resolveMachineId()) {
      throw new Error('请在该任务所属工位的本机工作台启动');
    }
    if (!task.accountId || !task.bucketId || !['pending', 'delayed'].includes(task.status)) {
      throw new Error('该任务未就绪，请核对账号、额度和任务状态');
    }
    const { recommended } = this.actions.pickRoute({ machineId: task.machineId, preferChannel: task.channel });
    if ((!MEDIA_CHANNELS[task.channel] && task.channel !== 'gemini-web') ||
        recommended?.bucket?.id !== task.bucketId || recommended.bucket.accountId !== task.accountId) {
      this.actions.recordQuotaIncident({
        machineId: task.machineId,
        accountId: task.accountId || '',
        bucketId: task.bucketId || '',
        resourceType: task.channel || 'gemini-web',
        taskId: task.id,
        taskTitle: task.title,
        trigger: 'auto_blocked',
        note: '工作台启动网页任务时账号或额度变化被拦截',
        dedupeMinutes: 15
      });
      throw new Error('当前工位的账号或额度已经变化，请核对后再启动');
    }
    this.startingWebTasks ??= new Set();
    const startKey = `${date}/${taskId}`;
    if (this.startingWebTasks.has(startKey) || task.dispatchedThreadId) {
      throw new Error('该任务已有启动记录，请回到原 T3 对话继续');
    }
    this.startingWebTasks.add(startKey);
    try {
      return await this.dispatchTaskToT3({ date, taskId });
    } finally {
      this.startingWebTasks.delete(startKey);
    }
  }

  openFolderInExplorer(folderPath) {
    const target = String(folderPath || '').trim();
    if (!target || !fs.existsSync(target)) {
      throw new Error('目标桌面文件夹不存在，请先点击「一键布置」生成');
    }
    if (process.platform === 'win32') {
      const child = spawn('C:\\Windows\\explorer.exe', [target], {
        detached: true,
        stdio: 'ignore'
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [target], { detached: true, stdio: 'ignore' });
      child.unref();
    }
    return { ok: true, folderPath: target };
  }

  controlEveningHandoff({
    date = null,
    action = 'status',
    machineId = null,
    resumeAt = null,
    habitSummary = null,
    nextSteps = null,
    note = ''
  } = {}) {
    this._ensureWorkbenchState();
    const targetDate = date || getLocalDateStr();
    const targetMachine = machineId || this.localConfig.machineId || 'office-b';
    const now = new Date().toISOString();

    if (action === 'status') {
      const state = this.store.getState();
      return {
        ok: true,
        date: targetDate,
        eveningHandoff: state.workbench?.eveningHandoff?.[targetDate] || {
          date: targetDate,
          mode: 'idle',
          machineId: targetMachine,
          updatedAt: null
        }
      };
    }

    const modeMap = {
      ask_1800: 'asked_1800',
      defer_overtime: 'overtime_deferred',
      wake_offwork: 'woken_pending_confirm',
      start_auto: 'auto_running',
      pause_for_quota_reset: 'waiting_quota_reset',
      finish_auto: 'completed',
      skip_tonight: 'skipped'
    };
    const nextMode = modeMap[action];
    if (!nextMode) {
      throw new Error(`不支持的夜班控制动作: ${action}`);
    }

    const record = this.store.mutate((s) => {
      if (!s.workbench.eveningHandoff || typeof s.workbench.eveningHandoff !== 'object') {
        s.workbench.eveningHandoff = {};
      }
      const prev = s.workbench.eveningHandoff[targetDate] || { date: targetDate };
      const merged = {
        ...prev,
        date: targetDate,
        machineId: targetMachine,
        mode: nextMode,
        updatedAt: now
      };
      if (action === 'defer_overtime') merged.overtimeDeferredAt = now;
      if (action === 'wake_offwork') merged.wokenAt = now;
      if (action === 'start_auto') {
        merged.autoStartedAt = now;
        merged.resumeAt = null;
      }
      if (action === 'pause_for_quota_reset') {
        merged.resumeAt = resumeAt || new Date(Date.now() + (5 * 60 + 5) * 60 * 1000).toISOString();
      }
      if (action === 'finish_auto') {
        merged.completedAt = now;
        merged.resumeAt = null;
      }
      if (habitSummary) merged.habitSummary = habitSummary;
      if (Array.isArray(nextSteps)) merged.nextSteps = nextSteps;
      if (note) merged.note = note;
      s.workbench.eveningHandoff[targetDate] = merged;
      return merged;
    }, `workbench:evening:${action}`);

    return { ok: true, date: targetDate, eveningHandoff: record };
  }

  exportWorkbenchMarkdown() {
    try {
      const state = this.store.getState();
      const today = getLocalDateStr();
      const plan = state.workbench?.plans?.[today];
      if (!plan) return;
      const md = [
        `# CareyDock 每日分工工作台快照（${today}）`,
        '',
        `> 状态：${plan.status === 'confirmed' ? '已确认上墙' : '待确认草案'} · 更新时间：${plan.updatedAt}`,
        '',
        this._renderPlanMarkdown(plan, state),
        ''
      ].join('\n');
      const fsMod = this.store;
      if (fsMod?.snapshotsDir) {
        // Use sync exportSnapshots pathway via store? Keep lightweight write inside snapshots dir
      }
      return md;
    } catch {
      return '';
    }
  }
}
