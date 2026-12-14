// All quota numbers are examples. No credentials or network access are required.
const accounts = [1,2,3,4].map(n=>'pro-'+n);
export const examples = [
  ['office-b','AI 视频分镜测试','对照三个镜头的构图、景别与时长，整理分镜表。','gemini-web','ip-video-director','in_progress',65],
  ['office-a','开源文档整理','补齐安装说明并核对示例命令。','gemini-web','research-strategist','done',100],
  ['office-c','自动化脚本重构','拆分构建步骤，增加回归测试。','codex','lead-coder','in_progress',40],
  ['office-d','跨平台界面验收','检查深浅主题、键盘导航与小屏布局。','antigravity','qa-auditor','pending',0],
  ['home-main','社区反馈归类','标记使用问题与待确认需求。','gemini-web','research-strategist','pending',0],
  ['hub-macmini','版本快照校验','对比发布清单与本地校验值。','antigravity','qa-auditor','pending',0],
  ['office-b','发布说明复核','用全新目录复测首次启动。','antigravity','qa-auditor','pending',0]
].map(([machineId,title,description,channel,roleId,status,progressPct],i)=>({
  machineId,title,description,channel,roleId,status,progressPct,stars:5,priority:'P0',
  estimatedMins:[45,40,90,50,35,20,30][i],slot:i<2?'morning':'afternoon',
  fixedTime:true,projectKey:'open-source-'+i,aiReason:'开源协作示例'
}));

export function createSeedState(){
  const now=new Date().toISOString();
  const machines=['Workstation-A','Workstation-B','Workstation-C','Workstation-D','Home-PC','Mac-Hub'].map((name,i)=>{
    const n=i<4?i+1:2;
    return {id:['office-a','office-b','office-c','office-d','home-main','hub-macmini'][i],name,
      os:i===5?'macos':'windows',role:['worker','cockpit-worker','worker','worker','commander','hub'][i],
      commanderMode:i>=4,primaryAccount:accounts[n-1],primaryBuckets:['acc'+n+'-agy','acc'+n+'-gem','gpt-codex'],
      sharedAccounts:['shared-gpt-pro'],accessibleGeminiAccounts:i===1?accounts:[accounts[n-1]],
      syncTier:'L1+L2',status:'offline',lastSeen:null,ipHint:'',notes:''};
  });
  const buckets=[],assets=[];
  const base={windowHours:5,estimatedUnitsPerWindow:100,usedUnitsInWindow:0,totalCalls14d:0,
    status:'healthy',cooldownUntil:null,activeLease:null,liveSource:'demo'};
  for(const [i,accountId] of accounts.entries()){
    const n=i+1, machineId=machines[i].id;
    for(const web of [false,true]){
      const remainingPct=(web?[87,92,76,84]:[71,82,64,73])[i],weeklyRemainingPct=remainingPct-12;
      buckets.push({...base,id:'acc'+n+(web?'-gem':'-agy'),accountId,homeMachineId:machineId,
        channel:web?'gemini-web':'antigravity',label:accountId+(web?' · Gemini Web':' · Antigravity'),
        t3ProviderId:web?null:'antigravity_'+accountId,defaultModel:web?'gemini-pro-web':'gemini-4-neon',
        remainingPct,weeklyRemainingPct,rollingEvents:[],color:['#38bdf8','#a78bfa','#34d399','#f472b6'][i],
        strengths:web?['research','longdoc','brainstorm','multimodal','copywriting']:['coding','qa','orchestration','cua_gui']});
    }
    assets.push({accountId,email:'demo-pro-'+n+'@example.com',displayName:'Pro 账号 '+n,machineId,
      planTier:'Google AI Pro · 示例',billingCycle:'monthly',promoExpiresAt:null,remindDaysBeforeExpiry:10,
      flowCreditsRemaining:940-80*i,flowCreditsMonthly:1000,flowResetDay:1,
      flowMusicRemaining:8600-450*i,flowMusicMonthly:10000,colabUnitsRemaining:180-15*i,colabUnitsMonthly:200,colabResetDay:1,
      apiCreditMonthly:10,apiCreditFixedCost:0,apiCreditFixedNote:'示例',apiCreditRemaining:8-i,
      gcpTrialTotal:300,gcpTrialRemaining:260-i*30,driveRemote:'gdrive-pro-'+n,driveUsedGb:320+120*i,driveTotalGb:5120,notes:'示例余额'});
  }
  buckets.push({...base,id:'gpt-codex',accountId:'shared-gpt-pro',label:'GPT Pro · Codex',channel:'codex',
    homeMachineId:'office-d',t3ProviderId:'codex',defaultModel:'gpt-6.3-astra',sharedPool:true,
    sharedMachines:machines.slice(0,5).map(m=>m.id),planTier:'pro-5x',remainingPct:88,weeklyRemainingPct:72,
    rollingEvents:[],peak5hCalls:0,color:'#fbbf24',strengths:['heavy_coding','architecture','review','vision_cua']});
  assets.push({accountId:'shared-gpt-pro',provider:'openai',displayName:'GPT Pro · 示例',machineId:'office-d',
    planTier:'GPT Pro',billingCycle:'monthly',subscriptionPriceUsd:100,apiCreditMonthly:20,apiCreditRemaining:16,
    apiCreditFixedCost:0,apiCreditFixedNote:'独立示例预算',promoExpiresAt:null,remindDaysBeforeExpiry:10});
  const roles=[
    ['lead-coder','开发工程师','gpt-codex','实现功能并运行回归测试'],
    ['research-strategist','文档编辑','acc1-gem','查证来源，编写可复现的步骤'],
    ['ip-video-director','分镜导演','acc2-gem','标记镜头、时间与视觉约束'],
    ['art-director','视觉设计','acc1-agy','核对布局、色彩与可读性'],
    ['qa-auditor','质量审核','acc3-agy','记录验收条件及实测结果'],
    ['pr-event-planner','活动策划','acc3-gem','整理活动日程和参与流程'],
    ['original-ip-designer','原创设计','acc2-gem','设计原创角色和道具'],
    ['enterprise-fde-architect','应用架构','acc2-agy','拆分接口并梳理数据边界'],
    ['supply-chain-estimator','成本评估','acc4-gem','核对物料与预算'],
    ['talent-booking-agent','协作协调','acc1-gem','确认参与者和时间'],
    ['bounty-growth-ops','社区运营','acc3-gem','整理反馈并准备发布说明']
  ].map(([id,name,boundBucketId,systemPrompt])=>({id,name,badge:name,businessLine:'core',businessLabel:'开源协作',
    boundBucketId,systemPrompt,fallbackBuckets:[],guardrails:['外发和付费需先确认'],memories:[],swapHistory:[]}));
  return {meta:{schemaVersion:2,studioName:'CareyDock Public',owner:'Demo',networkMode:'local',createdAt:now,updatedAt:now},
    machines,assets,buckets,roles,projects:[],workflows:[],blackboard:[],geminiWebQueue:[],usageLogs:[],quotaIncidents:[],
    syncStatus:{rcloneInstalled:false,remotes:[],lastSnapshotAt:now,lastL1SyncAt:null,lastL2SyncAt:null,lastL3SyncAt:null,lastError:null}};
}
