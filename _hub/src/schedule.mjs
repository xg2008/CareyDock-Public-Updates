export function rating(n=3){
  if(!Number.isInteger(n)||n<1||n>5)throw Error('星级只能选 1 到 5');
  return n;
}
const rank=x=>({P0:0,P1:1,P2:2}[x.priority]??1);
export const compareWork=(a,b)=>(b.stars??3)-(a.stars??3)||rank(a)-rank(b);
const movable=i=>['delayed','pending'].includes(i.status)&&!i.dispatchedThreadId&&!i.fixedTime&&i.slot!=='overnight';
export function reschedule(plan,station,date,now=new Date()){
  // Preserve other stations, fixed work, execution history and approvals.
  const queue=plan.items.filter(i=>i.machineId===station&&movable(i)).sort(compareWork);
  const today=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
  // Working minutes since 09:00. Lunch 12:00–13:00 is never billable.
  const minutes=now.getHours()*60+now.getMinutes();
  let used=date>today?0:date<today?480:Math.max(0,Math.min(180,minutes-540))+Math.max(0,minutes-780);
  const override=plan.budgets?.[station];
  if(override&&Number.isInteger(override.minutes)){
    const elapsed=date===today?Math.max(0,Math.floor((now.getTime()-Date.parse(override.at))/60000)):0;
    used=480-Math.max(0,override.minutes-elapsed);
  }
  const left=i=>Math.ceil(Math.min(720,Math.max(5,Number(i.estimatedMins)||60))*(1-Math.max(0,Math.min(100,Number(i.progressPct)||0))/100));
  for(const i of plan.items.filter(i=>i.machineId===station&&!movable(i))){
    delete i.plannedMinute;delete i.deferredMins;delete i.todayMins;
    if(['pending','in_progress','delayed'].includes(i.status)&&i.slot!=='overnight')used+=left(i);
  }
  const meeting=plan.items.find(i=>i.machineId===station&&i.meeting&&i.fixedTime&&i.status!=='cancelled');
  const reserved=meeting&&['pending','in_progress','delayed'].includes(meeting.status)?left(meeting):0;
  if(meeting)meeting.plannedMinute=555;
  const offset=used;
  let idx=0,remaining=0;
  for(const [index,item] of plan.items.entries()){
    if(item.machineId!==station||!movable(item))continue;
    const t=queue[idx++],mins=left(t);
    t.todayMins=Math.min(mins,Math.max(0,480-used));
    t.deferredMins=mins-t.todayMins;
    remaining+=t.deferredMins;
    t.slot=!t.todayMins?'buffer':(override?(date===today&&minutes>=720?'afternoon':'morning'):used<180?'morning':'afternoon');
    t.plannedMinute=t.todayMins>0 ? (override?minutes+used-offset:used-reserved<15&&date>=today&&reserved?used-reserved+540:used+(used<180?540:600)):null;
    used+=t.todayMins;
    plan.items[index]=t;
  }
  (plan.capacity??={})[station]={freeMins:Math.max(0,480-offset),assignedMins:used-offset,deferredMins:remaining,updatedAt:now.toISOString()};
}
export function quotaBlock(bucket,limit=10){
  if(!bucket)return '未找到已绑定的额度通道';
  if(bucket.status==='cooldown'||Date.parse(bucket.cooldownUntil)>Date.now())return '额度冷却中';
  if(bucket.activeLease)return '通道正在被使用';
  if(bucket.channel==='gemini-web'&&bucket.liveSource!=='t3-official'){
    const usage=bucket.geminiWebQuota;
    if(!usage?.capturedAt||!(Date.now()-Date.parse(usage.capturedAt)<21600000))return 'Gemini 额度待刷新';
    if(!(usage.session?.remainingPct>limit)||Number(usage.weekly?.remainingPct??100)<=limit)return 'Gemini 额度不足';
  }else if(!(bucket.remainingPct>limit)||Number(bucket.weeklyRemainingPct??100)<=limit)return '当前时段或周额度不足';
  return '';
}
