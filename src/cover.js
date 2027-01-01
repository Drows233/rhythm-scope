import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { clamp, rgb, rgba, mulberry32, fitText } from './utils.js';
import { BAYER4, shade } from './texture.js';
import { quantizeCanvas } from './distort.js';
import { COVER_DEFAULTS, COVER_LIMITS } from './panel.js';

/**
 * 歌曲封面 3D 旋转组件 —— Scope 95 版。
 *
 * 封面是一张有厚度的「灰卡纸」，绕竖直轴旋转（平日轻摆，每 phraseBeats 拍完整翻一圈）：
 *  - 正面（程序化占位）：一张缩小的 Win95 窗口截图 —— 立体灰框、藏青标题栏、
 *    黑屏里用 Bayer 有序抖动点出来的 VGA 球体（黑→藏青→青→水色→白）+ 荧光波形，
 *    下方是红色方块 + Tahoma 粗体曲名。全部按 150×150 像素点阵画，再最近邻放大。
 *  - 正面（自备封面）：先缩到低清并提对比，再最近邻放大，交给整帧量化
 *    变成低色深抖动点阵。
 *  - 背面：灰底 Win95 窗口，大号 Tahoma 艺人名、曲名、红黑拼条、条形码（不写 SIDE B）。
 *
 * 封面清晰度（v3.7.0，coverFx.q 0–100%）：0 = 复古（封面画在低清场景层，与整帧
 * 量化 / 扫描线 / 故障特效一起处理，与旧版完全一致）；> 0 = 清晰层（由渲染器把
 * 封面卡片叠加绘制在全分辨率输出上，绕过整帧失真），q 越高：纹理分辨率越高、
 * 自备封面低清网格越大、主题调色板量化越淡（100 = 全彩无量化）。
 *
 * 3D 只有硬剪影投影（右下偏移的黑色剪影）和纸板厚度侧边，不做柔光 / 塑料高光。
 */

export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];

const ART = 150; // 封面美术低清设计单位（150×150 像素点阵）
const CARD_THICK_RATIO = 0.042;
const CAM_DIST = 1600;

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function firstExisting(cands) {
  for (const p of cands) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

/**
 * 查找歌曲封面：
 *  1. 配置 / --cover 显式指定（找不到会抛错）
 *  2. 音频内嵌封面（MP3 ID3 APIC / FLAC PICTURE 等，由 pipeline 提取后以 { buffer, source: 'embedded' } 传入）
 *  3. 音频同目录、同文件名的图片（sidecar）
 *  4. covers 目录下同名图片
 *  5. covers/default.(png|jpg|…)
 *  6. 都没有 → null（渲染时用程序化占位封面）
 */
export function findCover(inputPath, config = {}, embedded = null) {
  if (config.cover) {
    const p = path.resolve(config.cover);
    if (!fs.existsSync(p)) {
      throw new Error(`找不到封面文件：${p}（请检查 --cover 或配置里的 cover）`);
    }
    return { path: p, source: 'explicit' };
  }
  if (embedded && embedded.buffer) return embedded;
  const dir = path.dirname(inputPath);
  const base = path.basename(inputPath, path.extname(inputPath));
  let hit = firstExisting(IMAGE_EXTS.map((ext) => path.join(dir, base + ext)));
  if (hit) return { path: hit, source: 'sidecar' };

  const coversDir = config.coversDir || path.resolve(dir, '..', 'covers');
  hit = firstExisting(IMAGE_EXTS.map((ext) => path.join(coversDir, base + ext)));
  if (hit) return { path: hit, source: 'covers' };

  hit = firstExisting(IMAGE_EXTS.map((ext) => path.join(coversDir, 'default' + ext)));
  if (hit) return { path: hit, source: 'default' };
  return null;
}

// ---------- 文字排版辅助 ----------

function shortTitleOf(track) {
  const raw = String(track.title || 'UNTITLED');
  return raw.replace(/\s*[（(].*?[)）]\s*/g, ' ').replace(/\s+/g, ' ').trim() || raw;
}

/** 按宽度折行；超长单词按字符硬切 */
function wrapLines(ctx, text, maxW) {
  const words = String(text || 'UNTITLED')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const lines = [];
  let cur = '';
  const push = () => {
    if (cur) {
      lines.push(cur);
      cur = '';
    }
  };
  for (const w of words) {
    const probe = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(probe).width <= maxW) {
      cur = probe;
      continue;
    }
    push();
    if (ctx.measureText(w).width <= maxW) {
      cur = w;
    } else {
      let rest = w;
      while (rest.length) {
        let k = 1;
        while (k < rest.length && ctx.measureText(rest.slice(0, k + 1)).width <= maxW) k++;
        if (k < rest.length) {
          lines.push(rest.slice(0, k));
          rest = rest.slice(k);
        } else {
          cur = rest;
          rest = '';
        }
      }
    }
  }
  push();
  return lines;
}

/** 为多行文字挑一个尽量大、且不超过 maxLines 的字号 */
function layoutTitle(ctx, title, family, maxW, maxLines, startPx, minPx) {
  for (let size = startPx; size >= minPx; size -= 1) {
    ctx.font = `700 ${size}px ${family}`;
    const lines = wrapLines(ctx, title, maxW);
    if (lines.length <= maxLines) return { size, lines };
  }
  ctx.font = `700 ${minPx}px ${family}`;
  const lines = wrapLines(ctx, title, maxW);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] += '…';
    return { size: minPx, lines: kept };
  }
  return { size: minPx, lines };
}

// ---------- 低清像素美术辅助（150×150 坐标） ----------

function bevelRect(ctx, th, x, y, w, h, face) {
  ctx.fillStyle = rgb(face);
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = rgb(th.faceHi);
  ctx.fillRect(x, y, w - 1, 1);
  ctx.fillRect(x, y, 1, h - 1);
  ctx.fillStyle = rgb(th.faceDk);
  ctx.fillRect(x, y + h - 1, w, 1);
  ctx.fillRect(x + w - 1, y, 1, h);
}

function sunkenRect(ctx, th, x, y, w, h, face) {
  ctx.fillStyle = rgb(face);
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = rgb(th.faceLo);
  ctx.fillRect(x, y, w - 1, 1);
  ctx.fillRect(x, y, 1, h - 1);
  ctx.fillStyle = rgb(th.faceHi);
  ctx.fillRect(x, y + h - 1, w, 1);
  ctx.fillRect(x + w - 1, y, 1, h);
}

/** 迷你标题栏：渐变 + 粗体小字 + 三个 5×5 按钮 */
function miniTitleBar(ctx, th, fonts, text, y = 3) {
  const x = 3;
  const w = ART - 6;
  const h = 13;
  if (th.titleA[0] === th.titleB[0] && th.titleA[1] === th.titleB[1] && th.titleA[2] === th.titleB[2]) {
    ctx.fillStyle = rgb(th.titleA);
  } else {
    const g = ctx.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, rgb(th.titleA));
    g.addColorStop(1, rgb(th.titleB));
    ctx.fillStyle = g;
  }
  ctx.fillRect(x, y, w, h);
  // 三个按钮
  ctx.fillStyle = rgb(th.face);
  for (let i = 0; i < 3; i++) {
    const bx = x + w - 4 - (3 - i) * 7 + 2;
    ctx.fillRect(bx, y + 3, 6, 7);
    ctx.fillStyle = rgb(th.faceHi);
    ctx.fillRect(bx, y + 3, 6, 1);
    ctx.fillRect(bx, y + 3, 1, 7);
    ctx.fillStyle = rgb(th.faceDk);
    ctx.fillRect(bx, y + 9, 6, 1);
    ctx.fillRect(bx + 5, y + 3, 1, 7);
    ctx.fillStyle = rgb(th.face);
  }
  ctx.fillStyle = rgb(th.titleText);
  ctx.font = `700 9px ${fonts.display}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(fitText(ctx, text, w - 36), x + 4, y + h / 2 + 1);
}

// ---------- 程序化占位封面（150×150 像素点阵） ----------

function drawProceduralFront(ctx, theme, track, fonts) {
  const th = theme;
  // 灰底 + 立体外框
  bevelRect(ctx, th, 0, 0, ART, ART, th.face);
  ctx.fillStyle = rgb(th.face);
  ctx.fillRect(3, 3, ART - 6, ART - 6);

  miniTitleBar(ctx, th, fonts, `${track.artist || 'dr0ws'} - SCOPE95`, 3);

  // 黑屏（内凹）
  const sx = 7;
  const sy = 22;
  const sw = ART - 14;
  const sh = 82;
  sunkenRect(ctx, th, sx, sy, sw, sh, th.screen);
  ctx.fillStyle = rgb(th.screen);
  ctx.fillRect(sx + 2, sy + 2, sw - 4, sh - 4);

  // VGA 抖动球体 + 荧光波形：逐像素画
  const ix0 = sx + 2;
  const ix1 = sx + sw - 2;
  const iy0 = sy + 2;
  const iy1 = sy + sh - 2;
  const cx = (ix0 + ix1) / 2;
  const cy = iy0 + (iy1 - iy0) * 0.46;
  const R = Math.min(30, (iy1 - iy0) * 0.42);
  const stops = [
    [0, 0, 0],
    [0, 0, 128],
    [0, 128, 128],
    [0, 255, 255],
    [255, 255, 255],
  ];
  const rnd = mulberry32(0x95 + hashString(track.title || ''));
  for (let py = iy0; py < iy1; py++) {
    const brow = (py & 3) * 4;
    for (let px = ix0; px < ix1; px++) {
      const th4 = (BAYER4[brow + (px & 3)] + 0.5) / 16;
      const dx = (px - cx) / R;
      const dy = (py - cy) / R;
      const d2 = dx * dx + dy * dy;
      if (d2 <= 1) {
        const nz = Math.sqrt(1 - d2);
        const light = clamp(0.16 + (-dx * 0.48 - dy * 0.62 + nz * 0.72), 0, 1);
        const v = light * 4;
        const base = Math.floor(v);
        const idx = clamp(base + (v - base > th4 ? 1 : 0), 0, 4);
        ctx.fillStyle = rgb(stops[idx]);
        ctx.fillRect(px, py, 1, 1);
      } else if (rnd() < 0.035) {
        // 星点抖动底
        ctx.fillStyle = rgb([0, 0, 128]);
        ctx.fillRect(px, py, 1, 1);
      }
    }
  }
  // 球面上的水平扫描断线
  ctx.fillStyle = rgb(th.screen);
  ctx.fillRect(ix0, Math.round(cy + 5), ix1 - ix0, 1);
  ctx.fillRect(ix0, Math.round(cy - 11), ix1 - ix0, 1);

  // 荧光波形横穿黑屏
  for (let px = ix0; px < ix1; px++) {
    const u = (px - ix0) / (ix1 - ix0);
    const wy = Math.round(iy1 - 9 + Math.sin(u * 22 + 0.5) * 5 * Math.sin(u * 5.2 + 0.6));
    ctx.fillStyle = rgb(th.waveA);
    ctx.fillRect(px, wy, 1, 2);
    if ((px & 7) === 0) {
      ctx.fillStyle = rgb(th.waveHot);
      ctx.fillRect(px, wy - 1, 1, 3);
    }
  }

  // 下方：红色方块 + 曲名（Tahoma 粗体黑字）
  ctx.fillStyle = rgb(th.accent);
  ctx.fillRect(8, 112, 8, 8);
  ctx.fillStyle = rgb(th.faceHi);
  ctx.fillRect(8, 112, 8, 1);
  ctx.fillRect(8, 112, 1, 8);

  const title = shortTitleOf(track);
  const lay = layoutTitle(ctx, title, fonts.display, ART - 26, 2, 22, 11);
  ctx.font = `700 ${lay.size}px ${fonts.display}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = rgb(th.text);
  const lh = lay.size * 1.0;
  const bandTop = 110;
  const bandBot = ART - 8;
  const totalH = lh * lay.lines.length;
  let by = Math.round(bandTop + (bandBot - bandTop - totalH) / 2 + lay.size * 0.82);
  for (const line of lay.lines) {
    ctx.fillText(line, 21, by);
    by += lh;
  }

  // 底部小字
  ctx.font = `700 6px ${fonts.type}`;
  ctx.fillStyle = rgb(th.faceLo);
  ctx.textAlign = 'right';
  ctx.fillText('SCOPE 95 // VGA', ART - 7, ART - 5);
  ctx.textAlign = 'left';
}

function drawBackArt(ctx, theme, track, fonts) {
  const th = theme;
  bevelRect(ctx, th, 0, 0, ART, ART, th.face);
  ctx.fillStyle = rgb(th.face);
  ctx.fillRect(3, 3, ART - 6, ART - 6);

  miniTitleBar(ctx, th, fonts, 'SCOPE95', 3);

  // 顶部大字：艺人名（一行，过长自动缩号；不写 SIDE B）
  const artist = String(track.artist || 'ORIGINAL MIX');
  const alay = layoutTitle(ctx, artist, fonts.display, ART - 16, 1, 34, 10);
  ctx.font = `700 ${alay.size}px ${fonts.display}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = rgb(th.artist || th.text);
  ctx.fillText(alay.lines[0], 8, 58);
  ctx.fillStyle = rgb(th.accent);
  ctx.fillRect(8, 64, 134, 2);

  // 曲名（最多两行）
  const title = String(track.title || 'UNTITLED');
  const lay = layoutTitle(ctx, title, fonts.display, ART - 16, 2, 17, 9);
  ctx.font = `700 ${lay.size}px ${fonts.display}`;
  ctx.fillStyle = rgb(th.text);
  const lh = lay.size * 1.02;
  let y = 79;
  for (const line of lay.lines) {
    ctx.fillText(line, 8, y);
    y += lh;
  }

  // 红黑拼条
  ctx.fillStyle = rgb(th.accent);
  ctx.fillRect(8, 106, 54, 6);
  ctx.fillStyle = rgb(th.faceDk);
  ctx.fillRect(64, 106, 78, 6);
  ctx.fillStyle = rgb(th.faceLo);
  ctx.fillRect(8, 115, 134, 1);

  // 条形码
  const r = mulberry32(0x2201);
  ctx.fillStyle = rgb(th.faceDk);
  let bx = 8;
  while (bx < 136) {
    const bw = 1 + Math.floor(r() * 3);
    ctx.fillRect(bx, 121, bw, 19);
    bx += bw + 1 + Math.floor(r() * 3);
  }

  // 顶部小标
  ctx.font = `700 6px ${fonts.type}`;
  ctx.fillStyle = rgb(th.faceLo);
  ctx.fillText('SCOPE 95 // STEREO', 8, 147);
}

/** 在 150×150 低清网格上画程序化美术，再最近邻放大到目标画布（res<100 时先降到更小的网格，像素更粗） */
function paintProcedural(target, TS, drawer, res = 100) {
  const low = createCanvas(ART, ART);
  const lc = low.getContext('2d');
  lc.imageSmoothingEnabled = false;
  drawer(lc);
  let src = low;
  const k = clamp(Number(res) / 100, 0.25, 2);
  if (k < 0.995) {
    const A = Math.max(24, Math.round(ART * k));
    const small = createCanvas(A, A);
    const sm = small.getContext('2d');
    sm.imageSmoothingEnabled = false;
    sm.drawImage(low, 0, 0, ART, ART, 0, 0, A, A);
    src = small;
  }
  const t = target.getContext('2d');
  t.imageSmoothingEnabled = false;
  t.clearRect(0, 0, TS, TS);
  t.drawImage(src, 0, 0, src.width, src.height, 0, 0, TS, TS);
}

/** 供 make-demo 等外部脚本复用：直接渲染一张程序化占位封面（Canvas，size×size） */
export function drawProceduralCover({ theme, track, fonts, size = 640, res = 100 }) {
  const c = createCanvas(size, size);
  paintProcedural(c, size, (ctx) => drawProceduralFront(ctx, theme, track, fonts), res);
  quantizeCanvas(c, theme.palette);
  return c;
}

// ---------- 封面画面参数（v3.4.0：亮度 / 对比度 / 饱和度 / 尺寸；v3.5.0：分辨率） ----------

/** 归一化封面画面参数（1 = 原样；res 为百分比，100 = 默认；范围与 config.js / web.js 同一口径） */
export function normalizeCoverFx(input) {
  const f = input || {};
  const pick = (v, [lo, hi], def) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.max(lo, Math.min(hi, n));
  };
  return {
    bright: pick(f.bright, COVER_LIMITS.bright, COVER_DEFAULTS.bright),
    contrast: pick(f.contrast, COVER_LIMITS.contrast, COVER_DEFAULTS.contrast),
    sat: pick(f.sat, COVER_LIMITS.sat, COVER_DEFAULTS.sat),
    scale: pick(f.scale, COVER_LIMITS.scale, COVER_DEFAULTS.scale),
    res: pick(f.res, COVER_LIMITS.res, COVER_DEFAULTS.res),
    q: pick(f.q, COVER_LIMITS.q, COVER_DEFAULTS.q),
  };
}

// ---------- 自备封面：低清化 + 交给整帧低色深量化 ----------

function drawUserFront(artCanvas, img, theme, TS, fx) {
  const { bright, contrast, sat } = fx;
  // 1) 缩到低清网格：复古层（q=0）默认约 TS/1.9（150 → 约 79px）；清晰层（q>0）网格 =
  //    TS × res/200（res 200% = 无网格全清，100% ≈ TS/2，25% = 极粗）；两种口径均越低越粗糙
  const k = clamp(Number(fx.res) / 100, 0.25, 2);
  const LR =
    fx.q > 0
      ? Math.min(TS, Math.max(16, Math.round(TS * (clamp(Number(fx.res), 25, 200) / 200))))
      : Math.min(TS, Math.max(16, Math.round((TS / 1.9) * k)));
  const low = createCanvas(LR, LR);
  const lc = low.getContext('2d');
  lc.imageSmoothingEnabled = true;
  lc.imageSmoothingQuality = 'high';
  const iw = img.width || 300;
  const ih = img.height || 300;
  const side = Math.min(iw, ih);
  lc.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, LR, LR);

  // 2) 轻提对比 + 饱和度（让量化后的色块更干脆），再按用户滑杆调 亮度 / 对比度 / 饱和度
  const id = lc.getImageData(0, 0, LR, LR);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const k = (lum - 128) * 0.22 * contrast;
    const sf = 0.12 * sat;
    d[i] = clamp((r + k + (r - lum) * sf) * bright, 0, 255);
    d[i + 1] = clamp((g + k + (g - lum) * sf) * bright, 0, 255);
    d[i + 2] = clamp((b + k + (b - lum) * sf) * bright, 0, 255);
  }
  lc.putImageData(id, 0, 0);

  // 3) 最近邻放大到纹理尺寸
  const t = artCanvas.getContext('2d');
  t.imageSmoothingEnabled = false;
  t.clearRect(0, 0, TS, TS);
  t.drawImage(low, 0, 0, LR, LR, 0, 0, TS, TS);

  // 4) 1px 深色描边（像 Win95 图片控件）
  t.strokeStyle = rgb(theme.faceDk);
  t.lineWidth = Math.max(1, TS / 150);
  const lw = t.lineWidth;
  t.strokeRect(lw / 2, lw / 2, TS - lw, TS - lw);
}

/** 程序化封面也套同一套 亮度 / 对比度 / 饱和度（全默认时跳过） */
function adjustFrontCanvas(canvas, fx) {
  if (fx.bright === 1 && fx.contrast === 1 && fx.sat === 1) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    d[i] = clamp(((lum + (r - lum) * fx.sat - 128) * fx.contrast + 128) * fx.bright, 0, 255);
    d[i + 1] = clamp(((lum + (g - lum) * fx.sat - 128) * fx.contrast + 128) * fx.bright, 0, 255);
    d[i + 2] = clamp(((lum + (b - lum) * fx.sat - 128) * fx.contrast + 128) * fx.bright, 0, 255);
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * 清晰层（v3.7.0）内保留部分复古色感：把纹理按主题调色板量化一份，再按原色占比 t 混合回原纹理（t=1 全彩，t 越小越贴复古抖动色）。
 * v3.8.0 起导出，供背景清晰层复用同一手法。
 */
export function blendPaletteQuantize(canvas, theme, t) {
  if (t >= 0.995) return;
  const quant = createCanvas(canvas.width, canvas.height);
  quant.getContext('2d').drawImage(canvas, 0, 0);
  quantizeCanvas(quant, theme.palette);
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.globalAlpha = 1 - t;
  ctx.drawImage(quant, 0, 0);
  ctx.restore();
}

// ---------- 3D 卡片舞台 ----------

export async function createCoverStage({ cover, track, theme, size = 300, deviceScale = 0.5, pixelScale = 1, fonts, coverFx = null, log = () => {} }) {
  const fx = normalizeCoverFx(coverFx);
  const q = clamp(fx.q / 100, 0, 1); // 清晰度 0–1：0 = 复古层内渲染（现状），> 0 = 清晰层
  let img = null;
  let source = 'procedural';
  if (cover && (cover.buffer || cover.path)) {
    try {
      img = await loadImage(cover.buffer || cover.path);
      source = cover.source || 'file';
    } catch (err) {
      const label = cover.path ? path.basename(cover.path) : '内嵌封面';
      log({ type: 'info', message: `封面读取失败，改用程序化封面：${label}（${err.message}）` });
    }
  }

  // 纹理尺寸：复古层 = 卡片显示尺寸；清晰层按清晰度向输出像素密度靠拢
  // （q=100 时纹理 ≈ 显示尺寸 × pixelScale，最近邻放大后无可见大像素）
  const TS = Math.max(96, Math.round(size * deviceScale * (1 + (pixelScale - 1) * q)));

  // 正面
  const frontTex = createCanvas(TS, TS);
  if (img) {
    drawUserFront(frontTex, img, theme, TS, fx);
    if (q > 0) blendPaletteQuantize(frontTex, theme, q);
  } else {
    paintProcedural(frontTex, TS, (ctx) => drawProceduralFront(ctx, theme, track, fonts), fx.res);
    adjustFrontCanvas(frontTex, fx);
  }

  // 背面
  const backTex = createCanvas(TS, TS);
  paintProcedural(backTex, TS, (ctx) => drawBackArt(ctx, theme, track, fonts), fx.res);

  const CARD = size;
  const THICK = CARD * CARD_THICK_RATIO;
  const THALF = THICK / 2;

  const bx = new Float32Array(TS + 1);
  const bp = new Float32Array(TS + 1);
  // 柔和阴影缓存画布（q > 0 清晰层专用，按需扩容）
  let shadowCv = null;
  let shadowCtx = null;

  const cardPop = (state) => {
    const pulse = state.pulse || 0;
    const bass = state.bass == null ? 0.4 : state.bass;
    return 1 + 0.03 * Math.min(pulse, 1.3) + 0.014 * (Math.min(bass, 1.2) - 0.35);
  };

  const stage = {
    frontTex,
    backTex,
    TS,
    size: CARD,
    source,
    theme,
    coverFx: fx,

    /**
     * 卡片本体：硬剪影投影 + 纸板厚度侧边 + 逐列透视贴图。
     * pxScale（v3.8.0）：调用方所在画布里 1 个舞台单位 = 多少设备像素（复古层传 s，
     * 清晰层传输出换算比），用于把阴影模糊半径换算成设备像素；不传则按 1 处理。
     * 阴影与清晰度联动（q）：0 = 复古硬剪影（右下硬偏移、55% 不透明度、无模糊）；
     * q 越高偏移与范围越大、不透明度越低、边缘越柔（blur 半径 ∝ q × pxScale），
     * 避免高清卡片下面还压着一块低清硬黑影的违和感。
     */
    draw(ctx, state, cx, cy, pxScale = 1) {
      const th = theme;
      const { angle = 0 } = state;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const absC = Math.abs(cosA);
      const front = cosA >= 0;
      const tex = front ? frontTex : backTex;
      const faceW = front ? THALF : -THALF;
      const scale = cardPop(state);

      const project = (u, w) => {
        const x = u * cosA + w * sinA;
        const z = -u * sinA + w * cosA;
        const p = CAM_DIST / (CAM_DIST - z);
        return { sx: cx + x * p * scale, p };
      };

      if (absC > 0.012) {
        for (let j = 0; j <= TS; j++) {
          const uTex = (j / TS - 0.5) * CARD;
          const uLocal = front ? uTex : -uTex;
          const pr = project(uLocal, faceW);
          bx[j] = pr.sx;
          bp[j] = pr.p;
        }
      }

      // ---- 黑色剪影投影：随清晰度从硬剪影过渡到柔和放大阴影 ----
      // q > 0 时先画到缓存画布再一次性 blur 贴回（逐矩形套滤镜每帧 150 次高斯模糊，实测慢一个数量级）
      if (absC > 0.012) {
        const grow = 1 + q * 0.45;
        const ox = (7 + 2 * Math.min(state.pulse || 0, 1.2)) * grow;
        const oy = 7 * grow;
        const blurPx = q > 0.01 ? q * 6.5 * Math.max(pxScale, 0.001) : 0;
        const alpha = 0.55 - 0.17 * q;
        if (blurPx > 0.3) {
          // 剪影包围盒（bx 单调，两端即极值）
          let bxMin = Math.min(bx[0], bx[TS]);
          let bxMax = Math.max(bx[0], bx[TS]);
          let pMax = 0;
          for (let j = 0; j <= TS; j++) pMax = Math.max(pMax, bp[j]);
          const pad = Math.ceil(blurPx * 2 + 10);
          const w = Math.ceil(bxMax - bxMin + ox + pad * 2 + 4);
          const h = Math.ceil((CARD * pMax * scale) + oy + pad * 2 + 4);
          if (!shadowCv || shadowCv.width < w || shadowCv.height < h) {
            shadowCv = createCanvas(w, h);
            shadowCtx = shadowCv.getContext('2d');
          }
          const originX = bxMin - pad;
          const originY = cy - (CARD * pMax * scale) / 2 + oy - pad;
          shadowCtx.setTransform(1, 0, 0, 1, 0, 0);
          shadowCtx.globalCompositeOperation = 'source-over';
          shadowCtx.clearRect(0, 0, shadowCv.width, shadowCv.height);
          shadowCtx.fillStyle = rgba(th.faceDk, 1);
          for (let j = 0; j < TS; j++) {
            const x0 = bx[j];
            const x1 = bx[j + 1];
            if (x1 - x0 <= 0.0005) continue;
            const pMid = (bp[j] + bp[j + 1]) * 0.5;
            const dh = CARD * pMid * scale;
            shadowCtx.fillRect(x0 + ox - originX, cy - dh / 2 + oy - originY, x1 - x0 + 0.4, dh);
          }
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = alpha;
          ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
          ctx.drawImage(shadowCv, 0, 0, w, h, originX, originY, w, h);
          ctx.restore();
        } else {
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = rgba(th.faceDk, alpha);
          for (let j = 0; j < TS; j++) {
            const x0 = bx[j];
            const x1 = bx[j + 1];
            if (x1 - x0 <= 0.0005) continue;
            const pMid = (bp[j] + bp[j + 1]) * 0.5;
            const dh = CARD * pMid * scale;
            ctx.fillRect(x0 + ox, cy - dh / 2 + oy, x1 - x0 + 0.4, dh);
          }
          ctx.restore();
        }
      }

      // ---- 可见侧边：灰纸板厚度 ----
      if (Math.abs(sinA) > 0.05) {
        const uSide = sinA > 0 ? -CARD / 2 : CARD / 2;
        const a = project(uSide, THALF);
        const b = project(uSide, -THALF);
        const hA = CARD * a.p * scale;
        const hB = CARD * b.p * scale;
        ctx.beginPath();
        ctx.moveTo(a.sx, cy - hA / 2);
        ctx.lineTo(b.sx, cy - hB / 2);
        ctx.lineTo(b.sx, cy + hB / 2);
        ctx.lineTo(a.sx, cy + hA / 2);
        ctx.closePath();
        ctx.fillStyle = rgb(shade(th.face, -0.22));
        ctx.fill();
        ctx.strokeStyle = rgb(th.faceDk);
        ctx.lineWidth = 1;
        ctx.stroke();
        // 纸板层纹
        ctx.save();
        ctx.clip();
        const edgeX = Math.min(a.sx, b.sx);
        const edgeW = Math.abs(b.sx - a.sx);
        ctx.fillStyle = rgba(th.faceLo, 0.8);
        for (let k = 1; k <= 3; k++) {
          ctx.fillRect(edgeX, cy - CARD * 0.5 * scale + (CARD * scale * k) / 4, edgeW, 1);
        }
        ctx.restore();
      }

      // ---- 逐列贴图（透视 + 分档硬阴面） ----
      if (absC > 0.012) {
        const bandAlpha = absC > 0.86 ? 0 : absC > 0.62 ? 0.1 : absC > 0.36 ? 0.24 : 0.42;
        for (let j = 0; j < TS; j++) {
          const x0 = bx[j];
          const x1 = bx[j + 1];
          let dw = x1 - x0;
          if (dw <= 0.0005) continue;
          dw += 0.35;
          const pMid = (bp[j] + bp[j + 1]) * 0.5;
          const dh = CARD * pMid * scale;
          const dy = cy - dh / 2;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(tex, j, 0, 1, TS, x0, dy, dw, dh);
          if (bandAlpha > 0.004) {
            ctx.fillStyle = rgba(th.faceDk, bandAlpha);
            ctx.fillRect(x0, dy, dw, dh);
          }
        }
        // 卡片 1px 黑描边（近侧）
        const nearLeft = cosA * sinA >= 0;
        const nx = nearLeft ? bx[0] : bx[TS];
        const np = nearLeft ? bp[0] : bp[TS];
        const nh = CARD * np * scale;
        ctx.fillStyle = rgba(th.faceDk, 0.85);
        ctx.fillRect(nx - 0.6, cy - nh / 2, 1.4, nh);
      }
    },
  };
  return stage;
}
