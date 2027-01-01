import fs from 'node:fs';
import path from 'node:path';
import { watch } from 'chokidar';
import { decodeAudio, resolveFfmpeg } from './ffmpeg.js';
import { analyzeAudio } from './analysis.js';
import { renderVideo } from './renderer.js';
import { findCover } from './cover.js';
import { readAudioTags, readEmbeddedCover, buildTrackInfo } from './metadata.js';

export const AUDIO_EXTS = ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wma', '.aif', '.aiff', '.wv', '.ape', '.mka'];

export function isSupportedAudio(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return AUDIO_EXTS.includes(ext);
}

export function listAudioFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && !d.name.startsWith('.') && isSupportedAudio(d.name))
    .map((d) => path.join(dir, d.name))
    .filter((p) => {
      try {
        return fs.statSync(p).size > 0;
      } catch {
        return false;
      }
    })
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
}

/** 为输入音频规划不冲突的 .mp4 输出文件名（按输出目录内去重，大小写不敏感） */
export function makeOutputPlanner() {
  const used = new Map(); // lower-case filename -> original
  const byInputBase = new Map();
  return {
    plan(inputPath) {
      const ext = path.extname(inputPath);
      const base = path.basename(inputPath, ext);
      const key = inputPath;
      if (byInputBase.has(key)) return byInputBase.get(key);
      const candidates = [`${base}.mp4`, `${base}.${ext.replace('.', '') || 'audio'}.mp4`];
      let chosen = null;
      for (const c of candidates) {
        if (!used.has(c.toLowerCase())) {
          chosen = c;
          break;
        }
      }
      if (!chosen) {
        let n = 2;
        while (used.has(`${base} (${n}).mp4`.toLowerCase())) n++;
        chosen = `${base} (${n}).mp4`;
      }
      used.set(chosen.toLowerCase(), key);
      byInputBase.set(key, chosen);
      return chosen;
    },
    forget(inputPath) {
      const name = byInputBase.get(inputPath);
      if (name) {
        used.delete(name.toLowerCase());
        byInputBase.delete(inputPath);
      }
    },
  };
}

/**
 * 处理单个音频文件。
 * @param {string} inputPath
 * @param {object} config 已校验配置（含 fonts、theme 对象）
 * @param {object} ctx { ffmpegPath, force, outputName, log, progress, index, total }
 */
export async function processAudioFile(inputPath, config, ctx = {}) {
  const { ffmpegPath = resolveFfmpeg().path, force = false, log = () => {}, progress = () => {} } = ctx;
  const abs = path.resolve(inputPath);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new Error(`找不到文件：${abs}`);
  }
  if (!stat.isFile()) throw new Error(`不是文件：${abs}`);
  if (stat.size === 0) throw new Error('文件大小为 0（可能仍在复制中）');

  const outputName = ctx.outputName || `${path.basename(abs, path.extname(abs))}.mp4`;
  const outputPath = path.join(config.outputDir, outputName);

  if (!force && config.skipExisting && fs.existsSync(outputPath)) {
    try {
      const ost = fs.statSync(outputPath);
      if (ost.size > 4096 && ost.mtimeMs >= stat.mtimeMs - 2) {
        return { status: 'skipped', inputPath: abs, outputPath, size: ost.size, reason: '输出视频已是最新' };
      }
    } catch {}
  }

  fs.mkdirSync(config.outputDir, { recursive: true });

  // 歌曲信息：内嵌标题 / 艺人优先，缺失时回退到文件名（网页上传传原始文件名，避免解析到临时 source.*）
  const tags = ctx.tags !== undefined ? ctx.tags || {} : await readAudioTags(abs, ffmpegPath);
  const trackInfo = buildTrackInfo(abs, tags, ctx.fileName || '');

  // 封面查找顺序：显式指定 > 内嵌封面 > 同目录同名图 > covers 同名 > covers/default > 程序化占位
  // （显式指定时不再提取内嵌封面；显式指定但找不到时 findCover 会立刻报错，避免白跑解码和渲染）
  const embeddedCover = config.cover ? null : await readEmbeddedCover(abs, ffmpegPath);
  const cover = findCover(abs, config, embeddedCover);
  log({ type: 'start', inputPath: abs, outputPath, inputSize: stat.size, track: trackInfo, cover: cover ? cover.source : 'procedural', ...ctx });

  let audio;
  try {
    audio = await decodeAudio(abs, ffmpegPath);
  } catch (err) {
    throw new Error(`解码失败：${err.message}`);
  }
  const analysis = analyzeAudio(audio.samples, audio.sampleRate);
  log({ type: 'analyzed', inputPath: abs, outputPath, audio, analysis });

  const res = await renderVideo({
    inputPath: abs,
    outputPath,
    audio,
    analysis,
    config,
    ffmpegPath,
    cover,
    trackInfo,
    log,
    onProgress: (p) => progress({ ...p, inputPath: abs, outputPath }),
  });

  const done = { status: 'done', inputPath: abs, ...res, analysis };
  log({ type: 'done', ...done });
  return done;
}

/** 顺序处理一批文件；单个失败不会中断整批 */
export async function runBatch(jobs, config, ctx = {}) {
  const { log = () => {}, progress = () => {}, force = false } = ctx;
  const results = [];
  let done = 0;
  let skipped = 0;
  let failed = 0;
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const meta = { index: i, total: jobs.length };
    try {
      const res = await processAudioFile(job.inputPath, config, {
        ...ctx,
        ...meta,
        force,
        outputName: path.basename(job.outputPath),
        progress: (p) => progress({ ...p, jobIndex: i, jobTotal: jobs.length }),
      });
      results.push(res);
      if (res.status === 'done') done++;
      else {
        skipped++;
        log({ type: 'skipped', ...res, ...meta });
      }
    } catch (err) {
      failed++;
      results.push({ status: 'failed', inputPath: job.inputPath, outputPath: job.outputPath, error: err.message, ...meta });
      log({ type: 'error', inputPath: job.inputPath, error: err.message, ...meta });
    }
  }
  return { results, done, skipped, failed, total: jobs.length };
}

/**
 * 监听输入文件夹：新文件落盘（或旧文件被修改）后自动生成视频。
 * 返回控制句柄；watcher 本身会让 Node 进程保持存活。
 */
export function watchFolder(config, ctx = {}) {
  const { log = () => {}, progress = () => {}, force = false } = ctx;
  const inputDir = config.inputDir;
  fs.mkdirSync(inputDir, { recursive: true });
  fs.mkdirSync(config.outputDir, { recursive: true });

  const planner = makeOutputPlanner();
  const queue = [];
  const queued = new Set();
  const planned = new Map(); // inputPath -> output filename
  const lastDoneSig = new Map();
  let processing = false;
  let closing = false;
  let currentInput = null;
  let idleWaiters = [];

  const sigOf = (file) => {
    try {
      const st = fs.statSync(file);
      return `${st.size}|${Math.round(st.mtimeMs)}`;
    } catch {
      return null;
    }
  };

  const resolveIdle = () => {
    if (!processing && queue.length === 0) {
      const ws = idleWaiters;
      idleWaiters = [];
      for (const w of ws) w();
    }
  };
  const waitIdle = () => {
    if (!processing && queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.push(resolve));
  };

  const ensurePlanned = (file) => {
    if (!planned.has(file)) planned.set(file, planner.plan(file));
    return planned.get(file);
  };

  function enqueue(file, reason = 'event') {
    if (closing) return;
    if (!isSupportedAudio(file)) return;
    const abs = path.resolve(file);
    ensurePlanned(abs);
    if (queued.has(abs)) return;
    queued.add(abs);
    queue.push({ file: abs, reason });
    log({ type: 'queued', inputPath: abs, reason, pending: queue.length });
    drain();
  }

  async function drain() {
    if (processing) return;
    processing = true;
    while (queue.length && !closing) {
      const job = queue.shift();
      queued.delete(job.file);
      const beforeSig = sigOf(job.file);
      if (!beforeSig) continue;
      if (job.reason === 'event' && lastDoneSig.get(job.file) === beforeSig) continue;
      currentInput = job.file;
      try {
        const outName = ensurePlanned(job.file);
        const res = await processAudioFile(job.file, config, {
          ffmpegPath: ctx.ffmpegPath,
          force: job.reason === 'event' ? true : force,
          outputName: outName,
          log,
          progress: (p) => progress({ ...p, watch: true }),
        });
        lastDoneSig.set(job.file, sigOf(job.file) || beforeSig);
        log({ type: res.status === 'skipped' ? 'watch-skipped' : 'watch-done', ...res, inputPath: job.file, reason: job.reason });
      } catch (err) {
        log({ type: 'error', inputPath: job.file, error: err.message, watch: true });
      }
    }
    currentInput = null;
    processing = false;
    resolveIdle();
  }

  const watcher = watch(inputDir, {
    ignoreInitial: true,
    depth: 0,
    awaitWriteFinish: {
      stabilityThreshold: 1500,
      pollInterval: 200,
    },
  });

  watcher.on('add', (file) => enqueue(file, 'add'));
  watcher.on('change', (file) => enqueue(file, 'change'));
  watcher.on('unlink', (file) => {
    const abs = path.resolve(file);
    queued.delete(abs);
    lastDoneSig.delete(abs);
    planned.delete(abs);
    planner.forget(abs);
  });
  watcher.on('error', (err) => log({ type: 'watch-error', error: err.message || String(err) }));

  // 启动时先处理已有文件（输出已是最新的会跳过）
  if (!ctx.noInitial && config.watchInitial) {
    const existing = listAudioFiles(inputDir);
    for (const file of existing) {
      ensurePlanned(file);
      queued.add(file);
      queue.push({ file, reason: 'initial' });
    }
    if (existing.length) {
      log({ type: 'watch-initial', count: existing.length, files: existing });
      drain();
    }
  }

  return {
    watcher,
    enqueue,
    waitIdle,
    isIdle: () => !processing && queue.length === 0,
    isProcessing: () => processing,
    getCurrent: () => currentInput,
    async stop() {
      closing = true;
      try {
        await watcher.close();
      } catch {}
      await waitIdle();
    },
  };
}
