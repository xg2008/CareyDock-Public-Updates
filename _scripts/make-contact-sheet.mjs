#!/usr/bin/env node
/**
 * CareyDock 带编号九宫格 Contact Sheet 生成脚本（批量审图 / 审片专用）
 *
 * 用法：
 *   node _scripts/make-contact-sheet.mjs <素材目录或视频文件> [输出路径.jpg] [--cols=3] [--tile=480] [--frames=9]
 *
 * 支持：
 *   1. 图片目录（.png/.jpg/.jpeg/.webp/.bmp）→ 自动按文件名排序、每格标注 #01/#02... 编号与短文件名，拼成多页或单张九宫格
 *   2. 视频目录（.mp4/.mov/.webm/.mkv）→ 每个视频自动抽中间关键帧，标注 #01 + 文件名拼成九宫格
 *   3. 单个视频文件 → 自动均匀抽取 N 帧（默认 9 帧）并标注时间点（#01 00:02）拼成九宫格
 *
 * 产出单张 contact-sheet.jpg，可直接一次性上传到同账号 Gemini 网页端做批量视觉质检，永不撞附件上限。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi']);

function parseArgs(argv) {
  const positional = [];
  const opts = { cols: 3, tileWidth: 480, tileHeight: 270, framesPerVideo: 9, maxPerSheet: 9 };
  for (const arg of argv) {
    if (arg.startsWith('--cols=')) opts.cols = Math.max(2, Math.min(5, Number(arg.slice(7)) || 3));
    else if (arg.startsWith('--tile=')) {
      const w = Math.max(240, Math.min(960, Number(arg.slice(7)) || 480));
      opts.tileWidth = w;
      opts.tileHeight = Math.round((w * 9) / 16);
    } else if (arg.startsWith('--frames=')) opts.framesPerVideo = Math.max(4, Math.min(16, Number(arg.slice(9)) || 9));
    else if (arg.startsWith('--max=')) opts.maxPerSheet = Math.max(4, Math.min(25, Number(arg.slice(6)) || 9));
    else positional.push(arg);
  }
  return { input: positional[0] || '', output: positional[1] || '', opts };
}

function findFfmpeg() {
  const candidates = ['ffmpeg', 'C:\\ffmpeg\\bin\\ffmpeg.exe', path.join(os.homedir(), 'scoop', 'shims', 'ffmpeg.exe')];
  for (const bin of candidates) {
    const r = spawnSync(bin, ['-version'], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0) return bin;
  }
  return null;
}

function findFfprobe(ffmpegBin) {
  if (ffmpegBin.toLowerCase().endsWith('ffmpeg.exe')) {
    const p = ffmpegBin.replace(/ffmpeg\.exe$/i, 'ffprobe.exe');
    if (fs.existsSync(p)) return p;
  }
  const r = spawnSync('ffprobe', ['-version'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? 'ffprobe' : null;
}

function getVideoDuration(ffprobeBin, videoPath) {
  if (!ffprobeBin) return 6;
  const r = spawnSync(
    ffprobeBin,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
    { encoding: 'utf8', windowsHide: true }
  );
  const val = parseFloat(String(r.stdout || '').trim());
  return Number.isFinite(val) && val > 0 ? val : 6;
}

function escapeDrawtext(text) {
  return String(text || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, '')
    .replace(/%/g, '\\%');
}

function findFontArg() {
  const winFonts = [
    'C\\:/Windows/Fonts/msyh.ttc',
    'C\\:/Windows/Fonts/simhei.ttf',
    'C\\:/Windows/Fonts/arial.ttf'
  ];
  for (const f of winFonts) {
    const real = f.replace('C\\:', 'C:');
    if (fs.existsSync(real)) return `:fontfile='${f}'`;
  }
  return '';
}

function formatSec(sec) {
  const s = Math.max(0, Math.round(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function runFfmpeg(ffmpegBin, args) {
  const r = spawnSync(ffmpegBin, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (r.status !== 0) {
    throw new Error(`ffmpeg 执行失败: ${r.stderr || r.stdout || `exit ${r.status}`}`);
  }
}

function prepareTile(ffmpegBin, srcImage, outTile, label, opts, fontArg) {
  const safeLabel = escapeDrawtext(label);
  const vf = [
    `scale=${opts.tileWidth}:${opts.tileHeight}:force_original_aspect_ratio=decrease`,
    `pad=${opts.tileWidth}:${opts.tileHeight}:(ow-iw)/2:(oh-ih)/2:color=#111827`,
    `drawbox=x=0:y=0:w=iw:h=34:color=black@0.72:t=fill`,
    `drawtext=text='${safeLabel}'${fontArg}:x=10:y=8:fontsize=18:fontcolor=white`
  ].join(',');
  runFfmpeg(ffmpegBin, ['-i', srcImage, '-vf', vf, '-frames:v', '1', '-q:v', '3', outTile]);
}

function stitchGrid(ffmpegBin, tileFiles, outPath, cols, opts) {
  const rows = Math.ceil(tileFiles.length / cols);
  const tmpDir = path.dirname(tileFiles[0]);
  const seqDir = path.join(tmpDir, `seq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(seqDir, { recursive: true });
  tileFiles.forEach((f, idx) => {
    fs.copyFileSync(f, path.join(seqDir, `t_${String(idx + 1).padStart(3, '0')}.jpg`));
  });
  runFfmpeg(ffmpegBin, [
    '-framerate', '1',
    '-i', path.join(seqDir, 't_%03d.jpg'),
    '-vf', `tile=${cols}x${rows}:padding=6:margin=8:color=#0b0f19`,
    '-frames:v', '1',
    '-q:v', '2',
    outPath
  ]);
}

function main() {
  const { input, output, opts } = parseArgs(process.argv.slice(2));
  if (!input) {
    console.error('用法: node make-contact-sheet.mjs <素材目录或视频文件> [输出路径.jpg] [--cols=3] [--tile=480] [--frames=9]');
    process.exit(1);
  }

  const resolvedInput = path.resolve(input);
  if (!fs.existsSync(resolvedInput)) {
    console.error(`输入路径不存在: ${resolvedInput}`);
    process.exit(1);
  }

  const ffmpegBin = findFfmpeg();
  if (!ffmpegBin) {
    console.error('未检测到 ffmpeg。请先安装（winget install Gyan.FFmpeg 或放入 C:\\ffmpeg\\bin\\ffmpeg.exe）后再运行。');
    process.exit(2);
  }
  const ffprobeBin = findFfprobe(ffmpegBin);
  const fontArg = findFontArg();
  const stat = fs.statSync(resolvedInput);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'careydock-cs-'));

  try {
    const entries = [];

    if (stat.isFile()) {
      const ext = path.extname(resolvedInput).toLowerCase();
      if (!VIDEO_EXTS.has(ext)) {
        throw new Error(`单文件模式仅支持视频文件（.mp4/.mov/.webm），当前为: ${ext}`);
      }
      const duration = getVideoDuration(ffprobeBin, resolvedInput);
      const count = opts.framesPerVideo;
      for (let i = 0; i < count; i++) {
        const ts = count === 1 ? duration / 2 : (duration * (i + 0.5)) / count;
        const rawFrame = path.join(tmpDir, `vf_${String(i + 1).padStart(2, '0')}.jpg`);
        runFfmpeg(ffmpegBin, ['-ss', ts.toFixed(2), '-i', resolvedInput, '-frames:v', '1', '-q:v', '3', rawFrame]);
        entries.push({ src: rawFrame, label: `#${String(i + 1).padStart(2, '0')} ${formatSec(ts)} ${path.basename(resolvedInput).slice(0, 22)}` });
      }
    } else {
      const files = fs
        .readdirSync(resolvedInput)
        .filter((name) => !name.startsWith('contact-sheet') && !name.startsWith('.'))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

      let seq = 0;
      for (const name of files) {
        const full = path.join(resolvedInput, name);
        if (!fs.statSync(full).isFile()) continue;
        const ext = path.extname(name).toLowerCase();
        if (IMAGE_EXTS.has(ext)) {
          seq += 1;
          entries.push({ src: full, label: `#${String(seq).padStart(2, '0')} ${name.slice(0, 28)}` });
        } else if (VIDEO_EXTS.has(ext)) {
          seq += 1;
          const duration = getVideoDuration(ffprobeBin, full);
          const rawFrame = path.join(tmpDir, `vd_${String(seq).padStart(3, '0')}.jpg`);
          runFfmpeg(ffmpegBin, ['-ss', (duration * 0.45).toFixed(2), '-i', full, '-frames:v', '1', '-q:v', '3', rawFrame]);
          entries.push({ src: rawFrame, label: `#${String(seq).padStart(2, '0')} [VID] ${name.slice(0, 22)}` });
        }
      }
    }

    if (entries.length === 0) {
      throw new Error(`在 ${resolvedInput} 中未找到可拼图的图片或视频文件`);
    }

    const preparedTiles = [];
    for (let i = 0; i < entries.length; i++) {
      const tilePath = path.join(tmpDir, `tile_${String(i + 1).padStart(3, '0')}.jpg`);
      prepareTile(ffmpegBin, entries[i].src, tilePath, entries[i].label, opts, fontArg);
      preparedTiles.push(tilePath);
    }

    const baseOut = output
      ? path.resolve(output)
      : stat.isFile()
        ? path.join(path.dirname(resolvedInput), `${path.parse(resolvedInput).name}-contact-sheet.jpg`)
        : path.join(resolvedInput, 'contact-sheet.jpg');

    const outputs = [];
    const perSheet = opts.maxPerSheet;
    const totalPages = Math.ceil(preparedTiles.length / perSheet);
    for (let p = 0; p < totalPages; p++) {
      const slice = preparedTiles.slice(p * perSheet, (p + 1) * perSheet);
      const outFile =
        totalPages === 1
          ? baseOut
          : baseOut.replace(/(\.[^.]+)$/, `-p${p + 1}$1`);
      stitchGrid(ffmpegBin, slice, outFile, opts.cols, opts);
      outputs.push(outFile);
    }

    console.log(JSON.stringify({ ok: true, count: entries.length, sheets: outputs }, null, 2));
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

main();
