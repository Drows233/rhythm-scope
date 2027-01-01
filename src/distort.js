import { createCanvas } from '@napi-rs/canvas';
import { clamp } from './utils.js';

/**
 * 画面失真器：把低分辨率场景压成低色深调色板，并叠加模拟信号故障。
 *
 * 每个输出像素做四件事（全部在低分辨率缓冲里完成，再最近邻放大）：
 *   1. 行偏移：按行做正弦「行同步抖动」+ 重拍高频左右抖 + 偶尔整幅垂直滚动；
 *   2. 水平撕裂：重拍 / 乐句切换时切 1–3 条横带整体平移，像信号断了；
 *   3. 过曝：重拍给 RGB 整体加白热偏移，亮部被推到调色板最亮色；
 *   4. 量化：加 4×4 Bayer 有序抖动后查 LUT 落到调色板（VGA 低色深）；
 *      极偶尔切到「反相」或「红蓝对调」调色板一帧，像显存花屏。
 */

const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

// ---------- 失真特效开关（v3.6.0） ----------

/** 可单独开关的失真特效 id（量化抖动与扫描线明暗是基础质感，不提供开关） */
export const FX_FIELDS = ['wave', 'shake', 'tear', 'lines', 'roll', 'flower', 'hot'];

/** 特效说明（网页按钮 / 文档共用） */
export const FX_OPTIONS = [
  { id: 'wave', label: '波浪扭曲', desc: '整幅正弦波状左右摆动' },
  { id: 'shake', label: '行同步抖动', desc: '整幅画面横向抖动' },
  { id: 'tear', label: '水平撕裂', desc: '横带整体错位像信号断了' },
  { id: 'lines', label: '单行抽动', desc: '随机扫描线额外错开' },
  { id: 'roll', label: '垂直滚动', desc: '整幅上下滚动一截' },
  { id: 'flower', label: '花屏反色', desc: '偶尔反相 / 红蓝对调一帧' },
  { id: 'hot', label: '过曝白热', desc: '重拍时画面整体加白' },
];

/** 归一化特效开关：缺省全开；只认 FX_FIELDS 里的布尔值，其余忽略 */
export function normalizeEffects(input) {
  const out = {};
  for (const id of FX_FIELDS) out[id] = true;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const id of FX_FIELDS) {
      const v = input[id];
      if (v === false || v === 0 || v === 'false' || v === 'off') out[id] = false;
    }
  }
  return out;
}

/** 确定性 0..1 伪随机（同一帧号每次结果一致） */
function hash01(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function toUint32(c) {
  return ((255 << 24) | ((c[2] & 255) << 16) | ((c[1] & 255) << 8) | (c[0] & 255)) >>> 0;
}

/** 32×32×32 的 5-bit RGB → 调色板下标查找表（加权欧氏距离，偏绿） */
function buildLut(palette) {
  const lut = new Uint8Array(32768);
  const n = palette.length;
  for (let r = 0; r < 32; r++) {
    const R = r * 8 + 4;
    for (let g = 0; g < 32; g++) {
      const G = g * 8 + 4;
      for (let b = 0; b < 32; b++) {
        const B = b * 8 + 4;
        let best = 0;
        let bd = Infinity;
        for (let k = 0; k < n; k++) {
          const p = palette[k];
          const dr = R - p[0];
          const dg = G - p[1];
          const db = B - p[2];
          const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
          if (d < bd) {
            bd = d;
            best = k;
          }
        }
        lut[(r << 10) | (g << 5) | b] = best;
      }
    }
  }
  return lut;
}

function nearestIndex(palette, c) {
  let best = 0;
  let bd = Infinity;
  for (let k = 0; k < palette.length; k++) {
    const p = palette[k];
    const dr = c[0] - p[0];
    const dg = c[1] - p[1];
    const db = c[2] - p[2];
    const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  return best;
}

/**
 * @param {object} opts
 * @param {number} opts.width   低分辨率场景宽（如 640）
 * @param {number} opts.height  低分辨率场景高（如 360）
 * @param {object} opts.theme   主题（用到 palette）
 * @param {object} [opts.effects] 失真特效开关（normalizeEffects 口径，缺省全开）
 * @param {number} [opts.dynamics] 视觉动态程度（v3.8.0，0–200%，默认 100）：缩放 bass 等
 *   音频驱动的失真幅度（重拍 / 低音越猛反应越夸张，调低更克制；flash / kick 已在驱动器缩放）
 */
export function createDistorter({ width, height, theme, effects, dynamics }) {
  const W = width;
  const H = height;
  const fx = normalizeEffects(effects);
  const dyn = dynamics === undefined ? 1 : clamp(Number(dynamics) / 100, 0, 2);
  const palette = theme.palette;
  const lut = buildLut(palette);

  // 三套显示调色板：正常 / 反相 / 红蓝对调（都按基础调色板序号索引）
  const palNormal = palette.map(toUint32);
  const palInvert = palette.map((c) => {
    const comp = [255 - c[0], 255 - c[1], 255 - c[2]];
    return toUint32(palette[nearestIndex(palette, comp)]);
  });
  const palSwap = palette.map((c) => {
    const sw = [c[2], c[1], c[0]];
    return toUint32(palette[nearestIndex(palette, sw)]);
  });
  const pals = [palNormal, palInvert, palSwap];

  const outCanvas = createCanvas(W, H);
  const octx = outCanvas.getContext('2d');
  const outImg = octx.createImageData(W, H);
  const out32 = new Uint32Array(outImg.data.buffer);

  const rowDx = new Int32Array(H);
  const rowOff = new Float32Array(4);

  /**
   * 处理一帧：读入 sceneCanvas（低分辨率、不透明），输出量化+故障后的低分辨率画布。
   */
  function process(sceneCanvas, state) {
    const sctx = sceneCanvas.getContext('2d');
    const img = sctx.getImageData(0, 0, W, H);
    const src = img.data;

    const t = state.t || 0;
    // 故障随机种子按「时间 × 30」取（而不是物理帧号）：30fps / 60fps 每秒的撕裂、抽动、花屏密度一致，
    // 同一时刻的预览静帧与成片帧也落在同一故障状态上
    const f = t * 30;
    const fl = clamp(state.flash || 0, 0, 1.6);
    const bass = clamp(state.bass || 0, 0, 1.2);
    const kick = clamp(state.sectionKick || 0, 0, 1);

    // ---- 参数 ----
    const shake = fx.shake ? Math.round((Math.sin(t * 61.3) + Math.sin(t * 37.1) * 0.6) * (0.5 + 1.8 * fl)) : 0;
    const wobAmp = fx.wave ? 0.55 + 2.1 * Math.min(bass, 1) * dyn + 2.6 * Math.min(fl, 1.2) : 0;
    const wobPhase = t * 15.0;
    const wobFreq = 0.062 + 0.026 * Math.sin(t * 1.3);
    const wobDrift = 0.5 + 0.5 * Math.sin(t * 2.1 + 0.7);

    // 水平撕裂带
    const tearP = fx.tear ? 0.03 + 0.3 * clamp(fl - 0.35, 0, 1) + 0.55 * clamp(kick - 0.2, 0, 1) : 0;
    const nTears = hash01(f * 1.37 + 3.1) < tearP ? 1 + Math.floor(hash01(f * 2.11 + 1.7) * 2.6) : 0;
    const tearY = [];
    const tearH = [];
    const tearDx = [];
    for (let i = 0; i < nTears; i++) {
      tearY.push(Math.floor(hash01(f * 7.1 + i * 3.3) * Math.max(1, H - 6)));
      tearH.push(Math.max(2, Math.floor((0.012 + hash01(f * 8.3 + i * 1.9) * 0.075) * H)));
      tearDx.push(Math.round((hash01(f * 9.7 + i * 2.3) - 0.5) * 2 * (9 + 34 * Math.min(fl, 1.2))));
    }

    // 单行抽动：每帧随机几条扫描线额外错开几像素
    const nLines = fx.lines ? 1 + Math.floor(hash01(f * 6.13 + 4.7) * (2.2 + 3.2 * Math.min(fl, 1.2))) : 0;
    const lineY = [];
    const lineDx = [];
    for (let i = 0; i < nLines; i++) {
      lineY.push(Math.floor(hash01(f * 6.71 + i * 2.9) * H));
      lineDx.push(Math.round((hash01(f * 7.37 + i * 4.1) - 0.5) * 2 * (2 + 7 * Math.min(fl + bass * 0.4 * dyn, 1.2))));
    }

    // 偶发垂直滚动（场同步失真）
    let roll = 0;
    if (fx.roll && hash01(f * 3.71 + 5.3) < 0.015 + 0.11 * clamp(fl - 0.8, 0, 1.2) + 0.18 * clamp(kick - 0.4, 0, 1)) {
      roll = Math.round((hash01(f * 4.13 + 2.9) - 0.5) * 18);
    }

    // 调色板花屏
    let variant = 0;
    if (fx.flower && hash01(f * 5.17 + 8.7) < 0.035 + 0.22 * clamp(fl - 0.75, 0, 1)) {
      variant = hash01(f * 5.71 + 1.3) < 0.5 ? 1 : 2;
    }
    const p32 = pals[variant];

    // 过曝白热偏移
    const hot = fx.hot ? 66 * clamp(fl - 0.3, 0, 1.2) + 28 * kick : 0;
    const spread = 34;

    // ---- 行偏移 ----
    for (let y = 0; y < H; y++) {
      const wob = fx.wave
        ? Math.sin(y * wobFreq + wobPhase) * wobAmp * wobDrift + Math.sin(y * 0.017 + t * 2.3) * 0.9 * Math.min(fl, 1)
        : 0;
      let dx = shake + Math.round(wob);
      for (let i = 0; i < nTears; i++) {
        if (y >= tearY[i] && y < tearY[i] + tearH[i]) dx += tearDx[i];
      }
      for (let i = 0; i < nLines; i++) {
        if (y === lineY[i]) dx += lineDx[i];
      }
      rowDx[y] = dx;
    }

    // ---- 逐像素：行偏移 + 扫描线 + Bayer 抖动 + 查表 ----
    for (let y = 0; y < H; y++) {
      const sy = ((y - roll) % H + H) % H;
      const sRow = sy * W * 4;
      const dx = rowDx[y];
      const dim = y & 1 ? 0.93 : 1;
      const bayerRow = (y & 3) * 4;
      for (let k = 0; k < 4; k++) rowOff[k] = ((BAYER4[bayerRow + k] - 7.5) / 16) * spread;

      let di = y * W;
      for (let x = 0; x < W; x++) {
        let sx = x - dx;
        if (sx < 0) sx = 0;
        else if (sx >= W) sx = W - 1;
        const si = sRow + sx * 4;
        const off = rowOff[x & 3];
        let r = src[si] * dim + hot + off;
        let g = src[si + 1] * dim + hot + off;
        let b = src[si + 2] * dim + hot + off;
        const ir = r <= 0 ? 0 : r >= 255 ? 31 : r >> 3;
        const ig = g <= 0 ? 0 : g >= 255 ? 31 : g >> 3;
        const ib = b <= 0 ? 0 : b >= 255 ? 31 : b >> 3;
        // 保留源 alpha（v3.8.0 背景清晰层：客户区挖空后透明像素保持透明）
        const a = src[si + 3];
        const px = p32[lut[(ir << 10) | (ig << 5) | ib]];
        out32[di++] = a === 255 ? px : ((px & 0xffffff) | (a << 24)) >>> 0;
      }
    }

    octx.putImageData(outImg, 0, 0);
    return outCanvas;
  }

  return { process, outCanvas, lut };
}

export { hash01 };

/**
 * 把一张现成画布按调色板做 Bayer 有序抖动量化（供封面样张等静态输出复用同一套低色深质感）。
 */
export function quantizeCanvas(canvas, palette) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const lut = buildLut(palette);
  const spread = 34;
  for (let y = 0; y < H; y++) {
    const brow = (y & 3) * 4;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const off = ((BAYER4[brow + (x & 3)] - 7.5) / 16) * spread;
      const r = clamp(d[i] + off, 0, 255);
      const g = clamp(d[i + 1] + off, 0, 255);
      const b = clamp(d[i + 2] + off, 0, 255);
      const c = palette[lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)]];
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
