import {controlPolicy} from './local-usage.mjs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export const MCP_TOOLS = [
  {name:'careydock_relay_message',description:'仅限 T3 自动转发模式。按本轮 messageId 从本机读取已授权的用户原文，交给 Gemini 网页并返回原答。不得自行填写或改写正文。',inputSchema:{type:'object',required:['messageId'],properties:{messageId:{type:'string'}},additionalProperties:false}},
  {name:'careydock_control_policy',description:'每个新请求先读取当前工位的主控策略、当日预算、是否仅转发。relay 时 GPT 6.3 仅调用 careydock_dispatch_gemini_web 转交原文和 careydock_gemini_result 收回原答，不接管决策。',inputSchema:{type:'object',properties:{}}},
  {
    name: 'careydock_status',
    description:
      '获取 CareyDock 全局态势：7 台电脑在线状态、7 桶独立额度水位（3×Antigravity + 3×Gemini消费端 + Codex）、当前防抢号占用锁、Flow/Colab 资产、以及 ChatGPT Plus vs Pro 真实用量降级建议。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'careydock_route_pick',
    description:
      '智能分工路由：根据任务类型（coding / heavy_coding / aesthetic / research / longdoc / brainstorm / review / cua_gui / vision_cua / minimax_h3 / batch_api / qa）与当前 7 桶健康度、冷却状态、Colab CCU 和 API 赠金余额，推荐最合适的账号通道与工位。',
    inputSchema: {
      type: 'object',
      properties: {
        machineId: { type: 'string', description: '可选：执行工位 ID（如 office-a / office-b / office-c / office-d / home-main / hub-macmini，留空默认使用当前调用工位）' },
        taskType: { type: 'string', description: '任务类型。image、video 使用 Flow；batch_video、comic_drama、minimax_h3 使用 Colab；music 使用 Flow Music。其他类型包括 research、longdoc、coding、heavy_coding、review、cua_gui、vision_cua、batch_api。' },
        roleId: { type: 'string', description: '可选：关联的角色 ID，如 art-director, lead-coder, research-strategist, qa-auditor' },
        preferChannel: { type: 'string', enum: ['antigravity', 'gemini-web', 'codex', 'flow', 'colab', 'flow-music'], description: '可选：强制优先的通道类型' },
        excludeBuckets: { type: 'array', items: { type: 'string' }, description: '可选：排除的桶 ID 列表' }
      }
    }
  },
  {
    name: 'careydock_lease_acquire',
    description: '申请某个账号通道的防抢号租约锁，防止多台办公室电脑并发刷同一个订阅账号。',
    inputSchema: {
      type: 'object',
      required: ['bucketId', 'machineId'],
      properties: {
        bucketId: { type: 'string', description: '额度桶 ID，如 acc1-agy, acc2-agy, acc3-agy, gpt-codex' },
        machineId: { type: 'string', description: '当前机器 ID，如 office-a, office-b, office-c, office-d, home-main' },
        taskSummary: { type: 'string', description: '正在执行的简短任务说明' },
        ttlMinutes: { type: 'number', description: '租约自动释放时长（分钟），默认 30' }
      }
    }
  },
  {
    name: 'careydock_lease_release',
    description: '任务结束后释放某个账号通道的防抢号租约锁。',
    inputSchema: {
      type: 'object',
      required: ['bucketId'],
      properties: {
        bucketId: { type: 'string' },
        machineId: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_quota_log',
    description: '记录某次任务对指定额度桶的估算消耗（用于实时更新水位瓶和 14 天 GPT 降级分析）。',
    inputSchema: {
      type: 'object',
      required: ['bucketId'],
      properties: {
        bucketId: { type: 'string' },
        units: { type: 'number', description: '本次消耗估算百分比点数（轻任务 1~2，常规 3~5，重度 8~15）' },
        machineId: { type: 'string' },
        note: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_quota_calibrate',
    description: '手动校准某个额度桶的真实剩余百分比（0-100），并可选择清除限流冷却状态。',
    inputSchema: {
      type: 'object',
      required: ['bucketId', 'remainingPct'],
      properties: {
        bucketId: { type: 'string' },
        remainingPct: { type: 'number' },
        clearCooldown: { type: 'boolean' }
      }
    }
  },
  {
    name: 'careydock_quota_cooldown',
    description: '当某个账号触发 429 或额度耗尽时，立刻标记冷却倒计时并通知全局黑板自动切换备用号。',
    inputSchema: {
      type: 'object',
      required: ['bucketId'],
      properties: {
        bucketId: { type: 'string' },
        minutes: { type: 'number', description: '冷却分钟数，默认 60' },
        reason: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_roles_list',
    description: '列出全局 AI 角色库、每个角色当前绑定的账号桶、以及沉淀的经验条数。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'careydock_role_get',
    description: '读取指定 AI 角色的完整编译 Prompt（含基础设定 + 不可违背红线 + 最新实战经验记忆）。',
    inputSchema: {
      type: 'object',
      required: ['roleId'],
      properties: {
        roleId: { type: 'string', description: '例如 art-director, lead-coder, research-strategist, qa-auditor' }
      }
    }
  },
  {
    name: 'careydock_role_learn',
    description: '将项目推进中新总结的踩坑经验、审美规范或工程技巧沉淀进角色记忆，全 7 台设备共享并自动同步上云。',
    inputSchema: {
      type: 'object',
      required: ['roleId', 'lesson'],
      properties: {
        roleId: { type: 'string' },
        lesson: { type: 'string', description: '要永久记住的一条核心经验或规范' },
        project: { type: 'string', description: '所属项目名，默认 global' },
        author: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_role_swap',
    description: '一键互换两个角色绑定的账号通道（换角色任务不换机器账号，完整保留各自经验记忆），或将某角色改绑到指定桶。',
    inputSchema: {
      type: 'object',
      required: ['roleIdA'],
      properties: {
        roleIdA: { type: 'string', description: '角色 A ID' },
        roleIdB: { type: 'string', description: '可选：要与之互换的角色 B ID' },
        targetBucketId: { type: 'string', description: '若不传 roleIdB，则将角色 A 改绑到此桶 ID' },
        reason: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_blackboard_post',
    description: '向跨端交接黑板发布一条进度/交接单，方便另一台电脑或另一个账号零损耗接手工作。',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary'],
      properties: {
        project: { type: 'string' },
        fromMachine: { type: 'string' },
        fromBucket: { type: 'string' },
        roleId: { type: 'string' },
        kind: { type: 'string', enum: ['handoff', 'decision', 'review', 'alert'] },
        title: { type: 'string' },
        summary: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } }
      }
    }
  },
  {
    name: 'careydock_blackboard_read',
    description: '读取跨端交接黑板上的最新记录（含其他工位交接单和 Gemini 消费端回传的研究结论）。',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        limit: { type: 'number' }
      }
    }
  },
  {
    name:'careydock_gemini_result',
    description:'按派单编号等待原任务结果，最长 40 秒。等待期间勿重发或打开网页重复提交。',
    inputSchema:{type:'object',required:['jobId'],properties:{jobId:{type:'string'}}}
  },
  {
    name: 'careydock_dispatch_gemini_web',
    description:
      '文案、长文、方案和审稿必须优先调用此工具。仅本机同账号，自动提交 Gemini 网页并等回传。若返回处理中，调用 careydock_gemini_result 等待同一编号，禁止重发。',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        machineId: { type: 'string', description: '可选：执行工位 ID（留空默认使用当前调用工位）' },
        targetBucketId: { type: 'string', description: '可选：当前工位对应的 Gemini 消费端桶 ID（acc1-gem / acc2-gem / acc3-gem / acc4-gem）；留空自动使用当前工位绑定账号' },
        roleId: { type: 'string', description: '可选：套用哪个角色卡，默认 research-strategist' },
        project: { type: 'string' },
        title: { type: 'string' },
        prompt: { type: 'string', description: '要交给 Gemini 消费端完成的具体任务描述' },
        driveHint: { type: 'string', description: '可选：提示 Gemini 通过 @Google Drive 读取哪个云端路径' }
      }
    }
  },
  {
    name: 'careydock_asset_update',
    description: '更新 3 个 Google AI Pro 账号的 Flow 视频(1000)、Flow Music(10000)、Colab(200 CCU)、AI Studio 月度 API 赠金($10)、Google Cloud $300 赠金与 5TB Drive，以及 ChatGPT 每月订阅等额 OpenAI API 赠金台账。',
    inputSchema: {
      type: 'object',
      required: ['accountId'],
      properties: {
        accountId: { type: 'string', description: '账号标识（如 pro-2 / pro-1 / pro-3 / chatgpt）' },
        flowCreditsRemaining: { type: 'number' },
        flowCreditsMonthly: { type: 'number' },
        flowResetDay: { type: 'number' },
        flowMusicRemaining: { type: 'number' },
        flowMusicMonthly: { type: 'number' },
        colabUnitsRemaining: { type: 'number' },
        colabUnitsMonthly: { type: 'number' },
        colabResetDay: { type: 'number' },
        apiCreditRemaining: { type: 'number' },
        apiCreditMonthly: { type: 'number' },
        apiCreditFixedCost: { type: 'number' },
        apiCreditFixedNote: { type: 'string' },
        gcpTrialRemaining: { type: 'number', description: 'Google Cloud $300 新号赠金剩余美元' },
        gcpTrialTotal: { type: 'number', description: 'Google Cloud 赠金总额（默认 300）' },
        subscriptionPriceUsd: { type: 'number', description: 'ChatGPT 月订阅金额美元（与每月 OpenAI API 赠金一致）' },
        driveUsedGb: { type: 'number' },
        driveTotalGb: { type: 'number' },
        notes: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_drive_sync',
    description: '立刻导出安全 JSON/Markdown 快照，并可选通过 rclone 触发 L1（核心快照）/ L2（指定项目）/ L3（外出笔记本展示包）同步至 Google Drive。',
    inputSchema: {
      type: 'object',
      properties: {
        tier: { type: 'string', enum: ['L1', 'L2', 'L3'], description: '同步层级，默认 L1' },
        remote: { type: 'string', description: '可选：rclone remote 名称，如 gdrive-pro-2' },
        projectId: { type: 'string', description: 'L2 时必填的项目目录名' },
        dryRun: { type: 'boolean', description: '仅演练不真实上传' }
      }
    }
  },
  {
    name: 'careydock_gembridge_status',
    description: '查看集成在 CareyDock 中的 GemBridge 网页端代码接管引擎状态（运行状态、HTTPS /mcp 地址、Tailscale Funnel 状态、写入是否冻结、MCP Hub 注册数与快照数）。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'careydock_gembridge_pair',
    description: '一键生成 2 分钟有效的一次性 8 位 OAuth 配对码（XXXX-XXXX），供 Gemini 网页端 / Claude 网页端安全接入本机远程 /mcp（如引擎未启动将自动拉起）。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'careydock_gembridge_control',
    description: '控制 GemBridge 引擎：启停（start/stop）、紧急冻结/恢复网页端写入（pause/resume，返回 423 Locked）、同步注册 CareyDock MCP 到 Hub（sync_mcp）、激活 Tailscale Funnel（funnel）或运行环境体检（doctor）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'pause', 'resume', 'sync_mcp', 'funnel', 'doctor'] },
        workspace: { type: 'string', description: '可选：start 时指定暴露的本地代码仓路径' }
      }
    }
  },
  {
    name: 'careydock_workflow_blueprints',
    description: '列出 CareyDock 全部固定业务分类流水线模板及每阶段固定智能体分工；传入 description 时自动识别最匹配业务分类。',
    inputSchema: {
      type: 'object',
      properties: {
        description: { type: 'string', description: '可选：项目简述，自动分类并推荐对应流水线蓝图' }
      }
    }
  },
  {
    name: 'careydock_workflow_start',
    description: '新建项目并自动启动 CareyDock 固定智能体分工流水线：自动分类、自动建立本地项目目录、按当前额度固定绑定每阶段智能体与账号通道，并输出分工总表等待用户认可。',
    inputSchema: {
      type: 'object',
      required: ['projectName'],
      properties: {
        machineId: { type: 'string', description: '可选：执行工位 ID（留空默认使用当前调用工位）' },
        projectName: { type: 'string', description: '项目名称' },
        brief: { type: 'string', description: '项目需求简报' },
        blueprintId: { type: 'string', description: '可选：显式指定蓝图 ID（留空自动分类）' },
        projectDir: { type: 'string', description: '可选：自定义本地项目绝对路径' },
        autoApprovePlan: { type: 'boolean', description: '可选：是否跳过分工认可直接激活第 1 步，默认 false' }
      }
    }
  },
  {
    name: 'careydock_workflow_status',
    description: '查看当前活跃流水线项目进度、每阶段智能体分工、确认版素材进度以及明确的「下一步该做什么」。',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '可选：工作流实例 ID；留空返回最新活跃项目' },
        listAll: { type: 'boolean', description: '可选：true 时返回全部项目列表' }
      }
    }
  },
  {
    name: 'careydock_workflow_approve_plan',
    description: '用户认可大致分工后调用：锁定固定分工并立即激活第 1 步，返回第 1 步执行包（目标 URL、账号隔离配置与完整提示词）。',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '可选：工作流实例 ID' }
      }
    }
  },
  {
    name: 'careydock_workflow_update_shots',
    description: '文字方案确认后，动态更新第 2 步 Google Flow 的 KV 主视觉与空间效果图抽卡清单及精准提示词。',
    inputSchema: {
      type: 'object',
      required: ['shots'],
      properties: {
        runId: { type: 'string' },
        shots: {
          type: 'array',
          items: {
            type: 'object',
            required: ['slotId', 'title', 'prompt'],
            properties: {
              slotId: { type: 'string' },
              title: { type: 'string' },
              prompt: { type: 'string' },
              aspectRatio: { type: 'string' },
              required: { type: 'boolean' }
            }
          }
        }
      }
    }
  },
  {
    name: 'careydock_workflow_save_asset',
    description: 'Flow 多轮抽卡过程中保存确认版素材：支持自动抓取 Downloads 最新图片规范重命名归档到项目「确认版/」文件夹，并返回下一张待抽卡镜头提示词。',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        slotId: { type: 'string' },
        title: { type: 'string' },
        sourcePath: { type: 'string' },
        fromLatestDownload: { type: 'boolean' },
        prompt: { type: 'string' },
        note: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_workflow_advance',
    description: '当前阶段产物已出且用户认可时调用：自动保存阶段产出、写回黑板交接单、推进到下一阶段并返回下一阶段自动打开 URL 与提示词包。',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        outputContent: { type: 'string' },
        outputFiles: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_workbench_draft',
    description: '将用户安排的今日工作按 CareyDock 7 机主号、11 角色与实时额度生成「待确认分工草案」并推送到 T3 工作台（/workbench），返回分工表等待用户确认。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '可选：YYYY-MM-DD，默认今天' },
        rawBrief: { type: 'string', description: '用户原始工作安排文本（支持多行或编号列表）' },
        items: {
          type: 'array',
          description: '可选：AI 已拆解好的结构化任务数组；若省略则由中枢自动解析 rawBrief',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              machineId: { type: 'string', description: 'office-b / office-a / office-c / office-d / home-main / hub-macmini' },
              accountId: { type: 'string' },
              roleId: { type: 'string' },
              channel: { type: 'string' },
              slot: { type: 'string', enum: ['morning', 'afternoon', 'buffer', 'overnight'] },
              priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
              estimatedMins: { type: 'number' },
              deliverablePath: { type: 'string' },
              overnightApproved: { type: 'boolean' },
              overnightPrompt: { type: 'string' },
              aiReason: { type: 'string' }
            }
          }
        },
        defaultMachineId: { type: 'string', description: '可选：默认优先分配到的电脑机位' },
        replaceExisting: { type: 'boolean', description: '默认 true 替换当天草案；传 false 追加到当天任务列表' },
        autoConfirm: { type: 'boolean', description: '默认 false（必须等用户确认）；仅在用户明确直接确认时可传 true' }
      }
    }
  },
  {
    name: 'careydock_workbench_confirm',
    description: '用户确认分工草案后正式上墙激活今日工作台，自动写入黑板并进入 09:00/12:00/13:00/17:00/18:00 节奏提醒。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '可选：YYYY-MM-DD，默认今天' },
        note: { type: 'string', description: '可选：确认备注' }
      }
    }
  },
  {
    name: 'careydock_workbench_status',
    description: '读取 CareyDock 工作台某天某台电脑（或全部电脑）的分工清单、完成进度、剩余未完成数、5 大节奏节点与夜班 AI 续跑队列。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '可选：YYYY-MM-DD，默认今天' },
        machineId: { type: 'string', description: '可选：office-b / office-a / office-c / office-d / home-main / all，默认 all' }
      }
    }
  },
  {
    name: 'careydock_workbench_update_task',
    description: '更新工作台单条任务的进度、状态、机位、时段、备注、产物路径或「18:00 后允许 AI 续跑」开关。',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: {
        date: { type: 'string' },
        taskId: { type: 'string' },
        patch: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            description: { type: 'string' },
            machineId: { type: 'string' },
            accountId: { type: 'string' },
            roleId: { type: 'string' },
            slot: { type: 'string', enum: ['morning', 'afternoon', 'buffer', 'overnight'] },
            priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
            status: { type: 'string', enum: ['pending', 'in_progress', 'delayed', 'cancelled', 'blocked', 'done', 'overnight_queued', 'overnight_running'] },
            progressPct: { type: 'number' },
            deliverablePath: { type: 'string' },
            overnightApproved: { type: 'boolean' },
            overnightPrompt: { type: 'string' },
            notes: { type: 'string' }
          }
        }
      }
    }
  },
  {
    name: 'careydock_workbench_checkpoint',
    description: '执行 09:00（开工定节奏）/ 12:00（午间巡检）/ 13:00（下午开工）/ 17:00（未完成盘点）/ 18:00（下班 AI 接力）节点巡检并生成提醒报告与 18:00 授权夜班队列。',
    inputSchema: {
      type: 'object',
      properties: {
        checkpoint: { type: 'string', enum: ['09:00', '12:00', '13:00', '17:00', '18:00'], description: '时间节点，留空则自动匹配当前时段' },
        date: { type: 'string' },
        machineId: { type: 'string', description: '指定要巡检的电脑机位（如 office-b）或 all' },
        source: { type: 'string', description: '触发来源，如 t3-schedule / manual' },
        sendToast: { type: 'boolean', description: '是否同时弹本机 Windows 轻提示，默认 true' }
      }
    }
  },
  {
    name: 'careydock_workbench_evening_control',
    description: '控制 18:00 下班交接状态机：记录「人工今天加班延迟夜班（defer_overtime）」「下班口令唤醒（wake_offwork）」「确认转入全自动（start_auto）」「撞 5h 限额等待到点续跑（pause_for_quota_reset）」「夜班完成（finish_auto）」或查询当前状态（status）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'ask_1800', 'defer_overtime', 'wake_offwork', 'start_auto', 'pause_for_quota_reset', 'finish_auto', 'skip_tonight']
        },
        date: { type: 'string' },
        machineId: { type: 'string' },
        resumeAt: { type: 'string', description: 'pause_for_quota_reset 时的 ISO 预计恢复时间' },
        habitSummary: { type: 'string', description: '本次从上下文提炼的工作习惯与风格约束摘要' },
        nextSteps: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_incident_record',
    description: '记录单机某资源（antigravity-5h/antigravity-weekly/gemini-web/codex/flow/flow-music/colab/api）耗尽、429、被拦截或人工手动换号事件，自动落盘本机 JSONL 并汇总到本周调优周报。',
    inputSchema: {
      type: 'object',
      required: ['resourceType'],
      properties: {
        machineId: { type: 'string', description: '工位 ID，留空默认当前工位' },
        accountId: { type: 'string', description: '账号 ID，如 pro-2 / pro-1 / pro-3 / chatgpt' },
        bucketId: { type: 'string' },
        resourceType: { type: 'string', description: 'antigravity-5h / antigravity-weekly / gemini-web-5h / gemini-web-weekly / codex / flow / flow-music / colab / api-credit' },
        remainingBefore: { type: 'number' },
        taskId: { type: 'string' },
        taskTitle: { type: 'string' },
        businessLine: { type: 'string' },
        trigger: { type: 'string', enum: ['auto_low', 'auto_429', 'auto_blocked', 'auto_overnight_pause', 'manual_switch'] },
        manualAction: { type: 'string', description: '人工调整方案，如：改走Gemini网页端 / 手动切账号 / 延后至重置后' },
        switchedToAccount: { type: 'string' },
        impactMinutes: { type: 'number' },
        note: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_incident_weekly_review',
    description: '生成四工位本周资源水位与缺额调优周报（含下周账号/排班调整建议并自动导出 Markdown 快照）。',
    inputSchema: {
      type: 'object',
      properties: {
        weekKey: { type: 'string', description: '可选：ISO 周号如 2026-W50，默认本周' }
      }
    }
  },
  {
    name: 'careydock_workbench_overnight_run',
    description: '在 18:00 夜班经人工确认转入全自动后，按优先级（P0→P1→P2）串行拉起本机下一个已授权夜班任务（自带防休眠体检与 5h 限额保护）。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string' },
        machineId: { type: 'string' },
        habitSummary: { type: 'string', description: '本对话既有风格与口径约束摘要' }
      }
    }
  },
  {
    name: 'careydock_workbench_audit_deliverables',
    description: '巡检本机桌面任务目录实际产出文件，找出已有产物但尚未回写进度的任务。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string' },
        machineId: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_video_plan_options',
    description: '【视频开拍前必调】根据时长、是否含说话/中文对白、是否连续多集系列，自动分流（≤90s无说话→Flow；含说话/多集→Colab MiniMax H3 / Wan+Qwen-S2V / MAGI-2 API桥接）并输出带各平台优劣势的决策弹窗选项，供 T3 ask_question 询问负责人拍板。',
    inputSchema: {
      type: 'object',
      properties: {
        machineId: { type: 'string' },
        title: { type: 'string', description: '视频项目/任务名称' },
        durationSec: { type: 'number', description: '预计总时长（秒）' },
        hasSpeech: { type: 'boolean', description: '是否含人物说话/口播/对白' },
        isChineseSpeech: { type: 'boolean', description: '是否含中文说话/配音口型' },
        isMultiEpisode: { type: 'boolean', description: '是否为连续多集长系列（如漫剧/短剧）' },
        style: { type: 'string', description: '可选：画面风格描述' }
      }
    }
  },
  {
    name: 'careydock_image_route_or_fallback',
    description: '图片生成双级自动路由与兜底：默认优先走本工位对应账号的 Google Flow；如 flowBlocked=true 或额度不足/限流，传 executeFallback=true 与 prompt 可直接后台调用本机 CLI 最新 GPT Image 2.6（gpt-image-2.6-sunburst / flare）出图并返回本地路径。',
    inputSchema: {
      type: 'object',
      properties: {
        machineId: { type: 'string' },
        flowBlocked: { type: 'boolean', description: 'Flow 是否额度不足或临时限流' },
        executeFallback: { type: 'boolean', description: 'true 时立即后台执行本机 GPT Image 2.6 CLI 出图' },
        prompt: { type: 'string', description: 'executeFallback=true 时的生图提示词' },
        outDir: { type: 'string', description: '图片保存目录' },
        fast: { type: 'boolean', description: 'true 使用 gpt-image-2.6-flare 极速出图，默认 gpt-image-2.6-sunburst 高精出图' },
        size: { type: 'string', description: '如 1536x1024 / 1024x1024 / 1024x1536' },
        quality: { type: 'string', enum: ['low', 'medium', 'high'] },
        n: { type: 'number' },
        reason: { type: 'string' }
      }
    }
  },
  {
    name: 'careydock_colab_dispatch',
    description: '经负责人弹窗确认视频引擎后，将视频队列任务派发至当前账号（pro-2 / pro-1 / pro-3 / pro-4）的 Colab 多引擎工作流（minimax_h3 / wan_qwen_s2v / magi2_api），自动生成任务 JSON 并同步到对应账号 Drive 队列。',
    inputSchema: {
      type: 'object',
      required: ['engine', 'prompt'],
      properties: {
        accountId: { type: 'string', description: 'pro-2 / pro-1 / pro-3 / pro-4' },
        engine: { type: 'string', enum: ['minimax_h3', 'wan_qwen_s2v', 'magi2_api'] },
        title: { type: 'string' },
        prompt: { type: 'string' },
        dialogue: { type: 'string', description: 'wan_qwen_s2v 时的中文口播/对白文案' },
        durationSec: { type: 'number' },
        confirmExternalApi: { type: 'boolean', description: '仅 magi2_api 需要用户显式确认外部 API 计费时传 true' }
      }
    }
  },
  {
    name: 'careydock_coding_cli_run',
    description: '【编程默认通道】调用本机 Codex CLI（默认 gpt-6.3-astra · reasoning_effort=high）在后台完成代码编写、重构、调试或自动化脚本，结果直接回传 T3 由反重力审核，省下反重力额度。',
    inputSchema: {
      type: 'object',
      required: ['cwd', 'prompt'],
      properties: {
        cwd: { type: 'string', description: '目标代码项目绝对路径' },
        prompt: { type: 'string', description: '给 GPT 6.3 Astra High 的明确编程任务指令与验收标准' },
        model: { type: 'string', description: '默认 gpt-6.3-astra' },
        effort: { type: 'string', enum: ['low', 'medium', 'high'], description: '默认 high' },
        sandbox: { type: 'string', enum: ['read-only', 'workspace-write', 'danger-full-access'], description: '默认 workspace-write' }
      }
    }
  }
];

export async function handleMcpJsonRpc(payload, actions, syncRunner, gembridge = null, workflowEngine = null, workbench = null, callerMachineId = null, local = false) {
  const { jsonrpc = '2.0', id, method, params = {} } = payload || {};

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null; // notification requires no JSON-RPC response body
  }

  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

  try {
    if (method === 'initialize') {
      return ok({
        protocolVersion: params.protocolVersion || '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'careydock-hub', version: '1.0.0' }
      });
    }

    if (method === 'ping') {
      return ok({});
    }

    if (method === 'tools/list') {
      return ok({ tools: MCP_TOOLS });
    }

    if (method === 'tools/call') {
      const toolName = params.name;
      const args = params.arguments || {};
      if (['careydock_route_pick', 'careydock_workflow_start', 'careydock_dispatch_gemini_web', 'careydock_incident_record', 'careydock_video_plan_options', 'careydock_image_route_or_fallback'].includes(params.name)) {
        args.machineId ||= callerMachineId;
      }
      let data;

      switch (toolName) {
        case 'careydock_relay_message':
          if(!local||!actions.relay)throw Error('仅支持本机 T3 的自动转发。');
          data=await actions.relay.forward(args.messageId);
          break;
        case 'careydock_control_policy':
          data=controlPolicy(actions.store.getState(),callerMachineId||actions.machineId);
          break;
        case 'careydock_status':
          data = actions.getOverview();
          break;
        case 'careydock_route_pick':
          data = actions.pickRoute(args);
          break;
        case 'careydock_lease_acquire':
          data = actions.acquireLease(args);
          break;
        case 'careydock_lease_release':
          data = actions.releaseLease(args);
          break;
        case 'careydock_quota_log':
          data = actions.logUsage(args);
          break;
        case 'careydock_quota_calibrate':
          data = actions.calibrateQuota(args);
          break;
        case 'careydock_quota_cooldown':
          data = actions.markCooldown(args);
          break;
        case 'careydock_roles_list':
          data = actions.listRoles();
          break;
        case 'careydock_role_get':
          data = actions.getRole(args.roleId);
          break;
        case 'careydock_role_learn':
          data = actions.learnRoleMemory(args);
          break;
        case 'careydock_role_swap':
          data = actions.swapRoles(args);
          break;
        case 'careydock_blackboard_post':
          data = actions.postBlackboard(args);
          break;
        case 'careydock_blackboard_read':
          data = actions.readBlackboard(args);
          break;
        case 'careydock_dispatch_gemini_web':
          if(!local||!actions.webWorker)throw Error('请在对应工位的本机 T3 中派单。');
          data=await actions.webWorker.wait(actions.webWorker.submit(args));
          break;
        case 'careydock_gemini_result':
          if(!local||!actions.webWorker)throw Error('请在原工位核对。');
          data=await actions.webWorker.wait(args.jobId);
          break;
        case 'careydock_asset_update':
          data = actions.updateAsset(args);
          break;
        case 'careydock_drive_sync':
          data = await syncRunner.runSync(args);
          break;
        case 'careydock_gembridge_status':
          if (!gembridge) throw new Error('GemBridge 管理器未初始化');
          data = await gembridge.getStatus();
          break;
        case 'careydock_gembridge_pair':
          if (!gembridge) throw new Error('GemBridge 管理器未初始化');
          data = await gembridge.createPairingCode();
          break;
        case 'careydock_gembridge_control': {
          if (!gembridge) throw new Error('GemBridge 管理器未初始化');
          const act = String(args.action || '');
          if (act === 'start') data = await gembridge.start({ workspace: args.workspace });
          else if (act === 'stop') data = await gembridge.stop();
          else if (act === 'pause') data = await gembridge.setWritesPaused(true);
          else if (act === 'resume') data = await gembridge.setWritesPaused(false);
          else if (act === 'sync_mcp') data = gembridge.ensureCareyDockMcpRegistered();
          else if (act === 'funnel') data = await gembridge.tryEnableTailscaleFunnel(gembridge.getPort());
          else if (act === 'doctor') data = await gembridge.runDoctor({ live: false });
          else throw new Error(`不支持的操作: ${act}`);
          break;
        }
        case 'careydock_workflow_blueprints':
          if (!workflowEngine) throw new Error('WorkflowEngine 未初始化');
          data = workflowEngine.getBlueprints(args.description || null);
          break;
        case 'careydock_workflow_start':
          if (!workflowEngine) throw new Error('WorkflowEngine 未初始化');
          data = workflowEngine.startWorkflow(args,local);
          break;
        case 'careydock_workflow_status':
          if (!workflowEngine) throw new Error('WorkflowEngine 未初始化');
          data = args.listAll ? workflowEngine.listWorkflows() : workflowEngine.getWorkflow(args.runId || null);
          break;
        case 'careydock_workflow_approve_plan':
          if (!workflowEngine) throw new Error('WorkflowEngine 未初始化');
          data = workflowEngine.approvePlan(args,local);
          break;
        case 'careydock_workflow_update_shots':
          if (!workflowEngine) throw new Error('WorkflowEngine 未初始化');
          data = workflowEngine.updateShotPlan(args);
          break;
        case 'careydock_workflow_save_asset':
          if (!workflowEngine) throw new Error('WorkflowEngine 未初始化');
          data = workflowEngine.saveConfirmedAsset(args);
          break;
        case 'careydock_workflow_advance':
          if (!workflowEngine) throw new Error('WorkflowEngine 未初始化');
          data = workflowEngine.advanceStage(args,local);
          break;
        case 'careydock_workbench_draft':
          if (!workbench) throw new Error('工作台引擎未初始化');
          data = workbench.draftPlan(args);
          break;
        case 'careydock_workbench_confirm':
          if (!workbench) throw new Error('工作台引擎未初始化');
          data = workbench.confirmPlan(args);
          break;
        case 'careydock_workbench_status':
          if (!workbench) throw new Error('工作台引擎未初始化');
          data = workbench.getOverview(args);
          break;
        case 'careydock_workbench_update_task':
          if (!workbench) throw new Error('工作台引擎未初始化');
          data = workbench.updateTask(args);
          break;
        case 'careydock_workbench_checkpoint':
          if (!workbench) throw new Error('工作台引擎未初始化');
          data = workbench.runCheckpoint(args);
          break;
        case 'careydock_workbench_evening_control':
          if (!workbench) throw new Error('工作台引擎未初始化');
          data = workbench.controlEveningHandoff(args);
          break;
        case 'careydock_incident_record':
          data = actions.recordQuotaIncident(args);
          break;
        case 'careydock_incident_weekly_review':
          data = actions.generateWeeklyQuotaReview(args);
          break;
        case 'careydock_workbench_overnight_run':
          if (!workbench) throw new Error('工作台引擎未初始化');
          if(!local)throw Error('请在本机安排夜班。');
          data = await workbench.runOvernightQueue(args);
          break;
        case 'careydock_workbench_audit_deliverables':
          if (!workbench) throw new Error('工作台引擎未初始化');
          data = workbench.auditDeliverables(args);
          break;
        case 'careydock_video_plan_options':
          data = actions.getVideoDecisionOptions(args);
          break;
        case 'careydock_image_route_or_fallback': {
          const route = actions.getImageRoute(args);
          if (!args.executeFallback) {
            data = route;
            break;
          }
          const rootDir = actions.store?.rootDir || path.resolve(process.cwd());
          const script = path.join(rootDir, '_scripts', 'generate-image-cli.mjs');
          const cliArgs = [script, '--prompt', String(args.prompt || '')];
          if (args.outDir) cliArgs.push('--out', String(args.outDir));
          if (args.fast) cliArgs.push('--fast');
          if (args.size) cliArgs.push('--size', String(args.size));
          if (args.quality) cliArgs.push('--quality', String(args.quality));
          if (args.n) cliArgs.push('--n', String(args.n));
          if (args.reason) cliArgs.push('--reason', String(args.reason));
          if (args.machineId) cliArgs.push('--machine', String(args.machineId));
          try {
            const { stdout } = await execFileAsync(process.execPath, cliArgs, { windowsHide: true, timeout: 210000, maxBuffer: 8 * 1024 * 1024 });
            data = { route, fallbackExecution: JSON.parse(stdout) };
          } catch (e) {
            let parsed = null;
            try { parsed = JSON.parse(e.stdout || ''); } catch {}
            data = { route, fallbackExecution: parsed || { ok: false, error: String(e.stderr || e.message || e) } };
          }
          break;
        }
        case 'careydock_colab_dispatch': {
          const rootDir = actions.store?.rootDir || path.resolve(process.cwd());
          const script = path.join(rootDir, '_scripts', 'colab-video', 'colab_dispatch.mjs');
          const cliArgs = [
            script,
            '--account', String(args.accountId || 'pro-2'),
            '--engine', String(args.engine || 'minimax_h3'),
            '--title', String(args.title || 'video-job'),
            '--prompt', String(args.prompt || ''),
            '--duration', String(args.durationSec || 15),
          ];
          if (args.dialogue) cliArgs.push('--dialogue', String(args.dialogue));
          if (args.confirmExternalApi === true) cliArgs.push('--confirm-external-api');
          const { stdout } = await execFileAsync(process.execPath, cliArgs, { windowsHide: true, timeout: 60000 });
          data = JSON.parse(stdout);
          break;
        }
        case 'careydock_coding_cli_run': {
          const rootDir = actions.store?.rootDir || path.resolve(process.cwd());
          const script = path.join(rootDir, '_scripts', 'run-codex-coding.mjs');
          const cliArgs = [
            script,
            '--cwd', String(args.cwd || rootDir),
            '--prompt', String(args.prompt || ''),
            '--model', String(args.model || 'gpt-6.3-astra'),
            '--effort', String(args.effort || 'high'),
            '--sandbox', String(args.sandbox || 'workspace-write'),
            '--machine', String(callerMachineId || 'office-b'),
          ];
          try {
            const { stdout } = await execFileAsync(process.execPath, cliArgs, { windowsHide: true, timeout: 620000, maxBuffer: 16 * 1024 * 1024 });
            data = JSON.parse(stdout);
          } catch (e) {
            let parsed = null;
            try { parsed = JSON.parse(e.stdout || ''); } catch {}
            data = parsed || { ok: false, error: String(e.stderr || e.message || e) };
          }
          break;
        }
        default:
          return fail(-32601, `Unknown tool: ${toolName}`);
      }

      return ok({
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      });
    }

    return fail(-32601, `Method not found: ${method}`);
  } catch (err) {
    if (method === 'tools/call') {
      return ok({
        isError: true,
        content: [{ type: 'text', text: String(err.message || err) }]
      });
    }
    return fail(-32603, String(err.message || err));
  }
}
