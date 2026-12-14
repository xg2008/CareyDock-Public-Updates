/**
 * CareyDock 固定业务分类 × 智能体分工流水线蓝图库
 *
 * 将工作室 7 大业务线 + 通用软件研发固化为标准多阶段流水线：
 * - 自动分类识别项目归属
 * - 固定每阶段负责的智能体角色（roleId）、首选通道/页面、自动创建目录、确认门禁与动态提示词模板
 */

export const URLS = {
  gemini: 'https://gemini.google.com/app',
  flow: 'https://labs.google/fx/tools/flow',
  flowMusic: 'https://labs.google/fx/tools/music-fx',
  colab: 'https://colab.research.google.com/',
  chatgpt: 'https://chatgpt.com/'
};

function renderRoleHeader(role) {
  if (!role) return '';
  const guardrails = (role.guardrails || []).map((g) => `- ${g}`).join('\n');
  const memories = (role.memories || [])
    .slice(0, 5)
    .map((m) => `- [${m.project || 'global'}] ${m.lesson}`)
    .join('\n');
  return [
    `【角色身份】${role.name}（${role.badge || role.id}）`,
    role.systemPrompt || '',
    guardrails ? `【必须遵守的红线】\n${guardrails}` : '',
    memories ? `【历史项目实战经验】\n${memories}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

function summarizeConfirmedAssets(run) {
  const assets = (run.confirmedAssets || []).filter((a) => a.status === 'confirmed');
  if (!assets.length) return '（暂无已归档确认版视觉素材）';
  return assets
    .map(
      (a, idx) =>
        `${idx + 1}. [${a.slotId}] ${a.title} → 文件：${a.savedFileName || a.savedPath || '已确认'}${a.prompt ? `\n   画面说明：${a.prompt.slice(0, 180)}` : ''}`
    )
    .join('\n');
}

export const WORKFLOW_BLUEPRINTS = [
  {
    id: 'biz-01-pr-event',
    businessLine: 'biz-01',
    name: '业务1 · 公关活动策划全流程（方案 → Flow抽卡KV/效果图 → 提案PPT → BOM归档）',
    shortName: '公关活动策划',
    keywords: [
      '活动策划', '公关活动', '发布会', '年会', '快闪', '品牌活动', '展会', '峰会', '论坛',
      '路演', '招商会', '开业', '庆典', '酒会', '派对', 'pr', 'event', 'kv', '效果图', '提案ppt'
    ],
    defaultDirs: [
      '01-文字方案',
      '02-视觉KV与效果图/确认版',
      '02-视觉KV与效果图/候选归档',
      '03-提案PPT',
      '04-物料BOM与执行',
      'showcase'
    ],
    stages: [
      {
        id: 'creative-copy',
        index: 1,
        title: '创意文字方案',
        roleId: 'pr-event-planner',
        secondaryRoleIds: ['research-strategist'],
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端',
        outputDir: '01-文字方案',
        outputFile: '01-文字方案/v1-创意文字方案.md',
        gateDescription: '首版创意文字方案产出并经用户认可后，自动锁定方案并弹出 Flow 进入 KV/效果图抽卡',
        buildPrompt({ run, role }) {
          return [
            renderRoleHeader(role),
            '',
            `【项目名称】${run.projectName}`,
            `【项目需求简报】\n${run.brief || '（请基于项目名称先给出完整首版策划提案，并在文末列出需向甲方补充确认的 3~5 个关键问题）'}`,
            '',
            '【本阶段交付目标：首版创意文字方案】',
            '请严格按照商业顶级公关策划提案标准输出完整、可直接给客户审阅的文字方案，包含：',
            '1. 项目背景洞察与传播破圈核心策略（切忌套话模板）',
            '2. 活动主题 Slogan（给 1 个主推 + 2 个备选）与核心大创意阐述',
            '3. 空间分区规划与动线设计（明确列出：主视觉 KV、入口签到打卡区、主舞台/核心区、互动体验区、茶歇/VIP区 的核心视觉元素、色调、材质与氛围）',
            '4. 活动议程/流程亮点脚本（含开场高燃点、核心仪式感、传播爆点）',
            '5. 视觉出图清单草案：为下一阶段 Google Flow 抽卡提前列出 4~6 张关键画面（KV 主视觉 + 核心空间效果图），每张给出「画面定位 + 构图材质关键词」',
            '6. 初步预算区间、时间倒排表与核心舞美物料需求清单（便于后续对接业务6供应链 BOM 拆单）'
          ].join('\n');
        }
      },
      {
        id: 'kv-visuals',
        index: 2,
        title: 'KV 主视觉 & 空间效果图（Flow 多轮抽卡）',
        roleId: 'art-director',
        secondaryRoleIds: ['pr-event-planner'],
        executionMode: 'flow-batch-gacha',
        preferredChannel: 'flow',
        targetUrl: URLS.flow,
        targetPlatformName: 'Google Flow 视觉工坊',
        outputDir: '02-视觉KV与效果图/确认版',
        gateDescription: '按镜头清单在 Flow 多轮抽卡，每确认一张自动保存至确认版目录；全部关键图确认后自动弹出 Gemini 开始制作 PPT',
        defaultShots: [
          {
            slotId: 'KV-01',
            title: '活动主视觉 KV 海报',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `High-end commercial event Key Visual (KV) poster background for "${run.projectName}", ultra-refined art direction, cohesive luxury color palette, architectural light and shadow, clean negative space on left/top for typography, tactile physical materials, editorial 8K render, zero cheap template feel, no garbled text. Context: ${(run.brief || '').slice(0, 260)}`
          },
          {
            slotId: 'SCENE-01',
            title: '入口签到与品牌打卡区效果图',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `Photorealistic architectural 3D event render of the Entrance Check-in & Brand Photo-Op Installation for "${run.projectName}", matching the main KV visual identity, sculptural layered backdrop, warm architectural rim lighting, reflective dark stone floor, realistic crowd scale, luxury exhibition design, Unreal Engine 5 / Octane architectural photography, 8K. Context: ${(run.brief || '').slice(0, 220)}`
          },
          {
            slotId: 'SCENE-02',
            title: '主舞台与舞美全景效果图',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `Photorealistic wide-angle 3D stage design render of the Main Stage & Auditorium for "${run.projectName}", immersive curved ultra-HD LED screen displaying cohesive geometric/organic KV visuals, suspended kinetic lighting truss, atmospheric volumetric beams, sleek runway/podium, seated VIP audience silhouette, high-budget launch event production, 8K architectural render. Context: ${(run.brief || '').slice(0, 220)}`
          },
          {
            slotId: 'SCENE-03',
            title: '核心互动体验 / 品牌展陈区效果图',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `Photorealistic 3D spatial design render of the Interactive Experience & Exhibition Zone for "${run.projectName}", bespoke modular display islands, brushed metal and frosted glass textures, gallery-grade museum spotlighting, cohesive brand color accents, inviting spatial flow, 8K architectural visualization. Context: ${(run.brief || '').slice(0, 220)}`
          }
        ],
        buildPrompt({ run, role, activeShot }) {
          const shot = activeShot || (run.shotPlan && run.shotPlan[0]);
          if (shot && shot.prompt) return shot.prompt;
          const base = shot
            ? `【当前抽卡镜头：${shot.slotId} · ${shot.title}（${shot.aspectRatio || '16:9'}）】\n${shot.prompt || ''}`
            : `为项目「${run.projectName}」生成活动主视觉 KV 与空间效果图`;
          return `${base}\n\n（审美红线：${(role?.guardrails || []).join('；')}）`;
        }
      },
      {
        id: 'proposal-ppt',
        index: 3,
        title: '商业提案 PPT 制作',
        roleId: 'pr-event-planner',
        secondaryRoleIds: ['art-director'],
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端（PPT/Canvas）',
        outputDir: '03-提案PPT',
        outputFile: '03-提案PPT/提案PPT大纲与逐页脚本.md',
        gateDescription: '融合已确认的文字方案与全部定稿 KV/效果图，生成可直接交付/导出 PPTX 的完整提案 PPT',
        buildPrompt({ run, role }) {
          const copyExcerpt = run.stageOutputs?.['creative-copy']?.content
            ? run.stageOutputs['creative-copy'].content.slice(0, 4500)
            : `（请参考已落盘的文字方案文件：${run.projectDir}/01-文字方案/v1-创意文字方案.md）`;
          const assetsList = summarizeConfirmedAssets(run);
          return [
            renderRoleHeader(role),
            '',
            `【项目名称】${run.projectName}`,
            '【本阶段交付目标：高定商业提案 PPT 全套制作】',
            '请严格遵循「洞察 → 核心大创意 → 空间视觉呈现 → 流程亮点 → 传播与预算执行」商业叙事结构，基于下方【已确认文字方案】与【已定稿视觉素材清单】，输出可直接制作/生成的完整提案 PPT（含 Canvas / HTML 幻灯片或逐页版式脚本）：',
            '',
            '【硬性版式与视觉配图要求】',
            '1. 总页数 16~22 页，每页必须明确：页码、页面标题、核心金句/数据、版式布局（如全出血主图/左图右文/三栏时间轴）、以及**精确绑定下方哪一张已确认 KV/效果图**。',
            '2. 配色与字体体系严格与已确认 KV 保持一致，大面积克制留白，拒绝廉价模板与文字堆砌。',
            '3. 如果你正在 Gemini Canvas 模式下，请直接生成可预览/导出的高质感 16:9 演示文稿，并为每一张确认版图片预留精准占位编号（如 `[KV-01]`、`[SCENE-01]` 等）。',
            '',
            '【已确认的首版文字方案】',
            copyExcerpt,
            '',
            '【已定稿保存的 KV 与空间效果图清单（确认版）】',
            assetsList
          ].join('\n');
        }
      },
      {
        id: 'bom-qa-archive',
        index: 4,
        title: '业务6 舞美 BOM 拆单 & 质检归档',
        roleId: 'supply-chain-estimator',
        secondaryRoleIds: ['qa-auditor'],
        executionMode: 'agent-local',
        preferredChannel: 'antigravity',
        targetUrl: null,
        targetPlatformName: 'T3 本地智能体（业务6 + 质检归档）',
        outputDir: '04-物料BOM与执行',
        outputFile: '04-物料BOM与执行/舞美BOM采购拆单表.md',
        gateDescription: '根据定稿方案与效果图拆解桁架/展板/LED/音响 BOM，整理成品至 showcase/ 并执行 Drive 快照备份',
        buildPrompt({ run, role }) {
          return [
            renderRoleHeader(role),
            '',
            `【项目名称】${run.projectName}`,
            `【本地项目目录】${run.projectDir}`,
            '请基于本项目已确认的文字方案（01-文字方案/）和确认版效果图（02-视觉KV与效果图/确认版/）：',
            '1. 输出可直接发给供应商比价下单的舞美工程 BOM 采购拆单表（桁架、木作/展板、LED 大屏、灯光音响、搭建运输撤场人工，附尺寸/数量/预估单价/安全承重与用电提示）；',
            '2. 整理定稿 PPT 与全部确认版视觉图副本到 `showcase/` 目录供外出笔记本 L3 演示同步；',
            '3. 执行最终甲方视角质检清单，完成后调用 `careydock_drive_sync` 备份。'
          ].join('\n');
        }
      }
    ]
  },

  {
    id: 'biz-02-bounty-promo',
    businessLine: 'biz-02',
    name: '业务2 · 品牌悬赏宣发全流程（策略任务卡 → Flow样片物料 → 多平台话术包 → 验收）',
    shortName: '品牌悬赏宣发',
    keywords: ['悬赏', '宣发', '小红书', '抖音', 'tiktok', '快手', '视频号', '裂变', '达人', '种草', '推广'],
    defaultDirs: ['01-悬赏策略与任务卡', '02-样片与视觉参考/确认版', '03-平台话术与风控包', 'showcase'],
    stages: [
      {
        id: 'bounty-strategy',
        index: 1,
        title: '悬赏任务拆解与阶梯酬金模型',
        roleId: 'bounty-growth-ops',
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端',
        outputDir: '01-悬赏策略与任务卡',
        outputFile: '01-悬赏策略与任务卡/悬赏任务总案.md',
        gateDescription: '确认任务卡、酬金阶梯与结算验收标准后，进入视觉样片/封面抽卡',
        buildPrompt({ run, role }) {
          return [
            renderRoleHeader(role),
            '',
            `【项目名称】${run.projectName}`,
            `【品牌需求简报】\n${run.brief || '请拆解全平台悬赏宣发方案'}`,
            '',
            '请输出：1. 海内外多平台（TikTok/X vs 小红书/抖音/视频号/快手）差异化爆款钩子；2. 创作者悬赏任务卡模板；3. 阶梯酬金与防刷量结算指标；4. 各平台违禁词避坑表。'
          ].join('\n');
        }
      },
      {
        id: 'bounty-visuals',
        index: 2,
        title: '爆款封面 / 样片参考图抽卡（Flow）',
        roleId: 'art-director',
        executionMode: 'flow-batch-gacha',
        preferredChannel: 'flow',
        targetUrl: URLS.flow,
        targetPlatformName: 'Google Flow 视觉工坊',
        outputDir: '02-样片与视觉参考/确认版',
        gateDescription: '在 Flow 抽出达人参考封面与视觉规范图并自动保存确认版',
        defaultShots: [
          {
            slotId: 'COVER-01',
            title: '小红书/抖音高点击首图样板',
            required: true,
            aspectRatio: '3:4',
            promptTemplate: (run) =>
              `High-CTR social media lifestyle hero photo for "${run.projectName}", authentic editorial lighting, crisp subject focus, modern aesthetic composition, inviting natural colors, clean area for Chinese headline overlay. Context: ${(run.brief || '').slice(0, 200)}`
          },
          {
            slotId: 'COVER-02',
            title: 'TikTok/短视频高燃开场分镜样板',
            required: true,
            aspectRatio: '9:16',
            promptTemplate: (run) =>
              `Dynamic vertical 9:16 viral short video opening frame for "${run.projectName}", punchy visual hook, cinematic depth of field, vibrant authentic creator look, 8K. Context: ${(run.brief || '').slice(0, 200)}`
          }
        ],
        buildPrompt({ activeShot }) {
          return activeShot?.prompt || '';
        }
      },
      {
        id: 'bounty-qa',
        index: 3,
        title: '悬赏上线包打包与风控质检',
        roleId: 'qa-auditor',
        executionMode: 'agent-local',
        preferredChannel: 'antigravity',
        targetUrl: null,
        targetPlatformName: 'T3 本地智能体（质检归档）',
        outputDir: '03-平台话术与风控包',
        outputFile: '03-平台话术与风控包/最终交付验收单.md',
        gateDescription: '汇总上线任务包至 showcase/ 并归档',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n核验项目「${run.projectName}」的全部悬赏任务卡、违禁词清单与确认版视觉样板，整理发布包至 ${run.projectDir}/showcase/。`;
        }
      }
    ]
  },

  {
    id: 'biz-03-original-ip',
    businessLine: 'biz-03',
    name: '业务3 · 原创故事 IP 联名与短视频宣发全流程（企划 → Flow图库 → 短片制作 → 授权PPT）',
    shortName: '原创故事 IP 联名/宣发',
    keywords: ['原创故事', '星际小熊', '卖火柴', '海的女儿', '拇指姑娘', 'ip授权', '联名', '童话', '衍生品', '潮玩', '餐具', '礼盒'],
    defaultDirs: ['01-IP企划与联名方案', '02-IP图库与产品效果图/确认版', '03-宣发短片与音频', '04-甲方授权提案PPT', 'showcase'],
    stages: [
      {
        id: 'ip-concept',
        index: 1,
        title: 'IP 联名创意与授权商业企划',
        roleId: 'original-ip-designer',
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端',
        outputDir: '01-IP企划与联名方案',
        outputFile: '01-IP企划与联名方案/v1-IP联名企划案.md',
        gateDescription: '首版 IP 联名企划确认后，自动弹出 Flow 进行角色图库与联名产品效果图抽卡',
        buildPrompt({ run, role }) {
          return [
            renderRoleHeader(role),
            '',
            `【项目名称】${run.projectName}`,
            `【需求简报】\n${run.brief || '请设计原创故事童话高溢价商业联名方案'}`,
            '',
            '请输出：1. 北欧童话现代转译视觉基因与色板；2. 核心联名 SKU 产品线规划（含工艺/材质/包装）；3. 授权品类边界与合作模式；4. 下一阶段 Flow 出图清单（角色定妆图 + 3 款主力联名产品效果图）。'
          ].join('\n');
        }
      },
      {
        id: 'ip-visuals',
        index: 2,
        title: 'IP 角色图库 & 联名产品效果图（Flow 抽卡）',
        roleId: 'art-director',
        secondaryRoleIds: ['original-ip-designer'],
        executionMode: 'flow-batch-gacha',
        preferredChannel: 'flow',
        targetUrl: URLS.flow,
        targetPlatformName: 'Google Flow 视觉工坊',
        outputDir: '02-IP图库与产品效果图/确认版',
        gateDescription: '在 Flow 完成角色风格图与联名产品效果图抽卡并自动保存确认版',
        defaultShots: [
          {
            slotId: 'IP-CHAR-01',
            title: 'IP 核心角色现代商业主视觉定妆图',
            required: true,
            aspectRatio: '1:1',
            promptTemplate: (run) =>
              `Modern Nordic luxury storybook IP character key art for "${run.projectName}", Hans Christian Original fairytale aesthetic reimagined for high-end designer lifestyle brand, refined matte ceramic & watercolor ink texture, cohesive Scandinavian palette, museum-grade silhouette, clean background, 8K. Context: ${(run.brief || '').slice(0, 220)}`
          },
          {
            slotId: 'IP-PROD-01',
            title: '主力联名产品 3D 工业效果图',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `Luxury studio product photography of bespoke co-branded merchandise for "${run.projectName}", Nordic fairytale motif subtly embossed on premium materials, soft daylight studio shadows, sculptural packaging box beside product, editorial Kinfolk magazine aesthetic, 8K. Context: ${(run.brief || '').slice(0, 220)}`
          },
          {
            slotId: 'IP-PACK-01',
            title: '礼盒包装与线下陈列效果图',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `High-end retail gift box packaging and boutique pop-up display render for "${run.projectName}", tactile embossed cotton paper, gold foil fairytale emblem, warm Nordic timber display counter, luxury brand flagship quality, 8K. Context: ${(run.brief || '').slice(0, 220)}`
          }
        ],
        buildPrompt({ activeShot }) {
          return activeShot?.prompt || '';
        }
      },
      {
        id: 'ip-video',
        index: 3,
        title: 'IP 矩阵宣发短片分镜与出片',
        roleId: 'ip-video-director',
        executionMode: 'web-autofill',
        preferredChannel: 'flow',
        targetUrl: URLS.flow,
        targetPlatformName: 'Flow 视频',
        outputDir: '03-宣发短片与音频',
        outputFile: '03-宣发短片与音频/短片分镜与提示词.md',
        gateDescription: '确认短片分镜/片花（或按需跳过直接进授权提案 PPT）',
        buildPrompt({ run, role, stageState }) {
          return [
            renderRoleHeader(role),
            '',
            `【项目名称】${run.projectName}`,
            '【已确认 IP 视觉资产】',
            summarizeConfirmedAssets(run),
            '',
            stageState?.preferredChannel === 'colab'
              ? '按集和镜头编排批量视频任务，整理 Colab 输入、角色一致性参考、单批测算及续跑清单。'
              : '请输出 15~30 秒宣发短片的 Flow 分镜和生成提示词，前 3 秒明确视觉钩子，配乐需求单列。'
          ].join('\n');
        }
      },
      {
        id: 'ip-ppt',
        index: 4,
        title: '甲方品牌授权提案 PPT（Gemini）',
        roleId: 'original-ip-designer',
        secondaryRoleIds: ['art-director'],
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端（PPT/Canvas）',
        outputDir: '04-甲方授权提案PPT',
        outputFile: '04-甲方授权提案PPT/品牌授权提案PPT.md',
        gateDescription: '融合企划案与全部确认版产品/角色图制作高溢价品牌授权 PPT',
        buildPrompt({ run, role }) {
          return [
            renderRoleHeader(role),
            '',
            `【项目名称】${run.projectName}`,
            '请基于下方已确认的 IP 联名企划与定稿视觉图库，制作面向品牌方的「原创故事童话独家 IP 授权合作提案 PPT」（16~20 页，含 IP 文化势能、视觉资产展示、联名产品矩阵、宣发矩阵赋能与合作模式）：',
            '',
            '【已确认企划内容】',
            (run.stageOutputs?.['ip-concept']?.content || '（见 01-IP企划与联名方案）').slice(0, 3500),
            '',
            '【已确认视觉素材】',
            summarizeConfirmedAssets(run)
          ].join('\n');
        }
      }
    ]
  },

  {
    id: 'biz-04-enterprise-fde',
    businessLine: 'biz-04',
    name: '业务4 · 企业 AI 工作台 / FDE / Skill 定制全流程（调研 → 架构方案 → 原型实现 → 提案PPT）',
    shortName: '企业 AI 工作台 / FDE',
    keywords: ['企业ai', '工作台', 'fde', 'skill', '驻场', '私有化', 'b端', '数字化', '智能体定制', '知识库'],
    defaultDirs: ['01-行业与痛点调研', '02-工作台架构与Skill设计', '03-演示原型代码', '04-B端提案PPT', 'showcase'],
    stages: [
      {
        id: 'fde-research',
        index: 1,
        title: '客户行业痛点与竞品深研（Gemini）',
        roleId: 'research-strategist',
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端（Deep Research）',
        outputDir: '01-行业与痛点调研',
        outputFile: '01-行业与痛点调研/行业痛点与AI落地调研.md',
        gateDescription: '确认行业痛点与 ROI 切入点后，移交 Codex 架构师设计工作台与 Skill 体系',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n【项目名称】${run.projectName}\n【客户简报】\n${run.brief}\n\n请完成 B 端客户痛点拆解、AI 工作台典型落地场景、ROI 测算口径与数据安全合规关注点。`;
        }
      },
      {
        id: 'fde-architecture',
        index: 2,
        title: '企业 AI 工作台架构 & 专用 Skill 设计（Codex）',
        roleId: 'enterprise-fde-architect',
        executionMode: 'agent-local',
        preferredChannel: 'codex',
        targetUrl: null,
        targetPlatformName: 'T3 Codex / 主程架构设计',
        outputDir: '02-工作台架构与Skill设计',
        outputFile: '02-工作台架构与Skill设计/FDE交付架构与Skill蓝图.md',
        gateDescription: '确认系统架构、权限边界、Skill 清单与 FDE 驻场里程碑',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n基于调研结论，为「${run.projectName}」输出完整企业 AI 工作台技术架构、数据隐私隔离方案、专用 Skill 列表、FDE 驻场排期与退出交接标准。`;
        }
      },
      {
        id: 'fde-prototype',
        index: 3,
        title: '可交互演示原型开发（Codex / AGY）',
        roleId: 'lead-coder',
        secondaryRoleIds: ['art-director'],
        executionMode: 'agent-local',
        preferredChannel: 'codex',
        targetUrl: null,
        targetPlatformName: 'T3 工程主程编码',
        outputDir: '03-演示原型代码',
        gateDescription: '完成可运行演示原型并验收通过后，进入 B 端提案 PPT',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n在 ${run.projectDir}/03-演示原型代码/ 实现「${run.projectName}」的高质感 B 端演示原型并完成实机预览验收。`;
        }
      },
      {
        id: 'fde-ppt',
        index: 4,
        title: '企业高管决策提案 PPT（Gemini）',
        roleId: 'enterprise-fde-architect',
        secondaryRoleIds: ['art-director'],
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端（PPT/Canvas）',
        outputDir: '04-B端提案PPT',
        outputFile: '04-B端提案PPT/企业AI转型提案PPT.md',
        gateDescription: '产出面向客户老板/CIO 的决策级提案 PPT 并归档',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n为「${run.projectName}」输出面向企业决策层的完整提案 PPT（含业务痛点、架构全景、专用 Skill 展示、FDE 驻场交付节奏、安全隔离与 ROI 测算）。`;
        }
      }
    ]
  },

  {
    id: 'biz-05-talent-booking',
    businessLine: 'biz-05',
    name: '业务5 · 艺人网红演出经纪撮合全流程（画像筛选 → 推荐PPT → 档期与风控归档）',
    shortName: '艺人网红经纪撮合',
    keywords: ['艺人', '网红', '主播', '商演', '演唱会', '代言', '拍摄', '经纪', '演出', '明星', 'kol'],
    defaultDirs: ['01-艺人画像与四维评分', '02-艺人推荐提案PPT', '03-邀约函与风控合同', 'showcase'],
    stages: [
      {
        id: 'talent-shortlist',
        index: 1,
        title: '甲方需求拆解与艺人四维筛选评分（Gemini）',
        roleId: 'talent-booking-agent',
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端',
        outputDir: '01-艺人画像与四维评分',
        outputFile: '01-艺人画像与四维评分/艺人候选名单与评分.md',
        gateDescription: '确认推荐梯度名单与预算区间后，自动弹出 Gemini 制作艺人推荐提案 PPT',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n【项目名称】${run.projectName}\n【甲方需求】\n${run.brief}\n\n请输出 T1/T2/T3 三档艺人/达人推荐策略，按「预算匹配度、受众契合度、档期可行性、舆情风险」四维打分，并提示肖像授权与排他条款要点。`;
        }
      },
      {
        id: 'talent-ppt',
        index: 2,
        title: '艺人推荐与演出方案 PPT（Gemini）',
        roleId: 'art-director',
        secondaryRoleIds: ['talent-booking-agent'],
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端（PPT/Canvas）',
        outputDir: '02-艺人推荐提案PPT',
        outputFile: '02-艺人推荐提案PPT/艺人推荐PPT.md',
        gateDescription: '确认推荐 PPT 后进入邀约函与合规合同准备',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n基于已确认的候选名单，为「${run.projectName}」制作高端商业艺人推荐提案 PPT。\n\n【已确认筛选方案】\n${(run.stageOutputs?.['talent-shortlist']?.content || '').slice(0, 3500)}`;
        }
      },
      {
        id: 'talent-contract-qa',
        index: 3,
        title: '邀约函、档期单与风控归档',
        roleId: 'qa-auditor',
        secondaryRoleIds: ['talent-booking-agent'],
        executionMode: 'agent-local',
        preferredChannel: 'antigravity',
        targetUrl: null,
        targetPlatformName: 'T3 本地智能体',
        outputDir: '03-邀约函与风控合同',
        outputFile: '03-邀约函与风控合同/正式邀约函与风控核对单.md',
        gateDescription: '核对肖像权、竞品排他、不可抗力条款并归档',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n生成「${run.projectName}」的正式邀约函模板、档期确认单与合同风控核对清单并归档至 ${run.projectDir}/03-邀约函与风控合同/。`;
        }
      }
    ]
  },

  {
    id: 'biz-06-supply-chain',
    businessLine: 'biz-06',
    name: '业务6 · 活动供应链 BOM 拆单全流程（方案尺寸解析 → BOM核算比价 → 防漏项验收）',
    shortName: '活动供应链 BOM 拆单',
    keywords: ['供应链', 'bom', '桁架', '展板', 'led', '大屏', '音响', '灯光', '搭建', '物料采购', '舞美工程', '喷绘'],
    defaultDirs: ['01-平面尺寸与输入稿', '02-标准化BOM采购单', '03-供应商比价与验收', 'showcase'],
    stages: [
      {
        id: 'bom-parse',
        index: 1,
        title: '方案与效果图物料拆解（BOM 核算）',
        roleId: 'supply-chain-estimator',
        executionMode: 'agent-local',
        preferredChannel: 'antigravity',
        targetUrl: null,
        targetPlatformName: 'T3 业务6 供应链专员',
        outputDir: '02-标准化BOM采购单',
        outputFile: '02-标准化BOM采购单/标准化BOM清册.md',
        gateDescription: '核对全部长宽高、材质、安全承重与电源负载后进入比价与验收',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n【项目名称】${run.projectName}\n【需求/平面输入】\n${run.brief}\n\n请拆解标准化可下单 BOM 清册（桁架、木作展板喷绘、LED 大屏、灯光音响、运输搭建撤场人工），逐项校验尺寸、安全承重与用电功率。`;
        }
      },
      {
        id: 'bom-qa',
        index: 2,
        title: '防漏项校验、比价单与归档',
        roleId: 'qa-auditor',
        executionMode: 'agent-local',
        preferredChannel: 'antigravity',
        targetUrl: null,
        targetPlatformName: 'T3 验收守门人',
        outputDir: '03-供应商比价与验收',
        outputFile: '03-供应商比价与验收/防漏项质检与采购确认单.md',
        gateDescription: '完成防漏项审核并同步 Drive',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n按严苛甲方及现场施工安全标准，审查「${run.projectName}」的 BOM 采购单，查漏补缺并输出最终采购确认单。`;
        }
      }
    ]
  },

  {
    id: 'biz-07-web-studio',
    businessLine: 'biz-07',
    name: '业务7 · 商业品牌网站整体定制全流程（调研架构 → Flow视觉KV → 全栈开发 → 看图审片验收）',
    shortName: '商业品牌官网定制',
    keywords: ['官网', '网站', '网页', 'landing', '建站', 'web', '站点', 'ui设计', '前端开发', '门户'],
    defaultDirs: ['01-竞品与信息架构', '02-视觉KV与设计规范/确认版', '03-网站源码', 'showcase'],
    stages: [
      {
        id: 'web-ia',
        index: 1,
        title: '竞品调研与整站信息架构（Gemini）',
        roleId: 'research-strategist',
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端',
        outputDir: '01-竞品与信息架构',
        outputFile: '01-竞品与信息架构/整站IA与文案大纲.md',
        gateDescription: '确认页面结构与核心文案后，自动弹出 Flow 抽取首屏 KV 视觉底图',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n【项目名称】${run.projectName}\n【建站需求】\n${run.brief}\n\n请输出行业顶级标杆官网拆解、整站导航与 Sitemap、核心页面文案框架，以及需要生成的 3 张高质量首屏/场景视觉图说明。`;
        }
      },
      {
        id: 'web-kv',
        index: 2,
        title: '首屏主视觉 KV & 视觉规范（Flow 抽卡）',
        roleId: 'art-director',
        executionMode: 'flow-batch-gacha',
        preferredChannel: 'flow',
        targetUrl: URLS.flow,
        targetPlatformName: 'Google Flow 视觉工坊',
        outputDir: '02-视觉KV与设计规范/确认版',
        gateDescription: '确认首屏主视觉与材质氛围图后，交由全栈主程开发',
        defaultShots: [
          {
            slotId: 'HERO-01',
            title: '官网首屏 Hero 全幅主视觉',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `Award-winning Awwwards website hero visual background for "${run.projectName}", ultra-clean architectural minimalism, dramatic studio lighting, refined negative space for crisp headline typography, 8K editorial quality. Context: ${(run.brief || '').slice(0, 220)}`
          },
          {
            slotId: 'FEAT-01',
            title: '核心产品/服务展示场景图',
            required: true,
            aspectRatio: '16:9',
            promptTemplate: (run) =>
              `Editorial commercial product showcase photography for "${run.projectName}", cohesive brand palette, tactile glass/metal/stone textures, calm museum lighting, 8K. Context: ${(run.brief || '').slice(0, 220)}`
          }
        ],
        buildPrompt({ activeShot }) {
          return activeShot?.prompt || '';
        }
      },
      {
        id: 'web-build',
        index: 3,
        title: '整站前端/全栈开发实现（Codex / AGY）',
        roleId: 'lead-coder',
        secondaryRoleIds: ['art-director'],
        executionMode: 'agent-local',
        preferredChannel: 'codex',
        targetUrl: null,
        targetPlatformName: 'T3 全栈主程',
        outputDir: '03-网站源码',
        gateDescription: '实现整站并启动本地预览，进入视觉审美看图返工验收',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n在 ${run.projectDir}/03-网站源码/ 实现「${run.projectName}」，嵌入已确认视觉素材（${run.projectDir}/02-视觉KV与设计规范/确认版/），严格遵守高定审美规范。`;
        }
      },
      {
        id: 'web-qa',
        index: 4,
        title: '实机看图审片验收与 L3 展示打包',
        roleId: 'qa-auditor',
        secondaryRoleIds: ['art-director'],
        executionMode: 'agent-local',
        preferredChannel: 'antigravity',
        targetUrl: null,
        targetPlatformName: 'T3 验收守门人',
        outputDir: 'showcase',
        gateDescription: '真实打开页面检查桌面与移动端体验、打包演示包并备份 Drive',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n实机打开预览检查「${run.projectName}」的全部页面交互、响应式排版与视觉细节，通过后输出演示包到 showcase/。`;
        }
      }
    ]
  },

  {
    id: 'general-software',
    businessLine: 'core',
    name: '通用 · 软件 / 脚本 / 工具研发全流程（方案调研 → 主程编码 → 实测验收）',
    shortName: '软件/工具研发',
    keywords: ['软件', '脚本', '开发', '插件', '工具', 'app', '系统', '接口', '自动化', '程序', '代码'],
    defaultDirs: ['docs', 'src', 'tests', 'showcase'],
    stages: [
      {
        id: 'dev-spec',
        index: 1,
        title: '需求拆解与技术方案设计',
        roleId: 'research-strategist',
        secondaryRoleIds: ['lead-coder'],
        executionMode: 'web-autofill',
        preferredChannel: 'gemini-web',
        targetUrl: URLS.gemini,
        targetPlatformName: 'Gemini 消费端',
        outputDir: 'docs',
        outputFile: 'docs/技术方案与验收标准.md',
        gateDescription: '确认技术方案与接口设计后移交工程主程实现',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n【项目名称】${run.projectName}\n【需求说明】\n${run.brief}\n\n请拆解清晰的需求边界、极简零冗余技术架构与可复现验收测试清单。`;
        }
      },
      {
        id: 'dev-impl',
        index: 2,
        title: '核心模块实现与自动化测试（Codex）',
        roleId: 'lead-coder',
        executionMode: 'agent-local',
        preferredChannel: 'codex',
        targetUrl: null,
        targetPlatformName: 'T3 工程主程',
        outputDir: 'src',
        gateDescription: '代码实现完成并跑通本地测试后移交验收守门人',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n在 ${run.projectDir}/src/ 按已确认方案实现「${run.projectName}」，并编写自动化测试验证。`;
        }
      },
      {
        id: 'dev-qa',
        index: 3,
        title: '实机验收与归档发布',
        roleId: 'qa-auditor',
        executionMode: 'agent-local',
        preferredChannel: 'antigravity',
        targetUrl: null,
        targetPlatformName: 'T3 验收守门人',
        outputDir: 'showcase',
        gateDescription: '实测全部核心路径通过并同步归档',
        buildPrompt({ run, role }) {
          return `${renderRoleHeader(role)}\n\n实测验证「${run.projectName}」的全部核心路径，沉淀经验记忆并归档交付物。`;
        }
      }
    ]
  }
];

export function getBlueprintById(id) {
  return WORKFLOW_BLUEPRINTS.find((b) => b.id === id) || null;
}

export function classifyWorkflowBlueprint(text = '', preferredBlueprintId = null) {
  if (preferredBlueprintId) {
    const exact = getBlueprintById(preferredBlueprintId);
    if (exact) return { blueprint: exact, confidence: 'explicit', matchedKeywords: [] };
  }
  const normalized = String(text || '').toLowerCase();
  let best = null;
  let bestScore = 0;
  let bestMatched = [];

  for (const bp of WORKFLOW_BLUEPRINTS) {
    const matched = [];
    for (const kw of bp.keywords || []) {
      if (normalized.includes(kw.toLowerCase())) {
        matched.push(kw);
      }
    }
    const score = matched.length * 10 + (matched.some((k) => k.length >= 4) ? 5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = bp;
      bestMatched = matched;
    }
  }

  if (!best) {
    return {
      blueprint: WORKFLOW_BLUEPRINTS[0],
      confidence: 'fallback',
      matchedKeywords: []
    };
  }
  return {
    blueprint: best,
    confidence: bestScore >= 20 ? 'high' : 'medium',
    matchedKeywords: bestMatched
  };
}

export function summarizeBlueprints() {
  return WORKFLOW_BLUEPRINTS.map((bp) => ({
    id: bp.id,
    businessLine: bp.businessLine,
    name: bp.name,
    shortName: bp.shortName,
    keywords: bp.keywords,
    stageCount: bp.stages.length,
    stages: bp.stages.map((st) => ({
      id: st.id,
      index: st.index,
      title: st.title,
      roleId: st.roleId,
      executionMode: st.executionMode,
      preferredChannel: st.preferredChannel,
      targetPlatformName: st.targetPlatformName,
      targetUrl: st.targetUrl
    }))
  }));
}
