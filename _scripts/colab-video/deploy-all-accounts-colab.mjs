#!/usr/bin/env node
/**
 * CareyDock 4 账号统一 Colab 多引擎一键部署包生成器
 * 为全部 4 个 Google AI Pro 账号（pro-2 / pro-1 / pro-3 / pro-4）
 * 生成各自专属预配置 Notebook、队列目录结构与共享权重挂载指南；如本机 rclone 已绑定对应 Drive 远端，自动推送上云！
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const templateNbPath = path.join(__dirname, 'CareyDock_MultiEngine_Video_Worker.ipynb');
const outBase = path.join(rootDir, '_colab_deploy_pack');

const ACCOUNTS = [
  { accountId: 'pro-2', email: 'demo-pro-2@example.com', owner: '主控工作站 / 家里 / Mac mini（主权重盘）', remote: 'gdrive-pro-2', isMasterWeights: true },
  { accountId: 'pro-1', email: 'demo-pro-1@example.com', owner: '工位 A / 主控工作站', remote: 'gdrive-pro-1', isMasterWeights: false },
  { accountId: 'pro-3', email: 'demo-pro-3@example.com', owner: '工位 B / 主控工作站', remote: 'gdrive-pro-3', isMasterWeights: false },
  { accountId: 'pro-4', email: 'demo-pro-4@example.com', owner: '工位 C / 主控工作站', remote: 'gdrive-pro-4', isMasterWeights: false },
];

function detectRcloneRemotes() {
  const rcloneBin = fs.existsSync(path.join(rootDir, 'bin', 'rclone.exe'))
    ? path.join(rootDir, 'bin', 'rclone.exe')
    : 'rclone';
  try {
    const out = execFileSync(rcloneBin, ['listremotes'], { encoding: 'utf8', windowsHide: true, timeout: 6000 });
    return {
      bin: rcloneBin,
      remotes: new Set(out.split(/\r?\n/).map((s) => s.trim().replace(/:$/, '')).filter(Boolean)),
    };
  } catch {
    return { bin: null, remotes: new Set() };
  }
}

function main() {
  const rawNb = fs.readFileSync(templateNbPath, 'utf8');
  const { bin: rcloneBin, remotes } = detectRcloneRemotes();
  fs.mkdirSync(outBase, { recursive: true });
  const report = [];

  for (const acct of ACCOUNTS) {
    const dir = path.join(outBase, acct.accountId);
    for (const sub of ['queue', 'outputs', 'done', 'failed']) {
      fs.mkdirSync(path.join(dir, sub), { recursive: true });
    }
    const customizedNb = rawNb.replace(
      "os.environ.get('CAREYDOCK_ACCOUNT_ID', 'auto')",
      `os.environ.get('CAREYDOCK_ACCOUNT_ID', '${acct.accountId}')`
    );
    const nbName = `CareyDock_Video_Worker_${acct.accountId}.ipynb`;
    const nbPath = path.join(dir, nbName);
    fs.writeFileSync(nbPath, customizedNb, 'utf8');

    const guide = [
      `# ${acct.accountId} (${acct.email}) Colab 多引擎视频工坊部署说明`,
      '',
      `- **使用工位**：${acct.owner}`,
      `- **统一目录**：上传本文件夹至该账号 Google Drive 的 \`MyDrive/CareyDock_Colab/\``,
      `- **共享权重免重复下载**：${acct.isMasterWeights
        ? '本账号为 5TB 年付主盘：在 MyDrive 建 `CareyDock_Shared_Weights/`（放 `minimax_h3/` 与 `wan_s2v/` 权重），并共享只读权限给 `demo-pro-1@example.com`、`demo-pro-3@example.com`、`demo-pro-4@example.com`。'
        : '在 Google Drive「与我共享」中找到 `demo-pro-2@example.com` 共享的 `CareyDock_Shared_Weights` → 右键「添加快捷方式到云端硬盘（MyDrive）」，Notebook 将 0 秒软链权重，不占本账号空间、不重复下载！'}`,
      `- **启动方式**：用本账号打开 \`${nbName}\` → 选 L4 (24GB) 或 A100 GPU → 点「全部运行」；跑完队列自动 \`runtime.unassign()\` 停止计费。`,
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'README-部署指南.md'), guide + '\n', 'utf8');

    let syncedRemote = false;
    if (process.env.CAREYDOCK_SYNC==="1" && rcloneBin && remotes.has(acct.remote)) {
      try {
        execFileSync(rcloneBin, ['copy', dir, `${acct.remote}:CareyDock_Colab`, '--exclude', 'outputs/**', '--exclude', 'done/**'], {
          windowsHide: true,
          timeout: 60000,
        });
        syncedRemote = true;
      } catch {}
    }

    report.push({
      accountId: acct.accountId,
      email: acct.email,
      localPackDir: dir,
      notebook: nbPath,
      rcloneRemoteConfigured: remotes.has(acct.remote),
      syncedToDrive: syncedRemote,
    });
  }

  console.log(JSON.stringify({ ok: true, outBase, accounts: report }, null, 2));
}

main();
