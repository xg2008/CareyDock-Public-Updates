#!/usr/bin/env node
/**
 * CareyDock 图片双级自动兜底引擎（本机 CLI 后台调用 OpenAI GPT Image 最新版）
 * 当当前工位 Google Flow 额度不足、临时限流或需高精度中文排版时，由 T3/CareyDock 后台自动调用：
 *   - 默认高精模型：gpt-image-2.6-sunburst（支持自动平滑降级 gpt-image-1.5 -> gpt-image-1）
 *   - 极速抽卡模型：gpt-image-2.6-flare（--fast）
 *
 * 用法：
 *   node generate-image-cli.mjs --prompt "..." --out "C:\path\to\dir" [--model gpt-image-2.6-sunburst] [--fast] [--size 1536x1024] [--quality high] [--n 1] [--machine office-b] [--reason flow_quota_low]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function parseArgs(argv) {
  const args = {
    prompt: '',
    out: '',
    model: '',
    fast: false,
    size: '1536x1024',
    quality: 'high',
    n: 1,
    machine: '',
    account: 'shared-gpt-pro',
    reason: 'flow_fallback',
    hubUrl: process.env.CAREYDOCK_HUB_URL || 'http://127.0.0.1:4399',
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--fast') { args.fast = true; continue; }
    const v = argv[i + 1];
    if (k === '--prompt' && v !== undefined) { args.prompt = v; i++; }
    else if (k === '--prompt-file' && v !== undefined) { args.prompt = fs.readFileSync(v, 'utf8').trim(); i++; }
    else if (k === '--out' && v !== undefined) { args.out = v; i++; }
    else if (k === '--model' && v !== undefined) { args.model = v; i++; }
    else if (k === '--size' && v !== undefined) { args.size = v; i++; }
    else if (k === '--quality' && v !== undefined) { args.quality = v; i++; }
    else if (k === '--n' && v !== undefined) { args.n = Math.max(1, Math.min(4, Number(v) || 1)); i++; }
    else if (k === '--machine' && v !== undefined) { args.machine = v; i++; }
    else if (k === '--reason' && v !== undefined) { args.reason = v; i++; }
    else if (k === '--hub' && v !== undefined) { args.hubUrl = v; i++; }
  }
  return args;
}

function readLocalOpenAiKey() {
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim()) {
    return process.env.OPENAI_API_KEY.trim();
  }
  const keyFiles = [
    path.join(os.homedir(), '.careydock', 'openai-api.key'),
    path.join(os.homedir(), '.openai', 'api_key'),
  ];
  for (const f of keyFiles) {
    try {
      if (fs.existsSync(f)) {
        const val = fs.readFileSync(f, 'utf8').trim();
        if (val && val.length >= 20) return val;
      }
    } catch {}
  }
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', '[Environment]::GetEnvironmentVariable("OPENAI_API_KEY","User")'],
        { encoding: 'utf8', windowsHide: true, timeout: 3000 }
      ).trim();
      if (out && out.length >= 20) return out;
    } catch {}
  }
  return '';
}

async function reportFallbackIncident(hubUrl, payload) {
  try {
    await fetch(`${hubUrl.replace(/\/$/, '')}/api/incidents/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    });
  } catch {}
}

async function callOpenAiImages(apiKey, model, { prompt, size, quality, n }) {
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const body = { model, prompt, size, quality, n };
  const res = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: res.ok, status: res.status, json, text };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.prompt) {
    console.log(JSON.stringify({ ok: false, error: '缺少 --prompt 参数' }));
    process.exit(1);
  }

  const outDir = args.out
    ? (/\.(png|jpg|jpeg|webp)$/i.test(args.out) ? path.dirname(args.out) : args.out)
    : path.join(os.homedir(), 'Desktop', 'CareyDock-GPTImage-Outputs');
  const explicitFile = /\.(png|jpg|jpeg|webp)$/i.test(args.out) ? args.out : null;
  fs.mkdirSync(outDir, { recursive: true });

  const apiKey = readLocalOpenAiKey();
  if (!apiKey) {
    const result = {
      ok: false,
      needsUserAction: 'openai_api_key',
      recommendedModels: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'],
      setupHint: `未检测到本机 OPENAI_API_KEY。请将 GPT 5x Pro 附赠的 OpenAI API Key 保存至 ${path.join(os.homedir(), '.careydock', 'openai-api.key')}（或系统用户环境变量 OPENAI_API_KEY），配置一次后即可全自动后台调用 GPT Image 2.6 兜底生图。`,
      error: '缺少 OPENAI_API_KEY，无法后台调用 GPT Image 2.6 API',
    };
    console.log(JSON.stringify(result, null, 2));
    process.exit(2);
  }

  const preferred = args.model || (args.fast ? 'gpt-image-2.6-flare' : 'gpt-image-2.6-sunburst');
  const modelChain = [...new Set([
    preferred,
    args.fast ? 'gpt-image-2.6-sunburst' : 'gpt-image-2.6-flare',
    'gpt-image-1.5',
    'gpt-image-1',
  ])];

  let lastErr = null;
  let usedModel = null;
  let responseData = null;

  for (const model of modelChain) {
    const r = await callOpenAiImages(apiKey, model, {
      prompt: args.prompt,
      size: args.size,
      quality: args.quality,
      n: args.n,
    });
    if (r.ok && Array.isArray(r.json?.data) && r.json.data.length > 0) {
      usedModel = model;
      responseData = r.json.data;
      break;
    }
    const errMsg = r.json?.error?.message || r.text?.slice(0, 300) || `HTTP ${r.status}`;
    lastErr = `${model}: ${errMsg}`;
    // 仅当模型不存在/未开通时继续尝试下一兼容版本；鉴权/余额错误立即停止
    if (r.status === 401 || r.status === 402 || /insufficient_quota|invalid_api_key/i.test(errMsg)) {
      break;
    }
  }

  if (!responseData) {
    console.log(JSON.stringify({ ok: false, error: lastErr || 'GPT Image 调用失败', attemptedModels: modelChain }, null, 2));
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const savedFiles = [];
  for (let i = 0; i < responseData.length; i++) {
    const item = responseData[i];
    const targetPath = explicitFile && i === 0
      ? explicitFile
      : path.join(outDir, `gptimg_${stamp}_${String(i + 1).padStart(2, '0')}.png`);
    if (item.b64_json) {
      fs.writeFileSync(targetPath, Buffer.from(item.b64_json, 'base64'));
    } else if (item.url) {
      const imgRes = await fetch(item.url, { signal: AbortSignal.timeout(60000) });
      if (!imgRes.ok) throw new Error(`下载生成图片失败 HTTP ${imgRes.status}`);
      fs.writeFileSync(targetPath, Buffer.from(await imgRes.arrayBuffer()));
    } else {
      continue;
    }
    savedFiles.push(targetPath);
  }

  const manifestPath = path.join(outDir, `gptimg_${stamp}_manifest.json`);
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      createdAt: new Date().toISOString(),
      modelUsed: usedModel,
      size: args.size,
      quality: args.quality,
      reason: args.reason,
      prompt: args.prompt,
      files: savedFiles,
    }, null, 2) + '\n',
    'utf8'
  );

  await reportFallbackIncident(args.hubUrl, {
    machineId: args.machine || undefined,
    accountId: 'shared-gpt-pro',
    bucketId: 'gpt-codex',
    resourceType: 'flow-fallback-gpt-image',
    trigger: 'auto_fallback',
    manualAction: `Flow 兜底自动切换本机 CLI ${usedModel}（输出 ${savedFiles.length} 张）`,
    note: `${args.reason} · ${args.prompt.slice(0, 100)}`,
  });

  console.log(JSON.stringify({
    ok: true,
    modelUsed: usedModel,
    count: savedFiles.length,
    files: savedFiles,
    manifestPath,
    outDir,
  }, null, 2));
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: String(err?.message || err) }, null, 2));
  process.exit(1);
});
