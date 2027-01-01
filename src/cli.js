import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';
import { DEFAULTS, PROJECT_ROOT, loadConfig } from './config.js';
import { getAspect, COVER_DEFAULTS, COVER_MODES, COVER_MODE_OPTIONS } from './panel.js';
import { registerFonts, TITLE_FONTS, titleFontName } from './fonts.js';
import { resolveTheme, THEMES } from './themes.js';
import { resolveFfmpeg, spawnCapture, decodeAudio } from './ffmpeg.js';
import { analyzeAudio } from './analysis.js';
import { renderPreviewFrames } from './renderer.js';
import { FX_FIELDS } from './distort.js';
import { findCover } from './cover.js';
import { readAudioTags, readEmbeddedCover, buildTrackInfo } from './metadata.js';
import { AUDIO_EXTS, listAudioFiles, makeOutputPlanner, runBatch, watchFolder } from './pipeline.js';
import { fmtTime, fmtBytes } from './utils.js';

const VERSION = '3.9.0';
const HELP_FLAGS = new Set(['help', 'h']);
const BOOL_FLAGS = new Set(['force', 'no-initial', 'quiet', 'json', 'version', 'help', 'open']);
const VALUE_FLAGS = new Set([
  'input', 'output', 'config', 'size', 'width', 'height', 'fps', 'crf', 'preset', 'audio-bitrate',
  'trail', 'pixel', 'phrase-beats', 'max-duration', 'theme', 'cover', 'covers-dir', 'aspect',
  'bg-image', 'bg-blur', 'bg-dim', 'bg-sat', 'bg-res', 'bg-q', 'dynamics', 'port',
  'title-font', 'cover-bright', 'cover-contrast', 'cover-sat', 'cover-scale', 'cover-res', 'cover-q', 'cover-mode',
  'fx', 'no-fx',
]);
const SHORT = { i: 'input', o: 'output', c: 'config', f: 'force', h: 'help', v: 'version', q: 'quiet' };

function kebabToCamel(s) {
  return s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

export function parseArgs(argv) {
  const cli = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      cli._.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const body = token.slice(2);
      const eq = body.indexOf('=');
      const rawKey = eq >= 0 ? body.slice(0, eq) : body;
      const key = rawKey.toLowerCase();
      if (BOOL_FLAGS.has(key)) {
        cli[kebabToCamel(key)] = eq >= 0 ? body.slice(eq + 1) !== 'false' : true;
      } else if (VALUE_FLAGS.has(key)) {
        let val;
        if (eq >= 0) val = body.slice(eq + 1);
        else {
          val = argv[++i];
          if (val === undefined) throw new Error(`选项 --${rawKey} 缺少参数`);
        }
        cli[kebabToCamel(key)] = val;
      } else {
        throw new Error(`未知选项 --${rawKey}，用 --help 查看全部选项`);
      }
    } else if (token.startsWith('-') && token.length >= 2 && !/^-\d/.test(token)) {
      const flags = token.slice(1).split('');
      for (let k = 0; k < flags.length; k++) {
        const f = flags[k];
        const name = SHORT[f];
        if (!name) throw new Error(`未知选项 -${f}，用 --help 查看全部选项`);
        if (BOOL_FLAGS.has(name)) cli[kebabToCamel(name)] = true;
        else {
          let val;
          if (k < flags.length - 1) {
            val = flags.slice(k + 1).join('');
            k = flags.length;
          } else {
            val = argv[++i];
            if (val === undefined) throw new Error(`选项 -${f} 缺少参数`);
          }
          cli[kebabToCamel(name)] = val;
        }
      }
    } else {
      cli._.push(token);
    }
  }
  return cli;
}

function helpText() {
  const t = (s) => s;
  return `
${t('RHYTHM SCOPE')}  ·  Scope 95「波形 × 3D 旋转封面」音乐可视化  v${VERSION}

把音乐文件丢进 input 文件夹，自动生成 Windows 95 风格的低色深失真歌曲宣传视频：
蓝青桌面 + 立体浮雕灰窗（标题栏「曲名 - 艺人」/ 图标 / 三个按钮 / 空状态栏）+ Tahoma 粗体素字歌名
（歌名正上方一行艺人名，字号略小）
+ 黑屏荧光绿像素波形 + 右侧绕竖轴旋转的 3D 卡纸封面（每 phraseBeats 拍翻一圈，背面为艺人名与曲名）。
歌名与窗口标题优先读取音频内嵌标签（title / artist），没有标签时按文件名解析；封面优先用音频内嵌封面图，
没有时再找同名图片 / covers 目录，最后才用程序化占位封面。
整帧再压到低分辨率大像素块，并用 Bayer 有序抖动量化到低色深 VGA 调色板（win95 18 色，mono 11 色）；
重拍时行同步抖动、水平撕裂、过曝白热，偶尔整幅垂直滚动或反相/红蓝对调花屏。
画面上只有封面、歌名、波形三样东西——没有播放控件、频谱条、BPM、时间码或进度条。

用法
  node bin/rhythm-scope.js web                   打开网页生成器（拖入 MP3 / WAV / FLAC → 预览关键帧 → 确认生成）
  node bin/rhythm-scope.js preview <文件>        只渲染关键帧预览图（不编码视频），确认构图后再生成
  node bin/rhythm-scope.js watch                 监听 input/，有新文件就自动生成
  node bin/rhythm-scope.js once [文件/目录...]    处理一次；不带路径时处理 input/ 里的全部音频
  node bin/rhythm-scope.js doctor                自检 Node / ffmpeg / 画布 / 字体 / 目录
  node bin/rhythm-scope.js song.mp3              等价于 once song.mp3

网页生成器选项（web）
      --port <端口>           本地页面端口，默认 8787（只监听 127.0.0.1）
      --open                  启动后自动用默认浏览器打开页面
      页面里可切换 5 个视觉模板（win95 / hotdog / eggplant / mono / pink）、自定义波表 / 窗口 / 窗口外背景配色、
      大标题字体（默认窗口标题栏同款 Tahoma 粗体，可选微软雅黑 / 黑体 / 宋体 / 楷体 / 等宽 / 衬线）与字体颜色（歌名 / 艺人名 / 标题栏文字）、
      画幅（B站 16:9 / 抖音 9:16 / 方屏 1:1）、分辨率（720p / 1080p / 1440p 2K / 4K）与帧率（30 / 60fps）；
      可调 3D 封面的亮度 / 对比度 / 饱和度 / 尺寸 / 分辨率（越低越粗糙），也可拖入图片（PNG / JPG / WebP / BMP / GIF）当窗口内的虚化背景（虚化 / 压暗 / 饱和度 / 背景分辨率）；
      拖入音频后先生成 3 张关键帧预览，确认无误再点「确认并生成视频」；改任意设置会即时刷新预览；
      上传与生成的临时文件放在 .web-output/，每次启动服务时清空，单文件上限 200 MB（背景图 20 MB）。

常用选项
  -i, --input <目录|文件>     输入位置（watch 模式必须是目录）
  -o, --output <目录>         输出目录，默认 output（preview 命令默认 output/preview）
  -f, --force                 已有视频也强制重新生成
      --aspect <画幅>         16:9（B站横屏 默认）| 9:16（抖音竖屏）| 1:1（方屏），别名 bili / douyin / square
      --size <预设>           540p | 720p | 1080p | 1440p（2K）| 2160p（4K），默认 720p
                              （按画幅换算：竖屏 1080p → 1080×1920，竖屏 4K → 2160×3840）
                              也可 --width 1920 --height 1080（必须与画幅比例一致）
      --fps <15-60>           帧率，默认 30；60 即 60fps（更顺滑，渲染时间约 2 倍、文件更大）
      --crf <0-35>            x264 画质，越小越清晰，默认 22（大像素块 + 抖动吃码率，18 会变大）
      --preset <名字>         x264 速度预设，默认 medium（想快可设 veryfast）
      --theme <名字>          win95(经典蓝青 默认) | hotdog(热狗摊) | eggplant(茄子) | mono(黑白) | pink(白场品红)
                              还可在配置文件用 "colors": { "waveA": "#00ffff", "desktop": "#202040" } 局部改色
      --title-font <名字>     大标题字体：caption（窗口标题同款 默认）| sans（微软雅黑）| hei（黑体）| song（宋体）| kai（楷体）| mono（等宽）| serif（衬线）
      --pixel <2-6>           波形像素块大小，默认 4（整帧另有 2× 低分辨率放大）
      --trail <0.5-0.95>      波形重影长度，默认 0.62（越大旧描线残留越久）
      --phrase-beats <n>      每 N 拍让封面完整翻转一圈，默认 8
      --cover <图片>          指定封面图（不指定时优先用音频内嵌封面 / 同名图片 / covers 目录 / 程序化生成）
      --covers-dir <目录>     封面目录，默认 covers
      --cover-bright <0.5-1.5>    封面亮度，默认 1（1 = 原样）
      --cover-contrast <0.5-1.5>  封面对比度，默认 1
      --cover-sat <0-2>           封面饱和度，默认 1（0 = 黑白）
      --cover-scale <0.7-1.15>    封面尺寸，默认 1
      --cover-res <25-200>        封面分辨率（%），默认 100（越低越粗糙 / 像素化，200 = 最清晰；自备封面最明显）
      --cover-q <0-100>           封面清晰度（%），默认 0（复古：封面随整帧失真一起处理）；越高封面越清晰，
                                  100 = 高清清晰层（全彩、不受量化 / 扫描线 / 故障特效影响，适合想要高清封面时）
      --cover-mode <flip|float>   封面旋转模式，默认 flip：flip 节奏翻转（轻摆 + 乐句整圈翻转）；
                                  float 匀速慢速旋转（约 12s/圈）+ 上下轻微循环浮动
      --fx <id,id,...>        只启用列出的失真特效（wave 波浪扭曲 / shake 行同步抖动 / tear 水平撕裂 /
                              lines 单行抽动 / roll 垂直滚动 / flower 花屏反色 / hot 过曝白热），如 --fx wave,tear
      --no-fx <id,id,...>     关闭列出的失真特效，其余保持启用，如 --no-fx roll,flower
      --dynamics <0-200>      视觉动态程度（%），默认 100 —— 特效对音频动态的反应夸张程度：
                              重拍的撕裂 / 过曝 / 波浪起伏、标题抖动闪白、封面弹跳都随之缩放，
                              调高更狂野，调低更克制（0 = 几乎不随节奏起伏）
      --bg-image <图片>       窗口内虚化背景图（铺在视频窗口内部、标题与相框背后；不指定 = 经典灰底）
      --bg-blur <0-40>        背景模糊强度，默认 16（按 1280×720 逻辑像素计）
      --bg-dim <0-0.8>        背景压暗程度，默认 0.35（0 = 不压暗）
      --bg-sat <0-200>        背景饱和度，默认 100（100 = 原色，0 = 黑白）
      --bg-res <5-100>        背景图分辨率（%），默认 100（越低越粗糙 / 马赛克）
      --bg-q <0-100>          背景清晰度（%），默认 0（复古：背景随整帧失真一起处理）；越高背景越清晰，
                              100 = 高清清晰层（不受量化 / 扫描线 / 故障特效影响，需要背景图）
      --max-duration <秒>     只生成前 N 秒（预览用，0 = 完整）
      --audio-bitrate <码率>  AAC 码率，默认 192k
      --no-initial            watch 启动时不处理已有文件
  -c, --config <文件>         指定配置文件（默认读 scope.config.json）
  -q, --quiet                 少打印日志
      --json                  once / preview 结束输出机器可读 JSON
  -h, --help / -v, --version

封面查找顺序
  1. --cover / 配置 cover 指定的图片
  2. 音频内嵌封面（MP3 ID3 APIC / FLAC PICTURE 等，用内置 ffmpeg 读出）
  3. 音频同目录、同文件名的图片（如 "dr0ws - Pixel Heart.wav" 旁边的 "dr0ws - Pixel Heart.png"）
  4. covers/ 目录下同名图片
  5. covers/default.(png|jpg|webp|…)
  6. 都没有：自动生成一张 Win95 窗口样式的占位封面
     （迷你灰窗 / 藏青标题栏 / 黑屏里的 VGA 抖动球体 + 荧光波形 / 红块 + Tahoma 粗体曲名）
  歌曲标题 / 艺人优先取内嵌标签（title / artist），没有标签时按文件名「艺人 - 曲名」解析。
  自备封面（含内嵌封面）会被压到低清点阵，再由整帧量化变成低色深抖动效果。

支持格式（靠内置 ffmpeg 解码）
  ${AUDIO_EXTS.join('  ')}

示例
  node bin/rhythm-scope.js web --open               # 打开网页生成器（推荐）
  node bin/rhythm-scope.js web --port 9000          # 指定端口
  node bin/rhythm-scope.js preview input/song.wav --aspect douyin   # 先出竖屏关键帧预览（存 output/preview/）
  node bin/rhythm-scope.js preview input/song.wav --size 2160p --title-font sans   # 4K 预览 + 微软雅黑标题
  node bin/rhythm-scope.js once input/song.wav --aspect douyin --size 1080p --fps 60
  node bin/rhythm-scope.js once "D:\\Music\\beat.mp3" --aspect bili --size 1080p --fps 60
  node bin/rhythm-scope.js once input/song.wav --cover-bright 1.2 --cover-sat 1.4 --cover-scale 1.1
  node bin/rhythm-scope.js once input/song.wav --cover-res 50 --bg-image docs/demo-cover.png --bg-res 40   # 封面 / 背景都更粗糙
  node bin/rhythm-scope.js once input/song.wav --no-fx roll,flower,hot   # 关掉滚动 / 花屏 / 过曝，只留波纹与撕裂
  node bin/rhythm-scope.js once -i input -o output --force --theme hotdog --pixel 5
  node bin/rhythm-scope.js watch -i input -o output --phrase-beats 4
`;
}

function color(enabled) {
  const wrap = (code) => (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return {
    teal: wrap('38;5;248'),
    cyan: wrap('38;5;255'),
    amber: wrap('38;5;215'),
    green: wrap('38;5;114'),
    red: wrap('31;1'),
    dim: wrap('2'),
    bold: wrap('1'),
    pink: wrap('38;5;211'),
  };
}

function makeReporter({ quiet = false, json = false } = {}) {
  const isTTY = !!process.stdout.isTTY;
  const useColor = isTTY && !process.env.NO_COLOR && !json;
  const c = color(useColor);
  const cols = Math.max(72, isTTY ? process.stdout.columns || 100 : 100);
  let lineOpen = false;
  let lastPct = -1;
  let lastNonTTYPct = -10;

  const clearLine = () => {
    if (lineOpen) {
      process.stdout.write('\r' + ' '.repeat(Math.max(0, cols - 1)) + '\r');
      lineOpen = false;
    }
  };
  const out = (s) => {
    if (json) return;
    clearLine();
    process.stdout.write(s + '\n');
  };
  const log = (evt) => {
    if (json) return;
    switch (evt.type) {
      case 'start': {
        const idx = evt.index !== undefined ? `${c.teal(`[${evt.index + 1}/${evt.total}]`)} ` : '';
        out(`${idx}${c.bold('▶')} ${c.cyan(path.basename(evt.inputPath))} ${c.dim('· ' + fmtBytes(evt.inputSize))}`);
        break;
      }
      case 'analyzed': {
        const a = evt.analysis;
        if (quiet) break;
        const tip = a.onsets.length === 0 ? c.amber('  ·  未检测到明显鼓点，将使用连续呼吸律动') : '';
        out(
          `  ${c.dim('↳')} 时长 ${fmtTime(evt.audio.duration)}  ·  ${a.bpm} BPM  ·  ${a.onsets.length} 个重音点${tip}`
        );
        break;
      }
      case 'done': {
        const sec = evt.duration < 60 ? `${evt.duration.toFixed(1)}s` : fmtTime(evt.duration);
        out(
          `  ${c.green('✓ 完成')} ${fmtTime(evt.duration)} 视频 (${sec})  ·  ${evt.frames} 帧  ·  渲染 ${evt.elapsed.toFixed(1)}s  ·  ${fmtBytes(evt.size)}  ${c.dim('→ ' + evt.outputPath)}`
        );
        break;
      }
      case 'skipped':
      case 'watch-skipped': {
        out(`  ${c.dim('⏭ 跳过（已是最新）')} ${c.dim('→ ' + evt.outputPath)}`);
        break;
      }
      case 'watch-done':
        break;
      case 'queued':
        if (!quiet && evt.reason !== 'initial') out(`  ${c.dim('＋ 发现新文件')} ${c.cyan(path.basename(evt.inputPath))}`);
        break;
      case 'watch-initial':
        if (!quiet) out(c.dim(`发现 ${evt.count} 个已有音频文件，开始检查…`));
        break;
      case 'error': {
        const head = evt.index !== undefined ? `[${evt.index + 1}/${evt.total}] ` : '';
        out(`${c.red('✗ 失败')} ${head}${path.basename(evt.inputPath)}`);
        out(`  ${c.red(evt.error)}`);
        break;
      }
      case 'watch-error':
        out(`${c.red('监听出错：')}${evt.error}`);
        break;
      case 'info':
        out(evt.message);
        break;
      default:
        break;
    }
  };

  const progress = (p) => {
    if (json) return;
    const pct = Math.min(100, (p.frame / p.total) * 100);
    const elapsed = p.elapsed || 0;
    const eta = pct > 1 ? (elapsed * (100 - pct)) / pct : 0;
    if (isTTY) {
      const barW = Math.min(22, Math.max(12, cols - 70));
      const filled = Math.round((pct / 100) * barW);
      const bar = '█'.repeat(filled) + '░'.repeat(barW - filled);
      const label = `  ${c.teal(bar)} ${String(Math.round(pct)).padStart(3)}%  ${fmtTime(p.t)}/${fmtTime(p.duration)}  ${p.fpsRender.toFixed(1)} fps  ${c.dim('ETA ' + fmtTime(eta))}`;
      const plainLen = 2 + barW + 1 + 4 + 2 + 5 + 2 + 9 + 2 + 6 + 2 + 8;
      process.stdout.write('\r' + label + ' '.repeat(Math.max(0, cols - plainLen - 2)));
      lineOpen = true;
      lastPct = Math.round(pct);
    } else {
      const bucket = Math.floor(pct / 10) * 10;
      if (bucket !== lastNonTTYPct || p.frame === p.total) {
        lastNonTTYPct = bucket;
        process.stdout.write(`  [${path.basename(p.inputPath)}] ${String(Math.round(pct)).padStart(3)}%  ${fmtTime(p.t)}/${fmtTime(p.duration)}  ${p.fpsRender.toFixed(1)} fps  ETA ${fmtTime(eta)}\n`);
      }
    }
  };

  return { log, progress, clearLine, c, isTTY };
}

function toConfigOverrides(cli) {
  const o = {};
  const map = {
    input: 'inputDir',
    output: 'outputDir',
    size: 'size',
    width: 'width',
    height: 'height',
    fps: 'fps',
    crf: 'crf',
    preset: 'preset',
    audioBitrate: 'audioBitrate',
    trail: 'trail',
    pixel: 'pixel',
    phraseBeats: 'phraseBeats',
    maxDuration: 'maxDuration',
    theme: 'theme',
    cover: 'cover',
    coversDir: 'coversDir',
    aspect: 'aspect',
    bgImage: 'bgImage',
    bgBlur: 'bgBlur',
    bgDim: 'bgDim',
    bgSat: 'bgSat',
    bgRes: 'bgRes',
    bgQ: 'bgQ',
    dynamics: 'dynamics',
    titleFont: 'titleFont',
    coverBright: 'coverBright',
    coverContrast: 'coverContrast',
    coverSat: 'coverSat',
    coverScale: 'coverScale',
    coverRes: 'coverRes',
    coverQ: 'coverQ',
    coverMode: 'coverMode',
    fx: 'fx',
    noFx: 'noFx',
    config: 'config',
  };
  for (const [k, v] of Object.entries(map)) {
    if (cli[k] !== undefined) o[v] = cli[k];
  }
  if (cli.noInitial) o.watchInitial = false;
  return o;
}

function printHeader(c, title) {
  const line = '─'.repeat(Math.max(10, Math.min(64, (process.stdout.columns || 80) - 2)));
  process.stdout.write(`\n${c.teal('◉')} ${c.bold(title)}\n${c.dim(line)}\n`);
}

async function commandDoctor(cli) {
  const rep = makeReporter({ quiet: false });
  const { c } = rep;
  const t0 = Date.now();
  printHeader(c, 'RHYTHM SCOPE · 环境自检');
  let ok = true;

  const displayWidth = (str) => Array.from(String(str)).reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const padLabel = (str, width = 12) => str + ' '.repeat(Math.max(1, width - displayWidth(str)));
  const row = (label, value, status = 'ok') => {
    const mark = status === 'ok' ? c.green('✓') : status === 'warn' ? c.amber('!') : c.red('✗');
    process.stdout.write(`  ${mark} ${padLabel(label, 11)} ${value}\n`);
  };

  row('Node', `${process.version}  ·  ${process.platform}/${process.arch}`);
  row('项目目录', PROJECT_ROOT);
  row('工作目录', process.cwd());

  // ffmpeg
  const ff = resolveFfmpeg();
  try {
    const { stdout } = await spawnCapture(ff.path, ['-version']);
    const first = stdout.toString().split(/\r?\n/)[0];
    row('ffmpeg', `${first}  ${c.dim('(' + ff.source + ')')}`);
    const enc = await spawnCapture(ff.path, ['-hide_banner', '-encoders']);
    const encText = enc.stdout.toString() + enc.stderr.toString();
    const has264 = /libx264/.test(encText);
    const hasAac = /\baac\b/.test(encText);
    row('H.264 编码', has264 ? 'libx264 可用' : '未找到 libx264', has264 ? 'ok' : 'err');
    row('AAC 编码', hasAac ? 'aac 可用' : '未找到 aac', hasAac ? 'ok' : 'err');
    if (!has264 || !hasAac) ok = false;
  } catch (err) {
    row('ffmpeg', `无法运行：${err.message}`, 'err');
    row('ffmpeg 路径', ff.path, 'err');
    ok = false;
  }

  // canvas
  try {
    const cv = createCanvas(128, 72);
    const x = cv.getContext('2d');
    x.fillStyle = '#021';
    x.fillRect(0, 0, 128, 72);
    x.fillStyle = '#5ff';
    x.fillRect(20, 20, 88, 32);
    const bytes = cv.toBuffer('image/png').length;
    if (bytes < 100) throw new Error('画布输出异常');
    row('2D 画布', `@napi-rs/canvas 正常（测试 PNG ${bytes} 字节）`);
  } catch (err) {
    row('2D 画布', `不可用：${err.message}`, 'err');
    ok = false;
  }

  const fonts = registerFonts();
  const got = Object.entries(fonts.registered).filter(([, v]) => v).map(([k]) => k);
  row('字体', got.length ? `已注册 ${got.join(', ')}` : '未找到自定义字体，将使用系统回退字体', got.length ? 'ok' : 'warn');

  let cfg;
  try {
    cfg = loadConfig(toConfigOverrides(cli), process.cwd());
    row('配置文件', cfg.configFile ? cfg.configFile : '未使用（内置默认值）');
    const customColors = Object.keys(cfg.colors || {}).length;
    row('输出规格', `${cfg.width}×${cfg.height} @ ${cfg.fps}fps  ·  ${cfg.aspect} ${getAspect(cfg.aspect).name}  ·  CRF ${cfg.crf}  ·  ${cfg.preset}  ·  ${cfg.theme}${customColors ? ` + 自定义配色 ${customColors} 项` : ''}  ·  标题字体 ${titleFontName(cfg.titleFont)}  ·  pixel ${cfg.pixel}  ·  trail ${cfg.trail}`);
    row('封面设置', `${cfg.cover ? `指定封面：${cfg.cover}` : `自动查找（内嵌封面 → 同名图片 → ${cfg.coversDir} → 程序化占位）`}  ·  亮 ${Math.round(cfg.coverBright * 100)}% / 对比 ${Math.round(cfg.coverContrast * 100)}% / 饱和 ${Math.round(cfg.coverSat * 100)}% / 尺寸 ${Math.round(cfg.coverScale * 100)}% / 分辨率 ${Math.round(cfg.coverRes)}% / 清晰度 ${Math.round(cfg.coverQ)}%${cfg.coverQ > 0 ? '（清晰层）' : ''} / 旋转 ${COVER_MODE_OPTIONS.find((m) => m.id === cfg.coverMode)?.label || cfg.coverMode}`);
    row('背景设置', `${cfg.bgImage ? `背景图 ${cfg.bgImage}` : '未设置（经典灰底）'}  ·  模糊 ${cfg.bgBlur} / 压暗 ${Math.round(cfg.bgDim * 100)}% / 饱和 ${cfg.bgSat}% / 分辨率 ${Math.round(cfg.bgRes)}% / 清晰度 ${Math.round(cfg.bgQ)}%${cfg.bgQ > 0 ? '（清晰层）' : ''}`);
    const offFx = FX_FIELDS.filter((id) => !cfg.effects[id]);
    row('失真特效', `${offFx.length ? `关闭 ${offFx.join(', ')}` : '全部启用'}  ·  视觉动态 ${Math.round(cfg.dynamics)}%`);
  } catch (err) {
    row('配置', err.message, 'err');
    ok = false;
  }

  if (cfg) {
    try {
      fs.mkdirSync(cfg.inputDir, { recursive: true });
      fs.mkdirSync(cfg.outputDir, { recursive: true });
      const inputs = listAudioFiles(cfg.inputDir);
      row('输入目录', `${cfg.inputDir}  ${c.dim('（' + inputs.length + ' 个音频）')}`);
      row('输出目录', `${cfg.outputDir}`);
      const testFile = path.join(cfg.outputDir, `.write-test-${process.pid}`);
      fs.writeFileSync(testFile, 'ok');
      fs.rmSync(testFile, { force: true });
      row('写入权限', '正常');
    } catch (err) {
      row('目录权限', err.message, 'err');
      ok = false;
    }
  }

  row('配色方案', Object.values(THEMES).map((t) => t.label).join('  |  '));
  process.stdout.write(`\n${ok ? c.green('自检通过，可以开始生成视频。') : c.red('自检发现问题，请先修复上面的 ✗ 项。')} ${c.dim(`(${Date.now() - t0}ms)`)}\n\n`);
  return ok ? 0 : 1;
}

/** 只渲染关键帧预览图（与成片同一套合成器 / 失真器），不编码视频 */
async function commandPreview(cli, positionals) {
  const rep = makeReporter({ quiet: !!cli.quiet, json: !!cli.json });
  const { c } = rep;
  const cfg = loadConfig(toConfigOverrides(cli), process.cwd());
  cfg.fonts = registerFonts();
  cfg.theme = resolveTheme(cfg.theme, cfg.colors);
  const ffmpegPath = resolveFfmpeg().path;

  const inputs = [];
  if (cli.input) inputs.push(cli.input);
  for (const p of positionals) inputs.push(p);
  if (!inputs.length) {
    const first = listAudioFiles(cfg.inputDir)[0];
    if (first) inputs.push(first);
  }
  if (!inputs.length) {
    process.stdout.write(`\n没有可预览的音频文件：请指定一个音频，或把音乐放进 ${cfg.inputDir}\n\n`);
    return 0;
  }
  const inputPath = path.resolve(inputs[0]);
  let st;
  try {
    st = fs.statSync(inputPath);
  } catch {
    throw new Error(`找不到输入文件：${inputPath}`);
  }
  if (!st.isFile()) throw new Error(`不是文件：${inputPath}`);

  const outDir = cli.output ? path.resolve(cli.output) : path.join(cfg.outputDir, 'preview');
  fs.mkdirSync(outDir, { recursive: true });

  const tags = await readAudioTags(inputPath, ffmpegPath);
  const trackInfo = buildTrackInfo(inputPath, tags, '');
  const embeddedCover = cfg.cover ? null : await readEmbeddedCover(inputPath, ffmpegPath);
  const cover = findCover(inputPath, cfg, embeddedCover);

  let audio;
  try {
    audio = await decodeAudio(inputPath, ffmpegPath);
  } catch (err) {
    throw new Error(`解码失败：${err.message}`);
  }
  const analysis = analyzeAudio(audio.samples, audio.sampleRate);
  const res = await renderPreviewFrames({ inputPath, audio, analysis, config: cfg, cover, trackInfo, aspect: cfg.aspect });

  const base = path.basename(inputPath, path.extname(inputPath));
  // 文件名里不能出现冒号（Windows 非法字符），9:16 → 9x16
  const aspectTag = cfg.aspect.replace(':', 'x');
  const written = [];
  for (const f of res.frames) {
    const file = path.join(outDir, `${base} [${aspectTag}] ${f.index + 1}-${f.label}.png`);
    fs.writeFileSync(file, f.buffer);
    written.push({ label: f.label, time: f.time, frame: f.frame, file });
  }

  if (cli.json) {
    process.stdout.write(
      JSON.stringify({
        inputPath,
        aspect: cfg.aspect,
        aspectName: getAspect(cfg.aspect).name,
        width: cfg.width,
        height: cfg.height,
        fps: cfg.fps,
        title: res.title,
        artist: res.artist,
        duration: res.duration,
        bpm: res.bpm,
        cover: res.cover,
        background: res.background,
        effects: cfg.effects,
        titleFont: res.titleFont,
        coverFx: res.coverFx,
        customColors: Object.keys(cfg.colors || {}).length,
        frames: written,
      }) + '\n'
    );
    return 0;
  }

  printHeader(c, `RHYTHM SCOPE · 关键帧预览  ${res.title} — ${res.artist}`);
  const cfx = res.coverFx || COVER_DEFAULTS;
  const coverFxText = `亮 ${Math.round(cfx.bright * 100)}% / 对比 ${Math.round(cfx.contrast * 100)}% / 饱和 ${Math.round(cfx.sat * 100)}% / 尺寸 ${Math.round(cfx.scale * 100)}% / 分辨率 ${Math.round(cfx.res)}% / 清晰度 ${Math.round(cfx.q || 0)}%`;
  const bg = res.background;
  const bgText = bg && bg.applied ? ` · 虚化背景 ${bg.blur}（压暗 ${Math.round(bg.dim * 100)}% / 饱和 ${bg.sat}% / 分辨率 ${Math.round(bg.res)}% / 清晰度 ${Math.round(bg.q || 0)}%）` : '';
  const offFx = FX_FIELDS.filter((id) => !(res.effects && res.effects[id]));
  const fxText = ` · 视觉动态 ${Math.round(res.dynamics === undefined ? 100 : res.dynamics)}%${offFx.length ? ` · 失真已关 ${offFx.join('/')}` : ''} · 旋转 ${COVER_MODE_OPTIONS.find((m) => m.id === res.coverMode)?.label || res.coverMode || '节奏翻转'}`;
  process.stdout.write(
    `  ${c.dim('规格')}  ${cfg.aspect}（${getAspect(cfg.aspect).name}）· ${cfg.width}×${cfg.height} @ ${cfg.fps}fps · ${cfg.theme.label}${Object.keys(cfg.colors || {}).length ? ' + 自定义配色' : ''} · 标题字体 ${titleFontName(res.titleFont)} · 封面 ${res.cover}（${coverFxText}）${bgText}${fxText}\n`
  );
  for (const w of written) {
    process.stdout.write(`  ${c.green('✓')} ${w.time.toFixed(2).padStart(6)}s  ${w.label}  ${c.dim('→ ' + w.file)}\n`);
  }
  process.stdout.write(`  ${c.dim(`共 ${written.length} 张，耗时 ${res.elapsed.toFixed(2)}s；确认构图后再执行 once 生成视频。`)}\n\n`);
  return 0;
}

async function commandOnce(cli, positionals) {
  const rep = makeReporter({ quiet: !!cli.quiet, json: !!cli.json });
  const { c } = rep;
  const cfg = loadConfig(toConfigOverrides(cli), process.cwd());
  cfg.fonts = registerFonts();
  cfg.theme = resolveTheme(cfg.theme, cfg.colors);
  const ffmpegPath = resolveFfmpeg().path;

  const inputs = [];
  if (cli.input) inputs.push(cli.input);
  for (const p of positionals) inputs.push(p);
  if (!inputs.length) inputs.push(cfg.inputDir);

  const planner = makeOutputPlanner();
  const jobs = [];
  const seen = new Set();
  const missing = [];
  for (const raw of inputs) {
    const abs = path.resolve(raw);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      missing.push(abs);
      continue;
    }
    const files = st.isDirectory() ? listAudioFiles(abs) : [abs];
    for (const f of files) {
      const key = f.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!st.isDirectory() && !AUDIO_EXTS.includes(path.extname(f).toLowerCase())) {
        // 显式指定的文件即使扩展名不常见也尝试交给 ffmpeg
      }
      jobs.push({ inputPath: f, outputPath: path.join(cfg.outputDir, planner.plan(f)) });
    }
  }

  if (missing.length) {
    if (cli.json) {
      process.stdout.write(JSON.stringify({ error: '找不到输入路径', missing }) + '\n');
    } else {
      for (const m of missing) rep.log({ type: 'error', inputPath: m, error: '找不到输入路径' });
    }
    return 1;
  }

  if (!jobs.length) {
    if (cli.json) {
      process.stdout.write(JSON.stringify({ results: [], done: 0, skipped: 0, failed: 0, message: '没有可处理的音频' }) + '\n');
    } else {
      process.stdout.write(
        `\n${c.amber('没有找到可处理的音频文件。')}\n把音乐放进 ${c.cyan(cfg.inputDir)}（支持 ${AUDIO_EXTS.join(' / ')}），或执行：\n  ${c.dim('node bin/rhythm-scope.js once "你的音乐.mp3"')}\n\n`
      );
    }
    return 0;
  }

  if (!cli.json) {
    printHeader(c, `RHYTHM SCOPE · 批量生成  ${jobs.length} 个任务  ·  ${cfg.aspect}  ·  ${cfg.width}×${cfg.height}@${cfg.fps}`);
    if (cfg.theme && cfg.theme.label) process.stdout.write(c.dim(`  ${cfg.theme.label}  ·  pixel ${cfg.pixel}  ·  重影 ${cfg.trail}  ·  CRF ${cfg.crf} / ${cfg.preset}  →  ${cfg.outputDir}\n`));
  }

  const t0 = Date.now();
  const summary = await runBatch(jobs, cfg, {
    ffmpegPath,
    force: !!cli.force,
    log: rep.log,
    progress: rep.progress,
  });
  rep.clearLine();

  if (cli.json) {
    process.stdout.write(
      JSON.stringify(
        {
          total: summary.total,
          done: summary.done,
          skipped: summary.skipped,
          failed: summary.failed,
          elapsed: (Date.now() - t0) / 1000,
          results: summary.results.map((r) => ({
            status: r.status,
            input: r.inputPath,
            output: r.outputPath,
            duration: r.duration,
            frames: r.frames,
            bpm: r.bpm,
            size: r.size,
            cover: r.cover ? r.cover.source : undefined,
            error: r.error,
          })),
        },
        null,
        2
      ) + '\n'
    );
  } else if (jobs.length > 1 || summary.skipped > 0 || summary.failed > 0) {
    const parts = [];
    if (summary.done) parts.push(c.green(`${summary.done} 个成功`));
    if (summary.skipped) parts.push(c.dim(`${summary.skipped} 个跳过`));
    if (summary.failed) parts.push(c.red(`${summary.failed} 个失败`));
    process.stdout.write(`\n${c.bold('本批结束')}：${parts.join('，') || '无任务'}  ${c.dim(`· 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`)}\n`);
    if (summary.skipped && !summary.done) process.stdout.write(c.dim('提示：加 --force 可强制重新生成已有视频。\n'));
    process.stdout.write('\n');
  } else {
    process.stdout.write('\n');
  }
  return summary.failed > 0 ? 1 : 0;
}

async function commandWatch(cli, positionals) {
  const rep = makeReporter({ quiet: !!cli.quiet, json: false });
  const { c } = rep;
  const cfg = loadConfig(toConfigOverrides(cli), process.cwd());
  if (positionals.length > 1) throw new Error('watch 模式只能指定一个输入目录，例如：watch "D:\\Music\\beats"');
  if (positionals.length === 1) {
    const p = path.resolve(positionals[0]);
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      throw new Error(`找不到输入目录：${p}`);
    }
    if (!st.isDirectory()) throw new Error('watch 模式的输入位置必须是目录（单文件请用 once 命令）');
    cfg.inputDir = p;
  }
  cfg.fonts = registerFonts();
  cfg.theme = resolveTheme(cfg.theme, cfg.colors);
  const ffmpegPath = resolveFfmpeg().path;

  printHeader(c, 'RHYTHM SCOPE · 自动监听模式');
  process.stdout.write(`  ${c.dim('输入目录')}  ${c.cyan(cfg.inputDir)}\n`);
  process.stdout.write(`  ${c.dim('输出目录')}  ${c.cyan(cfg.outputDir)}\n`);
  process.stdout.write(`  ${c.dim('输出规格')}  ${cfg.aspect}（${getAspect(cfg.aspect).name}）· ${cfg.width}×${cfg.height} @ ${cfg.fps}fps  ·  ${cfg.theme.label}  ·  pixel ${cfg.pixel}  ·  重影 ${cfg.trail}  ·  CRF ${cfg.crf}/${cfg.preset}\n`);
  process.stdout.write(`  ${c.dim('封面来源')}  ${cfg.cover ? cfg.cover : '内嵌封面 / 同名图片 / ' + cfg.coversDir + ' / 程序化占位'}\n`);
  process.stdout.write(`  ${c.dim('背景虚化')}  ${cfg.bgImage ? `${cfg.bgImage}  ·  模糊 ${cfg.bgBlur} / 压暗 ${cfg.bgDim} / 饱和 ${cfg.bgSat} / 分辨率 ${cfg.bgRes}% / 清晰度 ${Math.round(cfg.bgQ)}%` : '未设置（经典灰底）'}  ·  视觉动态 ${Math.round(cfg.dynamics)}%  ·  封面旋转 ${COVER_MODE_OPTIONS.find((m) => m.id === cfg.coverMode)?.label || cfg.coverMode}\n`);
  process.stdout.write(`  ${c.dim('支持格式')}  ${AUDIO_EXTS.join(' ')}\n`);
  process.stdout.write(`\n  ${c.amber('把音乐文件复制/拖进输入目录，落盘完成后会自动生成同名 .mp4。')}\n`);
  process.stdout.write(`  ${c.dim('已有且比输出更新的文件会跳过；按 Ctrl+C 停止监听。')}\n\n`);

  const handle = watchFolder(cfg, {
    ffmpegPath,
    force: !!cli.force,
    noInitial: !!cli.noInitial,
    log: rep.log,
    progress: rep.progress,
  });

  let stopping = false;
  const stop = async (code = 0) => {
    if (stopping) process.exit(code || 130);
    stopping = true;
    rep.clearLine();
    process.stdout.write(c.dim('\n正在停止监听…\n'));
    try {
      await handle.stop();
    } catch {}
    process.stdout.write(c.teal('监听已停止。\n'));
    process.exit(code);
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  // 保持进程存活（watcher 本身也会保持事件循环）
  await new Promise(() => {});
  return 0;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch {
    /* 打不开浏览器不影响服务，用户可手动复制地址 */
  }
}

async function commandWeb(cli) {
  const { startWebServer } = await import('./web.js');
  const tty = !!process.stdout.isTTY && !process.env.NO_COLOR;
  const c = color(tty);
  const port = cli.port === undefined ? 8787 : Number(cli.port);
  const handle = await startWebServer({ port });
  printHeader(c, 'RHYTHM SCOPE · 网页生成器');
  process.stdout.write(`  ${c.green('已启动')}  ${c.cyan(handle.url)}\n`);
  process.stdout.write(`  ${c.dim('把 MP3 / WAV 拖进页面，无需设置即可生成可预览、可下载的可视化视频。')}\n`);
  process.stdout.write(`  ${c.dim('视觉模板：')}${handle.templates.map((t) => `${t.id}（${t.name}）`).join('  ')}\n`);
  process.stdout.write(`  ${c.dim('临时文件：')}${handle.workDir}  ${c.dim('（每次启动清空）')}\n`);
  process.stdout.write(`  ${c.dim('按 Ctrl+C 停止服务。')}\n\n`);
  if (cli.open) openBrowser(handle.url);

  await new Promise((resolve) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      try {
        handle.server.closeAllConnections?.();
        handle.server.close();
      } catch {}
      process.stdout.write(c.dim('\n网页生成器已停止。\n'));
      // 给正在写出的响应一点收尾时间；即使有渲染子进程也不会阻塞退出
      setTimeout(() => resolve(), 80);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}

export async function main(argv) {
  let cli;
  try {
    cli = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`参数错误：${err.message}\n用 --help 查看用法。\n`);
    return 2;
  }
  if (cli.version) {
    process.stdout.write(VERSION + '\n');
    return 0;
  }
  if (cli.help) {
    process.stdout.write(helpText());
    return 0;
  }
  const positionals = cli._.slice();
  const commands = ['once', 'watch', 'doctor', 'help', 'web', 'preview'];
  let command;
  if (positionals.length && commands.includes(positionals[0])) {
    command = positionals.shift();
  } else if (!positionals.length) {
    if (Object.keys(cli).some((k) => k !== '_')) {
      // 只给了选项，例如 `node bin/rhythm-scope.js --force` → 默认监听
      command = 'watch';
    } else {
      command = 'help';
    }
  } else {
    command = 'once';
  }

  try {
    switch (command) {
      case 'help':
        process.stdout.write(helpText());
        return 0;
      case 'doctor':
        return await commandDoctor(cli);
      case 'once':
        return await commandOnce(cli, positionals);
      case 'watch':
        return await commandWatch(cli, positionals);
      case 'web':
        return await commandWeb(cli);
      case 'preview':
        return await commandPreview(cli, positionals);
      default:
        return 2;
    }
  } catch (err) {
    process.stderr.write(`\n出错了：${err.message}\n`);
    if (process.env.RHYTHM_SCOPE_DEBUG) process.stderr.write((err.stack || '') + '\n');
    return 1;
  }
}
