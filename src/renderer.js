import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createStage, getAspect, makeBlurredBackground, normalizeCoverMode } from './panel.js';
import { ScopeScreen } from './screen.js';
import { createCoverStage, blendPaletteQuantize } from './cover.js';
import { createDistorter } from './distort.js';
import { clamp } from './utils.js';

const TAU = Math.PI * 2;
// 匀速慢转 + 上下浮动模式（v3.9.0）参数：约 12 秒一整圈，4.5 秒一个上下浮动循环，
// 浮动幅度 6 舞台单位（约卡片高度的 4%），前 1.6 秒柔和起振避免首帧突跳
const SPIN_PERIOD = 12;
const FLOAT_PERIOD = 4.5;
const FLOAT_AMP = 6;
const FLOAT_RAMP = 1.6;

function env(cur, target, dt, attack, release) {
  const tau = target > cur ? attack : release;
  return cur + (target - cur) * (1 - Math.exp(-dt / Math.max(1e-4, tau)));
}

function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function interp(arr, pos) {
  const i0 = clamp(Math.floor(pos), 0, arr.length - 1);
  const i1 = Math.min(arr.length - 1, i0 + 1);
  const f = clamp(pos - i0, 0, 1);
  return arr[i0] * (1 - f) + arr[i1] * f;
}

/** 确定性伪随机 0..1（用于逐帧故障 / 偏移，保证同一帧号每次渲染一致） */
function hash01(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * 渲染期时间线驱动（按帧顺序推进）。
 * 输出：音频特征包络、重拍脉冲、节拍相位，以及封面的 3D 旋转角。
 * 封面节奏：
 *  - flip（默认）：平时轻微左右摇摆；每到一个乐句（phraseBeats 拍）绕竖轴完整转一圈（360°），带缓入缓出。
 *  - float（v3.9.0）：持续匀速慢速旋转（约 12s/圈）+ 上下轻微循环浮动（约 4.5s/循环），柔和起振。
 */
export function createShowDriver({ analysis, fps, opts = {} }) {
  const coverMode = normalizeCoverMode(opts.coverMode);
  const dt = 1 / fps;
  const duration = opts.maxDuration > 0 ? Math.min(analysis.duration, opts.maxDuration) : analysis.duration;
  const frameCount = Math.max(1, Math.ceil(duration * fps - 1e-6));
  const bpm = clamp(analysis.bpm || 120, 60, 190);
  const beatDur = 60 / bpm;
  const phraseBeats = Math.max(2, opts.phraseBeats || 8);
  const phraseDur = phraseBeats * beatDur;
  const flipDur = clamp(phraseDur * 0.36, 0.55, 1.3);
  const anchor = Math.max(0, analysis.firstOnset || 0);
  // 视觉动态程度（v3.8.0，0–200%，默认 100）：缩放音频驱动的视觉反应
  // （重拍脉冲 / 闪白 / 乐句冲击 → 失真幅度、标题抖动闪白、封面弹跳与摇摆都跟着变）
  const dyn = opts.dynamics === undefined || opts.dynamics === null ? 1 : clamp(Number(opts.dynamics) / 100, 0, 2);

  let lastFrame = -1;
  let level = 0;
  let bass = 0;
  let mid = 0;
  let high = 0;
  let centroid = 0.5;
  let sectionKick = 0;
  let prevPhrase = -1;
  let onsetPtr = 0;
  const recent = [];

  function next() {
    const frame = lastFrame + 1;
    lastFrame = frame;
    const t = Math.min(duration, frame * dt + 1e-7);

    // 原始音频特征（帧间线性插值）
    const pos = t / analysis.hopSec;
    const rawLevel = interp(analysis.level, pos);
    const rawBass = interp(analysis.bass, pos);
    const rawMid = interp(analysis.mid, pos);
    const rawHigh = interp(analysis.high, pos);
    const rawCentroid = interp(analysis.centroid, pos);

    // 推进 onset 事件
    while (onsetPtr < analysis.onsets.length && analysis.onsets[onsetPtr].time <= t) {
      recent.push(analysis.onsets[onsetPtr]);
      onsetPtr++;
    }
    while (recent.length && t - recent[0].time > 1.5) recent.shift();

    let pulse = 0;
    let flash = 0;
    for (let i = 0; i < recent.length; i++) {
      const age = Math.max(0, t - recent[i].time);
      const st = recent[i].strength;
      pulse += st * Math.exp(-age / 0.145);
      flash += st * Math.exp(-age / 0.06);
    }
    pulse = Math.min(pulse, 2.2) * dyn;
    flash = Math.min(flash, 1.8) * dyn;

    // 瞬间起音（不做平滑），用来打失真 / 闪白
    level = env(level, Math.pow(rawLevel, 0.82), dt, 0.03, 0.24);
    bass = env(bass, rawBass, dt, 0.028, 0.22);
    mid = env(mid, rawMid, dt, 0.032, 0.24);
    high = env(high, Math.pow(rawHigh, 0.8), dt, 0.018, 0.12);
    centroid = env(centroid, rawCentroid, dt, 0.08, 0.3);

    // 节拍相位（从第一个重音开始计拍）
    const beatsFromAnchor = Math.max(0, t - anchor) / beatDur;
    const beatIndex = Math.floor(beatsFromAnchor + 1e-9);
    const beatFrac = beatsFromAnchor - beatIndex;

    // 乐句 / 封面翻转
    const ph = Math.max(0, t - anchor) / phraseDur;
    const idx = Math.floor(ph + 1e-9);
    const frac = ph - idx;
    if (prevPhrase >= 0 && idx !== prevPhrase) sectionKick = Math.max(sectionKick, 0.95);
    prevPhrase = idx;
    sectionKick *= Math.exp(-dt / 0.26);

    let flipRaw = 0;
    let flipTurns = 0;
    let coverAngle = 0;
    let coverFloatY = 0;
    if (coverMode === 'float') {
      // 匀速慢速旋转：角度严格线性；t=0 与 flip 模式同样从正面 0° 起步，切换无跳变
      coverAngle = (TAU * t) / SPIN_PERIOD;
      // 上下轻微循环浮动：前 FLOAT_RAMP 秒平滑起振，避免首帧突然偏移
      const ramp = easeInOutCubic(clamp(t / FLOAT_RAMP, 0, 1));
      coverFloatY = FLOAT_AMP * ramp * Math.sin((TAU * t) / FLOAT_PERIOD);
    } else {
      if (idx >= 1) {
        const phraseStart = anchor + idx * phraseDur;
        flipRaw = clamp((t - phraseStart) / flipDur, 0, 1);
        flipTurns = idx - 1 + easeInOutCubic(flipRaw);
      }
      const sway = 0.17 * Math.sin(t * 1.05) + 0.045 * Math.sin(t * 2.2 + 1.3) + 0.02 * Math.min(pulse, 1.2) * Math.sin(t * 6.1);
      coverAngle = sway + TAU * flipTurns;
    }

    // 失真强度：重音前冲得更狠（封顶 1.6）；乐句冲击同样按动态程度缩放
    const kickScaled = sectionKick * dyn;
    const totalFlash = clamp(flash * 0.85 + kickScaled * 0.5, 0, 1.6);

    return {
      frame,
      totalFrames: frameCount,
      t,
      time: t,
      duration,
      bpm,
      level: clamp(level, 0, 1.25),
      bass: clamp(bass, 0, 1.2),
      mid: clamp(mid, 0, 1.2),
      high: clamp(high, 0, 1.2),
      centroid: clamp(centroid, 0, 1),
      pulse,
      flash: totalFlash,
      rawFlash: flash,
      beatIndex,
      beatFrac,
      phraseIndex: idx,
      phraseFrac: frac,
      coverAngle,
      coverFloatY,
      coverMode,
      flipProgress: flipRaw,
      sectionKick: kickScaled,
    };
  }

  return { next, frameCount, duration, phraseDur, flipDur, bpm, anchor, fps, coverMode, spinPeriod: SPIN_PERIOD };
}

/**
 * 合成器（Scope 95）：
 *  1. 在低分辨率场景（约 640×360）里画：Win95 桌面 + 灰窗（静态）→ 黑屏荧光波形 →
 *     3D 旋转封面 → 歌名；
 *  2. 整帧交给失真器：行同步抖动 / 撕裂横带 / 垂直滚动 / 过曝白热 / Bayer 有序抖动
 *     量化到低色深调色板 / 偶发反相或红蓝对调花屏；
 *  3. 最近邻放大到输出分辨率（大像素块）。
 * 渲染器和预览脚本共用同一套合成，保证抽帧和成片一致。
 */
export async function createCompositor({ width, height, theme, fonts, trackPath, trackInfo = null, config, audio, cover = null, log = () => {}, aspect = null }) {
  // 画幅（B 站 16:9 / 抖音 9:16 / 方屏 1:1）：决定逻辑版式与低分辨率网格
  const aspectDef = getAspect(aspect || config.aspect || '16:9');
  const L = aspectDef.layout;
  // 内部低分辨率：长边恒约 640（16:9 720p → 640×360，竖屏 720p → 360×640，方屏 → 360×360，
  // 1080p → ×3 放大，1440p 2K → ×4 放大，2160p 4K → ×6 放大），保证像素块质感一致
  const ratio = Math.max(width / aspectDef.W, height / aspectDef.H);
  const PX = Math.max(1, Math.min(6, Math.round(ratio * 2)));
  const lw = Math.max(160, Math.round(width / PX));
  const lh = Math.max(160, Math.round(height / PX));
  const s = lw / aspectDef.W;
  // 标题字体（默认 caption = 窗口标题栏同款）与封面画面参数
  const titleFont = config.titleFont || 'caption';
  const coverFx = {
    bright: config.coverBright === undefined ? 1 : config.coverBright,
    contrast: config.coverContrast === undefined ? 1 : config.coverContrast,
    sat: config.coverSat === undefined ? 1 : config.coverSat,
    scale: config.coverScale === undefined ? 1 : config.coverScale,
    res: config.coverRes === undefined ? 100 : config.coverRes,
    q: config.coverQ === undefined ? 0 : config.coverQ,
  };
  // 视觉动态程度（v3.8.0，0–200%，默认 100）：见 createShowDriver / distorter
  const dynamics = config.dynamics === undefined || config.dynamics === null ? 100 : config.dynamics;
  const dyn = clamp(Number(dynamics) / 100, 0, 2);
  // 封面旋转模式（v3.9.0）：flip 节奏翻转 / float 匀速慢转 + 上下浮动
  const coverMode = normalizeCoverMode(config.coverMode);
  // 封面清晰度（v3.7.0）：0 = 复古（封面画在低清场景层，随整帧失真一起处理）；
  // > 0 = 清晰层：封面卡片改到整帧失真 + 放大之后，直接绘制在全分辨率输出上
  const coverOverlay = coverFx.q > 0;
  // 清晰层的坐标换算：低清场景里 1 版式单位 = s 像素，放大到输出后再乘 width/lw
  const coverOutScale = s * (width / lw);

  // 自定义虚化背景（可选）：读图失败时静默退回经典灰底，不影响出片
  let background = null;
  if (config.bgImage) {
    try {
      const bgImg = await loadImage(path.resolve(config.bgImage));
      background = {
        image: bgImg,
        blur: config.bgBlur,
        dim: config.bgDim,
        sat: config.bgSat,
        res: config.bgRes === undefined ? 100 : config.bgRes,
        q: config.bgQ === undefined ? 0 : config.bgQ,
      };
    } catch (err) {
      log({ type: 'info', message: `背景图读取失败，改用经典灰底：${path.basename(config.bgImage)}（${err.message}）` });
    }
  }

  const stage = createStage({ width: lw, height: lh, theme, fonts, trackPath, trackInfo, background, aspect: aspectDef.key, titleFont });
  const sc = L.wave;
  const screen = new ScopeScreen({
    width: sc.w,
    height: sc.h,
    scale: s,
    pixel: config.pixel,
    trail: config.trail,
    theme,
    audio,
  });
  const coverStage = await createCoverStage({
    cover,
    track: stage.track,
    theme,
    size: L.cover.size * coverFx.scale,
    deviceScale: s,
    pixelScale: PX,
    fonts,
    coverFx,
    log,
  });

  const coverCfg = L.cover;
  const waveX = Math.round(sc.x * s + (sc.w * s - screen.outW) / 2);
  const waveY = Math.round(sc.y * s + (sc.h * s - screen.outH) / 2);

  const sceneCanvas = createCanvas(lw, lh);
  const sctx = sceneCanvas.getContext('2d');
  const distorter = createDistorter({ width: lw, height: lh, theme, effects: config.effects, dynamics });

  // 背景清晰层（v3.8.0）：bgQ > 0 时场景里客户区挖空，失真 + 放大后先把高清背景
  // 画在全分辨率输出上，再叠失真场景（背景绕过整帧量化 / 扫描线 / 故障特效）。
  // 调色板量化按 bgQ 淡出（与封面清晰层同一手法）。
  let bgClearCanvas = null;
  let bgClearRect = null;
  if (background && background.q > 0 && stage.background && stage.background.applied) {
    try {
      const bgi = stage.background;
      bgClearRect = {
        x: stage.client.x * coverOutScale,
        y: stage.client.y * coverOutScale,
        w: Math.max(2, Math.round(stage.client.w * coverOutScale)),
        h: Math.max(2, Math.round(stage.client.h * coverOutScale)),
      };
      bgClearCanvas = makeBlurredBackground(background.image, {
        width: bgClearRect.w,
        height: bgClearRect.h,
        scale: coverOutScale,
        blur: bgi.blur,
        dim: bgi.dim,
        sat: bgi.sat,
        face: theme.face,
        res: bgi.res,
      });
      blendPaletteQuantize(bgClearCanvas, theme, clamp(background.q / 100, 0, 1));
    } catch (err) {
      log({ type: 'info', message: `背景清晰层生成失败，退回复古背景：${err.message}` });
      bgClearCanvas = null;
      bgClearRect = null;
    }
  }

  function drawFrame(ctx, state) {
    // ---- 1) 静态桌面 + Win95 窗口 ----
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = 'source-over';
    sctx.globalAlpha = 1;
    sctx.imageSmoothingEnabled = true;
    sctx.drawImage(stage.staticCanvas, 0, 0);

    // ---- 2) 黑屏荧光波形 ----
    const screenCanvas = screen.render(state);
    sctx.imageSmoothingEnabled = false;
    sctx.drawImage(screenCanvas, waveX, waveY);
    sctx.imageSmoothingEnabled = true;

    // ---- 3) 3D 封面（复古层；清晰层 q>0 跳过，改在末尾全分辨率叠加） ----
    // bass 项按视觉动态程度缩放（0.35 为中性点，cardPop 只吃偏差量）
    const coverState = {
      angle: state.coverAngle,
      pulse: state.pulse,
      bass: 0.35 + (state.bass - 0.35) * dyn,
      level: state.level,
      high: state.high,
      t: state.t,
    };
    if (!coverOverlay) {
      sctx.save();
      sctx.scale(s, s);
      coverStage.draw(sctx, coverState, coverCfg.cx, coverCfg.cy + (state.coverFloatY || 0), s);
      sctx.restore();
    }

    // ---- 4) 歌名 ----
    stage.drawDynamic(sctx, { ...state, theme });

    // ---- 5) 失真：低色深量化 + 行抖 / 撕裂 / 过曝 / 花屏 ----
    const low = distorter.process(sceneCanvas, state);

    // ---- 6) 背景清晰层 + 最近邻放大到输出分辨率 ----
    // bgQ > 0：先把高清背景画在输出上（场景里客户区是透明孔），再叠失真场景
    if (bgClearCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(bgClearCanvas, bgClearRect.x, bgClearRect.y, bgClearRect.w, bgClearRect.h);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(low, 0, 0, width, height);
    ctx.imageSmoothingEnabled = true;

    // ---- 7) 封面清晰层（v3.7.0）：q > 0 时封面绕过整帧量化 / 扫描线 / 故障特效，直接叠加在全分辨率输出上 ----
    if (coverOverlay) {
      ctx.save();
      ctx.scale(coverOutScale, coverOutScale);
      coverStage.draw(ctx, coverState, coverCfg.cx, coverCfg.cy + (state.coverFloatY || 0), coverOutScale);
      ctx.restore();
    }
  }

  return { drawFrame, stage, screen, coverStage, width, height, coverCfg, lowRes: { width: lw, height: lh, PX }, titleFont, coverFx, dynamics, coverMode, effects: config.effects };
}

/**
 * 挑 3 个关键帧时间点：主画面（封面正面）/ 封面翻面瞬间（侧对镜头）/ 后段。
 * 返回 [{ label, t, index, frame }]，按时间升序；太短的音频自动减少到 1–2 帧。
 */
export function pickPreviewMoments(driver) {
  const duration = Math.max(0.05, driver.duration);
  const fps = driver.fps || 30;
  const anchor = Math.max(0, driver.anchor || 0);
  const floatMode = driver.coverMode === 'float';
  const flipStart = anchor + driver.phraseDur;
  const spinBack = anchor + (driver.spinPeriod || SPIN_PERIOD) * 0.375;
  const items = [];
  // 主画面：封面正面、波形有内容（避开开头静音；flip 模式尽量放在第一次翻面之前）
  const mainT = clamp(
    floatMode
      ? Math.max(anchor + 0.9, duration * 0.04)
      : Math.min(Math.max(anchor + 1.2, duration * 0.16), Math.max(0.2, flipStart - 0.35)),
    0.05, Math.max(0.05, duration - 0.08)
  );
  items.push({ label: '主画面', t: mainT });
  // 封面翻面：flip 模式取第一次整圈旋转过半（约 240°）；float 模式取匀速旋转约 135°（背面透视）
  if (floatMode) {
    if (spinBack < duration - 0.12) items.push({ label: '封面翻面', t: clamp(spinBack, 0.05, duration - 0.05) });
  } else if (flipStart < duration - 0.12) {
    items.push({ label: '封面翻面', t: clamp(flipStart + driver.flipDur * 0.55, 0.05, duration - 0.05) });
  }
  // 后段
  items.push({ label: '后段', t: clamp(duration * 0.72, 0.05, duration - 0.05) });

  const sorted = items.sort((a, b) => a.t - b.t);
  const kept = [];
  for (const m of sorted) {
    if (kept.length && m.t - kept[kept.length - 1].t < 0.35) continue;
    kept.push(m);
  }
  if (!kept.length) kept.push({ label: '主画面', t: Math.max(0.05, duration * 0.3) });
  return kept.map((m, i) => ({
    label: m.label,
    t: Number(m.t.toFixed(3)),
    index: i,
    frame: Math.max(0, Math.min(driver.frameCount - 1, Math.round(m.t * fps))),
  }));
}

/** 预览关键帧的波形预滚帧数：先让波形重影积累到稳定状态，使预览与成片对应帧一致 */
const PREVIEW_PREROLL = 30;

/**
 * 生成前关键帧预览：用与成片完全相同的合成器 / 驱动器 / 失真器渲染若干张 PNG 静帧（不编码视频）。
 * 同一时间点、同一参数下，预览帧与最终视频对应帧逐像素一致（帧号会按所选帧率对齐）。
 */
export async function renderPreviewFrames({ inputPath, audio, analysis, config, cover = null, trackInfo = null, log = () => {}, aspect = null }) {
  const width = config.width;
  const height = config.height;
  const fps = config.fps;
  const theme = config.theme;
  const fonts = config.fonts;

  const compositor = await createCompositor({ width, height, theme, fonts, trackPath: inputPath, trackInfo, config, audio, cover, log, aspect });
  const driver = createShowDriver({
    analysis,
    fps,
    opts: { maxDuration: config.maxDuration, phraseBeats: config.phraseBeats, dynamics: config.dynamics, coverMode: config.coverMode },
  });

  const targets = pickPreviewMoments(driver);
  const targetFrames = new Map(targets.map((m) => [m.frame, m]));
  const maxFrame = Math.max(...targets.map((m) => m.frame));
  const preroll = new Set();
  for (const m of targets) {
    for (let k = Math.max(0, m.frame - PREVIEW_PREROLL); k < m.frame; k++) preroll.add(k);
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const frames = [];
  const started = Date.now();
  for (let f = 0; f <= maxFrame; f++) {
    const state = driver.next();
    if (targetFrames.has(f)) {
      compositor.drawFrame(ctx, state);
      const meta = targetFrames.get(f);
      frames.push({
        index: meta.index,
        label: meta.label,
        time: Number(state.t.toFixed(3)),
        frame: f,
        buffer: canvas.toBuffer('image/png'),
      });
    } else if (preroll.has(f)) {
      // 只推进波形屏的重影缓冲，不跑封面 / 标题 / 整帧量化
      compositor.screen.render(state);
    }
  }

  return {
    frames,
    width,
    height,
    fps,
    aspect: compositor.stage.aspect,
    aspectId: compositor.stage.aspectId,
    title: compositor.stage.track.title,
    artist: compositor.stage.track.artist,
    duration: driver.duration,
    bpm: Math.round(driver.bpm),
    cover: compositor.coverStage.source,
    background: compositor.stage.background || { applied: false, blur: 0, dim: 0, sat: 100, res: 100, q: 0 },
    effects: compositor.effects,
    dynamics: compositor.dynamics,
    coverMode: compositor.coverMode,
    titleFont: compositor.titleFont,
    coverFx: compositor.coverFx,
    elapsed: (Date.now() - started) / 1000,
  };
}

function makeSpawnError(stderr) {
  return new Error(`视频编码失败：${stderr.trim().split(/\r?\n/).slice(-6).join(' | ') || '未知 ffmpeg 错误'}`);
}

/**
 * 渲染并编码视频。
 */
export async function renderVideo({ inputPath, outputPath, audio, analysis, config, ffmpegPath, cover = null, trackInfo = null, log = () => {}, onProgress = () => {} }) {
  const width = config.width;
  const height = config.height;
  const fps = config.fps;
  const theme = config.theme;
  const fonts = config.fonts;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const tmpPath = `${outputPath}.part.mp4`;
  try {
    fs.rmSync(tmpPath, { force: true });
  } catch {}

  const compositor = await createCompositor({ width, height, theme, fonts, trackPath: inputPath, trackInfo, config, audio, cover, log });
  const driver = createShowDriver({
    analysis,
    fps,
    opts: {
      maxDuration: config.maxDuration,
      phraseBeats: config.phraseBeats,
      dynamics: config.dynamics,
      coverMode: config.coverMode,
    },
  });

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const frameMb = (width * height * 4) / 1024 / 1024;

  // ffmpeg：stdin 收 RGBA 帧，音频直接读输入文件
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-nostdin',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${width}x${height}`,
    '-r', String(fps),
    '-i', 'pipe:0',
    '-i', inputPath,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'libx264',
    '-preset', config.preset,
    '-crf', String(config.crf),
    '-pix_fmt', 'yuv420p',
    '-profile:v', 'high',
    '-c:a', 'aac',
    '-b:a', config.audioBitrate,
    '-ar', '44100',
    '-shortest',
    '-movflags', '+faststart',
    '-metadata', `title=${compositor.stage.track.title}`,
    '-metadata', `artist=${compositor.stage.track.artist}`,
  ];
  if (config.maxDuration > 0) args.push('-t', String(driver.duration + 0.02));
  args.push(tmpPath);

  const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d.toString();
    if (stderr.length > 65536) stderr = stderr.slice(-32768);
  });
  let spawnErr = null;
  child.stdin.on('error', (e) => {
    spawnErr = e;
  });

  const closed = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(makeSpawnError(stderr));
    });
  });

  const dumpFrames = new Set(
    String(process.env.RHYTHM_SCOPE_DUMP_FRAMES || '')
      .split(',')
      .map((x) => parseInt(x, 10))
      .filter((x) => Number.isFinite(x))
  );
  const dumpDir = process.env.RHYTHM_SCOPE_DUMP_DIR || path.join(path.dirname(outputPath), '_debug_frames');

  const started = Date.now();
  let lastReport = 0;

  try {
    for (let f = 0; f < driver.frameCount; f++) {
      const state = driver.next();
      compositor.drawFrame(ctx, state);

      const img = ctx.getImageData(0, 0, width, height);
      const buf = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);

      if (dumpFrames.has(f)) {
        fs.mkdirSync(dumpDir, { recursive: true });
        fs.writeFileSync(path.join(dumpDir, `frame_${String(f).padStart(4, '0')}.png`), canvas.toBuffer('image/png'));
      }

      if (!child.stdin.write(buf)) {
        await new Promise((resolve, reject) => {
          const onDrain = () => {
            child.stdin.off('error', onErr);
            resolve();
          };
          const onErr = (e) => {
            child.stdin.off('drain', onDrain);
            reject(e);
          };
          child.stdin.once('drain', onDrain);
          child.stdin.once('error', onErr);
        });
      }
      if (spawnErr) throw spawnErr;

      const now = Date.now();
      if (now - lastReport > 400 || f === driver.frameCount - 1) {
        lastReport = now;
        const elapsed = (now - started) / 1000;
        onProgress({
          frame: f + 1,
          total: driver.frameCount,
          t: state.t,
          duration: driver.duration,
          elapsed,
          fpsRender: (f + 1) / Math.max(0.001, elapsed),
          level: state.level,
        });
      }
    }

    child.stdin.end();
    await closed;
  } catch (err) {
    try {
      child.stdin.destroy();
    } catch {}
    try {
      child.kill();
    } catch {}
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }

  // 校验临时文件并原子替换
  let stat;
  try {
    stat = fs.statSync(tmpPath);
  } catch {
    throw new Error('编码进程结束但没有生成视频文件');
  }
  if (stat.size < 1024) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw new Error('输出视频文件异常（小于 1KB）');
  }
  try {
    fs.rmSync(outputPath, { force: true });
  } catch {}
  fs.renameSync(tmpPath, outputPath);

  return {
    outputPath,
    size: stat.size,
    frames: driver.frameCount,
    duration: driver.duration,
    elapsed: (Date.now() - started) / 1000,
    bpm: driver.bpm,
    track: compositor.stage.track,
    frameMb,
    cover: { source: compositor.coverStage.source, path: cover && cover.path ? cover.path : null },
    background: compositor.stage.background || { applied: false, blur: 0, dim: 0, sat: 100, res: 100, q: 0 },
    titleFont: compositor.titleFont,
    coverFx: compositor.coverFx,
    dynamics: compositor.dynamics,
    coverMode: compositor.coverMode,
  };
}
