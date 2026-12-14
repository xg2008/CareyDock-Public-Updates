const HALF_HOUR = 30 * 60_000;
const DAY = 24 * 60 * 60_000;
const BEIJING = 8 * 60 * 60_000;
const EIGHT_HOUR_STATIONS = new Set(['office-a', 'office-c', 'office-d']);

const midnight = ms => Math.floor((ms + BEIJING) / DAY) * DAY - BEIJING;
const dateOf = ms => new Date(ms + BEIJING).toISOString().slice(0, 10);
const timestamp = value => typeof value === 'number' ? new Date(value).getTime() :
  typeof value === 'string' ? Date.parse(value) : NaN;
const percent = n => Number.isFinite(n) && n >= 0 && n <= 100;
const points = n => Number(n.toFixed(8));

function weeklySample(bucket, now) {
  const { liveSource, weeklyRemainingPct, weeklyResetsAt, liveSyncedAt } = bucket;
  if (liveSource !== undefined && liveSource !== 't3-official') return null;
  const at = timestamp(liveSyncedAt);
  const reset = timestamp(weeklyResetsAt);
  if (!percent(weeklyRemainingPct) || !Number.isFinite(at) || at > now ||
      !Number.isFinite(reset) || reset <= at) return null;
  return { weeklyRemainingPct, weeklyResetsAt, liveSyncedAt };
}

// 用同步时间归日。只保留最新官方样本、当段最低余额和当日累计，避免账本无限增长。
function advance(previous, sample) {
  if (!sample) return previous;
  const at = timestamp(sample.liveSyncedAt);
  const last = timestamp(previous?.liveSyncedAt);
  if (at <= last) return previous;

  const start = midnight(at);
  const pct = sample.weeklyRemainingPct;
  const oldReset = timestamp(previous?.weeklyResetsAt);
  const weekStart = timestamp(sample.weeklyResetsAt) - 7 * DAY;
  // 官方提前重置时，新周起点也能确认两个样本分属不同周。
  const crossedReset = at >= oldReset || (weekStart > last && weekStart <= at);
  let partial = false;
  let used = 0;
  let base;
  if (last >= start) {
    partial = previous.partial;
    used = previous.used;
    // 同周回升不退还额度，回落到原低点也不重复扣。同日跨周保留旧段用量。
    base = crossedReset ? 100 : previous.lowPct;
  } else if (weekStart >= start && weekStart <= at) {
    base = 100;
  } else if (last >= start - HALF_HOUR && !crossedReset) {
    base = previous.weeklyRemainingPct;
  } else {
    base = pct;
    partial = at !== start;
  }
  const lowPct = Math.min(base, pct);
  return { ...sample, date: dateOf(at), partial, lowPct, used: points(used + (base - lowPct)) };
}

export function recordBudget(bucket, now = Date.now(), machineId, active) {
  if (bucket?.channel !== 'antigravity') return null;
  const ledger = advance(bucket.dailyLedger, weeklySample(bucket, now));
  if (ledger && ledger !== bucket.dailyLedger) {
    const old=bucket.dailyLedger;
    if(machineId){
      const prior=old?.date===ledger.date ? old.used : 0;
      const baseline=old?.date===ledger.date && old.station===machineId ? (old.localUsed??old.used) : 0;
      // 官方没有逐设备扣费。并发或无法归因时保守计入，空闲工位不重复扣。
      const since=old?.date===ledger.date ? timestamp(old.liveSyncedAt) : midnight(now);
      const delta=ledger.used-prior;
      const local=delta>0 && active?.(bucket,since,now)!==false ? delta : 0;
      ledger.localUsed=points(baseline+local);
      ledger.station=machineId;
    }
    bucket.dailyLedger = ledger;
  }
  return ledger ?? null;
}

const STAGE_TEXT = {
  normal: '正常使用', save: '节省使用', review: '优先审核',
  reserve: '仅留应急额度', stop: '今日预算已用尽',
};

export function dailyBudget(bucket, machineId, now = Date.now()) {
  if (bucket?.channel !== 'antigravity') return null;
  const date = dateOf(now);
  const weekday = new Date(now + BEIJING).getUTCDay();
  const workday = EIGHT_HOUR_STATIONS.has(machineId ?? bucket.homeMachineId) &&
    weekday >= 1 && weekday <= 5;
  const station=machineId??bucket.homeMachineId;
  const [save, review, reserve, limit] = workday ? [10,16,19,20] :
    station==='office-b' ? [9,14,17,18] :
    station==='home-main' ? (weekday===0||weekday===6 ? [2.5,4,4.75,5] : [0,0,0,0]) : [8,12,14,15];
  const pace = workday ? 2.5 : null;
  const sample = weeklySample(bucket, now);
  const ledger = advance(bucket.dailyLedger, sample);
  const today = ledger?.date === date;
  const accountUsed=today ? ledger.used : 0;
  const used=today && station && ledger.station===station ? (ledger.localUsed??accountUsed) : accountUsed;
  const left = points(Math.max(0, limit - used));
  const hasBaseline = timestamp(ledger?.liveSyncedAt) >= midnight(now) - HALF_HOUR;
  const partial = today ? ledger.partial : !hasBaseline;
  const result = { date, limit, used, left, partial, pace, accountUsed };
  if(!limit)return {...result,stage:'stop',blocked:true,reason:'家里仅周六、周日自动使用反重力'};
  const unknown = reason => ({ ...result, stage: 'unknown', blocked: true, reason });

  const synced = timestamp(bucket.liveSyncedAt);
  const sessionReset = timestamp(bucket.sessionResetsAt ?? bucket.nextRecoverAt);
  if (timestamp(bucket.weeklyResetsAt) <= now || bucket.sessionResetPassed || sessionReset <= now) {
    return unknown('额度重置后等待官方同步');
  }
  if (!sample || !percent(bucket.remainingPct)) return unknown('缺少有效的官方额度数据');
  if (synced < timestamp(ledger.liveSyncedAt) || sample.weeklyRemainingPct !== ledger.weeklyRemainingPct ||
      timestamp(sample.weeklyResetsAt) !== timestamp(ledger.weeklyResetsAt)) {
    return unknown('官方快照乱序或冲突，等待重新同步');
  }
  if (now - synced > HALF_HOUR) return unknown('官方额度超过 30 分钟未更新');

  const stage = used >= limit ? 'stop' : used >= reserve ? 'reserve' :
    used >= review ? 'review' : used >= save ? 'save' : 'normal';
  const warnings = [];
  if (bucket.remainingPct <= 10) warnings.push('5 小时余额不超过 10%');
  if (sample.weeklyRemainingPct <= 10) warnings.push('周余额不超过 10%');
  const blocked = stage === 'stop' || warnings.length > 0;
  const reason = [STAGE_TEXT[stage], ...warnings, partial && '缺少日初基线，仅统计首次快照后的用量']
    .filter(Boolean).join('，');
  return { ...result, stage, blocked, reason };
}

export function dispatchBlock(bucket,station,purpose='routine',now=Date.now()){
  const b=dailyBudget(bucket,station,now);
  if(!b)return '';
  if(b.blocked || b.stage==='reserve'||(b.stage==='review'&&purpose!=='review'))return b.reason;
  return '';
}
