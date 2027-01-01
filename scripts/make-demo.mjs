#!/usr/bin/env node
/**
 * 生成一段 24 秒、120 BPM 的原创合成演示曲（无版权问题），用于测试工具与生成示例视频。
 * 用法：node scripts/make-demo.mjs [输出 wav 路径]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32 } from '../src/utils.js';
import { drawProceduralCover } from '../src/cover.js';
import { resolveTheme } from '../src/themes.js';
import { registerFonts } from '../src/fonts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const SR = 44100;
const BPM = 120;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const DUR = 24;
const N = Math.round(SR * DUR);
const TAU = Math.PI * 2;
const rand = mulberry32(20261221);

const L = new Float32Array(N);
const R = new Float32Array(N);

function addBuf(buf, startSec, gain = 1, pan = 0) {
  const start = Math.round(startSec * SR);
  const gl = gain * Math.cos((pan + 1) * Math.PI * 0.25);
  const gr = gain * Math.sin((pan + 1) * Math.PI * 0.25);
  for (let i = 0; i < buf.length; i++) {
    const j = start + i;
    if (j < 0) continue;
    if (j >= N) break;
    L[j] += buf[i] * gl;
    R[j] += buf[i] * gr;
  }
}

function makeNoiseBuffer(dur, decay, hp, seed, tone = 0, toneGain = 0) {
  const r = mulberry32(seed);
  const n = Math.round(SR * dur);
  const out = new Float32Array(n);
  let y = 0;
  let prevX = 0;
  // hp: 0..1，越大越高频（y = hp*(y + x - prevX)）
  const a = hp;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = r() * 2 - 1;
    y = a * (y + x - prevX);
    prevX = x;
    let v = y * Math.exp(-t / decay);
    if (tone) v += Math.sin(TAU * tone * t) * Math.exp(-t / (decay * 0.75)) * toneGain;
    out[i] = v;
  }
  return out;
}

function makeKick() {
  const dur = 0.42;
  const n = Math.round(SR * dur);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 43 + 118 * Math.exp(-t * 34) + 28 * Math.exp(-t * 7);
    phase += (TAU * f) / SR;
    const env = Math.exp(-t * 8.8) * (1 - Math.exp(-t * 2400));
    let v = Math.sin(phase) * env;
    v = Math.tanh(v * 1.7) * 0.86;
    if (t < 0.006) v += (rand() * 2 - 1) * 0.22 * (1 - t / 0.006);
    out[i] = v;
  }
  return out;
}

function makeClap(seed) {
  const r = mulberry32(seed);
  const dur = 0.32;
  const n = Math.round(SR * dur);
  const out = new Float32Array(n);
  let y = 0;
  let px = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = r() * 2 - 1;
    y = 0.62 * (y + x - px);
    px = x;
    let env = 0;
    for (const d of [0, 0.011, 0.024]) {
      if (t >= d) env = Math.max(env, Math.exp(-(t - d) * 46));
    }
    env += Math.exp(-t * 17) * 0.32;
    const body = Math.sin(TAU * 186 * t) * Math.exp(-t * 28) * 0.3;
    out[i] = y * env * 0.62 + body;
  }
  return out;
}

function makeHat(open = false) {
  const dur = open ? 0.22 : 0.055;
  const n = Math.round(SR * dur);
  const out = new Float32Array(n);
  const r = mulberry32(open ? 771 : 991);
  let y1 = 0;
  let y2 = 0;
  let px = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = r() * 2 - 1;
    const h = 0.86 * (y1 + x - px);
    px = x;
    y1 = h;
    y2 += 0.5 * (h - y2);
    const high = h - y2;
    const env = Math.exp(-t / (open ? 0.075 : 0.014));
    out[i] = high * env * 0.34;
  }
  return out;
}

function midi(n) {
  return 440 * Math.pow(2, (n - 69) / 12);
}

function makeBass(noteMidi, durSec) {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  const f = midi(noteMidi);
  let ph = 0;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += f / SR;
    const saw = 2 * (ph % 1) - 1;
    const sq = Math.sin(TAU * ph) > 0 ? 0.45 : -0.45;
    const raw = saw * 0.55 + sq + Math.sin(TAU * ph * 0.5) * 0.5;
    lp += 0.16 * (raw - lp);
    const env = Math.min(1, t / 0.006) * Math.max(0, 1 - Math.pow(t / durSec, 4)) * (0.7 + 0.3 * Math.exp(-t * 10));
    out[i] = Math.tanh(lp * 1.5) * env * 0.72;
  }
  return out;
}

function makePluck(noteMidi, durSec, bright = 0.5) {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  const f = midi(noteMidi);
  let ph = 0;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const mod = Math.sin(TAU * ph * 2) * (1.8 * Math.exp(-t * 12) * bright);
    ph += f / SR;
    const tri = 1 - 4 * Math.abs((ph % 1) - 0.5);
    const raw = tri + 0.35 * Math.sin(TAU * (ph * 2 + mod * 0.05)) + 0.18 * Math.sin(TAU * (ph * 3 + mod * 0.03));
    lp += 0.34 * (raw - lp);
    const env = Math.min(1, t / 0.004) * Math.exp(-t * 7.5);
    out[i] = lp * env * 0.42;
  }
  return out;
}

function makePad(notes, durSec) {
  const n = Math.round(SR * (durSec + 1.4));
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  notes.forEach((nm, idx) => {
    const f = midi(nm);
    for (let d = 0; d < 3; d++) {
      const detune = 1 + (d - 1) * 0.0042 + (idx - 1) * 0.0007;
      let ph = rand();
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        ph += (f * detune) / SR;
        const saw = 2 * (ph % 1) - 1;
        const env = Math.min(1, t / 0.55) * Math.max(0, Math.min(1, (durSec + 1.3 - t) / 1.2));
        const v = saw * env * 0.12;
        if (d === 0) l[i] += v;
        else if (d === 1) r[i] += v;
        else {
          l[i] += v * 0.7;
          r[i] += v * 0.7;
        }
      }
    }
  });
  // 简单低通让 pad 更柔和，再叠一层高八度正弦闪光
  let lpL = 0;
  let lpR = 0;
  for (let i = 0; i < n; i++) {
    lpL += 0.075 * (l[i] - lpL);
    lpR += 0.075 * (r[i] - lpR);
    l[i] = lpL;
    r[i] = lpR;
  }
  return { l, r };
}

function addStereo(buf, startSec, gain = 1) {
  const start = Math.round(startSec * SR);
  for (let i = 0; i < buf.l.length; i++) {
    const j = start + i;
    if (j < 0) continue;
    if (j >= N) break;
    L[j] += buf.l[i] * gain;
    R[j] += buf.r[i] * gain;
  }
}

// ---------- 编曲 ----------
const kick = makeKick();
const clapA = makeClap(11);
const clapB = makeClap(29);
const hatC = makeHat(false);
const hatO = makeHat(true);
const crash = makeNoiseBuffer(1.8, 0.55, 0.9, 55, 0, 0);
const riser = makeNoiseBuffer(1.0, 6.0, 0.55, 77, 0, 0);
for (let i = 0; i < riser.length; i++) {
  const t = i / SR;
  riser[i] *= Math.pow(t, 2.2) * 0.8;
}

const chords = [
  { pad: [57, 60, 64, 67], bass: 33, name: 'Am' },
  { pad: [53, 57, 60, 64], bass: 29, name: 'F' },
  { pad: [48, 52, 55, 59, 64], bass: 36, name: 'C' },
  { pad: [55, 59, 62, 64, 67], bass: 31, name: 'G' },
];
const arpSteps = [0, 7, 12, 16, 7, 12, 16, 19, 12, 7, 16, 12, 7, 4, 7, 12];

// Pad：整首铺底
for (let b = 0; b < DUR / BAR; b++) {
  const ch = chords[b % 4];
  const isBreak = b < 2 || b >= 10;
  addStereo(makePad(ch.pad, BAR), b * BAR, isBreak ? 0.85 : 0.6);
}

// Arp：第 0 小节开始就有，drop 后加入十六分音符
for (let b = 0; b < DUR / BAR; b++) {
  const ch = chords[b % 4];
  const root = ch.pad[0] + 12;
  const barStart = b * BAR;
  const sixteenth = b >= 2 && b < 10;
  const steps = sixteenth ? 16 : 8;
  for (let s = 0; s < steps; s++) {
    const t = barStart + (s * 4 * BEAT) / steps;
    if (b >= 11 && s > 4) continue;
    if (b < 2 && s % 2 === 1) continue;
    const semi = arpSteps[(sixteenth ? s : s * 2) % arpSteps.length];
    const note = root + semi - (semi > 19 ? 12 : 0);
    const gain = (b < 2 ? 0.7 : 0.58) * (s % 4 === 0 ? 1.0 : 0.78);
    const pan = s % 2 === 0 ? -0.42 : 0.42;
    addBuf(makePluck(note, 0.45, sixteenth ? 0.6 : 0.45), t, gain, pan);
    addBuf(makePluck(note, 0.4, 0.35), t + BEAT * 0.75, gain * 0.24, -pan);
    addBuf(makePluck(note, 0.36, 0.25), t + BEAT * 1.5, gain * 0.1, -pan * 0.6);
  }
}

// Bass + 鼓组
for (let b = 2; b < 10; b++) {
  const ch = chords[b % 4];
  const barStart = b * BAR;
  const heavy = b >= 6;
  for (let beat = 0; beat < 4; beat++) {
    addBuf(kick, barStart + beat * BEAT, heavy ? 1.0 : 0.92);
    if (beat === 1 || beat === 3) {
      addBuf(clapA, barStart + beat * BEAT, heavy ? 0.86 : 0.72, beat === 1 ? -0.14 : 0.14);
      if (heavy) addBuf(clapB, barStart + beat * BEAT, 0.42, beat === 1 ? 0.25 : -0.25);
    }
  }
  if (heavy) {
    // 切分底鼓
    addBuf(kick, barStart + 2.75 * BEAT, 0.6);
    addBuf(kick, barStart + 3.5 * BEAT, 0.45);
    addBuf(clapA, barStart + 3.75 * BEAT, 0.32, -0.2);
  }
  // 8 分/16 分 hi-hat
  for (let e = 0; e < 8; e++) {
    addBuf(hatC, barStart + e * BEAT * 0.5, e % 2 === 0 ? 0.5 : 0.78, e % 2 === 0 ? -0.24 : 0.24);
  }
  if (heavy) {
    for (let s = 0; s < 16; s++) {
      if (s % 2 === 1) addBuf(hatC, barStart + s * BEAT * 0.25, 0.34, s % 4 === 1 ? -0.4 : 0.4);
    }
    addBuf(hatO, barStart + 3.5 * BEAT, 0.55, 0.3);
    addBuf(hatO, barStart + 1.5 * BEAT, 0.42, -0.3);
  }
  // 贝斯：八分音符律动
  const bassPattern = [0, 0, 12, 0, 0, 7, 12, 7];
  for (let e = 0; e < 8; e++) {
    const note = ch.bass + bassPattern[e];
    addBuf(makeBass(note, 0.23), barStart + e * BEAT * 0.5, e % 2 === 0 ? 0.82 : 0.5, 0);
  }
}

// Intro 的稀疏律动 + riser
addBuf(kick, 0, 0.5);
addBuf(kick, 2 * BEAT, 0.62);
addBuf(kick, 3 * BEAT, 0.55);
for (let e = 4; e < 8; e++) addBuf(hatC, e * BEAT * 0.5, 0.28 + (e - 4) * 0.06, e % 2 ? 0.3 : -0.3);
addBuf(riser, 3.0, 0.32);
addBuf(riser, 11.0, 0.28);
addBuf(crash, 4.0, 0.36, -0.15);
addBuf(crash, 12.0, 0.52, 0.15);
addBuf(crash, 20.0, 0.34, -0.1);

// Outro：半速律动 + 收尾重音
for (const t of [20, 21, 22, 22.5]) addBuf(kick, t, t === 22 ? 0.95 : 0.55);
for (const t of [20.5, 21.5, 22.75]) addBuf(hatC, t, 0.32, t % 1 < 0.5 ? -0.3 : 0.3);
addBuf(clapA, 21, 0.5, 0.1);

// 整体淡入淡出，避免爆音
const fadeIn = Math.round(0.04 * SR);
const fadeOut = Math.round(1.4 * SR);
for (let i = 0; i < fadeIn; i++) {
  const g = i / fadeIn;
  L[i] *= g;
  R[i] *= g;
}
for (let i = 0; i < fadeOut; i++) {
  const idx = N - 1 - i;
  const g = i / fadeOut;
  L[idx] *= g;
  R[idx] *= g;
}

// 软限幅 + 归一化
let peak = 0;
for (let i = 0; i < N; i++) {
  L[i] = Math.tanh(L[i] * 1.1);
  R[i] = Math.tanh(R[i] * 1.1);
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const norm = 0.92 / (peak || 1);
for (let i = 0; i < N; i++) {
  L[i] *= norm;
  R[i] *= norm;
}

// ---------- 写 16-bit PCM WAV ----------
const dataBytes = N * 4;
const buf = Buffer.alloc(44 + dataBytes);
buf.write('RIFF', 0);
buf.writeUInt32LE(36 + dataBytes, 4);
buf.write('WAVE', 8);
buf.write('fmt ', 12);
buf.writeUInt32LE(16, 16);
buf.writeUInt16LE(1, 20);
buf.writeUInt16LE(2, 22);
buf.writeUInt32LE(SR, 24);
buf.writeUInt32LE(SR * 4, 28);
buf.writeUInt16LE(4, 32);
buf.writeUInt16LE(16, 34);
buf.write('data', 36);
buf.writeUInt32LE(dataBytes, 40);
for (let i = 0; i < N; i++) {
  buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))), 44 + i * 4);
  buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(R[i] * 32767))), 46 + i * 4);
}

const outPath = process.argv[2] || path.join(root, 'input', 'dr0ws - Pixel Heart (Scope Demo).wav');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, buf);
console.log(`[demo] 已生成 ${outPath} · ${DUR}s · ${BPM} BPM · ${(buf.length / 1024 / 1024).toFixed(2)} MB`);

// ---------- 顺带导出一张配套封面样张（与渲染器的程序化占位封面同一套代码） ----------
// 注意：样张写到 docs/ 而不是 input/，避免被当成同名 sidecar 再压一次；
// 成片里的演示封面走的是渲染器内的程序化占位封面（与这张图内容一致）。
const coverPath = process.argv[3] || path.join(root, 'docs', 'demo-cover.png');
const cover = drawProceduralCover({
  theme: resolveTheme('win95'),
  track: { artist: 'dr0ws', title: 'Pixel Heart (Scope Demo)' },
  fonts: registerFonts(),
  size: 640,
});
fs.mkdirSync(path.dirname(coverPath), { recursive: true });
fs.writeFileSync(coverPath, cover.toBuffer('image/png'));
console.log(`[demo] 已生成封面样张 ${coverPath} · 640×640`);
