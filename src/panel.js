import { createCanvas } from '@napi-rs/canvas';
import { clamp, rgba, rgb, parseTrackName, fitText } from './utils.js';
import { shade } from './texture.js';

/**
 * 舞台版式（逻辑坐标）：
 *   - 16:9（B 站横屏）：1280×720，标题在左、封面在右、波形在下（v3.0 起的经典构图）；
 *   - 9:16（抖音竖屏）：720×1280，标题在上、封面居中、波形在下，三块纵向堆叠；
 *   - 1:1（方屏）：960×960，标题左上、封面右上、波形占下半。
 * 输出任意分辨率时按 输出宽 / 逻辑宽 整体等比缩放。
 *
 * SCOPE 95：画面是一台 Windows 95 桌面上的小窗口——
 *   - 蓝青桌面（带 4px 抖动点阵）+ 立体浮雕灰窗（#c0c0c0 / 白高光 / 黑阴影 / 海军蓝标题栏）；
 *   - 标题栏左侧应用小图标、白色 Tahoma 粗体窗口名（曲名 - 艺人）、右侧最小化/最大化/关闭按钮；
 *   - 窗口里只有三样东西（没有播放控件、频谱、BPM、时间码）：
 *       1. 歌名：大号 Tahoma 粗体黑字 + 硬白阴影 + 焦点虚线框（素、不花哨）；
 *          歌名正上方一行艺人名（同字体，比大字略小）；
 *       2. 封面：3D 旋转卡纸，放在内凹的灰色相框里（每 phraseBeats 拍完整翻一圈）；
 *       3. 波形：内凹黑屏，荧光像素波形 + 虚线中轴。
 *   - 底部一条空的 Win95 状态栏。
 *
 * 低色深量化与信号故障（撕裂 / 行抖 / 花屏）在 distort.js 里对整帧统一做。
 */

export const ASPECTS = {
  '16:9': {
    key: '16:9',
    id: 'bili',
    name: 'B站横屏',
    hint: '横屏 16:9 · 适合 B 站',
    W: 1280,
    H: 720,
    layout: {
      win: { x: 28, y: 20, w: 1224, h: 680 },
      titleBarH: 34,
      title: { x: 84, bottom: 422, maxW: 680, maxLines: 2, startPx: 118, minPx: 42 },
      coverFrame: { x: 840, y: 76, w: 376, h: 376 },
      cover: { cx: 1028, cy: 264, size: 300 },
      waveFrame: { x: 52, y: 456, w: 1176, h: 204 },
      wave: { x: 64, y: 466, w: 1152, h: 184 },
    },
  },
  '9:16': {
    key: '9:16',
    id: 'douyin',
    name: '抖音竖屏',
    hint: '竖屏 9:16 · 适合抖音 / 短视频',
    W: 720,
    H: 1280,
    layout: {
      win: { x: 16, y: 24, w: 688, h: 1232 },
      titleBarH: 34,
      title: { x: 54, bottom: 380, maxW: 612, maxLines: 2, startPx: 104, minPx: 38 },
      coverFrame: { x: 140, y: 428, w: 440, h: 440 },
      cover: { cx: 360, cy: 648, size: 352 },
      waveFrame: { x: 32, y: 920, w: 656, h: 292 },
      wave: { x: 44, y: 930, w: 632, h: 272 },
    },
  },
  '1:1': {
    key: '1:1',
    id: 'square',
    name: '方屏',
    hint: '方形 1:1 · 适合动态 / 封面图',
    W: 960,
    H: 960,
    layout: {
      win: { x: 20, y: 20, w: 920, h: 920 },
      titleBarH: 34,
      title: { x: 64, bottom: 396, maxW: 456, maxLines: 2, startPx: 88, minPx: 36 },
      coverFrame: { x: 560, y: 84, w: 340, h: 340 },
      cover: { cx: 730, cy: 254, size: 272 },
      waveFrame: { x: 36, y: 520, w: 888, h: 300 },
      wave: { x: 48, y: 530, w: 864, h: 280 },
    },
  },
};

/** 各画幅支持的输出分辨率预设（720p / 1080p / 1440p 2K / 2160p 4K） */
export const RESOLUTIONS = {
  '16:9': { '540p': [960, 540], '720p': [1280, 720], '1080p': [1920, 1080], '1440p': [2560, 1440], '2160p': [3840, 2160] },
  '9:16': { '540p': [540, 960], '720p': [720, 1280], '1080p': [1080, 1920], '1440p': [1440, 2560], '2160p': [2160, 3840] },
  '1:1': { '540p': [540, 540], '720p': [720, 720], '1080p': [1080, 1080], '1440p': [1440, 1440], '2160p': [2160, 2160] },
};

const ASPECT_ALIASES = {
  '16:9': '16:9', '16x9': '16:9', '16-9': '16:9', bili: '16:9', bilibili: '16:9', wide: '16:9', landscape: '16:9', horizontal: '16:9', '横屏': '16:9', 'b站': '16:9', 'b站横屏': '16:9',
  '9:16': '9:16', '9x16': '9:16', '9-16': '9:16', douyin: '9:16', tiktok: '9:16', vertical: '9:16', portrait: '9:16', '竖屏': '9:16', '抖音': '9:16', '抖音竖屏': '9:16',
  '1:1': '1:1', '1x1': '1:1', '1-1': '1:1', square: '1:1', '方屏': '1:1', '方形': '1:1', '正方形': '1:1',
};

/** 把画幅名 / 别名 / 比例归一化成 '16:9' | '9:16' | '1:1'，无法识别返回 null */
export function normalizeAspect(input) {
  const raw = String(input === undefined || input === null ? '' : input).trim().toLowerCase();
  if (!raw) return null;
  return ASPECT_ALIASES[raw] || null;
}

/** 取画幅定义（找不到时退回 16:9） */
export function getAspect(input) {
  const key = normalizeAspect(input) || '16:9';
  return ASPECTS[key];
}

/** 某画幅的版式（逻辑坐标） */
export function getLayout(input) {
  return getAspect(input).layout;
}

/** 由版式推出窗口客户区（虚化背景的绘制范围，逻辑坐标） */
export function clientOf(layout) {
  const win = layout.win;
  const y = win.y + 4 + layout.titleBarH;
  return { x: win.x + 4, y, w: win.w - 8, h: win.y + win.h - 4 - y };
}

/** 默认 16:9 的兼容导出 */
export const STAGE = { W: ASPECTS['16:9'].W, H: ASPECTS['16:9'].H };
export const LAYOUT = ASPECTS['16:9'].layout;

/** 窗口客户区（16:9 默认版；其它画幅用 clientOf(layout)） */
export const CLIENT = clientOf(LAYOUT);

/** 虚化背景参数范围（与网页滑杆 / 配置校验共用同一套口径）；q = 背景清晰度（v3.8.0，0 = 复古 / 100 = 高清清晰层） */
export const BG_LIMITS = { blurMax: 40, dimMax: 0.8, satMax: 200, resMin: 5, resMax: 100, qMin: 0, qMax: 100 };

/** 封面画面参数（v3.4.0）：亮度 / 对比度 / 饱和度 / 尺寸（1 = 原样）+ 分辨率（v3.5.0：百分比，100 = 默认）+ 清晰度（v3.7.0：百分比，0 = 复古 / 100 = 高清）；与网页滑杆 / 配置校验共用 */
export const COVER_DEFAULTS = { bright: 1, contrast: 1, sat: 1, scale: 1, res: 100, q: 0 };
export const COVER_LIMITS = {
  bright: [0.5, 1.5],
  contrast: [0.5, 1.5],
  sat: [0, 2],
  scale: [0.7, 1.15],
  res: [25, 200],
  q: [0, 100],
};

function clampNum(v, lo, hi, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, n));
}

// ---------------- Win95 立体边框 ----------------

/** 凸起（按钮 / 窗口外框）：左上高光、右下阴影 */
function raisedRect(ctx, x, y, w, h, th, face = th.face) {
  ctx.fillStyle = rgb(face);
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = rgb(th.faceHi);
  ctx.fillRect(x, y, w - 2, 2);
  ctx.fillRect(x, y, 2, h - 2);
  ctx.fillStyle = rgb(th.faceDk);
  ctx.fillRect(x, y + h - 2, w, 2);
  ctx.fillRect(x + w - 2, y, 2, h);
  ctx.fillStyle = rgb(th.faceLight);
  ctx.fillRect(x + 2, y + 2, w - 5, 1);
  ctx.fillRect(x + 2, y + 2, 1, h - 5);
  ctx.fillStyle = rgb(th.faceLo);
  ctx.fillRect(x + 2, y + h - 3, w - 5, 1);
  ctx.fillRect(x + w - 3, y + 2, 1, h - 5);
}

/** 凹陷（输入框 / 面板 / 状态栏）：左上阴影、右下高光 */
function sunkenRect(ctx, x, y, w, h, th, face = th.face) {
  ctx.fillStyle = rgb(face);
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = rgb(th.faceLo);
  ctx.fillRect(x, y, w - 2, 2);
  ctx.fillRect(x, y, 2, h - 2);
  ctx.fillStyle = rgb(th.faceHi);
  ctx.fillRect(x, y + h - 2, w, 2);
  ctx.fillRect(x + w - 2, y, 2, h);
  ctx.fillStyle = rgb(th.faceDk);
  ctx.fillRect(x + 2, y + 2, w - 5, 1);
  ctx.fillRect(x + 2, y + 2, 1, h - 5);
  ctx.fillStyle = rgb(th.faceLight);
  ctx.fillRect(x + 2, y + h - 3, w - 5, 1);
  ctx.fillRect(x + w - 3, y + 2, 1, h - 5);
}

// ---------------- 背景：桌面 + 窗口 ----------------

function drawDesktop(ctx, th, W, H) {
  ctx.fillStyle = rgb(th.desktop);
  ctx.fillRect(0, 0, W, H);
  // 4px 抖动点阵（低色深抖出来的桌面纹理）
  ctx.fillStyle = rgba(th.desktopDot, 0.55);
  for (let y = 0; y < H; y += 4) {
    for (let x = ((y >> 2) & 1) * 4; x < W; x += 8) ctx.fillRect(x, y, 1, 1);
  }
}

function drawTitleBarIcon(ctx, th, x, y) {
  ctx.fillStyle = rgb(th.faceDk);
  ctx.fillRect(x, y, 24, 24);
  ctx.fillStyle = rgb(th.waveA);
  ctx.fillRect(x + 1, y + 1, 22, 1);
  ctx.fillRect(x + 1, y + 22, 22, 1);
  ctx.fillRect(x + 1, y + 1, 1, 22);
  ctx.fillRect(x + 22, y + 1, 1, 22);
  // 图标里的像素波形
  const pts = [
    [4, 13], [5, 10], [6, 9], [7, 11], [8, 15], [9, 16], [10, 12], [11, 7],
    [12, 6], [13, 8], [14, 13], [15, 15], [16, 12], [17, 10], [18, 12], [19, 15],
  ];
  ctx.fillStyle = rgb(th.waveA);
  for (const [px, py] of pts) ctx.fillRect(x + px, y + py, 2, 3);
  ctx.fillStyle = rgb(th.accent);
  ctx.fillRect(x + 17, y + 4, 3, 3);
}

function drawTitleBarButtons(ctx, th, x, y) {
  const BW = 28;
  const BH = 26;
  const gap = 2;
  for (let i = 0; i < 3; i++) {
    const bx = x + i * (BW + gap);
    raisedRect(ctx, bx, y, BW, BH, th);
    ctx.fillStyle = rgb(th.faceDk);
    if (i === 0) {
      // 最小化：底部一条粗横杠
      ctx.fillRect(bx + 8, y + BH - 10, 9, 2);
    } else if (i === 1) {
      // 最大化：粗顶边方框
      ctx.fillRect(bx + 8, y + 6, 12, 2);
      ctx.fillRect(bx + 8, y + 6, 2, 10);
      ctx.fillRect(bx + 18, y + 6, 2, 10);
      ctx.fillRect(bx + 8, y + 14, 12, 2);
    } else {
      // 关闭：像素叉
      for (let k = 0; k < 5; k++) {
        ctx.fillRect(bx + 9 + k * 2, y + 8 + k * 2, 2, 2);
        ctx.fillRect(bx + 17 - k * 2, y + 8 + k * 2, 2, 2);
      }
    }
  }
  return BW * 3 + gap * 2;
}

/**
 * 把自备图片做成「窗口客户区大小」的虚化底图（只在建舞台时算一次，静态复用）：
 *   - cover 裁切铺满客户区，四周再外扩 3 倍模糊半径，避免 blur 在边缘露出透明/底色；
 *   - blur / saturate 走 canvas filter；
 *   - res（5–100%，v3.5.0）：小于 100 时把糊好的底图降到小画布再最近邻放大成马赛克块（越低越粗糙）；
 *   - 压暗用黑色半透明覆盖层；背景图带透明像素时先垫主题 face 色。
 *   - v3.8.0 背景清晰层：渲染器在 bgQ > 0 时用输出分辨率客户区尺寸再调一次（scale = 输出换算比），
 *     画布保持透明度语义（整张不透明，直接当清晰底图用）。
 */
export function makeBlurredBackground(img, { width, height, scale, blur, dim, sat, face, res = 100 }) {
  const out = createCanvas(width, height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = rgb(face);
  ctx.fillRect(0, 0, width, height);

  const iw = img.width || 1;
  const ih = img.height || 1;
  const blurPx = Math.max(0, blur) * scale; // 逻辑像素 → 低分辨率设备像素
  const pad = blurPx > 0.05 ? Math.ceil(blurPx * 3) + 1 : 0;
  const sc = Math.max((width + pad * 2) / iw, (height + pad * 2) / ih);
  const dw = iw * sc;
  const dh = ih * sc;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const filters = [];
  if (blurPx > 0.05) filters.push(`blur(${blurPx.toFixed(2)}px)`);
  if (Math.abs(sat - 100) > 0.5) filters.push(`saturate(${sat.toFixed(0)}%)`);
  if (filters.length) ctx.filter = filters.join(' ');
  ctx.drawImage(img, (width - dw) / 2, (height - dh) / 2, dw, dh);
  ctx.filter = 'none';

  // 背景分辨率：降到小画布再最近邻放大 → 低分辨率马赛克（100% 跳过）
  if (res < 99.5) {
    const sw = Math.max(8, Math.round((width * res) / 100));
    const sh = Math.max(8, Math.round((height * res) / 100));
    if (sw < width || sh < height) {
      const small = createCanvas(sw, sh);
      const sm = small.getContext('2d');
      sm.imageSmoothingEnabled = true;
      sm.imageSmoothingQuality = 'high';
      sm.drawImage(out, 0, 0, width, height, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, sw, sh, 0, 0, width, height);
      ctx.imageSmoothingEnabled = true;
    }
  }

  if (dim > 0.001) {
    ctx.fillStyle = `rgba(0, 0, 0, ${dim.toFixed(3)})`;
    ctx.fillRect(0, 0, width, height);
  }
  return out;
}

function drawWindow(ctx, th, fonts, track, W, H, bgCanvas = null, layout = LAYOUT, hollowClient = false) {
  const win = layout.win;
  raisedRect(ctx, win.x, win.y, win.w, win.h, th);

  // 标题栏
  const tbX = win.x + 4;
  const tbY = win.y + 4;
  const tbW = win.w - 8;
  const tbH = layout.titleBarH;
  if (th.titleA[0] === th.titleB[0] && th.titleA[1] === th.titleB[1] && th.titleA[2] === th.titleB[2]) {
    ctx.fillStyle = rgb(th.titleA);
  } else {
    const g = ctx.createLinearGradient(tbX, 0, tbX + tbW, 0);
    g.addColorStop(0, rgb(th.titleA));
    g.addColorStop(1, rgb(th.titleB));
    ctx.fillStyle = g;
  }
  ctx.fillRect(tbX, tbY, tbW, tbH);

  // 窗口名：曲名 - 艺人（白色 Tahoma 粗体，截断）
  const btnW = 28 * 3 + 2 * 2;
  const btnX = tbX + tbW - 4 - btnW;
  const btnY = tbY + Math.round((tbH - 26) / 2);
  drawTitleBarButtons(ctx, th, btnX, btnY);
  drawTitleBarIcon(ctx, th, tbX + 6, tbY + 5);

  const capX = tbX + 36;
  const capMax = btnX - capX - 10;
  ctx.save();
  ctx.font = `700 17px ${fonts.display}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = rgb(th.titleText);
  const caption = fitText(ctx, `${track.title} - ${track.artist}`, capMax);
  ctx.fillText(caption, capX, tbY + tbH / 2 + 1);
  ctx.restore();

  // 客户区（背景清晰层 hollowClient = true 时留成透明孔：失真场景叠在高清背景上，
  // 黑屏 / 相框 / 磨砂底板等面板仍画在孔内，盖在清晰背景上；
  // 桌面底色已画满全幅，这里把客户区抹成透明才算真正挖空）
  const clX = win.x + 4;
  const clY = tbY + tbH;
  const clW = win.w - 8;
  const clH = win.y + win.h - 4 - clY;
  if (hollowClient) {
    ctx.clearRect(clX, clY, clW, clH);
  } else {
    ctx.fillStyle = rgb(th.face);
    ctx.fillRect(clX, clY, clW, clH);
  }

  // 自定义虚化背景：铺满窗口客户区（标题栏、相框、黑屏、状态栏仍盖在它上面）
  if (bgCanvas) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(clX, clY, clW, clH);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bgCanvas, clX, clY, clW, clH);
    ctx.restore();
  }

  // 封面相框：内凹灰色面板 + 轻微棋盘格底纹
  const cf = layout.coverFrame;
  sunkenRect(ctx, cf.x, cf.y, cf.w, cf.h, th, th.face);
  ctx.save();
  ctx.beginPath();
  ctx.rect(cf.x + 4, cf.y + 4, cf.w - 8, cf.h - 8);
  ctx.clip();
  ctx.fillStyle = rgba(shade(th.face, -0.14), 0.9);
  for (let y = cf.y + 4; y < cf.y + cf.h - 4; y += 8) {
    for (let x = cf.x + 4; x < cf.x + cf.w - 4; x += 8) {
      if ((((x - cf.x) >> 3) + ((y - cf.y) >> 3)) & 1) ctx.fillRect(x, y, 8, 8);
    }
  }
  ctx.restore();
  // 相框内沿再压一圈 1px 深线
  ctx.strokeStyle = rgb(th.faceLo);
  ctx.lineWidth = 1;
  ctx.strokeRect(cf.x + 3.5, cf.y + 3.5, cf.w - 7, cf.h - 7);

  // 波形黑屏：内凹黑面板 + 虚线中轴 + 刻度
  const wf = layout.waveFrame;
  const wv = layout.wave;
  sunkenRect(ctx, wf.x, wf.y, wf.w, wf.h, th, th.screen);
  ctx.save();
  ctx.beginPath();
  ctx.rect(wv.x, wv.y, wv.w, wv.h);
  ctx.clip();
  // 竖向刻度（上下沿短刻度）
  ctx.fillStyle = rgb(th.screenGrid);
  for (let x = wv.x + 48; x < wv.x + wv.w; x += 96) {
    ctx.fillRect(x, wv.y, 2, 8);
    ctx.fillRect(x, wv.y + wv.h - 8, 2, 8);
  }
  // 虚线中轴
  ctx.fillStyle = rgb(th.screenAxis);
  const cy = wv.y + wv.h / 2;
  for (let x = wv.x; x < wv.x + wv.w; x += 10) ctx.fillRect(x, cy, 4, 2);
  ctx.restore();
  // 黑屏内沿 1px 深线（黑色面板的额外压边）
  ctx.strokeStyle = rgba(th.faceDk, 0.6);
  ctx.lineWidth = 1;
  ctx.strokeRect(wv.x - 0.5, wv.y - 0.5, wv.w + 1, wv.h + 1);

  // 状态栏（空的凹槽分栏，无文字）
  const sbX = win.x + 8;
  const sbW = win.w - 16;
  const sbH = 22;
  const sbY = win.y + win.h - 4 - sbH - 4;
  sunkenRect(ctx, sbX, sbY, sbW, sbH, th, th.face);
  const gx1 = sbX + Math.round(sbW * 0.62);
  const gx2 = sbX + Math.round(sbW * 0.82);
  for (const gx of [gx1, gx2]) {
    ctx.fillStyle = rgb(th.faceLo);
    ctx.fillRect(gx, sbY + 3, 1, sbH - 6);
    ctx.fillStyle = rgb(th.faceHi);
    ctx.fillRect(gx + 1, sbY + 3, 1, sbH - 6);
  }
}

// ---------------- 标题排版 ----------------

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

/** 为标题挑一个尽量大、且不超过 maxLines 的字号 */
function layoutTitle(ctx, title, family, maxW, maxLines, startPx, minPx, weight = 700) {
  for (let size = startPx; size >= minPx; size -= 1) {
    ctx.font = `${weight} ${size}px ${family}`;
    const lines = wrapLines(ctx, title, maxW);
    if (lines.length <= maxLines) return { size, lines };
  }
  ctx.font = `${weight} ${minPx}px ${family}`;
  const lines = wrapLines(ctx, title, maxW);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] += '…';
    return { size: minPx, lines: kept };
  }
  return { size: minPx, lines };
}

/** 取标题字体规格 { family, weight }：默认 caption = 窗口标题栏同款 */
function titleFontSpec(fonts, titleFont) {
  const key = String(titleFont || 'caption').toLowerCase();
  const hit = fonts && fonts.titleFonts && fonts.titleFonts[key];
  if (hit) return { ...hit, id: key };
  return { family: fonts.display, weight: 700, id: 'caption' };
}

/**
 * 把歌名（以及歌名上方的艺人名）烘焙到整幅尺寸的图层：
 *   titleCanvas = 实色粗体字（与窗口标题栏同款：干净、不加硬白阴影）+ 虚线焦点框
 *   titleWhite  = 纯白剪影（重拍瞬间叠上去闪白）
 * artist：{ text, size, baseline } 或 null；叠在歌名焦点框正上方，字体比歌名略小。
 */
function buildTitleLayers({ width, height, s, theme, font, lay, artist = null, x, bottom }) {
  const lines = lay.lines;
  const size = lay.size;
  const lineH = size * 0.96;
  const baselines = lines.map((_, i) => bottom - (lines.length - 1 - i) * lineH);

  const family = font.family;
  const weight = font.weight || 700;
  const fontCss = (px) => `${weight} ${px}px ${family}`;
  const fontStr = fontCss(size);
  // 量宽度拿焦点框边界
  const mctx = createCanvas(8, 8).getContext('2d');
  mctx.font = fontStr;
  let maxW = 0;
  for (const line of lines) maxW = Math.max(maxW, mctx.measureText(line).width);

  const paint = (ctx, titleColor, artistColor, dx, dy) => {
    ctx.save();
    ctx.scale(s, s);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    if (artist && artist.text) {
      ctx.fillStyle = artistColor;
      ctx.font = fontCss(artist.size);
      ctx.fillText(artist.text, x + dx, artist.baseline + dy);
    }
    ctx.fillStyle = titleColor;
    ctx.font = fontStr;
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], x + dx, baselines[i] + dy);
    ctx.restore();
  };

  const titleCanvas = createCanvas(width, height);
  const tc = titleCanvas.getContext('2d');
  paint(tc, rgb(theme.text), rgb(theme.artist || theme.text), 0, 0);

  // Win95 焦点虚线框
  const fx = x - 16;
  const fy = baselines[0] - size * 0.9;
  const fw = maxW + 32;
  const fh = bottom - baselines[0] + size * 1.14;
  tc.save();
  tc.scale(s, s);
  tc.strokeStyle = rgb(theme.text);
  tc.lineWidth = 1.6;
  if (typeof tc.setLineDash === 'function') tc.setLineDash([4, 3]);
  tc.strokeRect(fx, fy, fw, fh);
  if (typeof tc.setLineDash === 'function') tc.setLineDash([]);
  tc.restore();

  const titleWhite = createCanvas(width, height);
  paint(titleWhite.getContext('2d'), '#ffffff', '#ffffff', 0, 0);

  return { titleCanvas, titleWhite, baselines, lineH, size, maxW, artist };
}

// ---------------- 舞台对象 ----------------

export function createStage({ width, height, theme, fonts, trackPath, trackInfo = null, background = null, aspect = '16:9', titleFont = 'caption' }) {
  const aspectDef = getAspect(aspect);
  const L = aspectDef.layout;
  const client = clientOf(L);
  const s = width / aspectDef.W;
  const tf = titleFontSpec(fonts, titleFont);
  const staticCanvas = createCanvas(width, height);
  const sc = staticCanvas.getContext('2d');

  // 虚化背景（可选）：把图片按客户区尺寸预先糊好，后面每帧直接贴；
  // q（v3.8.0 背景清晰度）> 0 时客户区在场景层里挖空，高清背景由渲染器在全分辨率输出上另画
  let bgCanvas = null;
  let bgInfo = { applied: false, blur: 0, dim: 0, sat: 100, res: 100, q: 0 };
  let bgOk = false;
  if (background && background.image) {
    const blur = clampNum(background.blur, 0, BG_LIMITS.blurMax, 16);
    const dim = clampNum(background.dim, 0, BG_LIMITS.dimMax, 0.35);
    const sat = clampNum(background.sat, 0, BG_LIMITS.satMax, 100);
    const res = clampNum(background.res, BG_LIMITS.resMin, BG_LIMITS.resMax, 100);
    const q = clampNum(background.q, BG_LIMITS.qMin, BG_LIMITS.qMax, 0);
    try {
      if (q <= 0) {
        bgCanvas = makeBlurredBackground(background.image, {
          width: Math.max(2, Math.round(client.w * s)),
          height: Math.max(2, Math.round(client.h * s)),
          scale: s,
          blur,
          dim,
          sat,
          face: theme.face,
          res,
        });
      }
      bgOk = true;
      bgInfo = { applied: true, blur, dim, sat, res, q };
    } catch {
      bgCanvas = null;
      bgOk = false;
    }
  }
  const hollowClient = bgOk && bgInfo.q > 0;

  // 曲名信息：优先用元数据/文件名合并后的 trackInfo（标题栏与歌名区域共用同一份）
  const baseTrack = parseTrackName(trackPath);
  const track = trackInfo
    ? {
        title: trackInfo.title || baseTrack.title,
        artist: trackInfo.artist || baseTrack.artist,
        display: trackInfo.display || baseTrack.display,
      }
    : baseTrack;
  sc.save();
  sc.scale(s, s);
  drawDesktop(sc, theme, aspectDef.W, aspectDef.H);
  drawWindow(sc, theme, fonts, track, aspectDef.W, aspectDef.H, bgCanvas, L, hollowClient);
  sc.restore();

  // 预排版标题（字体由 titleFont 决定，默认窗口标题栏同款 Tahoma 粗体）+ 歌名正上方的艺人名
  const t = L.title;
  let lay;
  let artist = null;
  sc.save();
  sc.scale(s, s);
  lay = layoutTitle(sc, track.title, tf.family, t.maxW, t.maxLines, t.startPx || 118, t.minPx || 42, tf.weight);
  // 歌名焦点框顶边（与 buildTitleLayers 里同一公式）
  const firstBase = t.bottom - (lay.lines.length - 1) * lay.size * 0.96;
  const focusTop = firstBase - lay.size * 0.9;
  const artistText = String(track.artist || '').trim();
  if (artistText) {
    // 艺人名单行，字号约为大字 72%（"略小"），太长自动缩号 / 末尾省略
    const startPx = Math.max(18, Math.round(lay.size * 0.72));
    const al = layoutTitle(sc, artistText, tf.family, t.maxW, 1, startPx, 16, tf.weight);
    artist = {
      text: al.lines[0],
      size: al.size,
      baseline: Math.round(focusTop - al.size * 0.18 - 12),
    };
  }

  // 有虚化背景时：在歌名 / 艺人名背后垫一块半透明磨砂底板（Win95 标签面板质感），
  // 保证文字在任意颜色的背景图上都读得清（清晰层模式下底板画在场景孔内，盖在高清背景上）
  if (bgOk) {
    sc.font = `${tf.weight} ${lay.size}px ${tf.family}`;
    let titleW = 0;
    for (const line of lay.lines) titleW = Math.max(titleW, sc.measureText(line).width);
    let artistW = 0;
    if (artist && artist.text) {
      sc.font = `${tf.weight} ${artist.size}px ${tf.family}`;
      artistW = sc.measureText(artist.text).width;
    }
    const fx = t.x - 16;
    const fy = focusTop;
    const fw = Math.max(titleW, artistW) + 32;
    const fh = t.bottom - firstBase + lay.size * 1.14;
    let top = fy;
    if (artist && artist.text) top = Math.min(top, artist.baseline - artist.size * 0.92 - 10);
    const px = fx - 12;
    const py = top - 10;
    const pw = fw + 24;
    // 底板下沿不压到波形黑屏（waveFrame.y 之上留 4px）
    const pb = Math.min(fy + fh + 12, L.waveFrame.y - 4);
    sc.fillStyle = rgba(theme.face, 0.82);
    sc.fillRect(px, py, pw, pb - py);
    sc.fillStyle = rgba(theme.faceLight, 0.55);
    sc.fillRect(px, py, pw, 1);
    sc.fillRect(px, py, 1, pb - py);
    sc.fillStyle = rgba(theme.faceDk, 0.35);
    sc.fillRect(px, pb - 1, pw, 1);
    sc.fillRect(px + pw - 1, py, 1, pb - py);
  }
  sc.restore();

  const title = buildTitleLayers({
    width,
    height,
    s,
    theme,
    font: tf,
    lay,
    artist,
    x: t.x,
    bottom: t.bottom,
  });
  const lineH = lay.size * 0.96;
  const topY = title.baselines[0] - lay.size * 0.74;

  function drawDynamic(ctx, state) {
    const { t: time = 0, flash = 0 } = state;
    const fl = clamp(flash, 0, 1.5);
    // 重拍时标题横向错开一点（1 个低分辨率像素级）
    const jx = Math.round((Math.sin(time * 47.3) * 1.4 + Math.sin(time * 29.1) * 0.7) * fl * s);

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(title.titleCanvas, jx, 0);

    // 重拍瞬间标题闪白
    const hotA = clamp(flash * 0.62 - 0.04, 0, 0.9);
    if (hotA > 0.02) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = hotA;
      ctx.drawImage(title.titleWhite, jx, 0);
    }
    ctx.restore();
  }

  return {
    staticCanvas,
    drawDynamic,
    scale: s,
    track,
    aspect: aspectDef.key,
    aspectId: aspectDef.id,
    layout: L,
    client,
    titleFont: tf.id,
    background: bgInfo,
    titleLayout: { ...lay, baselines: title.baselines, lineH, artist },
    titleTop: topY,
    title: { canvas: title.titleCanvas, white: title.titleWhite },
  };
}

/** 封面旋转模式（v3.9.0）：flip = 节奏翻转（默认）；float = 匀速慢转 + 上下轻微循环浮动 */
export const COVER_MODES = ['flip', 'float'];
export const COVER_MODE_OPTIONS = [
  { id: 'flip', label: '节奏翻转', desc: '平时轻摆，每到一个乐句绕竖轴完整翻一圈' },
  { id: 'float', label: '匀速慢转', desc: '封面持续匀速慢速旋转，同时上下轻微循环浮动' },
];
export function normalizeCoverMode(mode) {
  const v = String(mode === undefined || mode === null ? 'flip' : mode).trim().toLowerCase();
  if (!COVER_MODES.includes(v)) throw new Error(`未知封面旋转模式 "${mode}"，可选：${COVER_MODES.join(', ')}`);
  return v;
}
