/**
 * RHYTHM SCOPE · 网页生成器后端
 *
 * 全部基于 Node 内置模块（无新增依赖）：
 *   1. 托管 web/ 下的单页前端；
 *   2. 接收拖入的 MP3 / WAV / FLAC（流式写入 .web-output/<id>/source.ext），校验扩展名、大小与文件头，
 *      并读取内嵌标签（标题 / 艺人）—— 歌曲标题与窗口标题优先用标签，缺失时才用上传的原始文件名兜底；
 *      另接收可选的「窗口虚化背景」图片（POST /api/backgrounds，PNG/JPG/WebP/BMP/GIF，≤20MB）；
 *   3. 生成前预览（v3.3.0）：POST /api/previews 上传音频后，用与成片相同的合成器渲染 3 张关键帧静帧 PNG，
 *      页面展示给用户确认；改模板 / 画幅 / 帧率 / 虚化背景时 POST /api/previews/:id/render 只重渲染预览帧；
 *      用户点「确认并生成视频」后 POST /api/jobs（带 X-Preview-Id）复用同一份源文件真正编码；
 *   4. 画幅（B站 16:9 / 抖音 9:16 / 方屏 1:1）、分辨率（720p / 1080p / 1440p 2K / 2160p 4K）、帧率（30 / 60fps）、
 *      标题字体（X-Title-Font）、封面画面参数（X-Cover-*）、自定义配色（X-Colors JSON）由请求头决定；
 *      串行排队调用现有 pipeline 编码 H.264/AAC，并提供状态、视频流、下载。
 *
 * 页面上的「视觉模板」就是项目现有的 5 套主题：win95 / hotdog / eggplant / mono / pink。
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { loadImage } from '@napi-rs/canvas';
import { PROJECT_ROOT, loadConfig } from './config.js';
import { registerFonts, TITLE_FONTS, normalizeTitleFont, titleFontName } from './fonts.js';
import { resolveTheme, normalizeThemeName, THEMES, normalizeColorOverrides, themeColorHex } from './themes.js';
import { FX_FIELDS, FX_OPTIONS, normalizeEffects } from './distort.js';
import { resolveFfmpeg, decodeAudio } from './ffmpeg.js';
import { analyzeAudio } from './analysis.js';
import { processAudioFile } from './pipeline.js';
import { readAudioTags, readEmbeddedCover, buildTrackInfo } from './metadata.js';
import { findCover } from './cover.js';
import { renderPreviewFrames } from './renderer.js';
import { normalizeAspect, getAspect, COVER_DEFAULTS, COVER_LIMITS, COVER_MODES, COVER_MODE_OPTIONS, normalizeCoverMode } from './panel.js';
import { fmtTime } from './utils.js';

const WEB_DIR = path.join(PROJECT_ROOT, 'web');
const WORK_DIR = path.join(PROJECT_ROOT, '.web-output');
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_UPLOAD_MB = Math.round(MAX_UPLOAD_BYTES / 1024 / 1024);
const MAX_JOBS = 24;
const ALLOWED_EXTS = ['.mp3', '.wav', '.flac'];

// 窗口虚化背景：图片上传限制与默认虚化参数（范围与 config.js / panel.js 同一口径）
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
const MAX_BG_BYTES = 20 * 1024 * 1024;
const MAX_BG_MB = Math.round(MAX_BG_BYTES / 1024 / 1024);
const MAX_BACKGROUNDS = 16;
const BG_DEFAULTS = { blur: 16, dim: 0.35, sat: 100, res: 100, q: 0 };
const BG_LIMITS = { blur: [0, 40], dim: [0, 0.8], sat: [0, 200], res: [5, 100], q: [0, 100] };
const BG_DIR_NAME = '_backgrounds';

// 生成前预览（v3.3.0）：每个预览会话一个目录（源文件 + 关键帧 PNG），最多保留 6 个
const PREVIEW_DIR_NAME = '_previews';
const MAX_PREVIEWS = 6;
const PREVIEW_AUDIO_CACHE_SEC = 120; // 不超过 2 分钟的解码音频留在内存，改设置重出预览不必重新解码

// 画幅预设：B站横屏 16:9 / 抖音竖屏 9:16 / 方屏 1:1；分辨率 720p / 1080p / 1440p(2K) / 2160p(4K)
const ASPECT_PRESETS = [
  {
    id: 'bili', aspect: '16:9', name: 'B站横屏', desc: '横屏 16:9 · 适合 B 站',
    sizes: { '720p': [1280, 720], '1080p': [1920, 1080], '1440p': [2560, 1440], '2160p': [3840, 2160] },
  },
  {
    id: 'douyin', aspect: '9:16', name: '抖音竖屏', desc: '竖屏 9:16 · 适合抖音 / 短视频',
    sizes: { '720p': [720, 1280], '1080p': [1080, 1920], '1440p': [1440, 2560], '2160p': [2160, 3840] },
  },
  {
    id: 'square', aspect: '1:1', name: '方屏', desc: '方形 1:1 · 适合动态 / 封面图',
    sizes: { '720p': [720, 720], '1080p': [1080, 1080], '1440p': [1440, 1440], '2160p': [2160, 2160] },
  },
];
const RES_OPTIONS = ['720p', '1080p', '1440p', '2160p'];
const FPS_OPTIONS = [30, 60];

function listAspects() {
  return ASPECT_PRESETS.map((p) => ({ id: p.id, aspect: p.aspect, name: p.name, desc: p.desc, resolutions: Object.keys(p.sizes), sizes: p.sizes }));
}

function findAspectPreset(raw) {
  const k = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase();
  if (!k) return null;
  return ASPECT_PRESETS.find((p) => p.id === k || p.aspect === k) || ASPECT_PRESETS.find((p) => normalizeAspect(k) === p.aspect) || null;
}

/** 前端模板卡片文案（配色块直接取自主题字段，换主题素材只需改 themes.js） */
const TEMPLATE_META = {
  win95: { name: '经典 95', desc: '蓝青桌面 · 荧光绿波' },
  hotdog: { name: '热狗摊', desc: '超红桌面 · 黄标题栏' },
  eggplant: { name: '茄子', desc: '深紫桌面 · 青色波形' },
  mono: { name: '黑白', desc: '黑白对比 · 黄重拍' },
  pink: { name: '白场品红', desc: '白场黑框 · 品红波形' },
};

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const CSP =
  "default-src 'self'; img-src 'self' data: blob:; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function rgbCss(c) {
  if (!c) return '#000000';
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

function listTemplates(defaultTheme) {
  return Object.values(THEMES).map((t) => ({
    id: t.id,
    name: TEMPLATE_META[t.id]?.name || t.label,
    desc: TEMPLATE_META[t.id]?.desc || t.label,
    label: t.label,
    default: t.id === defaultTheme,
    swatch: [t.desktop, t.face, t.titleA, t.waveA].map(rgbCss),
    colors: themeColorHex(t),
  }));
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

/** 去掉路径、控制字符与 Windows 非法文件名字符；过长时保留扩展名截断 */
function sanitizeFileName(raw) {
  let base = String(raw || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim();
  if (!base) return '';
  base = base.replace(/^\.+/, '');
  if (base.length > 140) {
    const ext = path.extname(base);
    base = base.slice(0, Math.max(1, 140 - ext.length)) + ext;
  }
  return base;
}

/** 校验文件头，拦住「改扩展名」的假音频 */
function sniffAudio(filePath, ext) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    if (n < 4) return false;
    if (ext === '.wav') {
      return n >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
    }
    if (ext === '.flac') {
      // FLAC：文件头 "fLaC"（极少数带 ID3v2 标签的 FLAC 也放行，交给 ffmpeg 判定）
      if (buf.toString('ascii', 0, 4) === 'fLaC') return true;
      return buf.toString('ascii', 0, 3) === 'ID3';
    }
    // MP3：ID3v2 标签开头，或直接是帧同步（11 个 1）
    if (buf.toString('ascii', 0, 3) === 'ID3') return true;
    if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

/** 校验背景图片文件头（PNG / JPEG / GIF / BMP / WebP） */
function sniffImage(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    if (n < 4) return false;
    if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return true;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
    if (buf.toString('ascii', 0, 4) === 'GIF8') return true;
    if (buf.toString('ascii', 0, 2) === 'BM') return true;
    if (n >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return true;
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
};

function friendlyError(err) {
  const msg = String((err && err.message) || err || '').trim();
  if (!msg) return '生成失败，请换一个文件重试。';
  if (/ffmpeg 退出码|解码失败|没有解码出有效音频/.test(msg)) {
    return '音频解码失败：文件可能已损坏、并不是真正的 MP3 / WAV / FLAC，或带有 DRM 保护。';
  }
  if (/找不到封面/.test(msg)) return '找不到配置里指定的封面图片，请检查 scope.config.json 里的 cover。';
  if (/ENOSPC|no space left/i.test(msg)) return '磁盘空间不足，无法写入生成的视频。';
  return msg.length > 280 ? `${msg.slice(0, 280)}…` : msg;
}

function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'rhythm-scope.mp4';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function runFfmpeg(ffmpegPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 8192) stderr = stderr.slice(-4096);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim().slice(-300) || `ffmpeg exit ${code}`));
    });
  });
}

/** 从成片抽一张封面帧（失败不致命，前端会退回无 poster 的播放器） */
async function extractPoster(videoPath, posterPath, duration, ffmpegPath) {
  const t = Math.max(0, Math.min(1.2, (Number(duration) || 0) * 0.25));
  await runFfmpeg(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-ss', t.toFixed(2),
    '-i', videoPath,
    '-frames:v', '1',
    '-q:v', '3',
    posterPath,
  ]);
  try {
    if (fs.statSync(posterPath).size < 200) throw new Error('poster too small');
  } catch (err) {
    try {
      fs.rmSync(posterPath, { force: true });
    } catch {}
  }
}

/**
 * 启动网页生成器。
 * @param {{ port?: number, host?: string, config?: object, log?: Function }} opts
 * @returns {Promise<{ server: import('node:http').Server, port: number, host: string, url: string, templates: object[] }>}
 */
export async function startWebServer(opts = {}) {
  const port = Number(opts.port === undefined ? 8787 : opts.port);
  const host = opts.host || '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`端口无效 "${opts.port}"，应为 1–65535 的整数`);
  }
  const log = opts.log || ((msg) => process.stdout.write(`${msg}\n`));

  const config = opts.config || loadConfig({}, PROJECT_ROOT);
  const fonts = config.fonts || registerFonts();
  const ffmpegPath = resolveFfmpeg().path;
  const defaultThemeKey = normalizeThemeName(config.theme || 'win95') || 'win95';
  const templates = listTemplates(defaultThemeKey);

  // 每次启动清掉上一次的临时产物，避免 .web-output 越积越大
  try {
    fs.rmSync(WORK_DIR, { recursive: true, force: true });
  } catch {}
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const bgDir = path.join(WORK_DIR, BG_DIR_NAME);
  fs.mkdirSync(bgDir, { recursive: true });
  const previewDir = path.join(WORK_DIR, PREVIEW_DIR_NAME);
  fs.mkdirSync(previewDir, { recursive: true });

  /** @type {Map<string, any>} */
  const jobs = new Map();
  /** @type {Map<string, { id: string, filePath: string, ext: string, fileName: string, width: number, height: number, createdAt: number }>} */
  const backgrounds = new Map();
  /** @type {Map<string, any>} */
  const previews = new Map();
  const queue = [];
  let running = false;
  let previewChain = Promise.resolve();

  function numHeader(raw, label, [lo, hi], def) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return def;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < lo || n > hi) {
      throw new HttpError(400, `${label}超出范围（${lo}–${hi}）：${raw}`);
    }
    return n;
  }

  /**
   * 解析一次生成 / 预览请求的选项头：
   *   X-Template（模板）· X-Colors（自定义配色 JSON）· X-Title-Font（大标题字体）
   *   X-Cover-Bright / X-Cover-Contrast / X-Cover-Sat / X-Cover-Scale（封面画面参数）
   *   X-Aspect（bili / douyin / square 或 16:9 / 9:16 / 1:1）· X-Res（720p / 1080p / 1440p / 2160p）
   *   X-Fps（30 / 60）· X-Fx（失真特效开关 JSON）· X-Background-Id + X-Bg-Blur / X-Bg-Dim / X-Bg-Sat / X-Bg-Res
   * defaults 用于「只改某一项」的重渲染请求：没带的头沿用 defaults 里的旧值。
   */
  function parseRenderOptions(headers, defaults = {}) {
    const d = defaults || {};
    const rawTheme = String(headers['x-template'] || d.themeKey || defaultThemeKey).trim().toLowerCase();
    const themeKey = normalizeThemeName(rawTheme);
    if (!themeKey) throw new HttpError(400, `未知的视觉模板 "${rawTheme}"。`);

    // 自定义配色：X-Colors 为 JSON 对象（{ waveA:'#00ffff', desktop:'#202040' }）；带了空对象 {} 表示恢复预设
    let colors;
    if (headers['x-colors'] !== undefined) {
      let parsed;
      try {
        parsed = JSON.parse(String(headers['x-colors'] || '{}'));
      } catch {
        throw new HttpError(400, '自定义配色格式无效，请重置配色后重试。');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(400, '自定义配色格式无效，请重置配色后重试。');
      }
      colors = normalizeColorOverrides(parsed);
    } else {
      colors = normalizeColorOverrides(d.colors || {});
    }

    // 大标题字体
    const rawTitleFont = String(
      headers['x-title-font'] !== undefined && String(headers['x-title-font']).trim() !== ''
        ? headers['x-title-font']
        : d.titleFont || 'caption'
    ).trim().toLowerCase();
    const titleFont = normalizeTitleFont(rawTitleFont);
    if (!titleFont) {
      throw new HttpError(400, `未知标题字体 "${rawTitleFont}"，可选：${TITLE_FONTS.map((f) => f.id).join('、')}。`);
    }

    // 封面画面参数（亮度 / 对比度 / 饱和度 / 尺寸 / 分辨率）
    const defCover = d.coverFx || COVER_DEFAULTS;
    const coverFx = {
      bright: numHeader(headers['x-cover-bright'], '封面亮度', COVER_LIMITS.bright, defCover.bright),
      contrast: numHeader(headers['x-cover-contrast'], '封面对比度', COVER_LIMITS.contrast, defCover.contrast),
      sat: numHeader(headers['x-cover-sat'], '封面饱和度', COVER_LIMITS.sat, defCover.sat),
      scale: numHeader(headers['x-cover-scale'], '封面尺寸', COVER_LIMITS.scale, defCover.scale),
      res: numHeader(headers['x-cover-res'], '封面分辨率', COVER_LIMITS.res, defCover.res),
      q: numHeader(headers['x-cover-q'], '封面清晰度', COVER_LIMITS.q, defCover.q ?? COVER_DEFAULTS.q),
    };

    // 失真特效开关（v3.6.0）：X-Fx 为 JSON 对象（{ "roll": false, "flower": false }，缺省项 = 开）；
    // 没带这个头沿用上一次设置
    let effects;
    if (headers['x-fx'] !== undefined) {
      let parsedFx;
      try {
        parsedFx = JSON.parse(String(headers['x-fx'] || '{}'));
      } catch {
        throw new HttpError(400, '失真特效格式无效，应为 { "wave": true, ... } 形式的 JSON 对象。');
      }
      if (!parsedFx || typeof parsedFx !== 'object' || Array.isArray(parsedFx)) {
        throw new HttpError(400, '失真特效格式无效，应为 { "wave": true, ... } 形式的 JSON 对象。');
      }
      for (const key of Object.keys(parsedFx)) {
        if (!FX_FIELDS.includes(key)) {
          throw new HttpError(400, `未知失真特效 "${key}"，可选：${FX_FIELDS.join('、')}。`);
        }
        if (typeof parsedFx[key] !== 'boolean') {
          throw new HttpError(400, `失真特效 "${key}" 的值必须是 true / false。`);
        }
      }
      // 只带部分开关时按「改哪项覆盖哪项」合并到上一次的设置上（与配色 / 封面参数口径一致）
      effects = normalizeEffects({ ...normalizeEffects(d.effects || {}), ...parsedFx });
    } else {
      effects = normalizeEffects(d.effects || {});
    }

    // 视觉动态程度（v3.8.0，0–200%）：特效对音频动态的反应夸张程度
    const dynamics = numHeader(headers['x-dynamics'], '视觉动态程度', [0, 200], d.dynamics === undefined ? 100 : d.dynamics);

    // 封面旋转模式（v3.9.0）：flip 节奏翻转 / float 匀速慢转 + 上下浮动
    const rawCoverMode = headers['x-cover-mode'] !== undefined && String(headers['x-cover-mode']).trim() !== ''
      ? String(headers['x-cover-mode']).trim().toLowerCase()
      : normalizeCoverMode(d.coverMode);
    if (!COVER_MODES.includes(rawCoverMode)) {
      throw new HttpError(400, `未知封面旋转模式 "${rawCoverMode}"，可选：${COVER_MODES.join('、')}。`);
    }
    const coverMode = rawCoverMode;

    const rawAspect = headers['x-aspect'] !== undefined && String(headers['x-aspect']).trim() !== '' ? headers['x-aspect'] : d.aspectId || d.aspect || 'bili';
    const preset = findAspectPreset(rawAspect);
    if (!preset) {
      throw new HttpError(400, `未知画幅 "${rawAspect}"，可选：bili（B站 16:9）、douyin（抖音 9:16）、square（方屏 1:1）。`);
    }
    const rawRes = String(headers['x-res'] !== undefined && String(headers['x-res']).trim() !== '' ? headers['x-res'] : d.resKey || '720p').trim().toLowerCase();
    if (!preset.sizes[rawRes]) {
      throw new HttpError(400, `未知分辨率 "${rawRes}"，可选：${Object.keys(preset.sizes).join('、')}。`);
    }
    const [width, height] = preset.sizes[rawRes];

    const defFps = d.fps !== undefined ? d.fps : config.fps === 60 ? 60 : 30;
    const rawFps = headers['x-fps'] !== undefined && String(headers['x-fps']).trim() !== '' ? headers['x-fps'] : defFps;
    const fps = Number(rawFps);
    if (!FPS_OPTIONS.includes(fps)) throw new HttpError(400, `帧率只支持 30 或 60，收到的是 ${rawFps}。`);

    // 可选的窗口虚化背景引用 + 虚化参数（都来自页面滑杆，范围与 config.js 一致）
    // 带 X-Background-Id：解析新背景（没带的参数沿用上一次设置）；完全没带这个头：沿用上一次的背景（重渲染 / 确认生成场景）；带空值：显式移除背景
    const hadBgHeader = headers['x-background-id'] !== undefined;
    const bgId = String(headers['x-background-id'] || '').trim().toLowerCase();
    const prevBg = d.bg || null;
    let bg = null;
    if (bgId) {
      const meta = backgrounds.get(bgId);
      if (!meta || !fs.existsSync(meta.filePath)) {
        throw new HttpError(400, '背景图已失效（服务可能已重启），请重新拖入图片。');
      }
      bg = {
        id: bgId,
        filePath: meta.filePath,
        name: meta.fileName,
        blur: numHeader(headers['x-bg-blur'], '虚化强度', BG_LIMITS.blur, prevBg ? prevBg.blur : BG_DEFAULTS.blur),
        dim: numHeader(headers['x-bg-dim'], '压暗程度', BG_LIMITS.dim, prevBg ? prevBg.dim : BG_DEFAULTS.dim),
        sat: numHeader(headers['x-bg-sat'], '饱和度', BG_LIMITS.sat, prevBg ? prevBg.sat : BG_DEFAULTS.sat),
        res: numHeader(headers['x-bg-res'], '背景分辨率', BG_LIMITS.res, prevBg ? prevBg.res : BG_DEFAULTS.res),
        q: numHeader(headers['x-bg-q'], '背景清晰度', BG_LIMITS.q, prevBg ? (prevBg.q ?? BG_DEFAULTS.q) : BG_DEFAULTS.q),
      };
    } else if (!hadBgHeader && prevBg && prevBg.id) {
      // 沿用上一次的背景图；四个虚化参数带了就按新值校验，没带的用上一次的值
      const meta = backgrounds.get(prevBg.id);
      if (meta && fs.existsSync(meta.filePath)) {
        bg = {
          ...prevBg,
          filePath: meta.filePath,
          blur: numHeader(headers['x-bg-blur'], '虚化强度', BG_LIMITS.blur, prevBg.blur),
          dim: numHeader(headers['x-bg-dim'], '压暗程度', BG_LIMITS.dim, prevBg.dim),
          sat: numHeader(headers['x-bg-sat'], '饱和度', BG_LIMITS.sat, prevBg.sat),
          res: numHeader(headers['x-bg-res'], '背景分辨率', BG_LIMITS.res, prevBg.res),
          q: numHeader(headers['x-bg-q'], '背景清晰度', BG_LIMITS.q, prevBg.q ?? BG_DEFAULTS.q),
        };
      }
    }
    return { themeKey, colors, titleFont, coverFx, effects, dynamics, coverMode, aspect: preset.aspect, aspectId: preset.id, aspectName: preset.name, resKey: rawRes, width, height, fps, bg };
  }

  /** 由任务目录 + 选项拼出传给 pipeline 的配置（预览与正式生成共用，保证画面一致） */
  function buildJobConfig(dir, opts) {
    const fx = opts.coverFx || COVER_DEFAULTS;
    return {
      ...config,
      outputDir: dir,
      theme: resolveTheme(opts.themeKey, opts.colors),
      colors: opts.colors || {},
      titleFont: opts.titleFont || 'caption',
      fonts,
      effects: normalizeEffects(opts.effects || {}),
      dynamics: opts.dynamics === undefined || opts.dynamics === null ? 100 : opts.dynamics,
      coverMode: normalizeCoverMode(opts.coverMode),
      skipExisting: false,
      maxDuration: 0,
      phraseBeats: config.phraseBeats || 8,
      pixel: config.pixel || 4,
      trail: config.trail || 0.62,
      fps: opts.fps,
      width: opts.width,
      height: opts.height,
      aspect: opts.aspect,
      coverBright: fx.bright,
      coverContrast: fx.contrast,
      coverSat: fx.sat,
      coverScale: fx.scale,
      coverRes: fx.res === undefined ? COVER_DEFAULTS.res : fx.res,
      coverQ: fx.q === undefined ? COVER_DEFAULTS.q : fx.q,
      // 窗口虚化背景：任务带了背景图就用任务的（没有则强制留空，避免沿用配置里的全局背景）
      bgImage: opts.bg ? opts.bg.filePath : '',
      bgBlur: opts.bg ? opts.bg.blur : BG_DEFAULTS.blur,
      bgDim: opts.bg ? opts.bg.dim : BG_DEFAULTS.dim,
      bgSat: opts.bg ? opts.bg.sat : BG_DEFAULTS.sat,
      bgRes: opts.bg ? opts.bg.res : BG_DEFAULTS.res,
      bgQ: opts.bg ? (opts.bg.q ?? BG_DEFAULTS.q) : BG_DEFAULTS.q,
    };
  }

  function publicJob(job) {
    const ahead = queue.indexOf(job);
    const track = job.track || null;
    const o = job.opts || {};
    return {
      id: job.id,
      fileName: job.fileName,
      title: (track && track.title) || '',
      artist: (track && track.artist) || '',
      template: o.themeKey || job.themeKey,
      aspect: o.aspect || '16:9',
      aspectId: o.aspectId || 'bili',
      aspectName: o.aspectName || '',
      res: o.resKey || '720p',
      width: o.width || 0,
      height: o.height || 0,
      fps: o.fps || 30,
      titleFont: o.titleFont || 'caption',
      titleFontName: titleFontName(o.titleFont || 'caption'),
      coverFx: o.coverFx || COVER_DEFAULTS,
      effects: normalizeEffects(o.effects || {}),
      dynamics: o.dynamics === undefined || o.dynamics === null ? 100 : o.dynamics,
      coverMode: normalizeCoverMode(o.coverMode),
      customColors: Object.keys(o.colors || {}).length,
      background: o.bg ? { name: o.bg.name, blur: o.bg.blur, dim: o.bg.dim, sat: o.bg.sat, res: o.bg.res, q: o.bg.q ?? 0 } : null,
      status: job.status,
      progress: Math.round(job.progress || 0),
      createdAt: job.createdAt,
      queuedAhead: ahead >= 0 ? ahead + (running ? 1 : 0) : 0,
      frame: job.frame || 0,
      totalFrames: job.totalFrames || 0,
      t: job.t || 0,
      duration: job.duration || 0,
      etaSec: job.etaSec == null ? null : Math.max(0, job.etaSec),
      fpsRender: job.fpsRender || 0,
      bpm: job.bpm || 0,
      error: job.error || null,
      result: job.status === 'done' ? job.result : null,
    };
  }

  function evictOldJobs() {
    if (jobs.size < MAX_JOBS) return;
    const finished = [...jobs.values()]
      .filter((j) => j.status === 'done' || j.status === 'error')
      .sort((a, b) => a.createdAt - b.createdAt);
    while (jobs.size >= MAX_JOBS && finished.length) {
      const old = finished.shift();
      if (!old) break;
      jobs.delete(old.id);
      try {
        fs.rmSync(old.dir, { recursive: true, force: true });
      } catch {}
    }
  }

  function enqueue(job) {
    evictOldJobs();
    jobs.set(job.id, job);
    queue.push(job);
    pump();
  }

  async function pump() {
    if (running) return;
    const job = queue.shift();
    if (!job) return;
    running = true;
    try {
      await runJob(job);
    } finally {
      running = false;
      job.finishedAt = Date.now();
      pump();
    }
  }

  async function runJob(job) {
    const o = job.opts || {};
    const themeObj = resolveTheme(o.themeKey || job.themeKey || defaultThemeKey, o.colors);
    const jobConfig = buildJobConfig(job.dir, { ...o, themeKey: o.themeKey || job.themeKey || defaultThemeKey });
    job.status = 'decoding';
    job.progress = 0;
    try {
      const res = await processAudioFile(job.sourcePath, jobConfig, {
        ffmpegPath,
        force: true,
        outputName: 'video.mp4',
        // 用上传时的原始文件名做文件名兜底（临时文件叫 source.*，不能拿来当歌名）
        fileName: job.fileName,
        tags: job.tags,
        log: (evt) => {
          if (evt.type === 'analyzed') {
            const dur = evt.audio.duration;
            job.status = 'rendering';
            job.bpm = evt.analysis.bpm;
            job.duration = dur;
            job.totalFrames = Math.max(1, Math.ceil(dur * jobConfig.fps - 1e-6));
          }
        },
        progress: (p) => {
          job.status = 'rendering';
          job.frame = p.frame;
          job.totalFrames = p.total;
          job.t = p.t;
          job.duration = p.duration;
          job.progress = Math.min(100, (p.frame / Math.max(1, p.total)) * 100);
          job.fpsRender = p.fpsRender;
          job.etaSec = p.fpsRender > 0.05 ? Math.max(0, (p.total - p.frame) / p.fpsRender) : null;
        },
      });

      const videoPath = path.join(job.dir, 'video.mp4');
      const stat = fs.statSync(videoPath);
      const posterPath = path.join(job.dir, 'poster.jpg');
      try {
        await extractPoster(videoPath, posterPath, res.duration, ffmpegPath);
      } catch {}
      const base = sanitizeFileName(job.fileName.replace(/\.[^.]+$/, '')) || 'rhythm-scope';
      job.result = {
        videoUrl: `/api/jobs/${job.id}/video`,
        downloadUrl: `/api/jobs/${job.id}/download`,
        posterUrl: fs.existsSync(posterPath) ? `/api/jobs/${job.id}/poster` : null,
        fileName: `${base}.mp4`,
        title: (res.track && res.track.title) || (job.track && job.track.title) || base,
        artist: (res.track && res.track.artist) || (job.track && job.track.artist) || '',
        template: jobConfig.theme.id,
        templateName: TEMPLATE_META[jobConfig.theme.id]?.name || themeObj.label,
        aspect: jobConfig.aspect,
        aspectId: o.aspectId || (ASPECT_PRESETS.find((p) => p.aspect === jobConfig.aspect) || {}).id || 'bili',
        aspectName: o.aspectName || getAspect(jobConfig.aspect).name,
        res: o.resKey || '720p',
        duration: res.duration,
        durationText: fmtTime(res.duration),
        size: stat.size,
        width: jobConfig.width,
        height: jobConfig.height,
        fps: jobConfig.fps,
        frames: res.frames,
        elapsed: res.elapsed,
        bpm: Math.round(res.bpm),
        cover: res.cover ? res.cover.source : null,
        background: res.background || { applied: false, blur: 0, dim: 0, sat: 100, res: 100, q: 0 },
        titleFont: jobConfig.titleFont,
        titleFontName: titleFontName(jobConfig.titleFont),
        coverFx: res.coverFx || { bright: jobConfig.coverBright, contrast: jobConfig.coverContrast, sat: jobConfig.coverSat, scale: jobConfig.coverScale, res: jobConfig.coverRes, q: jobConfig.coverQ },
        effects: res.effects || jobConfig.effects || {},
        dynamics: res.dynamics === undefined ? jobConfig.dynamics : res.dynamics,
        coverMode: res.coverMode || jobConfig.coverMode,
        customColors: Object.keys(o.colors || {}).length,
      };
      job.status = 'done';
      job.progress = 100;
      job.etaSec = 0;
    } catch (err) {
      job.status = 'error';
      job.error = friendlyError(err);
      job.progress = 0;
      try {
        fs.rmSync(path.join(job.dir, 'video.mp4'), { force: true });
        fs.rmSync(path.join(job.dir, 'poster.jpg'), { force: true });
      } catch {}
    } finally {
      if (job.fromPreview) {
        // 源文件归预览会话目录所有，这里只解除占用，由预览会话回收时统一删
        const p = previews.get(job.fromPreview);
        if (p && p.inUse === job.id) p.inUse = null;
        evictPreviews();
      } else {
        try {
          fs.rmSync(job.sourcePath, { force: true });
        } catch {}
      }
    }
  }

  /** 按创建时间回收旧的预览会话（跳过正在生成视频 / 刚被引用的那个） */
  function evictPreviews(protectId = null) {
    const candidates = [...previews.values()]
      .filter((p) => !p.inUse && p.id !== protectId)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (previews.size >= MAX_PREVIEWS && candidates.length) {
      const old = candidates.shift();
      previews.delete(old.id);
      try {
        fs.rmSync(old.dir, { recursive: true, force: true });
      } catch {}
    }
  }

  /** 从 X-File-Name 里解析并校验音频文件名与扩展名 */
  function readAudioName(req) {
    const rawName = String(req.headers['x-file-name'] || '');
    let decoded;
    try {
      decoded = decodeURIComponent(rawName);
    } catch {
      throw new HttpError(400, '文件名编码无效，请重新拖入文件。');
    }
    const fileName = sanitizeFileName(decoded);
    if (!fileName) throw new HttpError(400, '缺少文件名，请重新拖入文件。');
    const ext = path.extname(fileName).toLowerCase();
    if (!ALLOWED_EXTS.includes(ext)) {
      throw new HttpError(415, `只支持 MP3 / WAV / FLAC 文件，收到的是 ${ext || '无扩展名文件'}。`);
    }
    return { fileName, ext };
  }

  /** 把上传的音频流落盘到 dir/source.ext，校验大小 / 空文件 / 文件头；失败时清掉 dir 并抛 HttpError */
  async function writeAudioUpload(req, dir, ext) {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, `文件超过 ${MAX_UPLOAD_MB} MB 上限，请压缩或裁剪后再试。`);
    }
    const sourcePath = path.join(dir, `source${ext}`);
    const out = fs.createWriteStream(sourcePath);
    const finished = new Promise((resolve, reject) => {
      out.once('finish', resolve);
      out.once('error', reject);
    });

    let received = 0;
    let failure = null;
    try {
      for await (const chunk of req) {
        received += chunk.length;
        if (received > MAX_UPLOAD_BYTES) {
          throw new HttpError(413, `文件超过 ${MAX_UPLOAD_MB} MB 上限，请压缩或裁剪后再试。`);
        }
        if (!out.write(chunk)) await once(out, 'drain');
      }
      out.end();
      await finished;
    } catch (err) {
      failure = err;
      out.destroy();
      await new Promise((resolve) => out.once('close', resolve));
    }

    const cleanup = () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    };
    if (failure) {
      cleanup();
      throw failure;
    }
    if (received === 0) {
      cleanup();
      throw new HttpError(400, '文件是空的（0 字节），请换一个文件。');
    }
    if (!sniffAudio(sourcePath, ext)) {
      cleanup();
      throw new HttpError(415, '文件内容不像有效的 MP3 / WAV / FLAC 音频（可能只是改了扩展名），请换一个文件。');
    }
    return sourcePath;
  }

  // ---------- 生成前预览会话（v3.3.0） ----------

  function publicPreview(p) {
    const o = p.options || {};
    const m = p.meta || null;
    return {
      id: p.id,
      status: p.status,
      error: p.error || null,
      fileName: p.fileName,
      title: (p.track && p.track.title) || '',
      artist: (p.track && p.track.artist) || '',
      template: o.themeKey || defaultThemeKey,
      templateName: TEMPLATE_META[o.themeKey]?.name || (o.themeKey ? resolveTheme(o.themeKey).label : ''),
      aspect: o.aspect || '16:9',
      aspectId: o.aspectId || 'bili',
      aspectName: o.aspectName || getAspect(o.aspect || '16:9').name,
      res: o.resKey || '720p',
      width: m ? m.width : o.width || 1280,
      height: m ? m.height : o.height || 720,
      fps: m ? m.fps : o.fps || 30,
      duration: m ? m.duration : 0,
      durationText: m ? fmtTime(m.duration) : '',
      bpm: m ? m.bpm : 0,
      cover: m ? m.cover : null,
      titleFont: o.titleFont || 'caption',
      titleFontName: titleFontName(o.titleFont || 'caption'),
      coverFx: o.coverFx || COVER_DEFAULTS,
      effects: normalizeEffects(o.effects || {}),
      dynamics: o.dynamics === undefined || o.dynamics === null ? 100 : o.dynamics,
      coverMode: normalizeCoverMode(o.coverMode),
      customColors: Object.keys(o.colors || {}).length,
      background: o.bg ? { name: o.bg.name, blur: o.bg.blur, dim: o.bg.dim, sat: o.bg.sat, res: o.bg.res, q: o.bg.q ?? 0 } : null,
      frames: (p.frames || []).map((f) => ({
        index: f.index,
        label: f.label,
        time: f.time,
        frame: f.frame,
        url: `/api/previews/${p.id}/frame/${f.index}?v=${p.rev || 1}`,
      })),
      createdAt: p.createdAt,
      elapsed: m ? m.elapsed : null,
    };
  }

  /** 串行跑预览任务（同一预览在队列里被新请求顶掉时，旧任务在下一个检查点直接退出） */
  function enqueuePreview(p, kind) {
    p.seq = (p.seq || 0) + 1;
    const seq = p.seq;
    previewChain = previewChain
      .then(() => runPreviewTask(p, seq, kind))
      .catch((err) => log(`[web] 预览任务出错：${err && err.stack ? err.stack : err}`));
  }

  async function runPreviewTask(p, seq, kind) {
    if (p.seq !== seq) return;
    p.updatedAt = Date.now();
    p.error = null;
    p.status = kind === 'init' ? 'analyzing' : 'rendering';
    try {
      let audio = p.audioCache;
      let analysis = p.analysisCache;
      if (!audio || !analysis) {
        audio = await decodeAudio(p.sourcePath, ffmpegPath);
        analysis = analyzeAudio(audio.samples, audio.sampleRate);
        if (audio.duration <= PREVIEW_AUDIO_CACHE_SEC) {
          p.audioCache = audio;
          p.analysisCache = analysis;
        }
      }
      if (p.seq !== seq) return;
      p.status = 'rendering';
      if (p.cover === undefined) {
        const embedded = config.cover ? null : await readEmbeddedCover(p.sourcePath, ffmpegPath);
        p.cover = findCover(p.sourcePath, config, embedded);
      }
      if (p.seq !== seq) return;
      const jobConfig = buildJobConfig(p.dir, p.options);
      const res = await renderPreviewFrames({
        inputPath: p.sourcePath,
        audio,
        analysis,
        config: jobConfig,
        cover: p.cover,
        trackInfo: p.track,
        aspect: p.options.aspect,
      });
      if (p.seq !== seq) return;
      const frames = [];
      for (const f of res.frames) {
        const file = path.join(p.dir, `frame-${f.index}.png`);
        fs.writeFileSync(file, f.buffer);
        frames.push({ index: f.index, label: f.label, time: f.time, frame: f.frame, file });
      }
      p.frames = frames;
      p.rev = (p.rev || 0) + 1;
      p.meta = {
        width: res.width,
        height: res.height,
        fps: res.fps,
        aspect: res.aspect,
        duration: res.duration,
        bpm: res.bpm,
        cover: res.cover,
        elapsed: res.elapsed,
      };
      p.status = 'ready';
      p.error = null;
    } catch (err) {
      if (p.seq !== seq) return;
      p.status = 'error';
      p.error = friendlyError(err);
    }
  }

  /** 上传音频并创建预览会话：落盘 → 读标签 → 入预览队列 → 202，前端轮询直到 ready / error */
  async function handlePreviewUpload(req, res) {
    const { fileName, ext } = readAudioName(req);
    const opts = parseRenderOptions(req.headers, {});
    const id = crypto.randomBytes(8).toString('hex');
    const dir = path.join(previewDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const sourcePath = await writeAudioUpload(req, dir, ext);

    let tags = {};
    try {
      tags = await readAudioTags(sourcePath, ffmpegPath);
    } catch {}
    const track = buildTrackInfo(sourcePath, tags, fileName);

    evictPreviews(id);
    const p = {
      id,
      dir,
      sourcePath,
      fileName,
      tags,
      track,
      options: opts,
      status: 'analyzing',
      error: null,
      frames: [],
      meta: null,
      rev: 0,
      seq: 0,
      audioCache: null,
      analysisCache: null,
      cover: undefined,
      inUse: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    previews.set(id, p);
    enqueuePreview(p, 'init');
    sendJson(res, 202, { preview: publicPreview(p) });
  }

  /** 只重渲染预览帧（换模板 / 画幅 / 分辨率 / 帧率 / 虚化背景），复用已上传的源文件 */
  async function handlePreviewRender(req, res, p) {
    if (p.inUse) throw new HttpError(409, '这个预览正在生成视频，请等视频完成后再调整设置。');
    if (p.status === 'analyzing') throw new HttpError(409, '音频还在分析中，请稍候。');
    const opts = parseRenderOptions(req.headers, p.options || {});
    p.options = opts;
    p.status = 'rendering';
    p.error = null;
    p.updatedAt = Date.now();
    enqueuePreview(p, 'render');
    sendJson(res, 202, { preview: publicPreview(p) });
  }

  function servePreviewFrame(req, res, p, index) {
    const f = (p.frames || []).find((x) => x.index === index);
    if (!f) throw new HttpError(404, '预览帧不存在（可能还没渲染完）。');
    let stat;
    try {
      stat = fs.statSync(f.file);
    } catch {
      throw new HttpError(404, '预览帧不存在或已被清理，请重新拖入音频。');
    }
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(f.file)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  async function handleUpload(req, res) {
    const previewId = String(req.headers['x-preview-id'] || '').trim().toLowerCase();
    // 从预览确认生成时，没带的请求头沿用预览会话里的设置；直接上传则用全局默认值
    const previewForOpts = previewId ? previews.get(previewId) : null;
    const opts = parseRenderOptions(req.headers, (previewForOpts && previewForOpts.options) || {});

    // 路径 A：从预览会话确认生成 —— 复用预览时已上传的源文件与标签，不需要再传一遍音频
    if (previewId) {
      const p = previews.get(previewId);
      if (!p || !fs.existsSync(p.sourcePath)) {
        throw new HttpError(400, '预览已失效（服务可能已重启），请重新拖入音频生成预览。');
      }
      if (p.status === 'analyzing' || p.status === 'rendering') {
        throw new HttpError(409, '预览还在渲染中，请稍等预览完成后再确认生成。');
      }
      if (p.status === 'error') {
        throw new HttpError(400, p.error || '预览生成失败，请调整设置或换一个文件后重试。');
      }
      if (p.inUse) throw new HttpError(409, '这个预览已经在生成视频了，请稍候。');
      const id = crypto.randomBytes(8).toString('hex');
      const dir = path.join(WORK_DIR, id);
      fs.mkdirSync(dir, { recursive: true });
      const job = {
        id,
        dir,
        sourcePath: p.sourcePath,
        fromPreview: p.id,
        fileName: p.fileName,
        tags: p.tags,
        track: p.track,
        opts,
        themeKey: opts.themeKey,
        status: 'queued',
        progress: 0,
        createdAt: Date.now(),
        finishedAt: 0,
        error: null,
        result: null,
      };
      p.inUse = id;
      enqueue(job);
      sendJson(res, 202, { job: publicJob(job) });
      return;
    }

    // 路径 B：直接上传音频并生成（兼容旧接口 / 脚本调用）
    const { fileName, ext } = readAudioName(req);
    const themeKey = opts.themeKey;
    const bg = opts.bg;

    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, `文件超过 ${MAX_UPLOAD_MB} MB 上限，请压缩或裁剪后再试。`);
    }

    const id = crypto.randomBytes(8).toString('hex');
    const dir = path.join(WORK_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    const sourcePath = path.join(dir, `source${ext}`);
    const out = fs.createWriteStream(sourcePath);
    const finished = new Promise((resolve, reject) => {
      out.once('finish', resolve);
      out.once('error', reject);
    });

    let received = 0;
    let failure = null;
    try {
      for await (const chunk of req) {
        received += chunk.length;
        if (received > MAX_UPLOAD_BYTES) {
          throw new HttpError(413, `文件超过 ${MAX_UPLOAD_MB} MB 上限，请压缩或裁剪后再试。`);
        }
        if (!out.write(chunk)) await once(out, 'drain');
      }
      out.end();
      await finished;
    } catch (err) {
      failure = err;
      out.destroy();
      await new Promise((resolve) => out.once('close', resolve));
    }

    if (failure) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
      throw failure;
    }
    if (received === 0) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
      throw new HttpError(400, '文件是空的（0 字节），请换一个文件。');
    }
    if (!sniffAudio(sourcePath, ext)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
      throw new HttpError(415, '文件内容不像有效的 MP3 / WAV / FLAC 音频（可能只是改了扩展名），请换一个文件。');
    }

    // 读取音频内嵌标签（标题 / 艺人）；没有标签时用上传的原始文件名兜底，绝不显示临时文件名 source
    let tags = {};
    try {
      tags = await readAudioTags(sourcePath, ffmpegPath);
    } catch {}
    const track = buildTrackInfo(sourcePath, tags, fileName);

    const job = {
      id,
      dir,
      sourcePath,
      fileName,
      tags,
      track,
      opts,
      themeKey,
      status: 'queued',
      progress: 0,
      createdAt: Date.now(),
      finishedAt: 0,
      error: null,
      result: null,
    };
    enqueue(job);
    sendJson(res, 202, { job: publicJob(job) });
  }

  /** 接收拖入的背景图片：流式写入 .web-output/_backgrounds/<id><ext>，校验格式与可解码性 */
  async function handleBackgroundUpload(req, res) {
    const rawName = String(req.headers['x-file-name'] || '');
    let decoded;
    try {
      decoded = decodeURIComponent(rawName);
    } catch {
      throw new HttpError(400, '图片文件名编码无效，请重新拖入。');
    }
    const fileName = sanitizeFileName(decoded);
    if (!fileName) throw new HttpError(400, '缺少图片文件名，请重新拖入。');
    const ext = path.extname(fileName).toLowerCase();
    if (!IMAGE_EXTS.includes(ext)) {
      throw new HttpError(415, `背景图只支持 PNG / JPG / WebP / BMP / GIF，收到的是 ${ext || '无扩展名文件'}。`);
    }

    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BG_BYTES) {
      throw new HttpError(413, `背景图超过 ${MAX_BG_MB} MB 上限，请压缩或换一张图片。`);
    }

    const id = crypto.randomBytes(8).toString('hex');
    const filePath = path.join(bgDir, `${id}${ext}`);
    const out = fs.createWriteStream(filePath);
    const finished = new Promise((resolve, reject) => {
      out.once('finish', resolve);
      out.once('error', reject);
    });

    let received = 0;
    let failure = null;
    try {
      for await (const chunk of req) {
        received += chunk.length;
        if (received > MAX_BG_BYTES) {
          throw new HttpError(413, `背景图超过 ${MAX_BG_MB} MB 上限，请压缩或换一张图片。`);
        }
        if (!out.write(chunk)) await once(out, 'drain');
      }
      out.end();
      await finished;
    } catch (err) {
      failure = err;
      out.destroy();
      await new Promise((resolve) => out.once('close', resolve));
    }

    const cleanup = () => {
      try {
        fs.rmSync(filePath, { force: true });
      } catch {}
    };
    if (failure) {
      cleanup();
      throw failure;
    }
    if (received === 0) {
      cleanup();
      throw new HttpError(400, '背景图是空的（0 字节），请换一张图片。');
    }
    if (!sniffImage(filePath)) {
      cleanup();
      throw new HttpError(415, '文件内容不像有效的图片（可能只是改了扩展名），请换一张 PNG / JPG / WebP / BMP / GIF。');
    }

    // 真解码一次，确认图片可读并拿到尺寸（坏图不进入队列）
    let img;
    try {
      img = await loadImage(filePath);
    } catch {
      cleanup();
      throw new HttpError(415, '这张图片无法解码（可能已损坏），请换一张图片。');
    }

    // 最多保留 MAX_BACKGROUNDS 张，旧的先删
    while (backgrounds.size >= MAX_BACKGROUNDS) {
      const oldestKey = backgrounds.keys().next().value;
      const old = backgrounds.get(oldestKey);
      backgrounds.delete(oldestKey);
      if (old) {
        try {
          fs.rmSync(old.filePath, { force: true });
        } catch {}
      }
    }
    const meta = { id, filePath, ext, fileName, width: img.width || 0, height: img.height || 0, createdAt: Date.now() };
    backgrounds.set(id, meta);
    sendJson(res, 201, {
      background: {
        id,
        name: fileName,
        width: meta.width,
        height: meta.height,
        url: `/api/backgrounds/${id}`,
      },
    });
  }

  function serveBackground(req, res, meta) {
    let stat;
    try {
      stat = fs.statSync(meta.filePath);
    } catch {
      throw new HttpError(404, '背景图不存在或已被清理，请重新拖入图片。');
    }
    res.writeHead(200, {
      'Content-Type': IMAGE_MIME[meta.ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(meta.filePath)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  function serveVideo(req, res, job, download) {
    const file = path.join(job.dir, 'video.mp4');
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new HttpError(404, '视频文件不存在或已被清理，请重新生成。');
    }
    if (stat.size < 1024) throw new HttpError(404, '视频文件不完整，请重新生成。');
    const headers = {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
    };
    if (download) headers['Content-Disposition'] = contentDisposition((job.result && job.result.fileName) || 'rhythm-scope.mp4');

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
      let start = NaN;
      let end = NaN;
      if (m && (m[1] !== '' || m[2] !== '')) {
        if (m[1] === '') {
          const suffix = Number(m[2]);
          if (Number.isFinite(suffix) && suffix > 0) {
            start = Math.max(0, stat.size - suffix);
            end = stat.size - 1;
          }
        } else {
          start = Number(m[1]);
          end = m[2] === '' ? stat.size - 1 : Math.min(Number(m[2]), stat.size - 1);
        }
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, ...SECURITY_HEADERS });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(file, { start, end })
        .on('error', () => res.destroy())
        .pipe(res);
      return;
    }

    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  function servePoster(req, res, job) {
    const file = path.join(job.dir, 'poster.jpg');
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new HttpError(404, '封面帧不存在。');
    }
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (method === 'GET' && STATIC_FILES[pathname]) {
      const [rel, type] = STATIC_FILES[pathname];
      const file = path.join(WEB_DIR, rel);
      let data;
      try {
        data = fs.readFileSync(file);
      } catch {
        throw new HttpError(500, '前端页面文件缺失，请检查 web/ 目录。');
      }
      const headers = {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
        ...SECURITY_HEADERS,
      };
      if (type.startsWith('text/html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      res.end(data);
      return;
    }

    if (method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/api/templates') {
      sendJson(res, 200, {
        default: defaultThemeKey,
        templates,
        aspects: listAspects(),
        resOptions: RES_OPTIONS,
        fpsOptions: FPS_OPTIONS,
        titleFonts: TITLE_FONTS,
        fxOptions: FX_OPTIONS,
        coverDefaults: COVER_DEFAULTS,
        coverLimits: COVER_LIMITS,
        coverModeOptions: COVER_MODE_OPTIONS,
        defaults: { aspect: 'bili', res: '720p', fps: config.fps === 60 ? 60 : 30, titleFont: 'caption', effects: normalizeEffects(null), dynamics: 100, coverMode: 'flip' },
        limits: {
          maxBytes: MAX_UPLOAD_BYTES,
          maxMb: MAX_UPLOAD_MB,
          exts: ['mp3', 'wav', 'flac'],
          bg: {
            maxBytes: MAX_BG_BYTES,
            maxMb: MAX_BG_MB,
            exts: IMAGE_EXTS.map((e) => e.replace(/^\./, '')),
          },
          bgDefaults: BG_DEFAULTS,
          bgLimits: BG_LIMITS,
        },
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/previews') {
      await handlePreviewUpload(req, res);
      return;
    }

    const pm = /^\/api\/previews\/([a-f0-9]{16})(?:\/(frame\/(\d+)|render))?$/.exec(pathname);
    if (pm) {
      const p = previews.get(pm[1]);
      if (!p) throw new HttpError(404, '预览已过期或服务已重启，请重新拖入音频。');
      if (!pm[2]) {
        if (method !== 'GET') throw new HttpError(405, '不支持的请求方法。');
        sendJson(res, 200, { preview: publicPreview(p) });
        return;
      }
      if (pm[3] !== undefined) {
        if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, '不支持的请求方法。');
        servePreviewFrame(req, res, p, Number(pm[3]));
        return;
      }
      if (pm[2] === 'render') {
        if (method !== 'POST') throw new HttpError(405, '不支持的请求方法。');
        await handlePreviewRender(req, res, p);
        return;
      }
      throw new HttpError(404, '接口不存在。');
    }

    if (method === 'POST' && pathname === '/api/backgrounds') {
      await handleBackgroundUpload(req, res);
      return;
    }

    const bm = /^\/api\/backgrounds\/([a-f0-9]{16})$/.exec(pathname);
    if (bm) {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, '不支持的请求方法。');
      const meta = backgrounds.get(bm[1]);
      if (!meta) throw new HttpError(404, '背景图不存在或已被清理，请重新拖入图片。');
      return serveBackground(req, res, meta);
    }

    if (method === 'POST' && pathname === '/api/jobs') {
      await handleUpload(req, res);
      return;
    }

    const m = /^\/api\/jobs\/([a-f0-9]{16})(?:\/(video|download|poster))?$/.exec(pathname);
    if (m) {
      const job = jobs.get(m[1]);
      if (!job) throw new HttpError(404, '任务不存在或已过期，请重新拖入文件生成。');
      const action = m[2];
      if (!action) {
        if (method !== 'GET') throw new HttpError(405, '不支持的请求方法。');
        sendJson(res, 200, { job: publicJob(job) });
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, '不支持的请求方法。');
      if (job.status !== 'done' || !job.result) throw new HttpError(404, '视频还没有生成完成。');
      if (action === 'video') return serveVideo(req, res, job, false);
      if (action === 'download') return serveVideo(req, res, job, true);
      if (action === 'poster') return servePoster(req, res, job);
    }

    if (pathname.startsWith('/api/')) throw new HttpError(404, '接口不存在。');
    throw new HttpError(404, '页面不存在。');
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (res.writableEnded || res.destroyed) return;
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        log(`[web] 请求出错：${err && err.stack ? err.stack : err}`);
        sendJson(res, 500, { error: '服务内部错误，请稍后重试。' });
      }
    });
  });

  server.on('clientError', (err, socket) => {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    } catch {}
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      if (err && err.code === 'EADDRINUSE') {
        reject(new Error(`端口 ${port} 已被占用，请换一个端口：--port ${port + 1}`));
      } else {
        reject(err);
      }
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      server.on('error', (err) => log(`[web] 服务出错：${err.message || err}`));
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    server,
    port: actualPort,
    host,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
    templates,
    workDir: WORK_DIR,
  };
}
