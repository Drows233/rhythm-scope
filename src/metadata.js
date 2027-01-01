/**
 * 音频元数据与内嵌封面读取（全部走项目自带的 ffmpeg，不新增依赖）。
 *
 *  - readAudioTags：用 `-f ffmetadata` 读出 title / artist / album 等标签；
 *  - readEmbeddedCover：把音频内嵌的封面图（MP3 ID3 APIC、FLAC PICTURE、M4A covr 等）
 *    统一转成一张 PNG 放进内存，交给封面舞台当自备封面处理；
 *  - buildTrackInfo：把「内嵌标签」和「文件名解析」合并成最终曲名信息 ——
 *    标签里有标题就用标签，缺失时才回退到文件名（网页上传传原始文件名，而不是临时 source.*）。
 *
 * 任何一步失败都静默降级，不影响解码与渲染。
 */

import { spawnCapture } from './ffmpeg.js';
import { parseTrackName } from './utils.js';

/** 内嵌封面大小上限（ffmpeg 已转成 PNG 后的字节数），防止异常大图吃内存 */
const MAX_COVER_BYTES = 24 * 1024 * 1024;

/** 只取需要的几种标签，键名统一小写 */
const WANTED_TAGS = new Set(['title', 'artist', 'album', 'album_artist']);

/** ffmetadata 里的转义：反斜杠后跟任意字符表示字面量 */
function unescapeFfmeta(value) {
  return String(value).replace(/\\([\s\S])/g, '$1');
}

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 读取音频文件的文本标签（title / artist / album / album_artist）。
 * @returns {Promise<{ title?: string, artist?: string, album?: string, album_artist?: string }>}
 */
export async function readAudioTags(inputPath, ffmpegPath) {
  try {
    const { stdout } = await spawnCapture(ffmpegPath, [
      '-hide_banner',
      '-v', 'error',
      '-nostdin',
      '-i', inputPath,
      '-f', 'ffmetadata',
      'pipe:1',
    ]);
    const text = stdout.toString('utf8');
    const tags = {};
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith(';') || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      if (!WANTED_TAGS.has(key) || key in tags) continue;
      const value = cleanText(unescapeFfmeta(line.slice(eq + 1)));
      if (value) tags[key] = value;
    }
    return tags;
  } catch {
    return {};
  }
}

/**
 * 读取音频文件内嵌的封面图（没有封面时返回 null）。
 * 输出统一转成 PNG：JPEG / PNG 原图都能被 @napi-rs/canvas 直接加载。
 * @returns {Promise<{ buffer: Buffer, source: 'embedded' } | null>}
 */
export async function readEmbeddedCover(inputPath, ffmpegPath) {
  try {
    const { stdout } = await spawnCapture(ffmpegPath, [
      '-hide_banner',
      '-v', 'error',
      '-nostdin',
      '-i', inputPath,
      '-map', '0:v:0',
      '-frames:v', '1',
      '-c:v', 'png',
      '-f', 'image2pipe',
      'pipe:1',
    ]);
    if (!stdout || stdout.length < 64 || stdout.length > MAX_COVER_BYTES) return null;
    // 必须是 PNG（ffmpeg 正常转码后的结果）
    if (stdout[0] !== 0x89 || stdout[1] !== 0x50 || stdout[2] !== 0x4e || stdout[3] !== 0x47) return null;
    return { buffer: stdout, source: 'embedded' };
  } catch {
    return null;
  }
}

/**
 * 合并内嵌标签与文件名，得到最终展示用曲名 / 艺人。
 * @param {string} inputPath 音频实际路径（用于兜底解析）
 * @param {object} tags readAudioTags 的结果
 * @param {string} [displayName] 展示用文件名（网页上传时传原始文件名，避免解析到临时文件 source.ext）
 * @returns {{ title: string, artist: string, display: string, album: string }}
 */
export function buildTrackInfo(inputPath, tags = {}, displayName = '') {
  const fallback = parseTrackName(displayName || inputPath);
  const title = cleanText(tags.title) || fallback.title || 'UNTITLED SIGNAL';
  const artist = cleanText(tags.artist) || fallback.artist || 'ORIGINAL MIX';
  return {
    title,
    artist,
    display: fallback.display || title,
    album: cleanText(tags.album),
  };
}
