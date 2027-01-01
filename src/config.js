import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEMES, normalizeThemeName, normalizeColorOverrides } from './themes.js';
import { normalizeTitleFont } from './fonts.js';
import { ASPECTS, RESOLUTIONS, normalizeAspect, getAspect, COVER_MODES } from './panel.js';
import { FX_FIELDS, normalizeEffects } from './distort.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

export const DEFAULTS = {
  inputDir: 'input',
  outputDir: 'output',
  // 画幅：16:9（B站横屏）| 9:16（抖音竖屏）| 1:1（方屏）；不指定宽高时按画幅取 720p 预设
  aspect: '16:9',
  width: 1280,
  height: 720,
  fps: 30,
  crf: 22,
  preset: 'medium',
  audioBitrate: '192k',
  theme: 'win95',
  // 自定义配色（可选）：在 theme 预设上只覆盖其中几项，如 { "waveA": "#00ffff", "desktop": "#202040" }
  colors: {},
  // 大标题字体：caption（窗口标题栏同款 Tahoma Bold，默认）| sans | hei | song | kai | mono | serif
  titleFont: 'caption',
  // 失真特效开关（v3.6.0）：wave 波浪扭曲 / shake 行同步抖动 / tear 水平撕裂 / lines 单行抽动 /
  // roll 垂直滚动 / flower 花屏反色 / hot 过曝白热；量化抖动与扫描线明暗为基础质感，不可关
  effects: {},
  // 视觉动态程度（v3.8.0）：0–200%，默认 100。控制视觉特效对音频动态的反应夸张程度
  // （重拍的撕裂 / 过曝 / 波浪起伏、标题抖动闪白、封面弹跳等），越高越夸张、越低越克制
  dynamics: 100,
  trail: 0.62,
  pixel: 4,
  phraseBeats: 8,
  cover: '',
  coversDir: 'covers',
  // 封面画面参数（v3.4.0）：1 = 原样；v3.5.0 加 coverRes（百分比，100 = 默认）
  coverBright: 1, // 亮度 0.5–1.5
  coverContrast: 1, // 对比度 0.5–1.5
  coverSat: 1, // 饱和度 0–2
  coverScale: 1, // 尺寸 0.7–1.15
  coverRes: 100, // 封面分辨率 25–200%（越低越粗糙 / 像素化，200 = 最清晰）
  coverQ: 0, // 封面清晰度 0–100%（v3.7.0：0 = 复古随整帧失真，100 = 高清清晰层绕过整帧失真）
  coverMode: 'flip', // 封面旋转模式（v3.9.0）：flip 节奏翻转（默认）/ float 匀速慢转 + 上下浮动
  // 窗口内虚化背景（可选）：bgImage 为图片路径，其余是虚化参数
  bgImage: '',
  bgBlur: 16, // 模糊强度 0–40（按 1280×720 逻辑像素计）
  bgDim: 0.35, // 压暗 0–0.8（0 = 不压暗，0.8 = 很暗）
  bgSat: 100, // 饱和度 0–200（100 = 原色）
  bgRes: 100, // 背景图分辨率 5–100%（越低越粗糙 / 马赛克，100 = 原分辨率）
  bgQ: 0, // 背景清晰度 0–100%（v3.8.0：0 = 复古随整帧失真，100 = 高清清晰层绕过整帧失真）
  maxDuration: 0,
  skipExisting: true,
  watchInitial: true,
};

export const PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];
/** 16:9 兼容导出；各画幅的分辨率预设见 panel.js 的 RESOLUTIONS */
export const SIZE_PRESETS = RESOLUTIONS['16:9'];
export const ASPECT_RATIOS = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 };

function readJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`读取配置文件失败：${file}\n${err.message}`);
  }
}

function findConfigFile(explicit) {
  if (explicit) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) throw new Error(`找不到配置文件：${p}`);
    return p;
  }
  const local = path.join(process.cwd(), 'scope.config.json');
  if (fs.existsSync(local)) return local;
  const root = path.join(PROJECT_ROOT, 'scope.config.json');
  if (fs.existsSync(root)) return root;
  return null;
}

/**
 * 合并默认配置 + scope.config.json + 命令行覆盖项，并做校验。
 */
export function loadConfig(cli = {}, baseDir = process.cwd()) {
  const configFile = findConfigFile(cli.config);
  const fromFile = configFile ? readJson(configFile) : {};
  const merged = { ...DEFAULTS, ...fromFile };
  for (const [k, v] of Object.entries(cli)) {
    if (v !== undefined && v !== null) merged[k] = v;
  }

  // 画幅（16:9 B站横屏 / 9:16 抖音竖屏 / 1:1 方屏）
  const aspectFromCli = cli.aspect !== undefined && cli.aspect !== null;
  const rawAspect = aspectFromCli ? cli.aspect : fromFile.aspect !== undefined ? fromFile.aspect : '16:9';
  const aspectKey = normalizeAspect(rawAspect);
  if (!aspectKey) {
    throw new Error(`未知画幅 "${rawAspect}"：可选 16:9（B站横屏）| 9:16（抖音竖屏）| 1:1（方屏），也接受 bili / douyin / square 等别名`);
  }
  merged.aspect = aspectKey;
  const presetTable = RESOLUTIONS[aspectKey];

  // 分辨率决策：
  //  1. --size 预设（按当前画幅换算，如 --aspect douyin --size 1080p → 1080×1920）
  //  2. 命令行显式 --width / --height（必须与画幅匹配）
  //  3. 命令行显式 --aspect 且未给宽高 / --size → 该画幅 720p 预设
  //  4. 否则沿用配置文件 / 默认宽高（例如配置里同时写了 aspect 与对应竖屏宽高）
  const dimsFromCli = cli.width !== undefined || cli.height !== undefined;
  const dimsFromFile = fromFile.width !== undefined || fromFile.height !== undefined;
  if (cli.size !== undefined) {
    const key = String(cli.size).toLowerCase();
    if (presetTable[key]) {
      merged.width = presetTable[key][0];
      merged.height = presetTable[key][1];
    } else if (/^\d+x\d+$/i.test(key)) {
      const [w, h] = key.split('x').map(Number);
      merged.width = w;
      merged.height = h;
    } else {
      throw new Error(`--size 不支持 "${cli.size}"（画幅 ${aspectKey}），可用：${Object.keys(presetTable).join(', ')} 或 1280x720 这样的 宽x高`);
    }
  } else if (!dimsFromCli && (aspectFromCli || !dimsFromFile)) {
    const def = presetTable['720p'];
    merged.width = def[0];
    merged.height = def[1];
  }

  merged.width = Math.round(Number(merged.width));
  merged.height = Math.round(Number(merged.height));
  merged.fps = Math.round(Number(merged.fps));
  merged.crf = Number(merged.crf);
  merged.trail = Number(merged.trail);
  merged.pixel = Math.round(Number(merged.pixel));
  merged.phraseBeats = Math.round(Number(merged.phraseBeats));
  merged.maxDuration = Number(merged.maxDuration) || 0;
  merged.skipExisting = merged.skipExisting !== false && merged.skipExisting !== 'false';
  merged.watchInitial = merged.watchInitial !== false && merged.watchInitial !== 'false';
  merged.theme = String(merged.theme || 'win95').toLowerCase();
  merged.preset = String(merged.preset || 'medium').toLowerCase();
  merged.audioBitrate = String(merged.audioBitrate || '192k');
  merged.cover = merged.cover ? String(merged.cover).trim() : '';
  merged.coversDir = String(merged.coversDir || 'covers').trim() || 'covers';
  merged.bgImage = merged.bgImage ? String(merged.bgImage).trim() : '';
  merged.bgBlur = Number(merged.bgBlur);
  merged.bgDim = Number(merged.bgDim);
  merged.bgSat = Number(merged.bgSat);
  merged.bgRes = Number(merged.bgRes);
  merged.bgQ = Number(merged.bgQ);
  merged.dynamics = Number(merged.dynamics);
  merged.coverMode = String(merged.coverMode || 'flip').trim().toLowerCase();
  merged.coverBright = Number(merged.coverBright);
  merged.coverContrast = Number(merged.coverContrast);
  merged.coverSat = Number(merged.coverSat);
  merged.coverScale = Number(merged.coverScale);
  merged.coverRes = Number(merged.coverRes);
  merged.coverQ = Number(merged.coverQ);
  merged.colors = normalizeColorOverrides(merged.colors);
  // 失真特效开关：配置文件 effects 对象 → CLI --fx / --no-fx（逗号分隔 id 列表）依次覆盖
  let effects = normalizeEffects(merged.effects);
  const parseFxList = (v, flag) => {
    const ids = String(v).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (const id of ids) {
      if (!FX_FIELDS.includes(id)) {
        throw new Error(`--${flag} 未知特效 "${id}"，可选：${FX_FIELDS.join(', ')}`);
      }
    }
    return new Set(ids);
  };
  if (cli.fx !== undefined && cli.noFx !== undefined) {
    throw new Error('--fx 与 --no-fx 不能同时使用（前者 = 只启用列出的特效，后者 = 关闭列出的特效）');
  }
  if (cli.fx !== undefined) {
    const set = parseFxList(cli.fx, 'fx');
    for (const id of FX_FIELDS) effects[id] = set.has(id);
  }
  if (cli.noFx !== undefined) {
    const set = parseFxList(cli.noFx, 'no-fx');
    for (const id of set) effects[id] = false;
  }
  merged.effects = effects;
  delete merged.fx;
  delete merged.noFx;

  const aspectDef = getAspect(aspectKey);
  const minSide = Math.min(merged.width, merged.height);
  const maxSide = Math.max(merged.width, merged.height);
  if (!Number.isFinite(merged.width) || !Number.isFinite(merged.height) || minSide < 360 || maxSide < 640) {
    throw new Error('分辨率过小：至少 640×360（竖屏至少 360×640）');
  }
  if (maxSide > 3840) throw new Error('分辨率过大：宽高单边最高 3840（16:9 最高 3840×2160 4K，竖屏最高 2160×3840）');
  if (Math.abs(merged.width / merged.height - ASPECT_RATIOS[aspectKey]) > 0.012) {
    throw new Error(
      `分辨率 ${merged.width}×${merged.height} 与画幅 ${aspectKey}（${aspectDef.name}）不匹配：该画幅 720p 预设为 ${presetTable['720p'].join('×')}，可用 --size ${Object.keys(presetTable).join('|')}，或把 --width/--height 改成对应比例`
    );
  }
  if (merged.width % 2 || merged.height % 2) throw new Error('宽高必须是偶数（H.264 yuv420p 要求）');
  if (!(merged.fps >= 15 && merged.fps <= 60)) throw new Error('fps 需在 15–60 之间（60fps 即每帧 1/60 秒，渲染时间约为 30fps 的 2 倍）');
  if (!(merged.crf >= 0 && merged.crf <= 35)) throw new Error('crf 需在 0–35 之间（越小画质越高）');
  if (!(merged.trail >= 0.5 && merged.trail <= 0.95)) throw new Error('trail 需在 0.5–0.95 之间（越大旧描线残留越久）');
  if (!(merged.pixel >= 2 && merged.pixel <= 6)) throw new Error('pixel 需在 2–6 之间（像素块大小，越大越颗粒）');
  if (!(merged.phraseBeats >= 2 && merged.phraseBeats <= 64)) throw new Error('phrase-beats 需在 2–64 之间');
  if (!(merged.maxDuration >= 0)) throw new Error('max-duration 不能为负数');
  if (!(merged.bgBlur >= 0 && merged.bgBlur <= 40)) throw new Error('bg-blur 需在 0–40 之间（模糊强度，越大越糊）');
  if (!(merged.bgDim >= 0 && merged.bgDim <= 0.8)) throw new Error('bg-dim 需在 0–0.8 之间（压暗程度，0 = 不压暗）');
  if (!(merged.bgSat >= 0 && merged.bgSat <= 200)) throw new Error('bg-sat 需在 0–200 之间（饱和度，100 = 原色）');
  if (!(merged.bgRes >= 5 && merged.bgRes <= 100)) throw new Error('bg-res 需在 5–100 之间（背景图分辨率百分比，100 = 原分辨率，越低越粗糙）');
  if (!(merged.bgQ >= 0 && merged.bgQ <= 100)) throw new Error('bg-q 需在 0–100 之间（背景清晰度百分比，0 = 复古，100 = 高清清晰层）');
  if (!(merged.dynamics >= 0 && merged.dynamics <= 200)) throw new Error('dynamics 需在 0–200 之间（视觉动态程度百分比，100 = 默认，越高特效对节奏的反应越夸张）');
  if (!COVER_MODES.includes(merged.coverMode)) throw new Error(`cover-mode 只能是 ${COVER_MODES.join(' / ')}（flip = 节奏翻转，float = 匀速慢转 + 上下浮动）`);
  if (!(merged.coverBright >= 0.5 && merged.coverBright <= 1.5)) throw new Error('cover-bright 需在 0.5–1.5 之间（封面亮度，1 = 原样）');
  if (!(merged.coverContrast >= 0.5 && merged.coverContrast <= 1.5)) throw new Error('cover-contrast 需在 0.5–1.5 之间（封面对比度，1 = 原样）');
  if (!(merged.coverSat >= 0 && merged.coverSat <= 2)) throw new Error('cover-sat 需在 0–2 之间（封面饱和度，1 = 原样，0 = 黑白）');
  if (!(merged.coverScale >= 0.7 && merged.coverScale <= 1.15)) throw new Error('cover-scale 需在 0.7–1.15 之间（封面尺寸，1 = 原样）');
  if (!(merged.coverRes >= 25 && merged.coverRes <= 200)) throw new Error('cover-res 需在 25–200 之间（封面分辨率百分比，100 = 默认，越低越粗糙）');
  if (!(merged.coverQ >= 0 && merged.coverQ <= 100)) throw new Error('cover-q 需在 0–100 之间（封面清晰度百分比，0 = 复古，100 = 高清清晰层）');
  const titleFontKey = normalizeTitleFont(merged.titleFont);
  if (!titleFontKey) {
    throw new Error(`未知标题字体 "${merged.titleFont}"，可选：caption（窗口标题同款）| sans（微软雅黑）| hei（黑体）| song（宋体）| kai（楷体）| mono（等宽）| serif（衬线）`);
  }
  merged.titleFont = titleFontKey;
  const themeKey = normalizeThemeName(merged.theme);
  if (!themeKey) {
    throw new Error(`未知配色 "${merged.theme}"，可选：${Object.keys(THEMES).join(', ')}（旧键名 flash / tar / acid / xerox / ink 等仍兼容）`);
  }
  merged.theme = themeKey;
  if (!PRESETS.includes(merged.preset)) throw new Error(`未知 preset "${merged.preset}"，可选：${PRESETS.join(', ')}`);
  if (!/^\d+k$/i.test(merged.audioBitrate)) throw new Error('audio-bitrate 形如 192k / 256k');

  merged.inputDir = path.resolve(baseDir, merged.inputDir || 'input');
  merged.outputDir = path.resolve(baseDir, merged.outputDir || 'output');
  merged.coversDir = path.resolve(baseDir, merged.coversDir);
  merged.cover = merged.cover ? path.resolve(baseDir, merged.cover) : '';
  if (merged.cover && !fs.existsSync(merged.cover)) {
    throw new Error(`找不到封面文件：${merged.cover}（请检查 --cover 或配置里的 cover）`);
  }
  merged.bgImage = merged.bgImage ? path.resolve(baseDir, merged.bgImage) : '';
  if (merged.bgImage && !fs.existsSync(merged.bgImage)) {
    throw new Error(`找不到背景图：${merged.bgImage}（请检查 --bg-image 或配置里的 bgImage）`);
  }
  merged.configFile = configFile;
  return merged;
}
