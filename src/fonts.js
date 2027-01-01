import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { GlobalFonts } from '@napi-rs/canvas';

/**
 * 注册系统字体，返回可直接用于 ctx.font 的字体栈。
 * 全部用 90 年代 Windows 自带的素字体，不花哨：
 *
 *   display  Tahoma Bold          窗口标题栏小字、封面 / 默认大标题（Win95 界面字体，Arial Bold 兜底）
 *   type     Courier New Bold     极小标注 / 等宽标题字体
 *   cjk      宋体 SimSun          中文回退（Win95 中文版界面字体）
 *   mono     Consolas             JSON / 调试用等宽
 *
 * 标题字体（v3.4.0）：歌曲大标题 / 艺人名可选多套字体，默认 caption = 窗口标题栏同款 Tahoma Bold。
 * 见 TITLE_FONTS；registerFonts() 返回的 titleFonts 里是 { family, weight }。
 *
 * 不内嵌字体文件，只使用系统已有字体。
 */

/** 大标题可选字体（网页下拉框 / 配置 titleFont / --title-font 共用同一套 id） */
export const TITLE_FONTS = [
  { id: 'caption', name: '窗口标题同款', desc: 'Tahoma 粗体 · 与窗口标题栏小字一致（默认）' },
  { id: 'sans', name: '微软雅黑', desc: 'Microsoft YaHei 粗体 · 现代无衬线' },
  { id: 'hei', name: '黑体', desc: 'SimHei · 方正粗黑' },
  { id: 'song', name: '宋体', desc: 'SimSun · 复古印刷感' },
  { id: 'kai', name: '楷体', desc: 'KaiTi · 手写楷书' },
  { id: 'mono', name: '等宽打字机', desc: 'Courier New 粗体 · 终端感' },
  { id: 'serif', name: '衬线', desc: 'Georgia 粗体 · 复古报刊' },
];

const TITLE_FONT_IDS = TITLE_FONTS.map((t) => t.id);

const TITLE_FONT_ALIASES = {
  tahoma: 'caption',
  window: 'caption',
  display: 'caption',
  default: 'caption',
  yahei: 'sans',
  msyh: 'sans',
  'microsoft yahei': 'sans',
  simhei: 'hei',
  simsun: 'song',
  kaiti: 'kai',
  simkai: 'kai',
  courier: 'mono',
  'courier new': 'mono',
  type: 'mono',
  georgia: 'serif',
  times: 'serif',
};

/** 归一化标题字体 id；空值返回默认 'caption'，未知返回 null */
export function normalizeTitleFont(input) {
  const k = String(input === undefined || input === null ? '' : input).trim().toLowerCase();
  if (!k) return 'caption';
  if (TITLE_FONT_IDS.includes(k)) return k;
  if (TITLE_FONT_ALIASES[k]) return TITLE_FONT_ALIASES[k];
  return null;
}

/** 标题字体中文名 */
export function titleFontName(id) {
  const hit = TITLE_FONTS.find((t) => t.id === (id || 'caption'));
  return hit ? hit.name : id || '';
}

export function registerFonts() {
  const winFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  const candidates = {
    ScopeDisplay: [
      path.join(winFonts, 'tahomabd.ttf'),
      path.join(winFonts, 'micross.ttf'),
      path.join(winFonts, 'arialbd.ttf'),
      '/usr/share/fonts/truetype/msttcorefonts/Tahoma_Bold.ttf',
      '/System/Library/Fonts/Supplemental/Tahoma Bold.ttf',
    ],
    ScopeType: [
      path.join(winFonts, 'courbd.ttf'),
      path.join(winFonts, 'cour.ttf'),
      '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
      '/System/Library/Fonts/Supplemental/Courier New Bold.ttf',
    ],
    ScopeCJK: [
      path.join(winFonts, 'simsun.ttc'),
      path.join(winFonts, 'simhei.ttf'),
      path.join(winFonts, 'msyh.ttc'),
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
      '/System/Library/Fonts/PingFang.ttc',
    ],
    ScopeMono: [
      path.join(winFonts, 'consola.ttf'),
      '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
      '/System/Library/Fonts/Menlo.ttc',
    ],
    // 大标题可选字体
    ScopeTitleSans: [
      path.join(winFonts, 'msyhbd.ttc'),
      path.join(winFonts, 'msyh.ttc'),
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
      '/System/Library/Fonts/PingFang.ttc',
    ],
    ScopeTitleHei: [
      path.join(winFonts, 'simhei.ttf'),
      path.join(winFonts, 'msyhbd.ttc'),
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    ],
    ScopeTitleSong: [
      path.join(winFonts, 'simsun.ttc'),
      '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
      '/System/Library/Fonts/Supplemental/Songti.ttc',
    ],
    ScopeTitleKai: [
      path.join(winFonts, 'simkai.ttf'),
      path.join(winFonts, 'STKAITI.TTF'),
      '/System/Library/Fonts/Supplemental/Kaiti.ttc',
    ],
    ScopeTitleSerif: [
      path.join(winFonts, 'georgiab.ttf'),
      path.join(winFonts, 'timesbd.ttf'),
      '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf',
      '/System/Library/Fonts/Supplemental/Georgia Bold.ttf',
    ],
  };

  const registered = {};
  for (const [alias, paths] of Object.entries(candidates)) {
    registered[alias] = false;
    for (const p of paths) {
      try {
        if (p && fs.existsSync(p)) {
          GlobalFonts.registerFromPath(p, alias);
          registered[alias] = true;
          break;
        }
      } catch {
        // 尝试下一个候选
      }
    }
  }

  const isWin = os.platform() === 'win32';
  const fallbackMono = isWin ? '"Courier New"' : 'monospace';
  const fallbackUi = isWin ? 'Tahoma, "Microsoft Sans Serif", Arial' : 'Tahoma, Arial, sans-serif';
  const fallbackSerif = isWin ? 'SimSun, "Microsoft YaHei"' : 'sans-serif';
  const d = registered.ScopeDisplay ? '"ScopeDisplay", ' : '';
  const ty = registered.ScopeType ? '"ScopeType", ' : '';
  const cj = registered.ScopeCJK ? '"ScopeCJK", ' : '';
  const mo = registered.ScopeMono ? '"ScopeMono", ' : '';
  const alias = (key) => (registered[key] ? `"${key}", ` : '');

  const display = `${d}${cj}${fallbackUi}, sans-serif`;
  const type = `${ty}${cj}${fallbackMono}, monospace`;
  const cjk = `${cj}${fallbackSerif}, sans-serif`;
  const mono = `${mo}${fallbackMono}, monospace`;

  // 各标题字体的字体栈与字重（黑体 / 宋体 / 楷体本身够粗或需保持原味，用 400 避免合成粗体发糊）
  const titleFonts = {
    caption: { family: display, weight: 700 },
    sans: {
      family: `${alias('ScopeTitleSans')}${cj}"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`,
      weight: 700,
    },
    hei: {
      family: `${alias('ScopeTitleHei')}${cj}SimHei, "Microsoft YaHei", sans-serif`,
      weight: 400,
    },
    song: {
      family: `${alias('ScopeTitleSong')}${cj}SimSun, "Songti SC", serif`,
      weight: 400,
    },
    kai: {
      family: `${alias('ScopeTitleKai')}${cj}KaiTi, "STKaiti", "Kaiti SC", serif`,
      weight: 400,
    },
    mono: { family: type, weight: 700 },
    serif: {
      family: `${alias('ScopeTitleSerif')}${cj}Georgia, "Times New Roman", serif`,
      weight: 700,
    },
  };

  return {
    display,
    type,
    cjk,
    mono,
    registered,
    titleFonts,
  };
}
