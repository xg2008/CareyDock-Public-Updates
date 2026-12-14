#!/usr/bin/env node
/**
 * CareyDock 本机编程执行器：统一调用 Codex CLI (gpt-6.3-astra · reasoning_effort=high)
 * 让全部编程/开发/重构/调试工作走本机 GPT 5x Pro CLI，彻底省下 Antigravity 额度用于主控分配与审核。
 * 自动处理 Windows UTF-8 管道防乱码，并在完成后向 CareyDock Hub 回报用量。
 *
 * 用法：
 *   node run-codex-coding.mjs --cwd "C:\project" --prompt "实现..." [--model gpt-6.3-astra] [--effort high] [--sandbox workspace-write] [--out-file "..."]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function parseArgs(argv) {
  const args = {
    cwd: process.cwd(),
    prompt: '',
    model: 'gpt-6.3-astra',
    effort: 'high',
    sandbox: 'workspace-write',
    outFile: '',
    timeoutMs: 600000,
    hubUrl: process.env.CAREYDOCK_HUB_URL || 'http://127.0.0.1:4399',
    machine: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--cwd' && v) { args.cwd = v; i++; }
    else if (k === '--prompt' && v) { args.prompt = v; i++; }
    else if (k === '--prompt-file' && v) { args.prompt = fs.readFileSync(v, 'utf8').trim(); i++; }
    else if (k === '--model' && v) { args.model = v; i++; }
    else if (k === '--effort' && v) { args.effort = v; i++; }
    else if (k === '--sandbox' && v) { args.sandbox = v; i++; }
    else if (k === '--out-file' && v) { args.outFile = v; i++; }
    else if (k === '--timeout' && v) { args.timeoutMs = Math.max(30000, Number(v) || 600000); i++; }
    else if (k === '--machine' && v) { args.machine = v; i++; }
  }
  return args;
}

function resolveCodexBin() {
  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
        path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
        'codex.exe',
        'codex',
      ]
    : ['/opt/homebrew/bin/codex', '/usr/local/bin/codex', 'codex'];
  for (const c of candidates) {
    if (c.includes(path.sep)) {
      if (fs.existsSync(c)) return c;
    } else {
      return c;
    }
  }
  return 'codex';
}

async function reportUsage(hubUrl, machineId, note) {
  try {
    await fetch(`${hubUrl.replace(/\/$/, '')}/api/quotas/log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bucketId: 'gpt-codex',
        units: 2,
        machineId: machineId || undefined,
        note,
        source: 'codex-cli:gpt-6.3-astra-high',
      }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {}
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.prompt) {
    console.log(JSON.stringify({ ok: false, error: '缺少 --prompt 或 --prompt-file 参数' }));
    process.exit(1);
  }
  if (!fs.existsSync(args.cwd)) {
    fs.mkdirSync(args.cwd, { recursive: true });
  }
  const codexBin = resolveCodexBin();
  const outFile = args.outFile || path.join(os.tmpdir(), `careydock-codex-${Date.now()}.md`);
  const cliArgs = [
    'exec',
    '-m', args.model,
    '-c', `model_reasoning_effort="${args.effort}"`,
    '-C', args.cwd,
    '-s', args.sandbox,
    '--skip-git-repo-check',
    '-o', outFile,
    '-',
  ];

  const startedAt = Date.now();
  const runResult = await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(codexBin, cliArgs, {
      cwd: args.cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      resolve({ ok: false, code: -1, timedOut: true, stdout, stderr });
    }, args.timeoutMs);

    child.stdout?.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr?.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: -1, timedOut: false, stdout, stderr: String(err.message || err) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code: code ?? 0, timedOut: false, stdout, stderr });
    });

    child.stdin.write(args.prompt, 'utf8');
    child.stdin.end();
  });

  const lastMessage = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').trim() : '';
  await reportUsage(args.hubUrl, args.machine, `Codex CLI (${args.model} ${args.effort}) 编程任务`);

  console.log(JSON.stringify({
    ok: runResult.ok,
    code: runResult.code,
    timedOut: runResult.timedOut,
    durationMs: Date.now() - startedAt,
    model: args.model,
    effort: args.effort,
    cwd: args.cwd,
    outFile,
    lastMessage: lastMessage || runResult.stdout.trim(),
    stderr: runResult.stderr.trim().slice(-1500),
  }, null, 2));
  process.exit(runResult.ok ? 0 : 1);
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: String(err?.message || err) }));
  process.exit(1);
});
