/**
 * 音频分析：
 *  - 把 44.1k 立体声降采样为 22.05k 单声道做 STFT
 *  - 输出逐帧 level / bass / mid / high / centroid / flux
 *  - 自适应阈值检测 onset（鼓点/重音），并估计 BPM
 * 全部纯 JS 实现，不依赖原生音频分析库。
 */

export const ANALYSIS_SR = 22050;
export const FFT_SIZE = 1024;
export const HOP = 256;
export const HOP_SEC = HOP / ANALYSIS_SR;
export const SPECTRUM_BANDS = 36;
export const SPECTRUM_F_LO = 40;
export const SPECTRUM_F_HI = 13000;

function makeFFT(n) {
  const levels = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r = (r << 1) | ((i >> b) & 1);
    rev[i] = r >>> 0;
  }
  const cosT = new Float64Array(n / 2);
  const sinT = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cosT[i] = Math.cos((-2 * Math.PI * i) / n);
    sinT[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = cosT[k];
          const s = sinT[k];
          const a = i + j;
          const b = a + half;
          const tr = re[b] * c - im[b] * s;
          const ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  };
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = Float32Array.from(arr).sort();
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

function normalizeInPlace(arr, p = 0.97, floor = 1e-6) {
  const top = percentile(arr, p);
  if (top <= floor) {
    arr.fill(0);
    return;
  }
  const k = 1 / top;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i] * k;
    arr[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
}

function movingAverage(arr, win) {
  const n = arr.length;
  const out = new Float32Array(n);
  const half = Math.max(1, win >> 1);
  let sum = 0;
  let count = 0;
  let right = 0;
  for (let i = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + half);
    while (right <= hi) {
      sum += arr[right++];
      count++;
    }
    const lo = Math.max(0, i - half);
    while (right - count < lo) {
      sum -= arr[right - count];
      count--;
    }
    out[i] = sum / Math.max(1, count);
  }
  return out;
}

function detectOnsets(flux, hopSec) {
  const n = flux.length;
  const win = Math.max(5, Math.round(0.7 / hopSec)); // 前后共约 0.7s 自适应窗口
  const mean = movingAverage(flux, win);
  const sq = new Float32Array(n);
  for (let i = 0; i < n; i++) sq[i] = flux[i] * flux[i];
  const sqMean = movingAverage(sq, win);

  const minGapFrames = Math.max(3, Math.round(0.105 / hopSec));
  const local = 3;
  const onsets = [];
  let last = -1e9;
  for (let i = 1; i < n - 1; i++) {
    const std = Math.sqrt(Math.max(1e-9, sqMean[i] - mean[i] * mean[i]));
    const score = (flux[i] - mean[i]) / (std + 0.055);
    let isMax = true;
    for (let j = Math.max(0, i - local); j <= Math.min(n - 1, i + local); j++) {
      if (flux[j] > flux[i] || (flux[j] === flux[i] && j < i)) {
        isMax = false;
        break;
      }
    }
    if (!isMax) continue;
    if (score < 1.15 || flux[i] < 0.075) continue;
    if (i - last < minGapFrames) continue;
    const strength = Math.max(0.3, Math.min(1.38, 0.3 + 0.135 * score + 0.45 * flux[i]));
    onsets.push({ time: i * hopSec, strength, raw: flux[i], frame: i });
    last = i;
  }
  return onsets;
}

function estimateBpm(flux, hopSec) {
  const n = flux.length;
  if (n < 20) return { bpm: 120, confidence: 0 };
  const ma = movingAverage(flux, Math.max(5, Math.round(0.55 / hopSec)));
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) env[i] = Math.max(0, flux[i] - ma[i] * 0.92);

  let energy = 0;
  for (let i = 0; i < n; i++) energy += env[i] * env[i];
  if (energy < 1e-6) return { bpm: 120, confidence: 0 };

  const maxLag = Math.min(n - 2, Math.round(4 / hopSec));
  const ac = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0;
    const lim = n - lag;
    for (let i = 0; i < lim; i++) s += env[i] * env[i + lag];
    ac[lag] = s / energy;
  }
  const at = (lag) => {
    if (lag <= 0 || lag >= maxLag) return 0;
    const i = Math.floor(lag);
    const f = lag - i;
    return ac[i] * (1 - f) + ac[i + 1] * f;
  };

  let best = { bpm: 120, score: -1 };
  let second = { bpm: 120, score: -1 };
  for (let bpm = 68; bpm <= 180; bpm += 0.5) {
    const p = 60 / bpm / hopSec;
    let score =
      1.0 * at(p) +
      0.72 * at(2 * p) +
      0.48 * at(3 * p) +
      0.32 * at(4 * p) +
      0.26 * at(p / 2) +
      0.1 * at(1.5 * p);
    // 以 118 BPM 为中心的对数先验，缓解倍速/半速歧义
    score *= 1 - 0.1 * Math.abs(Math.log2(bpm / 118));
    if (score > best.score) {
      second = best;
      best = { bpm, score };
    } else if (score > second.score) {
      second = { bpm, score };
    }
  }
  // 让 BPM 落在更符合听感的整数附近
  const rounded = Math.round(best.bpm);
  const confidence = Math.max(0, Math.min(1, (best.score - second.score) / (Math.abs(best.score) + 1e-6) + 0.35));
  return { bpm: rounded, confidence, raw: best.bpm, score: best.score };
}

/**
 * @param {Float32Array} stereo 交错立体声（长度 = 帧数*2），已经是归一化后的样本
 * @param {number} sampleRate 固定 44100
 */
export function analyzeAudio(stereo, sampleRate = 44100) {
  const nStereoFrames = Math.floor(stereo.length / 2);
  const duration = nStereoFrames / sampleRate;

  // 4 个样本（L,R,L,R 两帧）平均 → 22050 单声道，带简单低通效果
  const decim = Math.max(1, Math.round(sampleRate / ANALYSIS_SR / 2));
  const monoLen = Math.floor(nStereoFrames / (2 * decim));
  const mono = new Float32Array(Math.max(1, monoLen));
  for (let k = 0; k < monoLen; k++) {
    let sum = 0;
    for (let j = 0; j < decim; j++) {
      const f = 2 * k + j; // 立体声帧序号
      sum += (stereo[f * 2] + stereo[f * 2 + 1]) * 0.5;
    }
    mono[k] = sum / decim;
  }

  const half = FFT_SIZE >> 1;
  const binHz = ANALYSIS_SR / FFT_SIZE;
  const frameCount = Math.max(1, Math.floor((mono.length - FFT_SIZE) / HOP) + 1);
  const win = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));
  const fft = makeFFT(FFT_SIZE);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const mag = new Float32Array(half);
  const prev = new Float32Array(half);

  const lowBin0 = Math.round(25 / binHz);
  const lowBin1 = Math.round(180 / binHz);
  const midBin1 = Math.round(2000 / binHz);
  const highBin1 = Math.min(half - 1, Math.round(10000 / binHz));

  const levelRaw = new Float32Array(frameCount);
  const lowRaw = new Float32Array(frameCount);
  const midRaw = new Float32Array(frameCount);
  const highRaw = new Float32Array(frameCount);
  const centroidRaw = new Float32Array(frameCount);
  const fluxRaw = new Float32Array(frameCount);

  // 对数分布频段（供像素 EQ 条使用）：40Hz..13kHz 等分为 SPECTRUM_BANDS 条
  const bandEdges = new Int16Array(SPECTRUM_BANDS + 1);
  for (let b = 0; b <= SPECTRUM_BANDS; b++) {
    const f = SPECTRUM_F_LO * Math.pow(SPECTRUM_F_HI / SPECTRUM_F_LO, b / SPECTRUM_BANDS);
    bandEdges[b] = Math.max(0, Math.min(half - 1, Math.round(f / binHz)));
  }
  // 把每个频点归到最近的频段（低频段比频点间隔还窄时，相邻频段共享同一个频点，避免出现空条）
  const bandOfBin = new Int8Array(half).fill(-1);
  for (let k = 1; k <= highBin1; k++) {
    const f = k * binHz;
    if (f < SPECTRUM_F_LO * 0.9) continue;
    const pos = (Math.log(f / SPECTRUM_F_LO) / Math.log(SPECTRUM_F_HI / SPECTRUM_F_LO)) * SPECTRUM_BANDS;
    bandOfBin[k] = Math.max(0, Math.min(SPECTRUM_BANDS - 1, Math.floor(pos)));
  }
  const bandCount = new Float32Array(SPECTRUM_BANDS); // 每个频段实际分到的频点数
  for (let k = 1; k <= highBin1; k++) if (bandOfBin[k] >= 0) bandCount[bandOfBin[k]] += 1;
  // 极低频处频段比 FFT 频点还密，空频段借用最近的非空频段，保证 EQ 条连续
  const bandSrc = new Int16Array(SPECTRUM_BANDS);
  for (let b = 0; b < SPECTRUM_BANDS; b++) {
    if (bandCount[b] > 0) {
      bandSrc[b] = b;
      continue;
    }
    let best = -1;
    let bestD = 1e9;
    for (let b2 = 0; b2 < SPECTRUM_BANDS; b2++) {
      if (bandCount[b2] > 0 && Math.abs(b2 - b) < bestD) {
        bestD = Math.abs(b2 - b);
        best = b2;
      }
    }
    bandSrc[b] = best >= 0 ? best : 0;
    bandCount[b] = bandCount[bandSrc[b]] || 1;
  }
  const bandE = new Float64Array(SPECTRUM_BANDS);
  const spectrumRaw = new Float32Array(SPECTRUM_BANDS * frameCount);

  for (let f = 0; f < frameCount; f++) {
    const start = f * HOP;
    let rms = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = start + i;
      const s = idx < mono.length ? mono[idx] : 0;
      rms += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    levelRaw[f] = Math.sqrt(rms / FFT_SIZE);
    fft(re, im);

    let eLow = 0;
    let eMid = 0;
    let eHigh = 0;
    let centNum = 0;
    let centDen = 0;
    let flux = 0;
    bandE.fill(0);
    for (let k = 1; k <= highBin1; k++) {
      const m = Math.hypot(re[k], im[k]);
      mag[k] = m;
      if (k <= lowBin1) eLow += m * m;
      if (k > lowBin0 && k <= midBin1) eMid += m * m;
      if (k > midBin1 && k <= highBin1) eHigh += m * m;
      centNum += m * k * binHz;
      centDen += m;
      const b = bandOfBin[k];
      if (b >= 0) bandE[b] += m * m;
      if (f > 0) {
        const d = m - prev[k];
        if (d > 0) {
          const w = k <= lowBin1 ? 2.4 : k <= midBin1 ? 1.0 : 0.68;
          flux += d * w;
        }
      }
    }
    for (let b = 0; b < SPECTRUM_BANDS; b++) {
      const src = bandSrc[b];
      spectrumRaw[b * frameCount + f] = (Math.sqrt(bandE[src]) / Math.sqrt(bandCount[src])) * (src === b ? 1 : 0.92);
    }
    lowRaw[f] = Math.sqrt(eLow);
    midRaw[f] = Math.sqrt(eMid);
    highRaw[f] = Math.sqrt(eHigh);
    centroidRaw[f] = centDen > 1e-9 ? centNum / centDen : 0;
    fluxRaw[f] = flux;
    prev.set(mag);
  }

  // 频谱全局归一化：所有频段共用同一个参考峰值，保留真实的低频/高频强弱差
  const spectrum = new Float32Array(SPECTRUM_BANDS * frameCount);
  {
    const top = percentile(spectrumRaw, 0.975);
    if (top > 1e-9) {
      for (let i = 0; i < spectrumRaw.length; i++) {
        const v = spectrumRaw[i] / top;
        spectrum[i] = Math.min(1.15, Math.pow(v < 0 ? 0 : v, 0.62));
      }
    }
  }

  // 归一化：每个频段各自按 P97 映射到 0..1，保证小音量/不同曲风也有饱满动态
  normalizeInPlace(levelRaw, 0.97);
  normalizeInPlace(lowRaw, 0.97);
  normalizeInPlace(midRaw, 0.97);
  normalizeInPlace(highRaw, 0.975);
  normalizeInPlace(fluxRaw, 0.985);

  // 质心映射：80Hz..6kHz 的对数范围 → 0..1
  for (let f = 0; f < frameCount; f++) {
    const c = Math.max(60, Math.min(9000, centroidRaw[f] || 800));
    centroidRaw[f] = Math.max(0, Math.min(1, Math.log(c / 80) / Math.log(6000 / 80)));
  }

  const onsets = detectOnsets(fluxRaw, HOP_SEC);
  const bpmInfo = estimateBpm(fluxRaw, HOP_SEC);

  return {
    sampleRate,
    duration,
    analysisSr: ANALYSIS_SR,
    frameCount,
    hopSec: HOP_SEC,
    level: levelRaw,
    bass: lowRaw,
    mid: midRaw,
    high: highRaw,
    centroid: centroidRaw,
    flux: fluxRaw,
    spectrum,
    spectrumBands: SPECTRUM_BANDS,
    onsets,
    bpm: bpmInfo.bpm,
    bpmConfidence: bpmInfo.confidence,
    firstOnset: onsets.length ? onsets[0].time : 0,
  };
}
