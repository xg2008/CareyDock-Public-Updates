export function webHandoffInstructions(channel, accountId) {
  const identity = `只在执行工位内操作。Gemini 与制作网页都要通过可见账号菜单核对为 ${accountId}，再使用该工位已登录的独立会话。以本机 CareyDock 的 _hub/profiles/gemini-quota.local.json 中该账号的绑定身份为准，身份信息仅用于当前核对。账号不符或无法核验时，立即在工作时间或用户离机前弹窗询问，并记录缺额断点。`;
  const driveAndMcp = `全自动铁律：所有网页交互（打开/复用 Gemini 网页、自动填词提交、自动收录回复回传 T3、Flow/Colab 派单与下载回传）由智能体后台全自动完成，用户只下达要求与最终审核；遇到异常、需切换平台或需拍板事项，在工作时间或 18:00 离机前立即弹窗问询。`;
  const gemini = '优先通过 CareyDock 内置全自动 Gemini 网页通道（`careydock_gemini_web` 或 T3 浏览器工具打开 https://gemini.google.com/）自动填入并提交当前提示词，等待完整回复自动回传 T3 进入下一步，绝不让用户手动复制粘贴。';
  const finishRule = '收尾铁律：阶段产物落盘后必须调用 `careydock_workbench_update_task` 回写进度与交付路径；如遇限流或余量 ≤10%，必须调用 `careydock_incident_record` 记入调优台账。';

  if (channel === 'gemini-web') {
    return [identity, driveAndMcp, gemini, '把成品、依据和需要拍板的事项直接在 T3 呈现给用户审核。', finishRule].join('\n');
  }

  if (channel === 'gpt-image-cli') {
    return [
      driveAndMcp,
      '本任务走本机 CLI 图片兜底通道：直接调用 `careydock_image_route_or_fallback`（`executeFallback: true`）或运行 `node _scripts/generate-image-cli.mjs` 后台调用最新 GPT Image 2.6（高精 `gpt-image-2.6-sunburst` / 极速 `gpt-image-2.6-flare`）出图，结果直接呈现在 T3 供用户审核。',
      finishRule,
    ].join('\n');
  }

  const production = {
    flow: '图片默认优先走同账号 Google Flow（https://labs.google/fx/tools/flow）全自动生成；若 Flow 额度不足或临时限流，自动调用 `careydock_image_route_or_fallback`（`executeFallback: true`）走本机 CLI 最新 GPT Image 2.6 后台出图并直接呈现到 T3。视频方面：90 秒以内不含说话的常规视频优先走同账号 Flow；如含人物说话/中文口播或连续多集长系列，开拍前必须先调用 `careydock_video_plan_options` 带各平台优劣势弹窗询问用户决定。',
    colab: '视频开拍前必须先调用 `careydock_video_plan_options` 并弹窗列出 Flow / Colab MiniMax H3 / Colab Wan 2.2+Qwen-S2V / MAGI-2 API 桥接的优劣势，等用户拍板后再调用 `careydock_colab_dispatch` 投递到本账号 Google Drive `MyDrive/CareyDock_Colab/queue/` 队列运行；任务末尾强制 `runtime.unassign()` 自动释放显卡防空烧 CCU。',
    'flow-music': '把 Gemini 编好的分段时长、情绪、BPM、乐器编配与禁用元素交给同账号 Flow Music（https://labs.google/fx/tools/music-fx），核对独立 Music 余额并自动生成下载候选音轨。',
  }[channel];
  if (!production) return '';

  const reviewStep = channel === 'flow-music'
    ? '将候选音频下载到任务目录 audio/r1/，自动回传同账号 Gemini 网页端按卡点/情绪/音质质检并最多返修一轮，成品直接呈现在 T3 供审核。'
    : '将本轮候选自动下载到任务目录 r1/；多图或视频镜头先跑 `node _scripts/make-contact-sheet.mjs <候选目录>` 拼带编号九宫格 Contact Sheet，再自动回传同账号 Gemini 网页端质检并仅对不合格编号做最多一轮定向返修，最后直接在 T3 呈现候选成品供用户审核。';

  return [
    identity,
    driveAndMcp,
    gemini,
    '请 Gemini 输出制作提示词、镜头/曲段编号与可核对的验收清单。',
    production,
    reviewStep,
    '账号切换、外部第三方 API 计费（如 MAGI-2 API）、购买额度、客户外发和生产上线必须弹窗经用户明确确认。',
    finishRule,
  ].join('\n');
}
