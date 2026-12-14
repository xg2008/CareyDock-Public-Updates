export const MEDIA_CHANNELS = {
  flow: {
    url: 'https://labs.google/fx/tools/flow',
    metric: 'flowCreditsRemaining',
  },
  colab: {
    url: 'https://colab.research.google.com/',
    metric: 'colabUnitsRemaining',
  },
  'flow-music': {
    url: 'https://labs.google/fx/tools/music-fx',
    metric: 'flowMusicRemaining',
  },
  'gpt-image-cli': {
    url: 'local://_scripts/generate-image-cli.mjs',
    metric: 'apiCreditRemaining',
  },
};

export const STUDIO_GEMINI_ACCOUNTS = {
  'pro-2': {
    email: 'demo-pro-2@example.com',
    primaryMachine: 'office-b',
    machines: ['office-b', 'home-main', 'hub-macmini'],
    driveRemote: 'gdrive-pro-2',
  },
  'pro-1': {
    email: 'demo-pro-1@example.com',
    primaryMachine: 'office-a',
    machines: ['office-a', 'office-b'],
    driveRemote: 'gdrive-pro-1',
  },
  'pro-3': {
    email: 'demo-pro-3@example.com',
    primaryMachine: 'office-c',
    machines: ['office-c', 'office-b'],
    driveRemote: 'gdrive-pro-3',
  },
  'pro-4': {
    email: 'demo-pro-4@example.com',
    primaryMachine: 'office-d',
    machines: ['office-d', 'office-b'],
    driveRemote: 'gdrive-pro-4',
  },
};

export const SHARED_GPT_MACHINES = new Set(['office-a', 'office-b', 'office-c', 'office-d', 'home-main']);

const MEDIA_TYPES = {
  image: 'flow', image_generation: 'flow', video: 'flow', video_generation: 'flow',
  batch_video: 'colab', comic_drama: 'colab', minimax_h3: 'colab',
  talking_video: 'colab', series_video: 'colab', wan_s2v: 'colab', magi2: 'colab',
  music: 'flow-music', music_generation: 'flow-music',
  image_fallback: 'gpt-image-cli', gpt_image: 'gpt-image-cli',
};

export function mediaChannel(taskType, text = '') {
  if (Object.hasOwn(MEDIA_TYPES, taskType)) return MEDIA_TYPES[taskType];
  if (/漫剧|分镜定帧|精准分镜|短剧批量|连续多集|长系列|多集|口播|说话|对白|配音口型|数字人|批量.{0,8}(?:视频|出片)|minimax\s*h3|magi-?2|wan-?s2v|animagine|batch video/i.test(text)) return 'colab';
  if (/配乐|无版权音轨|音轨|背景音乐|主题曲|\bBGM\b|生成(?:音乐|配乐)|作曲|flow\s*music/i.test(text)) return 'flow-music';
  if (/双图.*融合|实景融合|样图|生图|出图|图生图|文生图|海报|效果图|封面|主视觉|\bKV\b|修图|视频制作|生成视频|图生视频|文生视频|AI出片|宣传片|短片|短视频|回顾片|双开场/i.test(text)) return 'flow';
  return null;
}

export function needsLocalCodingOrGui(text = '') {
  return /(?:前端实现|落地开发|代码开发|写代码|编写脚本|全链路打通|接口开发|联调|上传测试环境|部署|修复.*(?:死链|表单|bug|BUG)|并发.*压测|异常压测|自动化脚本|\bMVP\b.*开发|\bcua\b)/i.test(String(text || ''));
}

export function isCognitiveGeminiTask(text = '') {
  const hay = String(text || '');
  if (needsLocalCodingOrGui(hay)) return false;
  return /(?:合规方案|状态机|信息架构|界面设计|原型|视觉圣经|账号定位|课程体系|体验课|选题库|逐字脚本|脚本|文案|公众号|成稿|排版|宣传物料|审片|审阅|初剪.*审核|预审|总盘点|总控|调研|策划|提案|大纲|报价|复盘|交付标准|四件套|文档|总结|方案)/i.test(hay);
}

export function resolveStationAccountId(state, machineId) {
  if (!machineId || machineId === 'all') return null;
  if (machineId === 'office-d') return 'pro-4';
  const machine = (state.machines || []).find((m) => m.id === machineId);
  if (machine?.primaryAccount && machine.primaryAccount !== 'all-low-freq' && machine.primaryAccount !== 'none') {
    return machine.primaryAccount === 'pro-4' ? 'pro-4' : machine.primaryAccount;
  }
  const bucketAccounts = [...new Set(
    (state.buckets || []).filter((b) => b.homeMachineId === machineId && b.accountId && b.accountId !== 'shared-gpt-pro').map((b) => b.accountId)
  )];
  if (bucketAccounts.length === 1) return bucketAccounts[0];
  const assetAccounts = [...new Set(
    (state.assets || []).filter((a) => a.machineId === machineId && a.accountId && a.accountId !== 'shared-gpt-pro').map((a) => a.accountId)
  )];
  return assetAccounts.length === 1 ? assetAccounts[0] : null;
}

export function matchesStation(state, machineId, accountId, homeMachineId = null) {
  if (!machineId || machineId === 'all') return false;
  // 全员共用 GPT 5x Pro：所有办公室工位和家里主力机均允许调用本机已登录的 chatgpt/codex（统一按单份额度池计量）
  if (accountId === 'shared-gpt-pro') return SHARED_GPT_MACHINES.has(machineId);
  const normalized = accountId === 'pro-4' ? 'pro-4' : accountId;
  const boundAccount = resolveStationAccountId(state, machineId);
  if (boundAccount) return normalized === boundAccount;
  return Boolean(homeMachineId && homeMachineId === machineId);
}

export function pickMediaAccount(state, channel, { machineId = null, excludeBuckets = [] } = {}) {
  const settings = MEDIA_CHANNELS[channel];
  if (!settings) return null;
  if (!machineId || machineId === 'all') return null;
  if (channel === 'gpt-image-cli') {
    const gptAsset = (state.assets || []).find((a) => a.accountId === 'shared-gpt-pro' || a.provider === 'openai');
    return {
      accountId: 'shared-gpt-pro',
      machineId,
      bucketId: 'gpt-codex',
      channel: 'gpt-image-cli',
      targetUrl: settings.url,
      remaining: Number(gptAsset?.apiCreditRemaining ?? 100),
      meter: 'OpenAI GPT Image 2.6 CLI (fallback)',
      defaultModel: 'gpt-image-2.6-sunburst',
      fastModel: 'gpt-image-2.6-flare',
    };
  }
  const candidates = (state.assets || []).flatMap((asset) => {
    if (asset.provider === 'openai' || asset.accountId === 'shared-gpt-pro' ||
        !matchesStation(state, machineId, asset.accountId, asset.machineId)) return [];
    const bucket = (state.buckets || []).find((b) => b.accountId === asset.accountId && b.channel === 'gemini-web');
    if (!bucket || excludeBuckets.includes(bucket.id)) return [];
    const remaining = Number(asset[settings.metric]);
    if (!(remaining > 0)) return [];
    return [{ accountId: asset.accountId, machineId, bucketId: bucket.id, channel,
      targetUrl: settings.url, remaining, meter: settings.metric }];
  });
  return candidates.length === 1 ? candidates[0] : null;
}

export function decideImageRoute(state, { machineId = 'office-b', flowBlocked = false, preferFast = false } = {}) {
  const flowRoute = !flowBlocked ? pickMediaAccount(state, 'flow', { machineId }) : null;
  const gptFallback = pickMediaAccount(state, 'gpt-image-cli', { machineId });
  const fallbackModel = preferFast ? 'gpt-image-2.6-flare' : 'gpt-image-2.6-sunburst';
  if (flowRoute && flowRoute.remaining > 0) {
    return {
      primary: flowRoute,
      fallback: { ...gptFallback, selectedModel: fallbackModel },
      activeChannel: 'flow',
      reason: `默认优先使用本工位 ${flowRoute.accountId} 对应 Google Flow（余 ${flowRoute.remaining} 积分）；如遇限流或余量不足，自动后台调用本机 CLI ${fallbackModel} 兜底并直接回传 T3。`,
    };
  }
  return {
    primary: null,
    fallback: { ...gptFallback, selectedModel: fallbackModel },
    activeChannel: 'gpt-image-cli',
    reason: `当前工位 Flow 额度不足或临时限流，自动切换本机 CLI 调用最新 ${fallbackModel} 后台出图并呈现在 T3。`,
  };
}

export function buildVideoDecisionOptions(state, {
  machineId = 'office-b',
  title = '',
  durationSec = 30,
  hasSpeech = false,
  isChineseSpeech = false,
  isMultiEpisode = false,
  style = '',
} = {}) {
  const stationAccount = resolveStationAccountId(state, machineId) || 'pro-2';
  const asset = (state.assets || []).find((a) => a.accountId === stationAccount) || {};
  const flowRem = Number(asset.flowCreditsRemaining ?? 1000);
  const colabRem = Number(asset.colabUnitsRemaining ?? 200);
  const duration = Math.max(1, Number(durationSec) || 30);
  const speaking = Boolean(hasSpeech || isChineseSpeech);
  const multiEp = Boolean(isMultiEpisode);

  const shouldUseColab = speaking || multiEp || duration > 90;
  let recommendedId = 'flow';
  if (shouldUseColab) {
    if (isChineseSpeech || (speaking && !/纯音效|纯特效|水墨|漫剧打斗/.test(style))) {
      recommendedId = 'colab-wan-qwen';
    } else {
      recommendedId = 'colab-minimax-h3';
    }
  }

  const options = [
    {
      id: 'flow',
      channel: 'flow',
      label: `Google Flow（${stationAccount} · 余 ${flowRem} 积分）`,
      recommended: recommendedId === 'flow',
      fitFor: '90 秒以内、不含人物说话/中文口播的常规镜头、宣传片空镜、产品展示',
      pros: ['零部署、开箱即用，生成速度最快（1-3 分钟出片）', '画面稳定、光影质感好，直接走当前工位 Google AI Pro 月度积分'],
      cons: ['中文对白/口型支持弱', '超过 90 秒或多集连续角色一致性较难控'],
      estimatedCost: '约 20–100 Flow 积分/条',
      colabGpu: '无需 Colab',
    },
    {
      id: 'colab-minimax-h3',
      channel: 'colab',
      engine: 'minimax_h3',
      label: `Colab · MiniMax H3 FL2VA 4-step Turbo（${stationAccount} · 余 ${colabRem} CCU）`,
      recommended: recommendedId === 'colab-minimax-h3',
      fitFor: '漫剧/多集高燃动作戏、双首尾帧精确转场、含立体声效/BGM/短对白的系列片',
      pros: ['Colab L4 (24GB) / A100 单卡原生稳定跑动，工作室已有成熟实战参数', '支持首尾双帧 FL2VA + 4-step Turbo 加速（约 6-7 分钟/镜头）与原生立体声', '支持多集批处理队列 + 末尾自动 runtime.unassign() 省 CCU'],
      cons: ['长段精细中文对口型不如专用 S2V 引擎', '首次挂载权重需 3-5 分钟冷启动（挂载共享盘可提速）'],
      estimatedCost: '约 1.5–4 CCU/集（取决于镜头数与 L4/A100）',
      colabGpu: 'Colab L4 (24GB) 或 A100',
    },
    {
      id: 'colab-wan-qwen',
      channel: 'colab',
      engine: 'wan_qwen_s2v',
      label: `Colab · Wan 2.2/2.6 + Wan-S2V + Qwen3-TTS（${stationAccount} · 余 ${colabRem} CCU）`,
      recommended: recommendedId === 'colab-wan-qwen',
      fitFor: '含中文说话/口播/人物对白、数字人讲解、多集剧情连续对话系列',
      pros: ['中文语境与人物嘴型同步（Wan-S2V）开源最强，先用 Qwen3-TTS 出自然中文配音再驱动对口型', '量化版（FP8/GGUF）可在 Colab L4/A100 单卡原生运行，直接消耗账号 CCU 无额外 API 费', '角色一致性好，适合多集长系列批量流水线'],
      cons: ['全精度需 A100，L4 上需跑量化版', '动作大开大合的打斗特效略逊于 MiniMax H3'],
      estimatedCost: '约 2–5 CCU/集（L4 量化或 A100）',
      colabGpu: 'Colab A100 (推荐) 或 L4 量化版',
    },
    {
      id: 'colab-magi2-bridge',
      channel: 'colab',
      engine: 'magi2_api',
      label: 'Colab · MAGI-2（API 桥接模式 · 需另确认外部 API 余额）',
      recommended: false,
      fitFor: '预算充足的单条 30s 映画级长对白/20参考图复杂多角色大制作',
      pros: ['单次可生成 30 秒 1080p + 极强中文/多语原生对白与音画同步', '支持最多 20 个图/视频/音频全模态参考'],
      cons: ['⚠️ 避坑：MAGI-2 开源 Preview 权重为 114B MoE（要求 8×Hopper 多卡），Colab 单卡无法本地跑，只能通过 Colab 调第三方云端 API 产生额外按次费用'],
      estimatedCost: '第三方 API 按秒计费（不会自动扣费，须先确认）',
      colabGpu: '仅作 API 调度（几乎不耗 CCU）',
    },
  ];

  // 排序：推荐项置顶
  options.sort((a, b) => (a.recommended ? -1 : b.recommended ? 1 : 0));

  const summaryRule = shouldUseColab
    ? `检测到本次视频「${[speaking ? '含说话/中文对白' : '', multiEp ? '连续多集长系列' : '', duration > 90 ? `时长 ${duration}s > 90s` : ''].filter(Boolean).join(' + ')}」，按工作室铁律优先推荐走 **Colab（${stationAccount}）**。`
    : `检测到本次视频为「不含说话、预计 ${duration} 秒（≤90s）」，按工作室铁律优先推荐走 **Google Flow（${stationAccount}）**。`;

  return {
    ok: true,
    machineId,
    stationAccount,
    title,
    inputs: { durationSec: duration, hasSpeech: speaking, isChineseSpeech: Boolean(isChineseSpeech), isMultiEpisode: multiEp, style },
    recommendedId,
    summaryRule,
    options,
    askQuestionPayload: {
      question: `视频「${title || '当前视频任务'}」选择哪个生成平台？${summaryRule}`,
      options: options.map((o) => `${o.recommended ? '(Recommended) ' : ''}${o.label} — 优势：${o.pros[0]}｜注意：${o.cons[0]}`),
    },
  };
}

export function mediaFallback(state, channel, machineId) {
  if (channel === 'flow') {
    const gpt = pickMediaAccount(state, 'gpt-image-cli', { machineId });
    return {
      meter: 'OpenAI GPT Image 2.6 CLI (fallback) / Google One AI credits',
      requiresBalanceCheck: true,
      autoSpend: false,
      cliFallback: {
        script: '_scripts/generate-image-cli.mjs',
        models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'],
        accountId: 'shared-gpt-pro',
        remainingUsd: gpt?.remaining ?? 100,
      },
      reported: (state.assets || []).flatMap((asset) =>
        matchesStation(state, machineId, asset.accountId, asset.machineId) && Number(asset.aiCreditsRemaining) > 0
          ? [{ accountId: asset.accountId, remaining: Number(asset.aiCreditsRemaining) }]
          : []),
    };
  }
  return { meter: channel === 'colab' ? 'Colab CCU' : 'Music credits', requiresBalanceCheck: true, autoSpend: false };
}
