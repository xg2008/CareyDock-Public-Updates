import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MEDIA_CHANNELS, mediaChannel, pickMediaAccount } from './media-routing.mjs';
import { webHandoffInstructions } from './web-handoff.mjs';
import {
  WORKFLOW_BLUEPRINTS,
  classifyWorkflowBlueprint,
  getBlueprintById,
  summarizeBlueprints
} from './workflow-blueprints.mjs';

function uid(prefix) {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function sanitizeFileName(name, fallback = 'untitled') {
  const cleaned = String(name || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned.slice(0, 64) || fallback;
}

const IMAGE_VIDEO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.mov', '.webm']);

export class WorkflowEngine {
  constructor(store, actions, rootDir) {
    this.store = store;
    this.actions = actions;
    this.rootDir = rootDir;
  }

  getBlueprints(description = null) {
    const blueprints = summarizeBlueprints();
    if (description) {
      const classified = classifyWorkflowBlueprint(description);
      return {
        recommended: {
          blueprintId: classified.blueprint.id,
          name: classified.blueprint.name,
          shortName: classified.blueprint.shortName,
          confidence: classified.confidence,
          matchedKeywords: classified.matchedKeywords
        },
        blueprints
      };
    }
    return { blueprints };
  }

  _pickBestAccountForStage(state, stageDef, role, machineId) {
    const channel = stageDef.preferredChannel;

    // Media runs on the assigned workstation account.
    if (MEDIA_CHANNELS[channel]) {
      const route = pickMediaAccount(state, channel, { machineId });
      if (route) return { ...route, reason: `${route.accountId} · ${channel} 台账余额 ${route.remaining}` };
      return { accountId: null, bucketId: null, machineId, channel, reason: '待核验可用额度和账号' };
    }

    // Standard channel routing via OmniActions.pickRoute
    const taskTypeByChannel = {
      'gemini-web': 'brainstorm',
      codex: 'heavy_coding',
      antigravity: 'coding'
    };
    const route = this.actions.pickRoute({
      taskType: taskTypeByChannel[channel] || 'coding',
      roleId: role?.id || stageDef.roleId,
      machineId,
      preferChannel: channel === 'gemini-web' || channel === 'codex' || channel === 'antigravity' ? channel : null
    });
    const rec = route?.recommended;
    if (rec?.bucket) {
      return {
        accountId: rec.bucket.accountId,
        bucketId: rec.bucket.id,
        machineId: machineId || rec.bucket.homeMachineId,
        channel: rec.bucket.channel,
        remainingPct: rec.bucket.remainingPct,
        reason: (rec.reasons || []).join('；') || `剩余 ${rec.bucket.remainingPct}%`
      };
    }

    return {
      accountId: null,
      bucketId: null,
      machineId,
      channel: channel || 'gemini-web',
      reason: '待核验当前工位可用额度和账号'
    };
  }

  _resolveProjectDir(projectName, customDir = null) {
    if (customDir && String(customDir).trim()) {
      return path.resolve(String(customDir).trim());
    }
    const safeName = sanitizeFileName(projectName, `project-${Date.now()}`);
    const desktopDir = path.join(os.homedir(), 'Desktop');
    if (fs.existsSync(desktopDir)) {
      return path.join(desktopDir, safeName);
    }
    return path.join(this.rootDir, 'projects', safeName);
  }

  _scaffoldProjectDirs(projectDir, blueprint, run) {
    fs.mkdirSync(projectDir, { recursive: true });
    for (const rel of blueprint.defaultDirs || []) {
      fs.mkdirSync(path.join(projectDir, rel), { recursive: true });
    }
    const manifestPath = path.join(projectDir, '.careydock.json');
    if (!fs.existsSync(manifestPath)) {
      const manifest = {
        projectId: sanitizeFileName(run.projectName, run.id),
        workflowRunId: run.id,
        blueprintId: blueprint.id,
        businessLine: blueprint.businessLine,
        title: run.projectName,
        ownerMachine: 'office-b',
        driveRemote: 'gdrive-pro-2',
        syncTier: 'L2',
        showcaseIncluded: true,
        showcasePaths: ['showcase/**', '03-提案PPT/**', '02-视觉KV与效果图/确认版/**'],
        primaryRoles: [...new Set(run.stages.map((s) => s.roleId))]
      };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    }
    this._writeLocalWorkflowMirror(run);
  }

  _writeLocalWorkflowMirror(run) {
    if (!run || !run.projectDir) return;
    try {
      fs.mkdirSync(run.projectDir, { recursive: true });
      const stateFile = path.join(run.projectDir, 'workflow-state.json');
      fs.writeFileSync(stateFile, JSON.stringify(run, null, 2), 'utf8');
    } catch {
      // ignore if directory is read-only or moved
    }
  }

  _buildShotPlan(blueprint, run) {
    const flowStage = blueprint.stages.find((s) => s.executionMode === 'flow-batch-gacha');
    if (!flowStage || !Array.isArray(flowStage.defaultShots)) return [];
    return flowStage.defaultShots.map((sh) => ({
      slotId: sh.slotId,
      title: sh.title,
      required: sh.required !== false,
      aspectRatio: sh.aspectRatio || '16:9',
      prompt: typeof sh.promptTemplate === 'function' ? sh.promptTemplate(run) : sh.prompt || '',
      status: 'pending',
      confirmedVersions: [],
      latestSavedPath: null
    }));
  }

  _compileStageExecutionPacket(state, run, stageIdx = null) {
    const blueprint = getBlueprintById(run.blueprintId) || WORKFLOW_BLUEPRINTS[0];
    const idx = stageIdx !== null && stageIdx !== undefined ? stageIdx : run.currentStageIndex;
    const stageState = run.stages[idx];
    const definition = blueprint.stages[idx];
    if (!stageState || !definition) return null;
    const stageDef = {
      ...definition,
      preferredChannel: stageState.preferredChannel ?? definition.preferredChannel,
      targetUrl: stageState.targetUrl ?? definition.targetUrl,
      targetPlatformName: stageState.targetPlatformName ?? definition.targetPlatformName,
    };

    const role = (state.roles || []).find((r) => r.id === stageState.roleId) || null;
    const activeShot =
      stageDef.executionMode === 'flow-batch-gacha'
        ? (run.shotPlan || [])[run.activeShotIndex || 0] || (run.shotPlan || [])[0] || null
        : null;

    const prompt = stageDef.buildPrompt({ run, role, activeShot, stageState });

    let agentInstructions = '';
    if (!stageState.assignedAccount) {
      agentInstructions = '该工位的账号或额度待核验。暂停，等待用户处理后继续。';
    } else if (stageDef.preferredChannel === 'colab') {
      agentInstructions = [
        webHandoffInstructions('colab', stageState.assignedAccount),
        `1. 打开 ${stageDef.targetUrl}，核对分配账号 ${stageState.assignedAccount || '尚未分配'} 和 Colab CCU。`,
        '2. 在项目目录按集和镜头落盘输入清单；在已配置的视频 Notebook 里先做小批次试跑。无可用 Notebook、额度不足或账号不符时，停在准备阶段。',
        '3. 将已完成镜头与失败镜头分别记录，支持从失败镜头续跑，完成后归档交付。'
      ].join('\n');
    } else if (stageDef.executionMode === 'web-autofill' || stageDef.executionMode === 'flow-batch-gacha') {
      agentInstructions = [
        webHandoffInstructions(stageDef.preferredChannel, stageState.assignedAccount),
        stageDef.executionMode === 'flow-batch-gacha'
          ? `当前素材位 ${activeShot?.slotId || 'KV-01'}。用户确认候选后调用 careydock_workflow_save_asset({ runId: "${run.id}", slotId: "${activeShot?.slotId || 'KV-01'}", sourcePath: "<该候选的明确文件路径>" })，再继续下一张。全部确认后调用 careydock_workflow_advance。`
          : `用户认可成品后调用 careydock_workflow_advance({ runId: "${run.id}", outputContent: "<产出全文>" }) 保存并推进。 `
      ].join('\n');
    } else {
      agentInstructions = [
        `1. 当前阶段由本地智能体角色「${stageState.roleName}」（通道：${stageState.assignedBucketId}）在项目目录 ${run.projectDir} 内直接执行。`,
        `2. 完成后调用 careydock_workflow_advance({ runId: "${run.id}", outputContent: "<交付摘要>" }) 归档并完结本阶段。`
      ].join('\n');
    }

    return {
      runId: run.id,
      projectName: run.projectName,
      projectDir: run.projectDir,
      stageIndex: idx,
      stageNumber: idx + 1,
      totalStages: run.stages.length,
      stageId: stageState.id,
      stageTitle: stageState.title,
      roleId: stageState.roleId,
      roleName: stageState.roleName,
      roleBadge: stageState.roleBadge,
      executionMode: stageDef.executionMode,
      preferredChannel: stageDef.preferredChannel,
      assignedAccount: stageState.assignedAccount,
      assignedBucketId: stageState.assignedBucketId,
      assignedMachineId: stageState.assignedMachineId,
      targetPlatformName: stageDef.targetPlatformName,
      targetUrl: stageDef.targetUrl,
      outputDir: path.join(run.projectDir, stageDef.outputDir || ''),
      outputFile: stageDef.outputFile ? path.join(run.projectDir, stageDef.outputFile) : null,
      gateDescription: stageDef.gateDescription,
      activeShot,
      shotProgress:
        stageDef.executionMode === 'flow-batch-gacha'
          ? this._computeShotProgress(run)
          : null,
      compiledPrompt: prompt,
      agentInstructions
    };
  }

  _computeShotProgress(run) {
    const shots = run.shotPlan || [];
    const required = shots.filter((s) => s.required !== false);
    const confirmedRequired = required.filter((s) => s.status === 'confirmed').length;
    const confirmedTotal = shots.filter((s) => s.status === 'confirmed').length;
    return {
      totalShots: shots.length,
      requiredShots: required.length,
      confirmedTotal,
      confirmedRequired,
      allRequiredConfirmed: required.length > 0 && confirmedRequired >= required.length
    };
  }

  _buildNextAction(state, run) {
    if (!run) return null;
    if (run.status === 'completed') {
      return {
        phase: 'completed',
        headline: `项目「${run.projectName}」已全部完成`,
        detail: `所有阶段产物已保存至 ${run.projectDir}，可执行 Drive 备份或新建下一个项目。`,
        actionType: 'none'
      };
    }
    if (run.status === 'awaiting_plan_approval') {
      const first = run.stages[0];
      return {
        phase: 'awaiting_plan_approval',
        headline: '等待你认可智能体分工方案',
        detail: `确认后将自动启动第 1 步「${first?.title}」，打开 ${first?.targetPlatformName} 并填入提示词。`,
        actionType: 'approve_plan',
        nextButtonLabel: '认可分工并启动第 1 步'
      };
    }

    const cur = run.stages[run.currentStageIndex];
    if (!cur) return null;

    if (cur.executionMode === 'flow-batch-gacha') {
      const prog = this._computeShotProgress(run);
      const activeShot = (run.shotPlan || [])[run.activeShotIndex || 0] || null;
      if (prog.allRequiredConfirmed) {
        const nextStage = run.stages[run.currentStageIndex + 1];
        return {
          phase: 'ready_to_advance',
          headline: `全部关键视觉图已确认（${prog.confirmedRequired}/${prog.requiredShots}）`,
          detail: nextStage
            ? `下一步：自动弹出 ${nextStage.targetPlatformName}，填入提示词进入「${nextStage.title}」`
            : '可以收尾归档当前项目',
          actionType: 'advance_stage',
          nextButtonLabel: nextStage ? `进入下一步：${nextStage.title}` : '完成项目',
          targetUrl: cur.targetUrl,
          assignedAccount: cur.assignedAccount
        };
      }
      return {
        phase: 'flow_gacha',
        headline: `第 ${run.currentStageIndex + 1}/${run.stages.length} 步：Flow 抽卡 [${activeShot?.slotId || 'KV-01'}] ${activeShot?.title || ''}`,
        detail: `已确认 ${prog.confirmedRequired}/${prog.requiredShots} 张必备图。在 Flow 抽到满意图后点击下载，再点「保存确认版」自动归档并切下一张！`,
        actionType: 'flow_gacha',
        nextButtonLabel: '打开 Flow 并抽当前镜头',
        targetUrl: cur.targetUrl,
        assignedAccount: cur.assignedAccount,
        activeShot
      };
    }

    if (cur.executionMode === 'web-autofill') {
      const nextStage = run.stages[run.currentStageIndex + 1];
      return {
        phase: 'web_autofill',
        headline: `第 ${run.currentStageIndex + 1}/${run.stages.length} 步：${cur.title}（${cur.roleName}）`,
        detail: `由 ${cur.assignedAccount} 打开 ${cur.targetPlatformName} 自动填入提示词。产出认可后将自动进入${nextStage ? `「${nextStage.title}」` : '项目收尾'}。`,
        actionType: 'web_autofill',
        nextButtonLabel: `打开 ${cur.targetPlatformName}`,
        targetUrl: cur.targetUrl,
        assignedAccount: cur.assignedAccount
      };
    }

    return {
      phase: 'agent_local',
      headline: `第 ${run.currentStageIndex + 1}/${run.stages.length} 步：${cur.title}（${cur.roleName}）`,
      detail: cur.gateDescription,
      actionType: 'agent_local',
      nextButtonLabel: '执行并确认完成'
    };
  }

  _enrichRun(state, run) {
    const currentPacket =
      run.status === 'running' ? this._compileStageExecutionPacket(state, run, run.currentStageIndex) : null;
    return {
      ...run,
      shotProgress: this._computeShotProgress(run),
      nextAction: this._buildNextAction(state, run),
      currentExecutionPacket: currentPacket
    };
  }

  startWorkflow({
    projectName,
    brief = '',
    blueprintId = null,
    projectDir = null,
    autoApprovePlan = false,
    machineId = this.actions.machineId
  },local=false) {
    if (!projectName || !String(projectName).trim()) {
      throw new Error('请提供项目名称 projectName');
    }

    const cleanName = String(projectName).trim();
    const cleanBrief = String(brief || '').trim();
    const classification = classifyWorkflowBlueprint(`${cleanName} ${cleanBrief}`, blueprintId);
    const blueprint = classification.blueprint;
    const resolvedDir = this._resolveProjectDir(cleanName, projectDir);
    const now = new Date().toISOString();

    const created = this.store.mutate((s) => {
      if (!Array.isArray(s.workflows)) s.workflows = [];
      const isBatch = mediaChannel(null, `${projectName} ${brief || ''}`) === 'colab';
      const stages = blueprint.stages.map((definition) => {
        const st = definition.id === 'ip-video' && isBatch
          ? { ...definition, preferredChannel: 'colab', targetUrl: MEDIA_CHANNELS.colab.url, targetPlatformName: 'Colab 批量视频' }
          : definition;
        const role = (s.roles || []).find((r) => r.id === st.roleId) || null;
        const assignment = this._pickBestAccountForStage(s, st, role, machineId);
        return {
          id: st.id,
          index: st.index,
          title: st.title,
          roleId: st.roleId,
          roleName: role ? role.name : st.roleId,
          roleBadge: role ? role.badge : st.roleId,
          secondaryRoleIds: st.secondaryRoleIds || [],
          executionMode: st.executionMode,
          preferredChannel: st.preferredChannel,
          targetPlatformName: st.targetPlatformName,
          targetUrl: st.targetUrl,
          outputDir: st.outputDir,
          outputFile: st.outputFile || null,
          gateDescription: st.gateDescription,
          assignedAccount: assignment.accountId,
          assignedBucketId: assignment.bucketId,
          assignedMachineId: assignment.machineId,
          assignmentReason: assignment.reason,
          status: 'pending',
          startedAt: null,
          completedAt: null
        };
      });

      const run = {
        id: uid('wf'),
        projectName: cleanName,
        brief: cleanBrief,
        blueprintId: blueprint.id,
        blueprintName: blueprint.name,
        blueprintShortName: blueprint.shortName,
        businessLine: blueprint.businessLine,
        classificationConfidence: classification.confidence,
        matchedKeywords: classification.matchedKeywords,
        projectDir: resolvedDir,
        status: autoApprovePlan ? 'running' : 'awaiting_plan_approval',
        currentStageIndex: 0,
        activeShotIndex: 0,
        stages,
        shotPlan: [],
        confirmedAssets: [],
        stageOutputs: {},
        createdAt: now,
        updatedAt: now,
        completedAt: null
      };

      run.shotPlan = this._buildShotPlan(blueprint, run);
      if (autoApprovePlan && run.stages[0]) {
        run.stages[0].status = 'active';
        run.stages[0].startedAt = now;
      }

      s.workflows.unshift(run);
      if (s.workflows.length > 50) s.workflows.length = 50;

      s.blackboard.unshift({
        id: uid('bb'),
        timestamp: now,
        project: cleanName,
        fromMachine: 'hub',
        fromBucket: run.stages[0]?.assignedBucketId || null,
        roleId: run.stages[0]?.roleId || null,
        kind: 'decision',
        title: `新建自动化流水线：${cleanName}（${blueprint.shortName}）`,
        summary: `已自动分类为「${blueprint.shortName}」并固定 ${stages.length} 个阶段智能体分工：${stages.map((x) => `${x.index}.${x.title}(${x.roleBadge}@${x.assignedAccount})`).join(' → ')}`,
        files: [resolvedDir],
        status: 'open'
      });

      return run;
    }, 'workflow_updated');

    this._scaffoldProjectDirs(resolvedDir, blueprint, created);
    if(local&&autoApprovePlan&&created.stages[0]?.preferredChannel==='gemini-web'){
      this.enqueueApprovedWeb(created);
    }
    const enriched = this._enrichRun(this.store.getState(), created);

    const divisionMarkdown = [
      `### 项目已建档并自动分配固定智能体分工`,
      `- **项目名称**：${created.projectName}`,
      `- **自动归类**：${blueprint.name}`,
      `- **本地工作目录**：\`${created.projectDir}\``,
      '',
      '| 阶段 | 工作内容 | 固定负责智能体 | 分配账号/通道 | 执行界面 | 确认门禁 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- |',
      ...created.stages.map(
        (st) =>
          `| 第 ${st.index} 步 | ${st.title} | **${st.roleName}** (\`${st.roleId}\`) | \`${st.assignedAccount}\` (${st.assignedBucketId}) | ${st.targetPlatformName} | ${st.gateDescription} |`
      )
    ].join('\n');

    return {
      run: enriched,
      divisionMarkdown,
      executionPacket: autoApprovePlan ? enriched.currentExecutionPacket : null
    };
  }

  listWorkflows({ includeCompleted = true } = {}) {
    const state = this.store.getState();
    const list = (state.workflows || []).filter((w) => (includeCompleted ? true : w.status !== 'completed'));
    return list.map((w) => this._enrichRun(state, w));
  }

  getWorkflow(runId = null) {
    const state = this.store.getState();
    const list = state.workflows || [];
    if (!runId) {
      const active = list.find((w) => w.status !== 'completed') || list[0] || null;
      return active ? this._enrichRun(state, active) : null;
    }
    const found = list.find((w) => w.id === runId);
    if (!found) throw new Error(`未找到工作流项目: ${runId}`);
    return this._enrichRun(state, found);
  }

  enqueueApprovedWeb(run){
    const stage=run.stages[run.currentStageIndex];
    if(!this.actions.webWorker||stage?.preferredChannel!=='gemini-web'||!stage.assignedAccount||stage.assignedMachineId!==this.actions.machineId)return;
    const state=this.store.getState();
    const packet=this._compileStageExecutionPacket(state,run,run.currentStageIndex);
    if(!packet?.compiledPrompt)return;
    const job=this.store.mutate(s=>{
      const j={id:uid('gemjob'),workflowId:run.id,stageIndex:run.currentStageIndex,createdAt:new Date().toISOString(),
        targetBucketId:stage.assignedBucketId,targetAccountId:stage.assignedAccount,targetMachineId:stage.assignedMachineId,
        roleId:stage.roleId,project:run.projectName,title:run.projectName+' · '+stage.title,
        prompt:packet.compiledPrompt,fullPayload:packet.compiledPrompt,status:'scheduling',response:null};
      s.geminiWebQueue.unshift(j);return j;
    },'gemini_web_updated');
    return this.actions.webWorker.schedule(job);
  }

  approvePlan({ runId = null } = {},local=false) {
    const now = new Date().toISOString();
    const updated = this.store.mutate((s) => {
      const list = s.workflows || [];
      const run = runId
        ? list.find((w) => w.id === runId)
        : list.find((w) => w.status === 'awaiting_plan_approval') || list[0];
      if (!run||run.status!=='awaiting_plan_approval') throw new Error('当前没有待认可分工的流水线项目');

      run.status = 'running';
      run.currentStageIndex = 0;
      run.updatedAt = now;
      if (run.stages[0]) {
        run.stages[0].status = 'active';
        run.stages[0].startedAt = run.stages[0].startedAt || now;
      }

      return run;
    }, 'workflow_updated');

    if(local)this.enqueueApprovedWeb(updated);
    this._writeLocalWorkflowMirror(updated);
    const state = this.store.getState();
    const enriched = this._enrichRun(state, updated);
    return {
      ok: true,
      run: enriched,
      executionPacket: enriched.currentExecutionPacket
    };
  }

  updateShotPlan({ runId = null, shots = [] }) {
    if (!Array.isArray(shots) || shots.length === 0) {
      throw new Error('shots 必须是非空数组');
    }
    const now = new Date().toISOString();
    const updated = this.store.mutate((s) => {
      const list = s.workflows || [];
      const run = runId ? list.find((w) => w.id === runId) : list.find((w) => w.status !== 'completed') || list[0];
      if (!run) throw new Error('未找到活跃工作流项目');

      const existingBySlot = new Map((run.shotPlan || []).map((sh) => [sh.slotId, sh]));
      run.shotPlan = shots.map((sh, idx) => {
        const slotId = sh.slotId || `SHOT-${String(idx + 1).padStart(2, '0')}`;
        const prev = existingBySlot.get(slotId);
        return {
          slotId,
          title: sh.title || prev?.title || `视觉镜头 ${idx + 1}`,
          required: sh.required !== false,
          aspectRatio: sh.aspectRatio || prev?.aspectRatio || '16:9',
          prompt: sh.prompt || prev?.prompt || '',
          status: prev?.status || 'pending',
          confirmedVersions: prev?.confirmedVersions || [],
          latestSavedPath: prev?.latestSavedPath || null
        };
      });
      if (run.activeShotIndex >= run.shotPlan.length) {
        run.activeShotIndex = 0;
      }
      run.updatedAt = now;
      return run;
    }, 'workflow_updated');

    this._writeLocalWorkflowMirror(updated);
    return this._enrichRun(this.store.getState(), updated);
  }

  selectActiveShot({ runId = null, slotId = null, shotIndex = null }) {
    const updated = this.store.mutate((s) => {
      const list = s.workflows || [];
      const run = runId ? list.find((w) => w.id === runId) : list.find((w) => w.status !== 'completed') || list[0];
      if (!run) throw new Error('未找到活跃工作流项目');
      if (slotId) {
        const idx = (run.shotPlan || []).findIndex((sh) => sh.slotId === slotId);
        if (idx >= 0) run.activeShotIndex = idx;
      } else if (Number.isInteger(shotIndex) && shotIndex >= 0 && shotIndex < (run.shotPlan || []).length) {
        run.activeShotIndex = shotIndex;
      }
      run.updatedAt = new Date().toISOString();
      return run;
    }, 'workflow_updated');

    this._writeLocalWorkflowMirror(updated);
    return this._enrichRun(this.store.getState(), updated);
  }

  _findLatestDownloadedMedia(alreadyArchivedSources = new Set()) {
    const candidateDirs = [
      path.join(os.homedir(), 'Downloads'),
      path.join(os.homedir(), 'Desktop')
    ].filter((d) => fs.existsSync(d));

    const found = [];
    for (const dir of candidateDirs) {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!IMAGE_VIDEO_EXTS.has(ext)) continue;
        const fullPath = path.join(dir, ent.name);
        if (alreadyArchivedSources.has(fullPath)) continue;
        try {
          const stat = fs.statSync(fullPath);
          // Only consider files modified within the last 6 hours when auto-picking Downloads
          if (Date.now() - stat.mtimeMs <= 6 * 3600 * 1000 && stat.size > 1024) {
            found.push({ fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
          }
        } catch {
          // ignore
        }
      }
    }
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return found[0] || null;
  }

  saveConfirmedAsset({
    runId = null,
    slotId = null,
    title = null,
    sourcePath = null,
    fromLatestDownload = false,
    prompt = null,
    note = ''
  }) {
    const preState = this.store.getState();
    const list = preState.workflows || [];
    const targetRun = runId
      ? list.find((w) => w.id === runId)
      : list.find((w) => w.status === 'running') || list[0];
    if (!targetRun) throw new Error('未找到活跃工作流项目');

    const curStage = targetRun.stages[targetRun.currentStageIndex] || targetRun.stages.find((st) => st.executionMode === 'flow-batch-gacha');
    const confirmDir = path.join(targetRun.projectDir, curStage?.outputDir || '02-视觉KV与效果图/确认版');
    fs.mkdirSync(confirmDir, { recursive: true });

    const shotIdx = slotId
      ? (targetRun.shotPlan || []).findIndex((sh) => sh.slotId === slotId)
      : targetRun.activeShotIndex || 0;
    const shot = shotIdx >= 0 ? targetRun.shotPlan[shotIdx] : null;
    const finalSlotId = slotId || shot?.slotId || `ASSET-${(targetRun.confirmedAssets?.length || 0) + 1}`;
    const finalTitle = title || shot?.title || finalSlotId;

    let resolvedSource = sourcePath && fs.existsSync(sourcePath) ? path.resolve(sourcePath) : null;
    if (!resolvedSource && fromLatestDownload) {
      const archivedSet = new Set(
        (targetRun.confirmedAssets || []).map((a) => a.sourcePath).filter(Boolean)
      );
      const latest = this._findLatestDownloadedMedia(archivedSet);
      if (latest) resolvedSource = latest.fullPath;
    }

    const versionNum = (shot?.confirmedVersions?.length || 0) + 1;
    const safeTitle = sanitizeFileName(finalTitle, 'visual');
    let savedPath = null;
    let savedFileName = null;

    if (resolvedSource && fs.existsSync(resolvedSource)) {
      const ext = path.extname(resolvedSource).toLowerCase() || '.png';
      savedFileName = `${finalSlotId}-${safeTitle}-v${versionNum}${ext}`;
      savedPath = path.join(confirmDir, savedFileName);
      fs.copyFileSync(resolvedSource, savedPath);
    } else {
      // Even without a file on disk, record a structured confirmation stub so progress never blocks
      savedFileName = `${finalSlotId}-${safeTitle}-v${versionNum}-确认记录.md`;
      savedPath = path.join(confirmDir, savedFileName);
      const stub = [
        `# 确认版素材记录：${finalSlotId} · ${finalTitle} (v${versionNum})`,
        `- 确认时间：${new Date().toISOString()}`,
        `- 说明：${note || '用户已确认本镜头视觉方向（未检测到待拷贝下载文件，如已下载请将原图放入本目录）'}`,
        `- 提示词：\n\`\`\`\n${prompt || shot?.prompt || ''}\n\`\`\``
      ].join('\n');
      fs.writeFileSync(savedPath, stub, 'utf8');
    }

    const now = new Date().toISOString();
    const assetEntry = {
      id: uid('asset'),
      slotId: finalSlotId,
      title: finalTitle,
      version: versionNum,
      savedFileName,
      savedPath,
      sourcePath: resolvedSource,
      copiedFromFile: Boolean(resolvedSource),
      prompt: prompt || shot?.prompt || '',
      note,
      status: 'confirmed',
      confirmedAt: now
    };

    const updated = this.store.mutate((s) => {
      const run = (s.workflows || []).find((w) => w.id === targetRun.id);
      if (!run) throw new Error('工作流已不存在');
      run.confirmedAssets = run.confirmedAssets || [];
      run.confirmedAssets.push(assetEntry);

      let targetShot = (run.shotPlan || []).find((sh) => sh.slotId === finalSlotId);
      if (!targetShot) {
        targetShot = {
          slotId: finalSlotId,
          title: finalTitle,
          required: true,
          aspectRatio: '16:9',
          prompt: assetEntry.prompt,
          status: 'confirmed',
          confirmedVersions: [],
          latestSavedPath: savedPath
        };
        run.shotPlan.push(targetShot);
      }
      targetShot.status = 'confirmed';
      targetShot.latestSavedPath = savedPath;
      targetShot.confirmedVersions = targetShot.confirmedVersions || [];
      targetShot.confirmedVersions.push({ version: versionNum, savedFileName, savedPath, confirmedAt: now });

      // Auto-select next unconfirmed shot
      const nextPendingIdx = (run.shotPlan || []).findIndex((sh) => sh.status !== 'confirmed');
      if (nextPendingIdx >= 0) {
        run.activeShotIndex = nextPendingIdx;
      }
      run.updatedAt = now;

      s.blackboard.unshift({
        id: uid('bb'),
        timestamp: now,
        project: run.projectName,
        fromMachine: 'hub',
        fromBucket: curStage?.assignedBucketId || 'acc2-gem',
        roleId: curStage?.roleId || 'art-director',
        kind: 'handoff',
        title: `确认版视觉图已自动保存：[${finalSlotId}] ${finalTitle} v${versionNum}`,
        summary: resolvedSource
          ? `已从 ${path.basename(resolvedSource)} 自动归档至 ${savedPath}`
          : `已登记确认记录至 ${savedPath}（提示：在 Flow 点击下载图片后再按一次保存即可归档原图）`,
        files: [savedPath],
        status: 'open'
      });

      return run;
    }, 'workflow_updated');

    this._writeLocalWorkflowMirror(updated);
    const enriched = this._enrichRun(this.store.getState(), updated);
    const nextShot = enriched.shotProgress.allRequiredConfirmed
      ? null
      : (enriched.shotPlan || [])[enriched.activeShotIndex] || null;

    return {
      ok: true,
      asset: assetEntry,
      copiedRealMedia: Boolean(resolvedSource),
      shotProgress: enriched.shotProgress,
      nextShot,
      readyForNextStage: enriched.shotProgress.allRequiredConfirmed,
      run: enriched
    };
  }

  advanceStage({ runId = null, outputContent = '', outputFiles = [], note = '' } = {},local=false) {
    const preState = this.store.getState();
    const list = preState.workflows || [];
    const targetRun = runId
      ? list.find((w) => w.id === runId)
      : list.find((w) => w.status === 'running') || list[0];
    if (!targetRun) throw new Error('当前没有进行中的流水线项目');
    if (targetRun.status === 'awaiting_plan_approval') {
      return this.approvePlan({ runId: targetRun.id },local);
    }
    if (targetRun.status === 'completed') {
      return { ok: true, alreadyCompleted: true, run: this._enrichRun(preState, targetRun), executionPacket: null };
    }

    const curIdx = targetRun.currentStageIndex;
    const curStage = targetRun.stages[curIdx];
    const now = new Date().toISOString();

    // Save confirmed text output to local project directory automatically
    let savedOutputPath = null;
    if (curStage && outputContent && String(outputContent).trim()) {
      const targetFile = curStage.outputFile
        ? path.join(targetRun.projectDir, curStage.outputFile)
        : path.join(targetRun.projectDir, curStage.outputDir || '', `${curStage.id}-确认版.md`);
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, String(outputContent), 'utf8');
      savedOutputPath = targetFile;
    }

    const updated = this.store.mutate((s) => {
      const run = (s.workflows || []).find((w) => w.id === targetRun.id);
      if (!run) throw new Error('工作流已不存在');

      const stage = run.stages[curIdx];
      stage.status = 'completed';
      stage.completedAt = now;
      run.stageOutputs = run.stageOutputs || {};
      run.stageOutputs[stage.id] = {
        completedAt: now,
        savedOutputPath,
        outputFiles: Array.isArray(outputFiles) ? outputFiles : [],
        note,
        content: String(outputContent || '').slice(0, 20000)
      };

      // Log light usage for tracking
      if (stage.assignedBucketId) {
        const b = (s.buckets || []).find((x) => x.id === stage.assignedBucketId);
        if (b) {
          b.totalCalls14d = (b.totalCalls14d || 0) + 1;
        }
      }

      const nextIdx = curIdx + 1;
      if (nextIdx < run.stages.length) {
        run.currentStageIndex = nextIdx;
        const nextStage = run.stages[nextIdx];
        nextStage.status = 'active';
        nextStage.startedAt = now;

        s.blackboard.unshift({
          id: uid('bb'),
          timestamp: now,
          project: run.projectName,
          fromMachine: 'hub',
          fromBucket: stage.assignedBucketId,
          roleId: stage.roleId,
          kind: 'handoff',
          title: `流水线推进：${stage.title} ✔ → 自动进入 ${nextStage.title}`,
          summary: `已完成「${stage.title}」${savedOutputPath ? `（已保存至 ${savedOutputPath}）` : ''}。下一棒自动交接给 ${nextStage.roleName}（${nextStage.assignedAccount} / ${nextStage.targetPlatformName}）。`,
          files: savedOutputPath ? [savedOutputPath] : [],
          status: 'open'
        });
      } else {
        run.status = 'completed';
        run.completedAt = now;
        s.blackboard.unshift({
          id: uid('bb'),
          timestamp: now,
          project: run.projectName,
          fromMachine: 'hub',
          fromBucket: stage.assignedBucketId,
          roleId: stage.roleId,
          kind: 'decision',
          title: `流水线全流程完工：${run.projectName}`,
          summary: `全部 ${run.stages.length} 个阶段已确认交付，项目产出位于 ${run.projectDir}。`,
          files: [run.projectDir],
          status: 'open'
        });
      }

      run.updatedAt = now;
      return run;
    }, 'workflow_updated');

    if(local&&updated.status==='running')this.enqueueApprovedWeb(updated);
    this._writeLocalWorkflowMirror(updated);
    const enriched = this._enrichRun(this.store.getState(), updated);
    return {
      ok: true,
      savedOutputPath,
      completedAll: updated.status === 'completed',
      run: enriched,
      executionPacket: enriched.currentExecutionPacket
    };
  }

  deleteWorkflow(runId) {
    return this.store.mutate((s) => {
      if (!Array.isArray(s.workflows)) s.workflows = [];
      const before = s.workflows.length;
      s.workflows = s.workflows.filter((w) => w.id !== runId);
      return { ok: true, removed: before - s.workflows.length };
    }, 'workflow_updated');
  }
}
