#!/usr/bin/env node
/**
 * CareyDock 本机 Colab 视频任务自动派单器
 * 将经负责人弹窗确认后的视频任务（engine: minimax_h3 / wan_qwen_s2v / magi2_api）写入对应账号的队列，
 * 优先通过已挂载 Google Drive 本地盘或 rclone 自动投递到该账号 MyDrive/CareyDock_Colab/queue/，
 * 并返回可由本机 colab CLI 或隔离浏览器打开的 Notebook 信息。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

const REMOTE_BY_ACCOUNT = {
  'pro-2': 'gdrive-pro-2',
  'pro-1': 'gdrive-pro-1',
  'pro-3': 'gdrive-pro-3',
  'pro-4': 'gdrive-pro-4',
};

function parseArgs(argv) {
  const args = { account: 'pro-2', engine: 'minimax_h3', title: 'video-job', prompt: '', dialogue: '', duration: 15, shotsFile: '', confirmExternalApi: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--confirm-external-api') { args.confirmExternalApi = true; continue; }
    const v = argv[i + 1];
    if (k === '--account' && v) { args.account = v; i++; }
    else if (k === '--engine' && v) { args.engine = v; i++; }
    else if (k === '--title' && v) { args.title = v; i++; }
    else if (k === '--prompt' && v) { args.prompt = v; i++; }
    else if (k === '--dialogue' && v) { args.dialogue = v; i++; }
    else if (k === '--duration' && v) { args.duration = Number(v) || 15; i++; }
    else if (k === '--shots-file' && v) { args.shotsFile = v; i++; }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const id = `vid_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}_${crypto.randomBytes(2).toString('hex')}`;
  const shots = args.shotsFile && fs.existsSync(args.shotsFile)
    ? JSON.parse(fs.readFileSync(args.shotsFile, 'utf8'))
    : [{ id: 'shot_01', prompt: args.prompt, dialogue: args.dialogue, durationSec: args.duration }];

  const job = {
    id,
    createdAt: new Date().toISOString(),
    accountId: args.account,
    engine: args.engine,
    title: args.title,
    prompt: args.prompt,
    dialogue: args.dialogue,
    durationSec: args.duration,
    confirmExternalApi: args.confirmExternalApi,
    shots,
  };

  const localQueueDir = path.join(rootDir, '_colab_deploy_pack', args.account, 'queue');
  fs.mkdirSync(localQueueDir, { recursive: true });
  const localJobPath = path.join(localQueueDir, `${id}.json`);
  fs.writeFileSync(localJobPath, JSON.stringify(job, null, 2) + '\n', 'utf8');

  let uploadedViaRclone = false;
  const remote = REMOTE_BY_ACCOUNT[args.account];
  const rcloneBin = fs.existsSync(path.join(rootDir, 'bin', 'rclone.exe')) ? path.join(rootDir, 'bin', 'rclone.exe') : 'rclone';
  if (remote) {
    try {
      const remotes = execFileSync(rcloneBin, ['listremotes'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (remotes.split(/\r?\n/).some((r) => r.trim() === `${remote}:`)) {
        execFileSync(rcloneBin, ['copyto', localJobPath, `${remote}:CareyDock_Colab/queue/${id}.json`], { windowsHide: true, timeout: 30000 });
        uploadedViaRclone = true;
      }
    } catch {}
  }

  console.log(JSON.stringify({
    ok: true,
    jobId: id,
    accountId: args.account,
    engine: args.engine,
    localJobPath,
    uploadedViaRclone,
    notebookPath: path.join(rootDir, '_colab_deploy_pack', args.account, `CareyDock_Video_Worker_${args.account}.ipynb`),
    colabUrl: 'https://colab.research.google.com/',
  }, null, 2));
}

main();
