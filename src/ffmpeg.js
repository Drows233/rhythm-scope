import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

/** 找到可用的 ffmpeg：环境变量 > 项目内置 ffmpeg-static > 系统 PATH */
export function resolveFfmpeg() {
  const candidates = [];
  if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
  if (ffmpegStatic) candidates.push(ffmpegStatic);
  candidates.push(path.join(projectRoot, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'));
  candidates.push('ffmpeg');
  for (const c of candidates) {
    if (c === 'ffmpeg') return { path: c, source: 'PATH' };
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).size > 5 * 1024 * 1024) {
        return { path: c, source: 'bundled' };
      }
    } catch {
      // ignore
    }
  }
  return { path: 'ffmpeg', source: 'PATH' };
}

export function spawnCapture(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts });
    const stdout = [];
    const stderr = [];
    let errLen = 0;
    child.stdout?.on('data', (d) => stdout.push(d));
    child.stderr?.on('data', (d) => {
      stderr.push(d);
      errLen += d.length;
      if (errLen > 128 * 1024) {
        stderr.shift();
        errLen = stderr.reduce((a, b) => a + b.length, 0);
      }
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const err = Buffer.concat(stderr).toString('utf8').trim();
      if (code !== 0) {
        const e = new Error(`ffmpeg 退出码 ${code}: ${err.split(/\r?\n/).slice(-6).join(' | ')}`);
        e.stderr = err;
        reject(e);
      } else {
        resolve({ stdout: Buffer.concat(stdout), stderr: err });
      }
    });
  });
}

/**
 * 用 ffmpeg 解码任意常见音频为 44.1kHz 立体声 float32，并归一化到 -0.8dB 左右。
 * @returns {{samples: Float32Array, stereo: Float32Array, sampleRate: number, duration: number, peak: number, gain: number}}
 */
export async function decodeAudio(filePath, ffmpegPath) {
  const args = [
    '-v', 'error',
    '-nostdin',
    '-i', filePath,
    '-vn',
    '-map', '0:a:0',
    '-ac', '2',
    '-ar', '44100',
    '-f', 'f32le',
    '-acodec', 'pcm_f32le',
    'pipe:1',
  ];
  const { stdout } = await spawnCapture(ffmpegPath, args);
  const frames = Math.floor(stdout.length / 8); // 2ch * 4bytes
  if (frames < 64) {
    throw new Error('没有解码出有效音频（文件可能损坏、受 DRM 保护或并非音频）');
  }
  // 复制到对齐的 ArrayBuffer，避免 Buffer 内部池偏移导致 Float32Array 构造失败
  const ab = new ArrayBuffer(frames * 8);
  new Uint8Array(ab).set(stdout.subarray(0, frames * 8));
  const samples = new Float32Array(ab);

  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  let gain = 0;
  if (peak > 1e-5) {
    gain = 0.92 / peak;
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  }
  return {
    samples,
    stereo: samples,
    sampleRate: 44100,
    duration: frames / 44100,
    peak,
    gain,
  };
}

/** 读取媒体信息文本（用于 doctor 或最终核验） */
export async function probeMedia(filePath, ffmpegPath) {
  // ffmpeg 不带输出文件时会以 1 退出，但 -i 信息会打印在 stderr
  const args = ['-hide_banner', '-i', filePath];
  return new Promise((resolve) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    const chunks = [];
    child.stderr.on('data', (d) => chunks.push(d));
    child.on('error', () => resolve(null));
    child.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
