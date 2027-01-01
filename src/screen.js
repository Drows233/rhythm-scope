import { createCanvas } from '@napi-rs/canvas';
import { clamp, rgba } from './utils.js';

/**
 * 过曝波形：只画波形本身，但把它推到「刺眼」。
 *
 *  - 触发对齐的真实 PCM（每帧从上升沿过零点起读 17ms 采样，画面稳定不抖）；
 *  - 强过驱 + 硬削波：响的地方直接拍到顶/底轨，变成平顶方块（粗、不精致）；
 *  - 实心白块填充（上轴白热 / 下轴灰）+ 白色描线 + 低分辨率泛光，亮部直接烧成纯白；
 *  - 不做平滑滤波、不做任何柔化，像素块边缘保持锯齿；
 *  - 只留上一帧的淡重影（trail 控制）。
 *
 * 整条波形先在 1/PIXEL 的低分辨率画布上用整数像素块绘制，再最近邻放大。
 */

// 波形窗口采样数（44.1kHz 下约 17.4ms）
const WAVE_WINDOW = 768;

export class ScopeScreen {
  /**
   * @param {object} opts
   * @param {number} opts.width   波形区域逻辑宽（如 1152）
   * @param {number} opts.height  波形区域逻辑高（如 184）
   * @param {number} opts.scale   设备缩放（输出宽 / 1280）
   * @param {number} opts.pixel   像素块大小（逻辑像素，2..6）
   * @param {number} opts.trail   重影长度 0.5..0.95（越大旧描线残留越久）
   */
  constructor({ width, height, scale, pixel = 4, trail = 0.62, theme, audio }) {
    this.theme = theme;
    this.audio = audio;
    this.s = scale;
    this.pix = clamp(Math.round(pixel), 2, 6);
    this.trailFade = clamp(trail, 0.3, 0.97);

    // 低分辨率网格（整块像素）
    this.lw = Math.max(24, Math.floor(width / this.pix));
    this.lh = Math.max(12, Math.floor(height / this.pix));
    this.cy = this.lh >> 1;
    this.half = Math.max(4, Math.min(this.cy - 1, Math.round(this.lh * 0.46)));

    // 输出尺寸（设备像素）
    this.outW = Math.max(4, Math.round(this.lw * this.pix * scale));
    this.outH = Math.max(4, Math.round(this.lh * this.pix * scale));

    // 音频
    this.samples = audio.samples;
    this.sr = audio.sampleRate;
    this.frames = Math.floor(audio.samples.length / 2);

    // 预计算颜色（Win95 示波器屏：荧光绿波峰 / 暗绿波谷 / 重拍亮线）
    this.col = {
      fillPos: rgba(theme.waveA, 0.96),
      fillNeg: rgba(theme.waveB, 0.82),
      trace: rgba(theme.waveA, 1),
      traceHot: rgba(theme.waveHot, 1),
    };

    this.frameLow = createCanvas(this.lw, this.lh);
    this.fctx = this.frameLow.getContext('2d');

    this.traceLow = createCanvas(this.lw, this.lh);
    this.tctx = this.traceLow.getContext('2d');

    this.prevLow = createCanvas(this.lw, this.lh);
    this.pctx = this.prevLow.getContext('2d');

    // 泛光：把描线压到很小再放大，糊成一团白光
    this.glowW = Math.max(8, Math.round(this.lw / 5));
    this.glowH = Math.max(4, Math.round(this.lh / 3));
    this.glowLow = createCanvas(this.glowW, this.glowH);
    this.glowCtx = this.glowLow.getContext('2d');
    this.glow2W = Math.max(6, Math.round(this.lw / 11));
    this.glow2H = Math.max(3, Math.round(this.lh / 5));
    this.glow2Low = createCanvas(this.glow2W, this.glow2H);
    this.glow2Ctx = this.glow2Low.getContext('2d');

    this.outCanvas = createCanvas(this.outW, this.outH);
    this.octx = this.outCanvas.getContext('2d');

    // 波形缓冲
    this.traceY = new Int16Array(this.lw);
  }

  resetTrail() {
    this.pctx.clearRect(0, 0, this.lw, this.lh);
  }

  /** 取 44.1k 立体声混合后的单声道采样 */
  _mid(i) {
    const k = (i < 0 ? 0 : i >= this.frames ? this.frames - 1 : i) * 2;
    return (this.samples[k] + this.samples[k + 1]) * 0.5;
  }

  /**
   * 触发对齐：在目标采样前后找「上升沿过零点」，让波形每一帧都从同相位开始，画面稳定不抖。
   */
  findTrigger(target) {
    const sr = this.sr;
    const backLimit = Math.max(1, target - Math.round(sr * 0.06));
    const fwdLimit = Math.min(this.frames - 2, target + Math.round(sr * 0.06));
    const SLOPE = 0.012;
    for (let i = target; i > backLimit; i--) {
      const a = this._mid(i - 1);
      const b = this._mid(i);
      if (a < 0 && b >= 0 && b - a > SLOPE) return i;
    }
    for (let i = Math.max(1, target); i < fwdLimit; i++) {
      const a = this._mid(i - 1);
      const b = this._mid(i);
      if (a < 0 && b >= 0 && b - a > SLOPE) return i;
    }
    return target;
  }

  drawWave(ctx, state) {
    const { t, level, flash } = state;
    const tc = this.tctx;
    const cols = this.lw;
    const cy = this.cy;
    const half = this.half;
    tc.clearRect(0, 0, this.lw, this.lh);

    const target = clamp(Math.round(t * this.sr), 0, this.frames - 1);
    const start = this.findTrigger(target);
    // 过驱：底噪也推起来，响的地方拍到轨（但留出动态，不是全程平顶）
    const drive = 0.92 + 0.46 * Math.min(level, 1.2) + 0.52 * Math.min(flash, 1.6);
    const amp = half - 1;
    const step = WAVE_WINDOW / cols;

    // 1) 逐列采样，tanh 压弯后硬削波到 ±1（粗平顶），不做平滑
    const raw = this.traceY;
    for (let i = 0; i < cols; i++) {
      const sm = start + Math.floor((i + 0.5) * step);
      let shaped = Math.tanh(this._mid(sm) * drive) * 1.16;
      shaped = clamp(shaped, -1, 1);
      raw[i] = clamp(Math.round(cy - shaped * amp), cy - half + 1, cy + half - 1);
    }

    // 2) 实心块填充：上轴白热 / 下轴灰
    let lastFill = -1;
    for (let i = 0; i < cols; i++) {
      const y = raw[i];
      if (y < cy) {
        if (lastFill !== 0) {
          ctx.fillStyle = this.col.fillPos;
          lastFill = 0;
        }
        ctx.fillRect(i, y, 1, cy - y + 1);
      } else if (y > cy) {
        if (lastFill !== 1) {
          ctx.fillStyle = this.col.fillNeg;
          lastFill = 1;
        }
        ctx.fillRect(i, cy, 1, y - cy + 1);
      }
    }

    // 3) 白色描线：逐列填充竖段，重拍时描线加粗一整块
    tc.fillStyle = this.col.trace;
    const thick = flash > 0.55 ? 2 : 1;
    for (let i = 0; i < cols; i++) {
      const y = raw[i];
      const py = i === 0 ? y : raw[i - 1];
      const top = Math.min(y, py);
      const bot = Math.max(y, py) + thick;
      tc.fillRect(i, top, 1, Math.max(1, bot - top));
    }
    // 重拍瞬间描线直接烧成纯白
    const hotA = clamp(0.1 + 0.5 * flash, 0, 0.85);
    if (hotA > 0.03) {
      tc.globalAlpha = hotA;
      tc.fillStyle = this.col.traceHot;
      for (let i = 0; i < cols; i++) {
        const y = raw[i];
        const py = i === 0 ? y : raw[i - 1];
        const top = Math.min(y, py);
        const bot = Math.max(y, py) + thick + 1;
        tc.fillRect(i, top - 1, 1, Math.max(1, bot - top));
      }
      tc.globalAlpha = 1;
    }

    // 4) 重影：只叠上一帧的描线，压得很淡（trail 0.62 → 约 0.15）
    const echoA = clamp((this.trailFade - 0.5) * 0.72 + 0.06, 0.04, 0.38);
    ctx.save();
    ctx.globalAlpha = echoA;
    ctx.drawImage(this.prevLow, 0, 0);
    ctx.globalAlpha = 1;
    // 5) 当前帧清晰描线压在重影上
    ctx.drawImage(this.traceLow, 0, 0);
    ctx.restore();

    // 6) 记住这一帧
    const pc = this.pctx;
    pc.clearRect(0, 0, this.lw, this.lh);
    pc.drawImage(this.traceLow, 0, 0);
  }

  /** 绘制一帧并返回波形画布（尺寸 outW × outH，透明底） */
  render(state) {
    const fl = this.fctx;
    fl.globalCompositeOperation = 'source-over';
    fl.globalAlpha = 1;
    fl.imageSmoothingEnabled = false;
    fl.clearRect(0, 0, this.lw, this.lh);
    this.drawWave(fl, state);

    const oc = this.octx;
    oc.setTransform(1, 0, 0, 1, 0, 0);
    oc.globalCompositeOperation = 'source-over';
    oc.globalAlpha = 1;
    oc.clearRect(0, 0, this.outW, this.outH);
    // 最近邻放大（像素块，锯齿保留）
    oc.imageSmoothingEnabled = false;
    oc.drawImage(this.frameLow, 0, 0, this.outW, this.outH);

    // 泛光：两级降采样再放大，用 lighter 烧上去 → 过曝白光
    const flash = Math.min(state.flash || 0, 1.6);
    const g1 = this.glowCtx;
    g1.clearRect(0, 0, this.glowW, this.glowH);
    g1.imageSmoothingEnabled = true;
    g1.drawImage(this.traceLow, 0, 0, this.glowW, this.glowH);
    const g2 = this.glow2Ctx;
    g2.clearRect(0, 0, this.glow2W, this.glow2H);
    g2.imageSmoothingEnabled = true;
    g2.drawImage(this.traceLow, 0, 0, this.glow2W, this.glow2H);

    oc.globalCompositeOperation = 'lighter';
    oc.imageSmoothingEnabled = true;
    oc.globalAlpha = clamp(0.5 + 0.3 * Math.min(flash, 1.5) + 0.12 * Math.min(state.level || 0, 1.2), 0.45, 0.95);
    oc.drawImage(this.glowLow, 0, 0, this.outW, this.outH);
    oc.globalAlpha = clamp(0.42 + 0.34 * Math.min(flash, 1.5), 0.36, 0.9);
    oc.drawImage(this.glow2Low, 0, 0, this.outW, this.outH);
    oc.globalAlpha = 1;
    oc.globalCompositeOperation = 'source-over';
    return this.outCanvas;
  }
}
