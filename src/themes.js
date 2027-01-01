/**
 * SCOPE 95 配色：Windows 95 桌面 + 低色深调色板。
 *
 * 方向来自用户要求「再失真一些，像 Windows 95 那种」：
 *   - 蓝青桌面 + 立体浮雕灰窗（#c0c0c0 / 白高光 / 黑阴影 / 海军蓝标题栏）；
 *   - 低色深调色板（VGA 16 色 + 少量 Win95 灰阶/标题栏蓝），整帧经有序抖动量化；
 *   - 波形黑屏 + 荧光绿像素曲线，像 95 年的示波器 / 录音机。
 *
 * 主题键：
 *   win95     经典蓝青桌面 + 灰窗 + 海军蓝标题栏（默认）
 *   hotdog    Hot Dog Stand：红桌面 + 黄标题栏 + 黑字
 *   eggplant  茄子：深紫桌面 + 紫红标题栏 + 青色波形
 *   mono      黑白高对比：黑桌面 + 白窗 + 黑标题栏白字
 *   pink      白场品红：灰白桌面 + 白窗 + 黑标题栏 + 白屏品红波形
 * 旧键名 flash / tar / acid / xerox / ink / teal / concrete / ice / green / amber / rust 作为别名继续可用。
 */

import { shade } from './texture.js';

export const THEMES = {
  win95: {
    id: 'win95',
    label: 'WIN95 · 经典蓝青桌面',
    short: 'WIN95',
    themeName: 'WIN95',
    palette: [
      [0, 0, 0], [128, 128, 128], [192, 192, 192], [223, 223, 223], [255, 255, 255],
      [128, 0, 0], [255, 0, 0], [128, 128, 0], [255, 255, 0],
      [0, 128, 0], [0, 255, 0], [0, 128, 128], [0, 255, 255],
      [0, 0, 128], [16, 132, 208], [0, 0, 255], [128, 0, 128], [255, 0, 255],
    ],
    desktop: [0, 128, 128],
    desktopDot: [0, 96, 96],
    face: [192, 192, 192],
    faceHi: [223, 223, 223],
    faceLight: [255, 255, 255],
    faceLo: [128, 128, 128],
    faceDk: [0, 0, 0],
    titleA: [0, 0, 128],
    titleB: [16, 132, 208],
    titleText: [255, 255, 255],
    text: [0, 0, 0],
    artist: [0, 0, 0],
    textShadow: [255, 255, 255],
    accent: [255, 0, 0],
    accent2: [255, 255, 0],
    screen: [0, 0, 0],
    screenAxis: [0, 128, 0],
    screenGrid: [0, 64, 0],
    waveA: [0, 255, 0],
    waveB: [0, 128, 0],
    waveHot: [255, 255, 255],
    coverInk: [0, 0, 128],
    coverPaper: [255, 255, 255],
  },
  hotdog: {
    id: 'hotdog',
    label: 'HOTDOG · 热狗摊',
    short: 'HOTDOG',
    themeName: 'HOTDOG',
    palette: [
      [0, 0, 0], [128, 128, 128], [192, 192, 192], [223, 223, 223], [255, 255, 255],
      [128, 0, 0], [255, 0, 0], [128, 128, 0], [255, 255, 0],
      [0, 128, 0], [0, 255, 0], [0, 128, 128], [0, 255, 255],
      [0, 0, 128], [0, 0, 255], [128, 0, 128], [255, 0, 255],
      [224, 0, 0], [255, 128, 0],
    ],
    desktop: [255, 0, 0],
    desktopDot: [192, 0, 0],
    face: [192, 192, 192],
    faceHi: [223, 223, 223],
    faceLight: [255, 255, 255],
    faceLo: [128, 128, 128],
    faceDk: [0, 0, 0],
    titleA: [255, 255, 0],
    titleB: [255, 255, 0],
    titleText: [0, 0, 0],
    text: [0, 0, 0],
    artist: [0, 0, 0],
    textShadow: [255, 255, 255],
    accent: [0, 0, 255],
    accent2: [255, 255, 0],
    screen: [0, 0, 0],
    screenAxis: [128, 128, 0],
    screenGrid: [64, 64, 0],
    waveA: [255, 255, 0],
    waveB: [128, 128, 0],
    waveHot: [255, 255, 255],
    coverInk: [255, 255, 0],
    coverPaper: [255, 255, 255],
  },
  eggplant: {
    id: 'eggplant',
    label: 'EGGPLANT · 茄子',
    short: 'EGGPLANT',
    themeName: 'EGGPLANT',
    palette: [
      [0, 0, 0], [128, 128, 128], [192, 192, 192], [223, 223, 223], [255, 255, 255],
      [128, 0, 0], [255, 0, 0], [128, 128, 0], [255, 255, 0],
      [0, 128, 0], [0, 255, 0], [0, 128, 128], [0, 255, 255],
      [0, 0, 128], [0, 0, 255], [128, 0, 128], [255, 0, 255],
      [64, 0, 64], [160, 0, 160],
    ],
    desktop: [64, 0, 64],
    desktopDot: [96, 32, 96],
    face: [192, 192, 192],
    faceHi: [223, 223, 223],
    faceLight: [255, 255, 255],
    faceLo: [128, 128, 128],
    faceDk: [0, 0, 0],
    titleA: [128, 0, 128],
    titleB: [200, 0, 200],
    titleText: [255, 255, 255],
    text: [0, 0, 0],
    artist: [0, 0, 0],
    textShadow: [255, 255, 255],
    accent: [255, 0, 255],
    accent2: [0, 255, 255],
    screen: [0, 0, 0],
    screenAxis: [0, 128, 128],
    screenGrid: [0, 64, 64],
    waveA: [0, 255, 255],
    waveB: [0, 128, 128],
    waveHot: [255, 255, 255],
    coverInk: [128, 0, 128],
    coverPaper: [223, 223, 223],
  },
  mono: {
    id: 'mono',
    label: 'MONO · 黑白高对比',
    short: 'MONO',
    themeName: 'MONO',
    palette: [
      [0, 0, 0], [48, 48, 48], [96, 96, 96], [128, 128, 128],
      [160, 160, 160], [192, 192, 192], [223, 223, 223], [255, 255, 255],
      [128, 0, 0], [255, 0, 0], [255, 255, 0],
    ],
    desktop: [0, 0, 0],
    desktopDot: [40, 40, 40],
    face: [255, 255, 255],
    faceHi: [223, 223, 223],
    faceLight: [192, 192, 192],
    faceLo: [128, 128, 128],
    faceDk: [0, 0, 0],
    titleA: [0, 0, 0],
    titleB: [48, 48, 48],
    titleText: [255, 255, 255],
    text: [0, 0, 0],
    artist: [0, 0, 0],
    textShadow: null,
    accent: [255, 0, 0],
    accent2: [255, 255, 0],
    screen: [0, 0, 0],
    screenAxis: [96, 96, 96],
    screenGrid: [48, 48, 48],
    waveA: [255, 255, 255],
    waveB: [128, 128, 128],
    waveHot: [255, 255, 0],
    coverInk: [0, 0, 0],
    coverPaper: [255, 255, 255],
  },
  pink: {
    id: 'pink',
    label: 'PINK · 白场品红',
    short: 'PINK',
    themeName: 'PINK',
    palette: [
      [0, 0, 0], [64, 64, 64], [128, 128, 128], [160, 160, 160], [192, 192, 192], [223, 223, 223], [255, 255, 255],
      [255, 0, 255], [224, 0, 200], [255, 128, 255], [160, 0, 160], [128, 0, 128],
      [255, 0, 128], [255, 105, 180], [0, 255, 255], [255, 255, 0], [0, 0, 128], [255, 0, 0],
    ],
    desktop: [192, 192, 192],
    desktopDot: [160, 160, 160],
    face: [255, 255, 255],
    faceHi: [223, 223, 223],
    faceLight: [255, 255, 255],
    faceLo: [128, 128, 128],
    faceDk: [0, 0, 0],
    titleA: [0, 0, 0],
    titleB: [48, 48, 48],
    titleText: [255, 255, 255],
    text: [0, 0, 0],
    artist: [0, 0, 0],
    textShadow: null,
    accent: [255, 0, 255],
    accent2: [0, 255, 255],
    screen: [255, 255, 255],
    screenAxis: [160, 160, 160],
    screenGrid: [223, 223, 223],
    waveA: [255, 0, 255],
    waveB: [160, 160, 160],
    waveHot: [0, 0, 0],
    coverInk: [0, 0, 0],
    coverPaper: [255, 255, 255],
  },
};

/** 旧版主题键 → 当前主题键（兼容旧配置 / 旧命令） */
export const THEME_ALIASES = {
  flash: 'win95',
  ink: 'win95',
  teal: 'win95',
  tar: 'mono',
  concrete: 'mono',
  ice: 'mono',
  acid: 'hotdog',
  green: 'hotdog',
  xerox: 'eggplant',
  amber: 'eggplant',
  rust: 'eggplant',
};

/** 返回规范主题键；未知返回 null */
export function normalizeThemeName(name) {
  const key = String(name == null ? 'win95' : name).trim().toLowerCase();
  if (THEMES[key]) return key;
  if (THEME_ALIASES[key]) return THEME_ALIASES[key];
  return null;
}

/** 混色：a、b 为 [r,g,b]，t=0 取 a，t=1 取 b */
export function mixRgb(a, b, t) {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

// ---------------- 自定义配色（v3.4.0） ----------------
// 用户可在任一预设主题基础上只改其中几项：波表 / 窗口 / 窗口外背景。
// 其余派生色（浮雕高光阴影、点阵、刻度、调色板）自动跟着算出来。

/** 允许自定义的颜色字段（网页配色面板 / 配置 colors 对象共用同一套键名） */
export const COLOR_FIELDS = [
  'screen', 'waveA', 'waveB', 'waveHot', 'screenAxis', // 波表
  'face', 'titleA', 'titleB', 'titleText', 'text', 'artist', 'accent', // 窗口（text = 歌名文字，artist = 艺人名文字）
  'desktop', 'desktopDot', // 窗口外背景
];

function clampByte(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(255, n)) : 0;
}

/** 解析颜色：'#rgb' / '#rrggbb' / [r,g,b] → [r,g,b]，无效返回 null */
export function parseColor(input) {
  if (Array.isArray(input) && input.length >= 3) {
    const c = [clampByte(input[0]), clampByte(input[1]), clampByte(input[2])];
    return c;
  }
  const s = String(input === undefined || input === null ? '' : input).trim();
  let m = /^#?([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  m = /^#?([0-9a-f]{3})$/i.exec(s);
  if (m) {
    const h = m[1];
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  }
  return null;
}

/** 归一化配色覆盖对象：只保留 COLOR_FIELDS 里合法颜色，返回 { field: [r,g,b] } */
export function normalizeColorOverrides(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const key of COLOR_FIELDS) {
    if (input[key] === undefined || input[key] === null || input[key] === '') continue;
    const c = parseColor(input[key]);
    if (c) out[key] = c;
  }
  return out;
}

/** [r,g,b] → '#rrggbb' */
export function toHex(c) {
  if (!c) return '#000000';
  return '#' + c.map((v) => clampByte(v).toString(16).padStart(2, '0')).join('');
}

/** 主题里可自定义的字段 → hex 映射（网页配色面板回填当前预设色用） */
export function themeColorHex(theme) {
  const out = {};
  for (const key of COLOR_FIELDS) out[key] = toHex(theme && theme[key]);
  return out;
}

function luminance(c) {
  return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
}

/**
 * 在预设主题上叠用户配色，并推导浮雕 / 点阵 / 刻度 / 调色板。
 * 调色板 = 预设色 + 自定义色及其明暗变体（否则量化会把自定义色映射回旧调色板）。
 */
function buildCustomTheme(base, ov) {
  const t = { ...base, ...ov, custom: true };
  const face = t.face;
  if (luminance(face) >= 235) {
    // 白窗（mono / pink 风格）：高光反而比底色略深
    t.faceHi = shade(face, -0.12);
    t.faceLight = shade(face, -0.25);
    t.faceLo = shade(face, -0.5);
  } else {
    t.faceHi = mixRgb(face, [255, 255, 255], 0.5);
    t.faceLight = [255, 255, 255];
    t.faceLo = shade(face, -0.33);
  }
  t.faceDk = [0, 0, 0];
  if (!ov.desktopDot) {
    const dl = luminance(t.desktop);
    t.desktopDot = dl > 60 ? shade(t.desktop, -0.25) : mixRgb(t.desktop, [255, 255, 255], 0.16);
  }
  if (!ov.screenAxis) t.screenAxis = base.screenAxis;
  t.screenGrid = mixRgb(t.screenAxis, t.screen, 0.5);
  t.textShadow = luminance(t.text) < 128 ? [255, 255, 255] : null;
  // 艺人名文字：单独指定时用它，否则跟着歌名文字色走（只改歌名颜色时艺人名一起变）
  if (!ov.artist) t.artist = t.text;

  // 扩展调色板：保留原预设色，再补自定义色与阴影/渐变中间色
  const palette = [];
  const seen = new Set();
  const add = (c) => {
    if (!c) return;
    const v = [clampByte(c[0]), clampByte(c[1]), clampByte(c[2])];
    const key = v.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    palette.push(v);
  };
  for (const c of base.palette) add(c);
  const main = [
    t.desktop, t.desktopDot, t.face, t.faceHi, t.faceLight, t.faceLo, t.faceDk,
    t.titleA, t.titleB, t.titleText, t.text, t.artist, t.accent,
    t.screen, t.screenAxis, t.screenGrid, t.waveA, t.waveB, t.waveHot,
  ];
  for (const c of main) add(c);
  for (const c of [t.face, t.faceHi, t.faceLo, t.titleA, t.titleB, t.waveA, t.waveB]) {
    add(shade(c, -0.14));
    add(shade(c, -0.22));
    add(shade(c, -0.42));
  }
  for (const k of [0.25, 0.5, 0.75]) add(mixRgb(t.titleA, t.titleB, k));
  t.palette = palette;
  return t;
}

export function resolveTheme(name, overrides) {
  const base = THEMES[normalizeThemeName(name)] || THEMES.win95;
  const ov = normalizeColorOverrides(overrides);
  if (!Object.keys(ov).length) return base;
  return buildCustomTheme(base, ov);
}
