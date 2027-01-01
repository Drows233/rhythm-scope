/* RHYTHM SCOPE 95 · 网页生成器前端（原生 JS，无依赖） */
(() => {
  'use strict';

  const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
  const MAX_BG_BYTES = 20 * 1024 * 1024;
  const AUDIO_EXTS = ['mp3', 'wav', 'flac'];
  const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];
  const BG_DEFAULTS = { blur: 16, dim: 0.35, sat: 100, res: 100, q: 0 };
  const COVER_DEFAULTS = { bright: 1, contrast: 1, sat: 1, scale: 1, res: 100, q: 0 };
  const DYNAMICS_DEFAULT = 100; // 视觉动态程度（%，0–200）
  // 封面旋转模式（v3.9.0，与服务端 /api/templates coverModeOptions 同一份数据的兜底）
  const COVER_MODE_OPTIONS = [
    { id: 'flip', label: '节奏翻转', desc: '平时轻摆，每到一个乐句绕竖轴完整翻一圈（默认）' },
    { id: 'float', label: '匀速慢转', desc: '封面持续匀速慢速旋转（约 12 秒一圈），同时上下轻微循环浮动' },
  ];
  const COVER_MODE_DEFAULT = 'flip';
  // 失真特效开关（与服务端 /api/templates fxOptions 同一份数据的兜底）
  const FX_LIST = [
    { id: 'wave', label: '波浪扭曲', desc: '整幅正弦波状左右摆动' },
    { id: 'shake', label: '行同步抖动', desc: '整幅画面横向抖动' },
    { id: 'tear', label: '水平撕裂', desc: '横带整体错位像信号断了' },
    { id: 'lines', label: '单行抽动', desc: '随机扫描线额外错开' },
    { id: 'roll', label: '垂直滚动', desc: '整幅上下滚动一截' },
    { id: 'flower', label: '花屏反色', desc: '偶尔反相 / 红蓝对调一帧' },
    { id: 'hot', label: '过曝白热', desc: '重拍时画面整体加白' },
  ];
  const FX_DEFAULTS = Object.fromEntries(FX_LIST.map((f) => [f.id, true]));
  const RES_OPTIONS = ['720p', '1080p', '1440p', '2160p'];
  const RES_META = {
    '540p': { label: '540p', sub: '小文件' },
    '720p': { label: '720p', sub: '标清 · 快' },
    '1080p': { label: '1080p', sub: '全高清' },
    '1440p': { label: '1440p', sub: '2K 高清' },
    '2160p': { label: '4K', sub: '2160p · 较慢' },
  };
  const FPS_OPTIONS = [30, 60];
  const TITLE_FONT_FALLBACK = [
    { id: 'caption', name: '窗口标题同款', desc: 'Tahoma 粗体 · 与窗口标题栏小字一致（默认）' },
    { id: 'sans', name: '微软雅黑', desc: 'Microsoft YaHei 粗体 · 现代无衬线' },
    { id: 'hei', name: '黑体', desc: 'SimHei · 方正粗黑' },
    { id: 'song', name: '宋体', desc: 'SimSun · 复古印刷感' },
    { id: 'kai', name: '楷体', desc: 'KaiTi · 手写楷书' },
    { id: 'mono', name: '等宽打字机', desc: 'Courier New 粗体 · 终端感' },
    { id: 'serif', name: '衬线', desc: 'Georgia 粗体 · 复古报刊' },
  ];
  // 配色分组（字段名与 src/themes.js 的 COLOR_FIELDS 一致）
  const COLOR_GROUPS = [
    {
      key: 'wave',
      title: '波表',
      fields: [
        ['screen', '屏幕底色'],
        ['waveA', '主波形'],
        ['waveB', '暗波形'],
        ['waveHot', '重拍亮线'],
        ['screenAxis', '中轴刻度'],
      ],
    },
    {
      key: 'window',
      title: '窗口',
      fields: [
        ['face', '窗口底色'],
        ['titleA', '标题栏左'],
        ['titleB', '标题栏右'],
        ['titleText', '标题栏文字'],
        ['text', '歌名文字'],
        ['artist', '艺人名文字'],
        ['accent', '强调色'],
      ],
    },
    {
      key: 'desktop',
      title: '窗口外背景',
      fields: [
        ['desktop', '桌面底色'],
        ['desktopDot', '点阵色'],
      ],
    },
  ];
  const REDUCED_MOTION = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /** 服务端 /api/templates 不可用时的兜底（与 src/web.js、themes.js、panel.js 保持一致） */
  const FALLBACK_TEMPLATES = [
    {
      id: 'win95', name: '经典 95', desc: '蓝青桌面 · 荧光绿波',
      swatch: ['rgb(0, 128, 128)', 'rgb(192, 192, 192)', 'rgb(0, 0, 128)', 'rgb(0, 255, 0)'],
      colors: { screen: '#000000', waveA: '#00ff00', waveB: '#008000', waveHot: '#ffffff', screenAxis: '#008000', face: '#c0c0c0', titleA: '#000080', titleB: '#1084d0', titleText: '#ffffff', text: '#000000', artist: '#000000', accent: '#ff0000', desktop: '#008080', desktopDot: '#006060' },
    },
    {
      id: 'hotdog', name: '热狗摊', desc: '超红桌面 · 黄标题栏',
      swatch: ['rgb(255, 0, 0)', 'rgb(192, 192, 192)', 'rgb(255, 255, 0)', 'rgb(255, 255, 0)'],
      colors: { screen: '#000000', waveA: '#ffff00', waveB: '#808000', waveHot: '#ffffff', screenAxis: '#808000', face: '#c0c0c0', titleA: '#ffff00', titleB: '#ffff00', titleText: '#000000', text: '#000000', artist: '#000000', accent: '#0000ff', desktop: '#ff0000', desktopDot: '#c00000' },
    },
    {
      id: 'eggplant', name: '茄子', desc: '深紫桌面 · 青色波形',
      swatch: ['rgb(64, 0, 64)', 'rgb(192, 192, 192)', 'rgb(128, 0, 128)', 'rgb(0, 255, 255)'],
      colors: { screen: '#000000', waveA: '#00ffff', waveB: '#008080', waveHot: '#ffffff', screenAxis: '#008080', face: '#c0c0c0', titleA: '#800080', titleB: '#c800c8', titleText: '#ffffff', text: '#000000', artist: '#000000', accent: '#ff00ff', desktop: '#400040', desktopDot: '#602060' },
    },
    {
      id: 'mono', name: '黑白', desc: '黑白对比 · 黄重拍',
      swatch: ['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)'],
      colors: { screen: '#000000', waveA: '#ffffff', waveB: '#808080', waveHot: '#ffff00', screenAxis: '#606060', face: '#ffffff', titleA: '#000000', titleB: '#303030', titleText: '#ffffff', text: '#000000', artist: '#000000', accent: '#ff0000', desktop: '#000000', desktopDot: '#282828' },
    },
    {
      id: 'pink', name: '白场品红', desc: '白场黑框 · 品红波形',
      swatch: ['rgb(192, 192, 192)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(255, 0, 255)'],
      colors: { screen: '#ffffff', waveA: '#ff00ff', waveB: '#a0a0a0', waveHot: '#000000', screenAxis: '#a0a0a0', face: '#ffffff', titleA: '#000000', titleB: '#303030', titleText: '#ffffff', text: '#000000', artist: '#000000', accent: '#ff00ff', desktop: '#c0c0c0', desktopDot: '#a0a0a0' },
    },
  ];
  const FALLBACK_ASPECTS = [
    { id: 'bili', aspect: '16:9', name: 'B站横屏', desc: '横屏 16:9 · 适合 B 站', resolutions: ['720p', '1080p', '1440p', '2160p'], sizes: { '720p': [1280, 720], '1080p': [1920, 1080], '1440p': [2560, 1440], '2160p': [3840, 2160] } },
    { id: 'douyin', aspect: '9:16', name: '抖音竖屏', desc: '竖屏 9:16 · 适合抖音 / 短视频', resolutions: ['720p', '1080p', '1440p', '2160p'], sizes: { '720p': [720, 1280], '1080p': [1080, 1920], '1440p': [1440, 2560], '2160p': [2160, 3840] } },
    { id: 'square', aspect: '1:1', name: '方屏', desc: '方形 1:1 · 适合动态 / 封面图', resolutions: ['720p', '1080p', '1440p', '2160p'], sizes: { '720p': [720, 720], '1080p': [1080, 1080], '1440p': [1440, 1440], '2160p': [2160, 2160] } },
  ];

  const DROP_TEXT = {
    title: '把 MP3 / WAV / FLAC 拖到这里',
    hint: '音频最大 200 MB · 图片最大 20 MB · 也可把图片一起拖进来当虚化背景',
  };

  const DEFAULT_WIN_TITLE = 'RHYTHM SCOPE 95 — 音乐可视化生成器';
  const DEFAULT_DOC_TITLE = 'RHYTHM SCOPE 95 · 拖入音乐，生成可视化视频';

  const $ = (id) => document.getElementById(id);
  const els = {
    winTitle: $('win-title'),
    templates: $('templates'),
    tplHint: $('tpl-hint'),
    dropSection: $('drop-section'),
    dropzone: $('dropzone'),
    idleWave: $('idle-wave'),
    dzTitle: $('dz-title'),
    dzSub: $('dz-sub'),
    dzSubText: $('dz-sub-text'),
    dzLink: $('dz-link'),
    dzHint: $('dz-hint'),
    fileInput: $('file-input'),
    statusPanel: $('status-panel'),
    statusIcon: $('status-icon'),
    statusTitle: $('status-title'),
    statusDetail: $('status-detail'),
    progressWrap: $('progress-wrap'),
    progressBar: $('progress-bar'),
    errorActions: $('error-actions'),
    errorRetry: $('error-retry'),
    errorReselect: $('error-reselect'),
    resultPanel: $('result-panel'),
    resultFile: $('result-file'),
    resultTpl: $('result-tpl'),
    preview: $('preview'),
    videoFrame: $('video-frame'),
    playCover: $('play-cover'),
    resultMeta: $('result-meta'),
    downloadBtn: $('download-btn'),
    resetBtn: $('reset-btn'),
    statusbarText: $('statusbar-text'),
    dropVeil: $('drop-veil'),
    bgHint: $('bg-hint'),
    bgDropzone: $('bg-dropzone'),
    bgThumb: $('bg-thumb'),
    bgInput: $('bg-input'),
    bgDropTitle: $('bg-drop-title'),
    bgDropSub: $('bg-drop-sub'),
    bgBlur: $('bg-blur'),
    bgDim: $('bg-dim'),
    bgSat: $('bg-sat'),
    bgRes: $('bg-res'),
    bgQ: $('bg-q'),
    bgBlurVal: $('bg-blur-val'),
    bgDimVal: $('bg-dim-val'),
    bgSatVal: $('bg-sat-val'),
    bgResVal: $('bg-res-val'),
    bgQVal: $('bg-q-val'),
    bgDefaults: $('bg-defaults'),
    bgRemove: $('bg-remove'),
    colorWave: $('color-wave'),
    colorWindow: $('color-window'),
    colorDesktop: $('color-desktop'),
    colorReset: $('color-reset'),
    colorNote: $('color-note'),
    colorHint: $('color-hint'),
    titleFontSelect: $('title-font'),
    fontHint: $('font-hint'),
    fontDesc: $('font-desc'),
    coverBright: $('cover-bright'),
    coverContrast: $('cover-contrast'),
    coverSat: $('cover-sat'),
    coverScale: $('cover-scale'),
    coverRes: $('cover-res'),
    coverQ: $('cover-q'),
    coverMode: $('cover-mode'),
    coverModeDesc: $('cover-mode-desc'),
    coverBrightVal: $('cover-bright-val'),
    coverContrastVal: $('cover-contrast-val'),
    coverSatVal: $('cover-sat-val'),
    coverScaleVal: $('cover-scale-val'),
    coverResVal: $('cover-res-val'),
    coverQVal: $('cover-q-val'),
    coverDefaults: $('cover-defaults'),
    coverHint: $('cover-hint'),
    fxGrid: $('fx-grid'),
    fxAll: $('fx-all'),
    fxNote: $('fx-note'),
    fxHint: $('fx-hint'),
    fxDynamics: $('fx-dynamics'),
    fxDynamicsVal: $('fx-dynamics-val'),
    specPanel: $('spec-panel'),
    specHint: $('spec-hint'),
    aspectOpts: $('aspect-opts'),
    resOpts: $('res-opts'),
    fpsOpts: $('fps-opts'),
    confirmPanel: $('confirm-panel'),
    confirmHint: $('confirm-hint'),
    confirmStage: $('confirm-stage'),
    confirmFrame: $('confirm-frame'),
    confirmLoading: $('confirm-loading'),
    confirmLoadingText: $('confirm-loading-text'),
    confirmSong: $('confirm-song'),
    confirmMeta: $('confirm-meta'),
    confirmThumbs: $('confirm-thumbs'),
    confirmNote: $('confirm-note'),
    confirmGenerate: $('confirm-generate'),
    confirmReselect: $('confirm-reselect'),
  };

  const state = {
    phase: 'idle', // idle | previewing（上传/渲染预览）| preview（预览就绪待确认）| busy（生成视频）| done
    templates: FALLBACK_TEMPLATES.slice(),
    template: 'win95',
    // 画幅 / 分辨率 / 帧率
    aspects: FALLBACK_ASPECTS.slice(),
    aspectId: 'bili',
    res: '720p',
    resOptions: RES_OPTIONS.slice(),
    fps: 30,
    // 标题字体（caption = 窗口标题栏同款）、封面画面参数、自定义配色
    titleFonts: TITLE_FONT_FALLBACK.slice(),
    titleFont: 'caption',
    coverFx: { ...COVER_DEFAULTS },
    coverMode: COVER_MODE_DEFAULT,
    coverModeOptions: COVER_MODE_OPTIONS.slice(),
    coverApplyTimer: null,
    // 失真特效开关（id -> true/false）
    fxOptions: FX_LIST.slice(),
    effects: { ...FX_DEFAULTS },
    // 视觉动态程度（v3.8.0，0–200%）：特效对音频动态的反应夸张程度
    dynamics: DYNAMICS_DEFAULT,
    colors: {}, // 自定义配色覆盖：字段 -> '#rrggbb'（空对象 = 使用当前模板预设）
    colorApplyTimer: null,
    currentFile: null,
    jobId: null,
    xhr: null,
    pollTimer: null,
    pollFailures: 0,
    statusbarBase: '就绪 — 等待拖入音频',
    statusFlashTimer: null,
    // 生成前预览会话
    preview: null, // 服务端 publicPreview 对象（id/status/frames/...）
    previewReqSeq: 0,
    previewDirty: false,
    confirmIndex: 0,
    previewXhr: null,
    previewPollTimer: null,
    previewPollFailures: 0,
    errorAction: 'generate', // 'preview' | 'generate'：错误面板「重试」按钮对应的动作
    // 窗口虚化背景：previewUrl 本地预览；id 为服务端上传成功后的引用；id 为空时生成不带背景
    bg: {
      id: null,
      file: null,
      name: '',
      previewUrl: null,
      uploading: false,
      error: '',
      blur: BG_DEFAULTS.blur,
      dim: BG_DEFAULTS.dim,
      sat: BG_DEFAULTS.sat,
      res: BG_DEFAULTS.res,
      q: BG_DEFAULTS.q,
    },
    bgApplyTimer: null,
    bgDirty: false,
    bgNotice: '',
  };

  // ---------- 小工具 ----------

  function fmtBytes(n) {
    if (!Number.isFinite(n)) return '-';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function tplName(id) {
    const hit = state.templates.find((t) => t.id === id);
    return hit ? hit.name : id || '';
  }

  function aspectById(id) {
    return state.aspects.find((a) => a.id === id) || state.aspects[0] || FALLBACK_ASPECTS[0];
  }

  function templateById(id) {
    return state.templates.find((t) => t.id === id) || state.templates[0] || FALLBACK_TEMPLATES[0];
  }

  function titleFontName(id) {
    const hit = state.titleFonts.find((f) => f.id === (id || 'caption'));
    return hit ? hit.name : id || '';
  }

  function isCustomCoverFx(fx) {
    const f = fx || COVER_DEFAULTS;
    return (
      Math.abs(f.bright - 1) > 1e-6 ||
      Math.abs(f.contrast - 1) > 1e-6 ||
      Math.abs(f.sat - 1) > 1e-6 ||
      Math.abs(f.scale - 1) > 1e-6 ||
      Math.round(Number(f.res) || 100) !== 100 ||
      Math.round(Number(f.q) || 0) !== 0
    );
  }

  /** 清晰度显示文案（封面 / 背景通用）：0 = 复古，100 = 高清 */
  function clarityLabel(q) {
    const v = Math.round(Number(q) || 0);
    return v === 0 ? '复古' : v === 100 ? '高清' : `${v}%`;
  }

  /** 封面清晰度显示文案：0 = 复古，100 = 高清 */
  function coverQLabel(q) {
    return clarityLabel(q);
  }

  /** 封面旋转模式文案（v3.9.0） */
  function coverModeOpt(id) {
    return state.coverModeOptions.find((m) => m.id === id) || COVER_MODE_OPTIONS.find((m) => m.id === id) || COVER_MODE_OPTIONS[0];
  }
  function coverModeLabel(id) {
    return coverModeOpt(id).label;
  }

  /** 封面参数摘要（默认值返回空串） */
  function coverFxSummary(fx) {
    const f = fx || COVER_DEFAULTS;
    if (!isCustomCoverFx(f)) return '';
    const parts = [];
    if (Math.abs(f.bright - 1) > 1e-6) parts.push(`亮 ${Math.round(f.bright * 100)}%`);
    if (Math.abs(f.contrast - 1) > 1e-6) parts.push(`对比 ${Math.round(f.contrast * 100)}%`);
    if (Math.abs(f.sat - 1) > 1e-6) parts.push(`饱和 ${Math.round(f.sat * 100)}%`);
    if (Math.abs(f.scale - 1) > 1e-6) parts.push(`尺寸 ${Math.round(f.scale * 100)}%`);
    if (Math.round(Number(f.res) || 100) !== 100) parts.push(`分辨率 ${Math.round(Number(f.res))}%`);
    if (Math.round(Number(f.q) || 0) !== 0) parts.push(`清晰 ${Math.round(Number(f.q))}%`);
    return parts.join(' ');
  }

  /** 是否关闭了至少一项失真特效 */
  function isCustomEffects(effects) {
    const e = effects || state.effects;
    return Object.keys(FX_DEFAULTS).some((id) => e[id] === false);
  }

  /** 失真特效摘要：默认全开返回空串，否则「关闭 滚动/花屏」 */
  function effectsSummary(effects) {
    const e = effects || state.effects;
    if (!isCustomEffects(e)) return '';
    const off = state.fxOptions.filter((f) => e[f.id] === false).map((f) => f.label);
    return off.length ? `关闭 ${off.join('/')}` : '';
  }

  function updateFxHint() {
    const off = state.fxOptions.filter((f) => state.effects[f.id] === false);
    if (off.length) {
      els.fxNote.textContent = `已关闭 ${off.length} 项：${off.map((f) => f.label).join('、')}`;
      els.fxNote.classList.add('is-custom');
    } else {
      els.fxNote.textContent = '全部特效启用';
      els.fxNote.classList.remove('is-custom');
    }
    // 视觉动态程度滑杆（0 / 非 100 / 200 时高亮提示）
    const dyn = Math.round(Number(state.dynamics) || 100);
    els.fxDynamics.value = String(dyn);
    els.fxDynamicsVal.textContent = dyn === 0 ? '静止' : dyn === 100 ? '100%' : dyn === 200 ? '200%' : `${dyn}%`;
    els.fxDynamicsVal.classList.toggle('is-custom', dyn !== 100);
  }

  function renderFxUI() {
    const names = new Set(state.fxOptions.map((f) => f.id));
    for (const fallback of FX_LIST) {
      if (!names.has(fallback.id)) state.fxOptions.push(fallback);
    }
    els.fxGrid.textContent = '';
    for (const f of state.fxOptions) {
      const label = document.createElement('label');
      label.className = 'fx-item';
      if (state.effects[f.id] === false) label.classList.add('is-off');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = state.effects[f.id] !== false;
      input.dataset.fx = f.id;
      const name = document.createElement('span');
      name.className = 'fx-name';
      name.textContent = f.label;
      const desc = document.createElement('span');
      desc.className = 'fx-desc';
      desc.textContent = f.desc;
      desc.title = f.desc;
      label.append(input, name, desc);
      els.fxGrid.appendChild(label);
    }
    updateFxHint();
  }

  function onFxDynamicsInput() {
    state.dynamics = Number(els.fxDynamics.value);
    updateFxHint();
    afterSettingChange();
  }

  function onFxChange(ev) {
    const id = ev.target && ev.target.dataset && ev.target.dataset.fx;
    if (!id) return;
    state.effects[id] = ev.target.checked;
    const label = ev.target.closest('.fx-item');
    if (label) label.classList.toggle('is-off', !ev.target.checked);
    updateFxHint();
    afterSettingChange();
  }

  function enableAllFx() {
    for (const f of state.fxOptions) state.effects[f.id] = true;
    renderFxUI();
    if (state.currentFile) afterSettingChange();
    else setStatusbar('失真特效已全部启用');
  }

  function currentSize() {
    const a = aspectById(state.aspectId);
    return (a.sizes && a.sizes[state.res]) || [1280, 720];
  }

  function isBusy() {
    return state.phase === 'busy';
  }

  function isPreviewing() {
    return state.phase === 'previewing';
  }

  /** 去掉扩展名，拿文件名当标题兜底 */
  function stripExt(name) {
    return String(name || '').replace(/\.[^.]+$/, '').trim();
  }

  /**
   * 左上角窗口标题（以及浏览器标签页标题）跟随当前歌曲：
   * 有元数据标题用标题，没有就用文件名；重置为空时回到默认产品名。
   */
  function setWinTitle(title) {
    const t = String(title || '').replace(/\s+/g, ' ').trim();
    els.winTitle.textContent = t ? `${t} — Scope 95` : DEFAULT_WIN_TITLE;
    document.title = t ? `${t} · RHYTHM SCOPE 95` : DEFAULT_DOC_TITLE;
  }

  /** 结果区显示的歌曲标题：标题 + 艺人（艺人还是默认占位时只显示标题） */
  function resultTitle(title, artist) {
    const t = String(title || '').trim();
    const a = String(artist || '').trim();
    if (!t) return '';
    return a && a !== 'ORIGINAL MIX' ? `${t} — ${a}` : t;
  }

  function setStatusbar(text, keepFlash = false) {
    state.statusbarBase = text;
    // 进度轮询更新底稿时，不要盖掉正在显示的临时提示（例如忙碌中拖入文件的提醒）
    if (keepFlash && state.statusFlashTimer) return;
    if (state.statusFlashTimer) {
      clearTimeout(state.statusFlashTimer);
      state.statusFlashTimer = null;
    }
    els.statusbarText.textContent = text;
  }

  function flashStatus(text) {
    if (state.statusFlashTimer) clearTimeout(state.statusFlashTimer);
    els.statusbarText.textContent = text;
    state.statusFlashTimer = setTimeout(() => {
      state.statusFlashTimer = null;
      els.statusbarText.textContent = state.statusbarBase;
    }, 2600);
  }

  // ---------- 拖拽区里的小示波器 ----------

  let waveRaf = 0;
  const wctx = els.idleWave.getContext('2d');

  function drawIdleWaveFrame(t) {
    const W = els.idleWave.width;
    const H = els.idleWave.height;
    wctx.imageSmoothingEnabled = false;
    wctx.fillStyle = '#040806';
    wctx.fillRect(0, 0, W, H);

    // 点阵网格
    wctx.fillStyle = '#0b3a1d';
    for (let y = 3; y < H; y += 9) {
      for (let x = 2; x < W; x += 8) wctx.fillRect(x, y, 1, 1);
    }

    const mid = Math.floor(H / 2);
    // 中轴虚线
    wctx.fillStyle = '#0e4a26';
    for (let x = 0; x < W; x += 3) wctx.fillRect(x, mid, 1, 1);

    // 像素波形：上亮下暗
    for (let x = 0; x < W; x++) {
      const nx = x / W;
      const env = 0.45 + 0.4 * Math.sin(nx * Math.PI * 2 - 1.1) * Math.sin(nx * Math.PI) + 0.25 * Math.sin(nx * 15 + 0.6);
      const osc = 0.55 + 0.45 * Math.sin(nx * 22 + t * 2.4 + Math.sin(nx * 9 - t * 1.3) * 1.2);
      const amp = Math.max(0.12, Math.min(1, Math.abs(env) * (0.35 + 0.65 * osc)));
      const h = Math.max(1, Math.round(amp * (mid - 2)));
      wctx.fillStyle = amp > 0.78 ? '#c8ffd6' : '#35f06a';
      wctx.fillRect(x, mid - h, 1, h);
      wctx.fillStyle = '#128c3a';
      wctx.fillRect(x, mid, 1, h);
    }
  }

  function idleFrame(now) {
    waveRaf = 0;
    if (els.dropSection.hidden) return;
    drawIdleWaveFrame((now || 0) / 1000);
    if (!REDUCED_MOTION) waveRaf = requestAnimationFrame(idleFrame);
  }

  function startIdleWave() {
    if (waveRaf || els.dropSection.hidden) return;
    waveRaf = requestAnimationFrame(idleFrame);
  }

  function stopIdleWave() {
    if (waveRaf) cancelAnimationFrame(waveRaf);
    waveRaf = 0;
  }

  // ---------- 视觉模板 ----------

  function renderTemplates() {
    els.templates.textContent = '';
    for (const t of state.templates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tpl';
      btn.dataset.id = t.id;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', t.id === state.template ? 'true' : 'false');
      btn.setAttribute('aria-label', `${t.name}：${t.desc}`);

      const sw = document.createElement('span');
      sw.className = 'tpl-swatch';
      sw.setAttribute('aria-hidden', 'true');
      for (const color of t.swatch || []) {
        const cell = document.createElement('i');
        cell.style.background = color;
        sw.appendChild(cell);
      }

      const text = document.createElement('span');
      text.className = 'tpl-text';
      const b = document.createElement('b');
      b.textContent = t.name;
      const small = document.createElement('small');
      small.textContent = t.desc;
      text.append(b, small);

      const check = document.createElement('span');
      check.className = 'tpl-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';

      btn.append(sw, text, check);
      btn.addEventListener('click', () => selectTemplate(t.id));
      els.templates.appendChild(btn);
    }
    updateTemplateUI();
  }

  function updateTemplateUI() {
    els.templates.querySelectorAll('.tpl').forEach((btn) => {
      const on = btn.dataset.id === state.template;
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.setAttribute('aria-disabled', isBusy() ? 'true' : 'false');
    });
  }

  function updateTemplateHint() {
    const name = tplName(state.template);
    if (state.phase === 'busy') {
      els.tplHint.textContent = `使用「${name}」模板生成中…`;
    } else if (state.phase === 'previewing' || state.phase === 'preview') {
      els.tplHint.textContent = '切换模板会即时刷新预览';
    } else if (state.phase === 'done') {
      els.tplHint.textContent = '切换模板会先刷新预览，确认后再重新生成';
    } else if (state.currentFile) {
      els.tplHint.textContent = `已选「${name}」· 切换模板会刷新当前音频的预览`;
    } else {
      els.tplHint.textContent = `默认「${name}」已选中，拖入音频即生效`;
    }
  }

  function selectTemplate(id) {
    if (!id || id === state.template) return;
    if (isBusy()) {
      flashStatus('正在生成视频，请等当前视频完成后再切换模板');
      return;
    }
    state.template = id;
    // 切模板 = 套用该预设配色，清掉之前的自定义颜色
    state.colors = {};
    renderColorsUI();
    updateTemplateUI();
    updateTemplateHint();
    afterSettingChange();
  }

  async function fetchTemplates() {
    try {
      const res = await fetch('/api/templates', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !Array.isArray(data.templates) || !data.templates.length) return;
      state.templates = data.templates;
      if (!state.templates.some((t) => t.id === state.template)) {
        state.template = data.default && state.templates.some((t) => t.id === data.default) ? data.default : state.templates[0].id;
      }
      if (Array.isArray(data.aspects) && data.aspects.length) {
        state.aspects = data.aspects;
        if (!state.aspects.some((a) => a.id === state.aspectId)) state.aspectId = state.aspects[0].id;
      }
      if (Array.isArray(data.resOptions) && data.resOptions.length) state.resOptions = data.resOptions;
      if (Array.isArray(data.titleFonts) && data.titleFonts.length) state.titleFonts = data.titleFonts;
      if (Array.isArray(data.fxOptions) && data.fxOptions.length) state.fxOptions = data.fxOptions;
      if (Array.isArray(data.coverModeOptions) && data.coverModeOptions.length) state.coverModeOptions = data.coverModeOptions;
      if (data.defaults && data.defaults.coverMode) state.coverMode = data.defaults.coverMode;
      if (data.defaults && data.defaults.effects && typeof data.defaults.effects === 'object') {
        state.effects = { ...FX_DEFAULTS, ...data.defaults.effects };
      }
      if (data.defaults && data.defaults.dynamics !== undefined) {
        state.dynamics = Number(data.defaults.dynamics) || DYNAMICS_DEFAULT;
      }
      if (data.coverDefaults && typeof data.coverDefaults === 'object') {
        state.coverFx = { ...COVER_DEFAULTS, ...data.coverDefaults };
      }
      if (data.defaults) {
        if (data.defaults.res && state.resOptions.includes(data.defaults.res)) state.res = data.defaults.res;
        if (FPS_OPTIONS.includes(Number(data.defaults.fps))) state.fps = Number(data.defaults.fps);
        if (data.defaults.titleFont && state.titleFonts.some((f) => f.id === data.defaults.titleFont)) {
          state.titleFont = data.defaults.titleFont;
        }
      }
      renderTemplates();
      renderColorsUI();
      renderFontUI();
      renderSpecUI();
      renderCoverUI();
      renderFxUI();
      updateTemplateHint();
      updateSpecHint();
    } catch {
      /* 用内置兜底模板，不影响本地页面展示 */
    }
  }

  // ---------- 画幅 / 分辨率 / 帧率 ----------

  function renderSeg(container, items, onPick) {
    container.textContent = '';
    for (const it of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn';
      btn.dataset.value = String(it.value);
      btn.setAttribute('role', 'radio');
      const b = document.createElement('b');
      b.textContent = it.label;
      btn.appendChild(b);
      if (it.sub) {
        const s = document.createElement('small');
        s.textContent = it.sub;
        btn.appendChild(s);
      }
      btn.addEventListener('click', () => onPick(it.value));
      container.appendChild(btn);
    }
  }

  function renderSpecUI() {
    renderSeg(
      els.aspectOpts,
      state.aspects.map((a) => ({ value: a.id, label: a.name, sub: a.aspect })),
      (v) => pickSpec('aspect', v)
    );
    renderSeg(
      els.resOpts,
      state.resOptions.map((r) => {
        const m = RES_META[r] || { label: r, sub: r };
        return { value: r, label: m.label, sub: m.sub };
      }),
      (v) => pickSpec('res', v)
    );
    renderSeg(
      els.fpsOpts,
      FPS_OPTIONS.map((f) => ({ value: f, label: `${f}fps`, sub: f === 60 ? '更顺滑 · 约 2× 时间' : '标准' })),
      (v) => pickSpec('fps', v)
    );
    updateSpecUI();
  }

  function updateSpecUI() {
    const mark = (container, value) => {
      container.querySelectorAll('.seg-btn').forEach((btn) => {
        const on = btn.dataset.value === String(value);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
        btn.setAttribute('aria-disabled', isBusy() ? 'true' : 'false');
      });
    };
    mark(els.aspectOpts, state.aspectId);
    mark(els.resOpts, state.res);
    mark(els.fpsOpts, state.fps);
    updateSpecHint();
  }

  function updateSpecHint() {
    const a = aspectById(state.aspectId);
    const [w, h] = currentSize();
    const base = `${a.name} ${a.aspect} · ${w}×${h} · ${state.fps}fps`;
    if (state.phase === 'busy') els.specHint.textContent = `正在按 ${base} 生成…`;
    else if (state.phase === 'previewing') els.specHint.textContent = `正在按 ${base} 刷新预览…`;
    else if (state.phase === 'preview') els.specHint.textContent = `${base} — 改任意一项会即时刷新预览`;
    else if (state.phase === 'done') els.specHint.textContent = `${base} — 改任意一项会先刷新预览`;
    else els.specHint.textContent = base;
  }

  function pickSpec(kind, value) {
    if (isBusy()) {
      flashStatus('正在生成视频，请等完成后再调整画幅 / 分辨率 / 帧率');
      return;
    }
    if (kind === 'aspect') {
      if (value === state.aspectId) return;
      state.aspectId = value;
    } else if (kind === 'res') {
      if (value === state.res) return;
      state.res = value;
    } else {
      const v = Number(value);
      if (v === state.fps) return;
      state.fps = v;
    }
    updateSpecUI();
    renderBgUI();
    afterSettingChange();
    const a = aspectById(state.aspectId);
    const [w, h] = currentSize();
    if (!state.currentFile) flashStatus(`输出规格 — ${a.name} ${a.aspect} · ${w}×${h} · ${state.fps}fps`);
  }

  /** 设置（模板 / 配色 / 字体 / 画幅 / 分辨率 / 帧率 / 封面 / 虚化背景）改动后的统一出口：刷新预览，而不是直接生成 */
  function afterSettingChange() {
    if (isBusy()) {
      state.previewDirty = true;
      flashStatus('正在生成视频，完成后会按新设置刷新预览');
      return;
    }
    if (!state.currentFile) {
      updateSpecHint();
      updateTemplateHint();
      return;
    }
    if (state.phase === 'previewing') {
      state.previewDirty = true;
      updateSpecHint();
      return;
    }
    if (state.preview && state.preview.id) refreshPreview();
    else startPreview(state.currentFile);
  }

  // ---------- 自定义配色 ----------

  /** 当前模板的预设色（hex） */
  function presetColor(field) {
    const t = templateById(state.template);
    return (t && t.colors && t.colors[field]) || '#000000';
  }

  function effectiveColor(field) {
    return state.colors[field] || presetColor(field);
  }

  function colorGroupEl(key) {
    if (key === 'wave') return els.colorWave;
    if (key === 'window') return els.colorWindow;
    return els.colorDesktop;
  }

  function updateColorHint() {
    const n = Object.keys(state.colors).length;
    const name = tplName(state.template);
    if (n > 0) {
      els.colorHint.textContent = `自定义配色 ${n} 项（基于「${name}」）· 改动会刷新预览`;
      els.colorNote.textContent = `已改 ${n} 项颜色；点上方模板会恢复该预设配色`;
      els.colorNote.classList.add('is-custom');
    } else {
      els.colorHint.textContent = '在预设基础上微调波表 / 窗口 / 窗口外背景；点上方模板会重置为该预设配色';
      els.colorNote.textContent = `当前使用「${name}」预设配色`;
      els.colorNote.classList.remove('is-custom');
    }
  }

  function renderColorsUI() {
    for (const group of COLOR_GROUPS) {
      const box = colorGroupEl(group.key);
      if (!box) continue;
      box.textContent = '';
      for (const [field, label] of group.fields) {
        const item = document.createElement('label');
        item.className = 'color-item';
        item.title = `${label}（${effectiveColor(field)}）`;
        const input = document.createElement('input');
        input.type = 'color';
        input.value = effectiveColor(field);
        input.setAttribute('aria-label', `${group.title} · ${label}`);
        input.addEventListener('input', () => onColorInput(field, input.value));
        const span = document.createElement('span');
        span.textContent = label;
        item.append(input, span);
        box.appendChild(item);
      }
    }
    updateColorHint();
  }

  function onColorInput(field, value) {
    const v = String(value || '').toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(v)) return;
    state.colors[field] = v;
    updateColorHint();
    scheduleColorApply();
  }

  function scheduleColorApply() {
    if (state.colorApplyTimer) clearTimeout(state.colorApplyTimer);
    state.colorApplyTimer = setTimeout(() => {
      state.colorApplyTimer = null;
      if (!state.currentFile) {
        flashStatus('配色已更新 — 拖入音频即生效');
        return;
      }
      if (isBusy()) {
        state.previewDirty = true;
        flashStatus('正在生成视频，完成后会按新配色刷新预览');
        return;
      }
      if (state.phase === 'previewing') {
        state.previewDirty = true;
        updateSpecHint();
        return;
      }
      setStatusbar('配色已更新 — 正在刷新预览…', true);
      afterSettingChange();
    }, 420);
  }

  function resetColors() {
    if (isBusy()) {
      flashStatus('正在生成视频，完成后可调整配色');
      return;
    }
    const had = Object.keys(state.colors).length > 0;
    state.colors = {};
    if (state.colorApplyTimer) {
      clearTimeout(state.colorApplyTimer);
      state.colorApplyTimer = null;
    }
    renderColorsUI();
    if (!had) return;
    if (state.currentFile) {
      setStatusbar('已恢复预设配色 — 正在刷新预览…', true);
      afterSettingChange();
    } else {
      flashStatus('已恢复预设配色');
    }
  }

  // ---------- 标题字体 ----------

  function renderFontUI() {
    els.titleFontSelect.textContent = '';
    for (const f of state.titleFonts) {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.name;
      els.titleFontSelect.appendChild(opt);
    }
    els.titleFontSelect.value = state.titleFont;
    updateFontHint();
  }

  function updateFontHint() {
    const f = state.titleFonts.find((x) => x.id === state.titleFont) || state.titleFonts[0];
    els.fontDesc.textContent = f ? `${f.name} — ${f.desc}` : '';
    if (state.phase === 'busy') els.fontHint.textContent = `正在生成视频，完成后会按「${f ? f.name : ''}」刷新预览`;
    else if (state.phase === 'previewing' || state.phase === 'preview') els.fontHint.textContent = `当前：${f ? f.name : ''} · 切换字体会即时刷新预览`;
    else els.fontHint.textContent = `当前：${f ? f.name : ''} · 默认与窗口标题栏小字同款`;
  }

  function onTitleFontChange() {
    const value = els.titleFontSelect.value;
    if (value === state.titleFont) return;
    if (isBusy()) {
      els.titleFontSelect.value = state.titleFont;
      flashStatus('正在生成视频，请等完成后再切换标题字体');
      return;
    }
    state.titleFont = value;
    updateFontHint();
    afterSettingChange();
  }

  // ---------- 封面画面 ----------

  function updateCoverHint() {
    const fx = state.coverFx;
    const customMode = state.coverMode !== COVER_MODE_DEFAULT;
    if (customMode || isCustomCoverFx(fx)) {
      const parts = [];
      if (customMode) parts.push(`旋转 ${coverModeLabel(state.coverMode)}`);
      if (Math.abs(fx.bright - 1) > 1e-6) parts.push(`亮 ${Math.round(fx.bright * 100)}%`);
      if (Math.abs(fx.contrast - 1) > 1e-6) parts.push(`对比 ${Math.round(fx.contrast * 100)}%`);
      if (Math.abs(fx.sat - 1) > 1e-6) parts.push(`饱和 ${Math.round(fx.sat * 100)}%`);
      if (Math.abs(fx.scale - 1) > 1e-6) parts.push(`尺寸 ${Math.round(fx.scale * 100)}%`);
      if (Math.round(Number(fx.res) || 100) !== 100) parts.push(`分辨率 ${Math.round(Number(fx.res))}%`);
      parts.push(`清晰 ${coverQLabel(fx.q)}`);
      if (state.phase === 'busy') els.coverHint.textContent = `封面 ${parts.join(' · ')} · 完成后会按新参数刷新预览`;
      else els.coverHint.textContent = `封面 ${parts.join(' · ')} · 改动会刷新预览`;
    } else {
      els.coverHint.textContent = '调节 3D 封面的旋转模式 / 亮度 / 对比度 / 饱和度 / 尺寸 / 分辨率 / 清晰度；改动会刷新预览';
    }
  }

  function renderCoverModeUI() {
    const mode = state.coverMode === 'float' ? 'float' : COVER_MODE_DEFAULT;
    for (const btn of els.coverMode.querySelectorAll('.mode-btn')) {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
    els.coverModeDesc.textContent = coverModeOpt(mode).desc;
  }

  function onCoverModeClick(ev) {
    const btn = ev.target.closest('.mode-btn');
    if (!btn || !btn.dataset.mode || btn.dataset.mode === state.coverMode) return;
    state.coverMode = btn.dataset.mode;
    renderCoverModeUI();
    updateCoverHint();
    scheduleCoverApply();
  }

  function renderCoverUI() {
    const fx = state.coverFx;
    els.coverBright.value = String(Math.round(fx.bright * 100));
    els.coverContrast.value = String(Math.round(fx.contrast * 100));
    els.coverSat.value = String(Math.round(fx.sat * 100));
    els.coverScale.value = String(Math.round(fx.scale * 100));
    els.coverRes.value = String(Math.round(Number(fx.res) || 100));
    els.coverQ.value = String(Math.round(Number(fx.q) || 0));
    els.coverBrightVal.textContent = `${Math.round(fx.bright * 100)}%`;
    els.coverContrastVal.textContent = `${Math.round(fx.contrast * 100)}%`;
    els.coverSatVal.textContent = `${Math.round(fx.sat * 100)}%`;
    els.coverScaleVal.textContent = `${Math.round(fx.scale * 100)}%`;
    els.coverResVal.textContent = `${Math.round(Number(fx.res) || 100)}%`;
    els.coverQVal.textContent = coverQLabel(fx.q);
    renderCoverModeUI();
    updateCoverHint();
  }

  function onCoverSliderInput() {
    state.coverFx = {
      bright: Number(els.coverBright.value) / 100,
      contrast: Number(els.coverContrast.value) / 100,
      sat: Number(els.coverSat.value) / 100,
      scale: Number(els.coverScale.value) / 100,
      res: Number(els.coverRes.value),
      q: Number(els.coverQ.value),
    };
    renderCoverUI();
    scheduleCoverApply();
  }

  function scheduleCoverApply() {
    if (state.coverApplyTimer) clearTimeout(state.coverApplyTimer);
    state.coverApplyTimer = setTimeout(() => {
      state.coverApplyTimer = null;
      if (!state.currentFile) {
        flashStatus('封面参数已更新 — 拖入音频即生效');
        return;
      }
      if (isBusy()) {
        state.previewDirty = true;
        flashStatus('正在生成视频，完成后会按新封面参数刷新预览');
        return;
      }
      if (state.phase === 'previewing') {
        state.previewDirty = true;
        updateSpecHint();
        return;
      }
      setStatusbar('封面参数已更新 — 正在刷新预览…', true);
      afterSettingChange();
    }, 420);
  }

  function resetCoverParams() {
    if (isBusy()) {
      flashStatus('正在生成视频，完成后可调整封面参数');
      return;
    }
    const had = isCustomCoverFx(state.coverFx) || state.coverMode !== COVER_MODE_DEFAULT;
    state.coverFx = { ...COVER_DEFAULTS };
    state.coverMode = COVER_MODE_DEFAULT;
    if (state.coverApplyTimer) {
      clearTimeout(state.coverApplyTimer);
      state.coverApplyTimer = null;
    }
    renderCoverUI();
    if (!had) return;
    if (state.currentFile) {
      setStatusbar('已恢复默认封面参数 — 正在刷新预览…', true);
      afterSettingChange();
    } else {
      flashStatus('已恢复默认封面参数');
    }
  }

  // ---------- 窗口虚化背景 ----------

  function extOf(name) {
    const m = /\.([^.]+)$/.exec(String(name || ''));
    return (m ? m[1] : '').toLowerCase();
  }

  function isAudioExt(ext) {
    return AUDIO_EXTS.includes(ext);
  }

  function isImageExt(ext) {
    return IMAGE_EXTS.includes(ext);
  }

  function validateImageFile(file) {
    const name = file.name || '未命名图片';
    const ext = extOf(name);
    if (!isImageExt(ext)) {
      const shown = ext ? `.${ext}` : '无扩展名';
      return `不支持的文件类型（${shown}）：背景图只接受 PNG / JPG / WebP / BMP / GIF。`;
    }
    if (file.size === 0) return `「${name}」是空文件（0 字节），请换一张图片。`;
    if (file.size > MAX_BG_BYTES) {
      return `背景图超过 20 MB 上限（当前 ${fmtBytes(file.size)}），请压缩或换一张图片。`;
    }
    return null;
  }

  /** 缩略图里的实时虚化预览（和服务端画面同一套参数：模糊 / 压暗 / 饱和度） */
  function updateBgThumbFilter() {
    const img = els.bgThumb.querySelector('img');
    if (!img) return;
    const { blur, dim, sat } = state.bg;
    const b = (blur * 0.12).toFixed(2);
    img.style.filter = `blur(${b}px) saturate(${sat}%) brightness(${(1 - dim).toFixed(2)})`;
    img.style.transform = `scale(${(1 + blur / 60).toFixed(3)})`;
  }

  function syncBgThumb() {
    const url = state.bg.previewUrl || '';
    if (els.bgThumb.dataset.url !== url) {
      els.bgThumb.dataset.url = url;
      els.bgThumb.textContent = '';
      if (url) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = url;
        els.bgThumb.appendChild(img);
      } else {
        const ph = document.createElement('span');
        ph.className = 'bg-thumb-empty';
        ph.textContent = 'IMG';
        els.bgThumb.appendChild(ph);
      }
    }
    updateBgThumbFilter();
  }

  function updateBgHint() {
    const bg = state.bg;
    let text;
    let isError = false;
    const pct = Math.round(bg.dim * 100);
    const params = `虚化 ${Math.round(bg.blur)} · 压暗 ${pct}% · 饱和 ${Math.round(bg.sat)}% · 分辨率 ${Math.round(Number(bg.res) || 100)}%`;
    if (bg.uploading) {
      text = '正在上传背景图…';
    } else if (bg.error) {
      text = bg.error;
      isError = true;
    } else if (state.bgNotice) {
      text = state.bgNotice;
      isError = true;
    } else if (bg.id) {
      if (isBusy()) text = `已设置背景「${bg.name}」· ${params}`;
      else if (state.currentFile) text = `已设置背景「${bg.name}」· 调整滑杆会刷新预览`;
      else text = `已设置背景「${bg.name}」· 拖入音频即生效`;
    } else if (bg.previewUrl) {
      text = '背景图尚未就绪，请稍候或重新选择';
    } else {
      text = '可选 —— 拖入或选择一张图片，铺在视频窗口内做虚化底图';
    }
    els.bgHint.textContent = text;
    els.bgHint.classList.toggle('is-error', isError);
  }

  function renderBgUI() {
    const bg = state.bg;
    const hasPreview = !!bg.previewUrl;
    syncBgThumb();
    els.bgBlur.value = String(Math.round(bg.blur));
    els.bgDim.value = String(Math.round(bg.dim * 100));
    els.bgSat.value = String(Math.round(bg.sat));
    els.bgRes.value = String(Math.round(Number(bg.res) || 100));
    els.bgQ.value = String(Math.round(Number(bg.q) || 0));
    els.bgBlurVal.textContent = String(Math.round(bg.blur));
    els.bgDimVal.textContent = `${Math.round(bg.dim * 100)}%`;
    els.bgSatVal.textContent = `${Math.round(bg.sat)}%`;
    els.bgResVal.textContent = `${Math.round(Number(bg.res) || 100)}%`;
    els.bgQVal.textContent = clarityLabel(bg.q);
    els.bgBlur.disabled = !hasPreview;
    els.bgDim.disabled = !hasPreview;
    els.bgSat.disabled = !hasPreview;
    els.bgRes.disabled = !hasPreview;
    els.bgQ.disabled = !hasPreview;
    els.bgDefaults.disabled = !hasPreview;
    els.bgRemove.hidden = !hasPreview;
    els.bgDropzone.classList.toggle('has-bg', hasPreview);
    els.bgDropzone.classList.toggle('is-uploading', !!bg.uploading);
    els.bgDropTitle.textContent = hasPreview ? bg.name : '拖入图片 / 点击选择';
    if (hasPreview) {
      const qPart = Math.round(Number(bg.q) || 0) !== 0 ? ` · 清晰 ${clarityLabel(bg.q)}` : '';
      els.bgDropSub.textContent = bg.uploading
        ? '正在上传背景图…'
        : bg.id
          ? `虚化 ${Math.round(bg.blur)} · 压暗 ${Math.round(bg.dim * 100)}% · 饱和 ${Math.round(bg.sat)}% · 分辨率 ${Math.round(Number(bg.res) || 100)}%${qPart}`
          : '背景图未就绪，点击重新选择';
    } else {
      els.bgDropSub.textContent = 'PNG · JPG · WebP · BMP · GIF · 最大 20 MB';
    }
    updateBgHint();
    updateFontHint();
    updateCoverHint();
  }

  function revokeBgPreview() {
    if (state.bg.previewUrl) {
      try {
        URL.revokeObjectURL(state.bg.previewUrl);
      } catch {}
    }
    state.bg.previewUrl = null;
  }

  function uploadBackground(file) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/backgrounds', true);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {}
        if ((xhr.status === 200 || xhr.status === 201) && data && data.background && data.background.id) {
          resolve(data.background);
        } else if (xhr.status === 0) {
          reject(new Error('无法连接到本地生成服务，请确认启动页面的命令窗口仍在运行后重试。'));
        } else {
          reject(new Error((data && data.error) || `背景图上传失败（HTTP ${xhr.status}），请换一张图片。`));
        }
      };
      xhr.onerror = () => reject(new Error('无法连接到本地生成服务，请确认启动页面的命令窗口仍在运行后重试。'));
      try {
        xhr.send(file);
      } catch {
        reject(new Error('无法读取这张图片，请重新选择。'));
      }
    });
  }

  /**
   * 接受一张背景图：本地预览立即显示 → 上传到服务端换 bg id → 有当前音频时自动重新生成。
   * autoRegenerate=false 用于「音频 + 图片同时拖入」：先备好背景，再由调用方只启动一次生成。
   */
  async function setBackgroundFromFile(file, { autoRegenerate = true } = {}) {
    revokeBgPreview();
    state.bg.file = file;
    state.bg.name = file.name || '背景图';
    state.bg.previewUrl = URL.createObjectURL(file);
    state.bg.id = null;
    state.bg.uploading = true;
    state.bg.error = '';
    state.bgDirty = false;
    state.bgNotice = '';
    if (state.bgApplyTimer) {
      clearTimeout(state.bgApplyTimer);
      state.bgApplyTimer = null;
    }
    renderBgUI();
    setStatusbar(`正在上传背景图 — ${state.bg.name}`, true);
    let ok = false;
    try {
      const meta = await uploadBackground(file);
      if (state.bg.file !== file) return false;
      state.bg.id = meta.id;
      state.bg.uploading = false;
      state.bg.error = '';
      ok = true;
      renderBgUI();
      flashStatus(`背景图已就绪 — ${state.bg.name}`);
    } catch (err) {
      if (state.bg.file !== file) return false;
      state.bg.uploading = false;
      state.bg.error = err.message || '背景图上传失败，请换一张图片。';
      renderBgUI();
      setStatusbar(`背景图上传失败 — ${state.bg.error}`);
      return false;
    }
    if (!autoRegenerate) return ok;
    if (state.currentFile) {
      afterSettingChange();
    } else {
      setStatusbar(`背景已就绪 — 虚化 ${Math.round(state.bg.blur)} · 压暗 ${Math.round(state.bg.dim * 100)}% · 饱和 ${Math.round(state.bg.sat)}% · 分辨率 ${Math.round(Number(state.bg.res) || 100)}%`);
    }
    return ok;
  }

  /** 校验类错误：在背景面板里临时显示几秒（不破坏已有的合法背景） */
  function rejectBackground(message) {
    state.bgNotice = message;
    renderBgUI();
    flashStatus(message);
    if (state.bgNoticeTimer) clearTimeout(state.bgNoticeTimer);
    state.bgNoticeTimer = setTimeout(() => {
      state.bgNoticeTimer = null;
      state.bgNotice = '';
      renderBgUI();
    }, 3200);
  }

  function scheduleBgApply() {
    if (state.bgApplyTimer) clearTimeout(state.bgApplyTimer);
    state.bgApplyTimer = setTimeout(() => {
      state.bgApplyTimer = null;
      const bg = state.bg;
      if (!bg.id) return;
      if (!state.currentFile) {
        setStatusbar(`背景设置已保存 — 虚化 ${Math.round(bg.blur)} · 压暗 ${Math.round(bg.dim * 100)}% · 饱和 ${Math.round(bg.sat)}% · 分辨率 ${Math.round(Number(bg.res) || 100)}%${Math.round(Number(bg.q) || 0) ? ` · 清晰 ${clarityLabel(bg.q)}` : ''}`);
        return;
      }
      if (isBusy()) {
        state.bgDirty = true;
        flashStatus('正在生成视频，完成后会按新的虚化设置刷新预览');
        return;
      }
      if (state.phase === 'previewing') {
        state.previewDirty = true;
        updateSpecHint();
        return;
      }
      setStatusbar(`虚化设置已更新 — 正在刷新预览…`, true);
      afterSettingChange();
    }, 450);
  }

  function onBgSliderInput() {
    state.bg.blur = Number(els.bgBlur.value);
    state.bg.dim = Number(els.bgDim.value) / 100;
    state.bg.sat = Number(els.bgSat.value);
    state.bg.res = Number(els.bgRes.value);
    state.bg.q = Number(els.bgQ.value);
    renderBgUI();
    scheduleBgApply();
  }

  function resetBgParams() {
    state.bg.blur = BG_DEFAULTS.blur;
    state.bg.dim = BG_DEFAULTS.dim;
    state.bg.sat = BG_DEFAULTS.sat;
    state.bg.res = BG_DEFAULTS.res;
    state.bg.q = BG_DEFAULTS.q;
    renderBgUI();
    scheduleBgApply();
  }

  /** 只清掉本地 / 服务端的背景状态，不触发预览刷新（配合调用方决定下一步） */
  function resetBgState() {
    revokeBgPreview();
    state.bg.id = null;
    state.bg.file = null;
    state.bg.name = '';
    state.bg.uploading = false;
    state.bg.error = '';
    state.bgDirty = false;
    state.bgNotice = '';
    if (state.bgNoticeTimer) clearTimeout(state.bgNoticeTimer);
    if (state.bgApplyTimer) {
      clearTimeout(state.bgApplyTimer);
      state.bgApplyTimer = null;
    }
    renderBgUI();
  }

  function removeBackground() {
    resetBgState();
    if (state.currentFile) {
      if (isBusy()) {
        state.bgDirty = true;
        flashStatus('正在生成视频，完成后会按无背景刷新预览');
      } else if (state.phase === 'previewing') {
        state.previewDirty = true;
        flashStatus('正在刷新预览，完成后会按无背景再刷新一次');
      } else {
        setStatusbar('已移除背景图 — 正在刷新预览…', true);
        afterSettingChange();
      }
    } else {
      setStatusbar('已移除背景图 — 使用经典灰底');
    }
  }

  // ---------- 拖拽区文案 ----------

  function setDropCopy({ title, subText, showLink, hint }) {
    els.dzTitle.textContent = title;
    els.dzSubText.textContent = subText;
    els.dzLink.hidden = !showLink;
    els.dzHint.textContent = hint;
  }

  function setDropBusy(busy, file) {
    els.dropzone.classList.toggle('is-busy', !!busy);
    els.dropzone.setAttribute('aria-disabled', busy ? 'true' : 'false');
    if (busy && file) {
      setDropCopy({
        title: file.name,
        subText: `正在用「${tplName(state.template)}」模板生成，请稍候…`,
        showLink: false,
        hint: '完成后会自动显示预览与下载入口',
      });
    } else {
      setDropCopy({ title: DROP_TEXT.title, subText: '或', showLink: true, hint: DROP_TEXT.hint });
    }
  }

  // ---------- 生成前预览（关键帧确认） ----------

  function optionHeaders() {
    const fx = state.coverFx;
    const h = {
      'X-Template': state.template,
      'X-Aspect': state.aspectId,
      'X-Res': state.res,
      'X-Fps': String(state.fps),
      'X-Title-Font': state.titleFont,
      'X-Cover-Bright': String(fx.bright),
      'X-Cover-Contrast': String(fx.contrast),
      'X-Cover-Sat': String(fx.sat),
      'X-Cover-Scale': String(fx.scale),
      'X-Cover-Res': String(fx.res === undefined ? 100 : fx.res),
      'X-Cover-Q': String(fx.q === undefined ? 0 : fx.q),
      'X-Cover-Mode': state.coverMode === 'float' ? 'float' : 'flip',
      'X-Colors': JSON.stringify(state.colors || {}),
      'X-Fx': JSON.stringify(state.effects || {}),
      'X-Dynamics': String(state.dynamics === undefined ? 100 : state.dynamics),
    };
    if (state.bg.id) {
      h['X-Background-Id'] = state.bg.id;
      h['X-Bg-Blur'] = String(state.bg.blur);
      h['X-Bg-Dim'] = String(state.bg.dim);
      h['X-Bg-Sat'] = String(state.bg.sat);
      h['X-Bg-Res'] = String(state.bg.res === undefined ? 100 : state.bg.res);
      h['X-Bg-Q'] = String(state.bg.q === undefined ? 0 : state.bg.q);
    } else if (state.currentFile) {
      // 显式声明「无背景」，覆盖预览会话里可能沿用下来的旧背景
      h['X-Background-Id'] = '';
    }
    return h;
  }

  function stopPreviewPolling() {
    if (state.previewPollTimer) clearTimeout(state.previewPollTimer);
    state.previewPollTimer = null;
  }

  function schedulePreviewPoll(ms) {
    stopPreviewPolling();
    state.previewPollTimer = setTimeout(pollPreview, ms);
  }

  function abortPreviewXhr() {
    if (state.previewXhr) {
      const old = state.previewXhr;
      state.previewXhr = null;
      try {
        old.abort();
      } catch {}
    }
  }

  /** 上传音频并创建预览会话：上传进度 → 分析 / 渲染关键帧 → 预览就绪 */
  function startPreview(file) {
    if (isBusy()) return;
    stopPolling();
    stopPreviewPolling();
    abortPreviewXhr();
    stopIdleWave();
    hideVeil();

    state.phase = 'previewing';
    state.previewReqSeq++;
    state.previewDirty = false;
    state.previewPollFailures = 0;
    state.currentFile = file;
    state.preview = null;
    state.confirmIndex = 0;
    setWinTitle(stripExt(file.name));
    clearVideo();
    els.resultPanel.hidden = true;
    els.statusPanel.hidden = true;
    els.statusPanel.classList.remove('is-error');
    els.dropSection.hidden = true;
    els.confirmPanel.hidden = false;
    setDropBusy(false);
    updateTemplateUI();
    updateSpecUI();
    updateTemplateHint();
    renderBgUI();
    renderConfirmUI();
    els.confirmLoadingText.textContent = `正在上传「${file.name}」 0%`;
    setStatusbar('正在上传 — 准备生成预览', true);

    const xhr = new XMLHttpRequest();
    state.previewXhr = xhr;
    const reqId = state.previewReqSeq;
    xhr.open('POST', '/api/previews', true);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    for (const [k, v] of Object.entries(optionHeaders())) xhr.setRequestHeader(k, v);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

    xhr.upload.onprogress = (e) => {
      if (state.previewXhr !== xhr || state.phase !== 'previewing' || reqId !== state.previewReqSeq) return;
      if (e.lengthComputable && e.total > 0) {
        const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
        els.confirmLoadingText.textContent = `正在上传「${file.name}」 ${pct}% · ${fmtBytes(e.loaded)} / ${fmtBytes(e.total)}`;
        setStatusbar(`正在上传 — ${pct}%`, true);
      }
    };

    xhr.onload = () => {
      if (state.previewXhr !== xhr) return;
      state.previewXhr = null;
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 202 && data && data.preview && data.preview.id) {
        state.preview = data.preview;
        if (data.preview.title) setWinTitle(data.preview.title);
        els.confirmLoadingText.textContent = '正在分析音频节奏与波形…';
        setStatusbar('正在生成预览…', true);
        schedulePreviewPoll(80);
        return;
      }
      if (xhr.status === 0) {
        failPreview('无法连接到本地生成服务，请确认启动页面的命令窗口仍在运行后重试。');
        return;
      }
      const msg =
        (data && data.error) ||
        (xhr.status === 413 ? '文件太大了，服务器拒绝了上传。' : `上传失败（HTTP ${xhr.status}），请重试。`);
      failPreview(msg);
    };
    xhr.onerror = () => {
      if (state.previewXhr !== xhr) return;
      state.previewXhr = null;
      failPreview('无法连接到本地生成服务，请确认启动页面的命令窗口仍在运行后重试。');
    };
    xhr.onabort = () => {
      if (state.previewXhr === xhr) state.previewXhr = null;
    };
    try {
      xhr.send(file);
    } catch {
      state.previewXhr = null;
      failPreview('无法读取这个文件，请重新选择后重试。');
    }
  }

  async function pollPreview() {
    state.previewPollTimer = null;
    if (state.phase !== 'previewing') return;
    const id = state.preview && state.preview.id;
    if (!id) return;
    try {
      const res = await fetch(`/api/previews/${id}`, { cache: 'no-store' });
      if (state.phase !== 'previewing' || !state.preview || state.preview.id !== id) return;
      if (res.status === 404) {
        if (state.currentFile) {
          startPreview(state.currentFile);
          return;
        }
        failPreview('预览已失效，请重新拖入音频。');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (state.phase !== 'previewing' || !state.preview || state.preview.id !== id) return;
      state.previewPollFailures = 0;
      const p = data.preview;
      state.preview = p;
      if (p.status === 'ready') {
        finishPreview(p);
        return;
      }
      if (p.status === 'error') {
        failPreview(p.error || '预览生成失败，请调整设置或换一个文件重试。');
        return;
      }
      els.confirmLoadingText.textContent = p.status === 'analyzing' ? '正在分析音频节奏与波形…' : '正在渲染关键帧预览…';
      schedulePreviewPoll(140);
    } catch {
      if (state.phase !== 'previewing') return;
      state.previewPollFailures++;
      if (state.previewPollFailures >= 8) {
        failPreview('与本地生成服务的连接中断，请确认命令窗口仍在运行后重试。');
        return;
      }
      schedulePreviewPoll(500);
    }
  }

  /** 已有预览会话时切换了设置：进入 previewing 并请求服务端只重渲染预览帧 */
  function refreshPreview() {
    const file = state.currentFile;
    if (!file) return;
    if (!state.preview || !state.preview.id) {
      startPreview(file);
      return;
    }
    stopPolling();
    abortPreviewXhr();
    state.phase = 'previewing';
    state.previewDirty = false;
    hideVeil();
    stopIdleWave();
    clearVideo();
    els.resultPanel.hidden = true;
    els.statusPanel.hidden = true;
    els.statusPanel.classList.remove('is-error');
    els.dropSection.hidden = true;
    els.confirmPanel.hidden = false;
    setDropBusy(false);
    updateTemplateUI();
    updateSpecUI();
    updateTemplateHint();
    renderBgUI();
    renderConfirmUI();
    els.confirmLoadingText.textContent = '正在按新设置刷新预览…';
    setStatusbar('正在刷新预览…', true);
    requestPreviewRender();
  }

  function requestPreviewRender() {
    const id = state.preview && state.preview.id;
    if (!id) {
      if (state.currentFile) startPreview(state.currentFile);
      return;
    }
    const reqId = ++state.previewReqSeq;
    fetch(`/api/previews/${id}/render`, { method: 'POST', headers: optionHeaders(), cache: 'no-store' })
      .then(async (res) => {
        if (reqId !== state.previewReqSeq || state.phase !== 'previewing') return;
        let data = null;
        try {
          data = await res.json();
        } catch {}
        if (res.ok && data && data.preview) {
          state.preview = data.preview;
          state.previewPollFailures = 0;
          schedulePreviewPoll(120);
          return;
        }
        const msg = (data && data.error) || `刷新预览失败（HTTP ${res.status}）。`;
        if (res.status === 404 && state.currentFile) {
          startPreview(state.currentFile);
          return;
        }
        // 背景图失效（服务重启过）：自动去掉背景再刷新一次，而不是卡在错误上
        if (res.status === 400 && /背景图已失效/.test(msg) && state.bg.id) {
          resetBgState();
          state.previewDirty = false;
          flashStatus('背景图已失效，已改用无背景重新预览');
          requestPreviewRender();
          return;
        }
        failPreview(msg);
      })
      .catch(() => {
        if (reqId !== state.previewReqSeq || state.phase !== 'previewing') return;
        if (state.currentFile) startPreview(state.currentFile);
        else failPreview('与本地生成服务的连接中断，请确认命令窗口仍在运行后重试。');
      });
  }

  function finishPreview(p) {
    if (state.previewDirty && state.currentFile) {
      state.previewDirty = false;
      state.preview = p;
      state.phase = 'previewing';
      els.confirmLoadingText.textContent = '正在按新设置刷新预览…';
      els.confirmGenerate.disabled = true;
      requestPreviewRender();
      return;
    }
    state.phase = 'preview';
    // 刷新预览时尽量保持用户当前查看的关键帧（如「封面翻面」），没有则回到主画面
    const prevFrames = (state.preview && state.preview.frames) || [];
    const keepLabel = prevFrames[state.confirmIndex] ? prevFrames[state.confirmIndex].label : null;
    state.preview = p;
    setWinTitle(p.title || stripExt(p.fileName || ''));
    const frames = p.frames || [];
    let idx = keepLabel ? frames.findIndex((f) => f.label === keepLabel) : -1;
    if (idx < 0) idx = frames.findIndex((f) => f.label === '主画面');
    if (idx < 0) idx = 0;
    state.confirmIndex = idx;
    renderConfirmUI();
    updateSpecUI();
    updateTemplateUI();
    updateTemplateHint();
    updateBgHint();
    setStatusbar('预览已生成 — 确认画面无误后点「确认并生成视频」');
    try {
      els.confirmPanel.scrollIntoView({ behavior: REDUCED_MOTION ? 'auto' : 'smooth', block: 'nearest' });
    } catch {}
  }

  function failPreview(message) {
    stopPreviewPolling();
    abortPreviewXhr();
    state.phase = 'idle';
    state.previewDirty = false;
    state.errorAction = 'preview';
    els.confirmPanel.hidden = true;
    els.dropSection.hidden = false;
    els.confirmFrame.classList.remove('is-stale');
    els.confirmFrame.removeAttribute('src');
    setDropBusy(false);
    updateTemplateUI();
    updateSpecUI();
    updateTemplateHint();
    renderBgUI();
    showError(message, { retry: !!state.currentFile });
    startIdleWave();
  }

  /** 渲染预览确认面板（大图 + 关键帧缩略图 + 规格；预览刷新中显示加载遮罩） */
  function renderConfirmUI() {
    const p = state.preview;
    const previewing = state.phase === 'previewing';
    const frames = (p && p.frames) || [];
    const ready = !previewing && state.phase === 'preview' && p && p.status === 'ready' && frames.length > 0;
    els.confirmPanel.hidden = !(previewing || state.phase === 'preview');

    // 按当前预览（或所选规格）的真实宽高比设置大图尺寸
    const [w, h] = p && p.width && p.height ? [p.width, p.height] : currentSize();
    const ratio = Math.max(0.3, Math.min(2.4, w / h));
    const maxH = 420;
    els.confirmStage.style.aspectRatio = `${w} / ${h}`;
    els.confirmStage.style.width = `min(100%, ${Math.round(maxH * ratio)}px)`;
    // 缩略图按当前画幅的真实宽高比排布：高度固定 112px，宽度随比例变化（竖屏变窄、横屏变宽）
    els.confirmThumbs.style.setProperty('--thumb-ratio', String((w / h).toFixed(4)));
    els.confirmThumbs.style.setProperty('--thumb-ar', `${w} / ${h}`);
    els.confirmLoading.hidden = ready;
    els.confirmFrame.hidden = !ready;
    if (ready) {
      if (state.confirmIndex >= frames.length || state.confirmIndex < 0) state.confirmIndex = 0;
      const f = frames[state.confirmIndex];
      const url = f.url;
      if (els.confirmFrame.getAttribute('src') !== url) els.confirmFrame.setAttribute('src', url);
      els.confirmFrame.classList.remove('is-stale');
      els.confirmFrame.alt = `${p.title || p.fileName || '音频'} 关键帧预览：${f.label} ${f.time.toFixed(2)} 秒`;
    } else {
      els.confirmFrame.removeAttribute('src');
      if (p && els.confirmLoadingText.textContent.indexOf('上传') !== 0 && els.confirmLoadingText.textContent.indexOf('刷新') < 0) {
        els.confirmLoadingText.textContent = p.status === 'analyzing' ? '正在分析音频节奏与波形…' : '正在渲染关键帧预览…';
      }
    }

    // 歌曲信息与规格
    const songTitle = p ? p.title || stripExt(p.fileName || '') : state.currentFile ? stripExt(state.currentFile.name) : '';
    els.confirmSong.textContent = (p && resultTitle(songTitle, p.artist)) || songTitle || '—';
    const meta = [];
    if (p) {
      meta.push(`${p.width}×${p.height}`);
      meta.push(`${p.fps} fps`);
      meta.push(`${p.aspectName || a11yAspect(p.aspect)} ${p.aspect}`.trim());
      meta.push(`模板 ${p.templateName || tplName(p.template)}`);
      if (p.durationText) meta.push(p.durationText);
      if (p.bpm) meta.push(`${p.bpm} BPM`);
      if (p.background) meta.push(`虚化背景 ${Math.round(p.background.blur)}`);
      if (p.background && p.background.res !== undefined && Math.round(p.background.res) !== 100) meta.push(`背景分辨率 ${Math.round(p.background.res)}%`);
      if (p.background && Math.round(Number(p.background.q) || 0) > 0) meta.push(`背景清晰 ${clarityLabel(p.background.q)}`);
      if (p.titleFont && p.titleFont !== 'caption') meta.push(`字体 ${p.titleFontName || titleFontName(p.titleFont)}`);
      const cs = coverFxSummary(p.coverFx);
      if (cs) meta.push(`封面 ${cs}`);
      if (p.coverMode && p.coverMode !== COVER_MODE_DEFAULT) meta.push(`旋转 ${coverModeLabel(p.coverMode)}`);
      if (p.customColors) meta.push(`自定义配色 ${p.customColors} 项`);
      const es = effectsSummary(p.effects);
      if (es) meta.push(`失真特效 ${es}`);
      if (p.dynamics !== undefined && Math.round(Number(p.dynamics) || 100) !== 100) meta.push(`动态 ${Math.round(Number(p.dynamics))}%`);
    } else {
      const a = aspectById(state.aspectId);
      const [cw, ch] = currentSize();
      meta.push(`${cw}×${ch}`, `${state.fps} fps`, `${a.name} ${a.aspect}`, `模板 ${tplName(state.template)}`);
      if (state.bg.id) meta.push(`虚化背景 ${Math.round(state.bg.blur)}`);
      if (state.titleFont !== 'caption') meta.push(`字体 ${titleFontName(state.titleFont)}`);
      const cs = coverFxSummary(state.coverFx);
      if (cs) meta.push(`封面 ${cs}`);
      if (state.coverMode !== COVER_MODE_DEFAULT) meta.push(`旋转 ${coverModeLabel(state.coverMode)}`);
      const cn = Object.keys(state.colors).length;
      if (cn) meta.push(`自定义配色 ${cn} 项`);
      const es = effectsSummary(state.effects);
      if (es) meta.push(`失真特效 ${es}`);
      if (Math.round(Number(state.dynamics) || 100) !== 100) meta.push(`动态 ${Math.round(Number(state.dynamics))}%`);
    }
    els.confirmMeta.textContent = meta.join(' · ');

    // 关键帧缩略图
    els.confirmThumbs.textContent = '';
    if (ready) {
      frames.forEach((f, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'confirm-thumb';
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', i === state.confirmIndex ? 'true' : 'false');
        btn.setAttribute('aria-label', `查看关键帧：${f.label}（${f.time.toFixed(2)} 秒）`);
        const img = document.createElement('img');
        img.alt = '';
        img.src = f.url;
        const cap = document.createElement('span');
        cap.className = 'confirm-thumb-cap';
        const b = document.createElement('b');
        b.textContent = f.label;
        const small = document.createElement('small');
        small.textContent = `${f.time.toFixed(2)}s`;
        cap.append(b, small);
        btn.append(img, cap);
        btn.addEventListener('click', () => {
          state.confirmIndex = i;
          renderConfirmUI();
        });
        els.confirmThumbs.appendChild(btn);
      });
    }

    els.confirmHint.textContent = previewing
      ? '正在刷新预览…'
      : state.phase === 'preview'
        ? '先确认画面，再点「确认并生成视频」'
        : '先确认画面，再生成视频';
    els.confirmGenerate.disabled = !ready;
    els.confirmReselect.disabled = false;
  }

  function a11yAspect(aspect) {
    const hit = state.aspects.find((a) => a.aspect === aspect);
    return hit ? hit.name : aspect || '';
  }

  function confirmGenerate() {
    if (state.phase !== 'preview' || !state.preview || !state.preview.id || !state.currentFile) return;
    if (els.confirmGenerate.disabled) return;
    startGeneration(state.currentFile);
  }

  // ---------- 状态面板 ----------

  function setStatusProgress({ icon, title, detail, pct = null }) {
    els.statusPanel.hidden = false;
    els.statusPanel.classList.remove('is-error');
    els.statusIcon.textContent = icon;
    els.statusTitle.textContent = title;
    els.statusDetail.textContent = detail || '';
    els.progressWrap.hidden = false;
    els.errorActions.hidden = true;
    if (pct === null) {
      els.progressWrap.classList.add('is-indeterminate');
      els.progressWrap.removeAttribute('aria-valuenow');
      els.progressBar.style.width = '';
    } else {
      els.progressWrap.classList.remove('is-indeterminate');
      const p = Math.max(0, Math.min(100, Math.round(pct)));
      els.progressBar.style.width = `${p}%`;
      els.progressWrap.setAttribute('aria-valuenow', String(p));
    }
  }

  function showError(message, { retry = false } = {}) {
    els.statusPanel.hidden = false;
    els.statusPanel.classList.add('is-error');
    els.statusIcon.textContent = '✕';
    els.statusTitle.textContent = '无法生成视频';
    els.statusDetail.textContent = message;
    els.progressWrap.hidden = true;
    els.progressWrap.classList.remove('is-indeterminate');
    els.errorActions.hidden = false;
    els.errorRetry.hidden = !(retry && state.currentFile);
    els.errorReselect.textContent = retry ? '换一个文件' : '重新选择文件';
    setStatusbar(retry ? '生成失败 — 可点击重试，或换一个文件' : '无法生成 — 请查看上方提示');
    try {
      els.statusPanel.scrollIntoView({ block: 'nearest' });
    } catch {}
  }

  function renderJob(job) {
    if (job.status === 'queued') {
      const ahead = job.queuedAhead || 0;
      setStatusProgress({
        icon: '…',
        title: '排队中…',
        detail: ahead > 0 ? `前面还有 ${ahead} 个任务，马上开始处理「${job.fileName}」。` : `马上开始处理「${job.fileName}」。`,
        pct: null,
      });
      setStatusbar(`排队中 — ${job.fileName}`, true);
    } else if (job.status === 'decoding') {
      setStatusProgress({
        icon: '▶',
        title: '正在解码音频…',
        detail: `读取并分析「${job.fileName}」的节奏与波形。`,
        pct: null,
      });
      setStatusbar(`正在解码 — ${job.fileName}`, true);
    } else if (job.status === 'rendering') {
      const pct = Math.round(job.progress || 0);
      const time = job.duration > 0 ? ` · ${fmtTime(job.t)} / ${fmtTime(job.duration)}` : '';
      const eta = job.etaSec != null && job.etaSec > 0.5 ? ` · 预计还需 ${fmtTime(job.etaSec)}` : '';
      setStatusProgress({
        icon: '▶',
        title: `正在生成视频 ${pct}%`,
        detail: `使用「${tplName(job.template)}」模板${time}${eta}`,
        pct,
      });
      setStatusbar(`正在生成 — ${pct}%`, true);
    }
  }

  // ---------- 生成流程 ----------

  function showUploadStatus(pct, loaded, total, name) {
    setStatusProgress({
      icon: '↑',
      title: `正在上传「${name}」`,
      detail: `${pct}% · ${fmtBytes(loaded)} / ${fmtBytes(total)}`,
      pct,
    });
    setStatusbar(`正在上传 — ${pct}%`, true);
  }

  function stopPolling() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  function schedulePoll(ms) {
    stopPolling();
    state.pollTimer = setTimeout(pollJob, ms);
  }

  async function pollJob() {
    state.pollTimer = null;
    if (!state.jobId || state.phase !== 'busy') return;
    const jobId = state.jobId;
    try {
      const res = await fetch(`/api/jobs/${jobId}`, { cache: 'no-store' });
      if (jobId !== state.jobId || state.phase !== 'busy') return;
      if (res.status === 404) {
        failGeneration('任务已失效或服务已重启，请重新生成。', { retry: true });
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (jobId !== state.jobId || state.phase !== 'busy') return;
      state.pollFailures = 0;
      const job = data.job;
      if (job.status === 'done') {
        finishJob(job);
        return;
      }
      if (job.status === 'error') {
        failGeneration(job.error || '生成失败，请换一个文件重试。', { retry: true });
        return;
      }
      renderJob(job);
      schedulePoll(280);
    } catch {
      if (jobId !== state.jobId) return;
      state.pollFailures++;
      if (state.pollFailures >= 8) {
        failGeneration('与本地生成服务的连接中断，请确认命令窗口仍在运行后重试。', { retry: true });
        return;
      }
      schedulePoll(600);
    }
  }

  function startGeneration(file) {
    if (isBusy()) return;
    if (!state.preview || !state.preview.id) {
      // 没有可复用的预览会话（极少见）：回到预览流程，先出预览再确认
      startPreview(file);
      return;
    }
    stopPolling();
    stopPreviewPolling();
    abortPreviewXhr();
    if (state.xhr) {
      const old = state.xhr;
      state.xhr = null;
      try {
        old.abort();
      } catch {}
    }
    stopIdleWave();
    hideVeil();

    state.phase = 'busy';
    state.jobId = null;
    state.pollFailures = 0;
    state.currentFile = file;
    state.bgDirty = false;
    // 窗口标题跟随预览里的歌曲信息（没有则文件名）
    setWinTitle((state.preview && state.preview.title) || stripExt(file.name));
    clearVideo();
    els.resultPanel.hidden = true;
    els.confirmPanel.hidden = true;
    els.dropSection.hidden = true;
    els.statusPanel.hidden = false;
    setDropBusy(false);
    updateTemplateUI();
    updateSpecUI();
    updateTemplateHint();
    renderBgUI();
    const a = aspectById(state.aspectId);
    const [sw, sh] = currentSize();
    setStatusProgress({
      icon: '▶',
      title: '正在提交生成任务…',
      detail: `按「${tplName(state.template)}」· ${a.name} ${a.aspect} · ${sw}×${sh} · ${state.fps}fps 生成「${file.name}」。`,
      pct: null,
    });
    setStatusbar('已确认预览 — 正在生成视频…', true);

    const xhr = new XMLHttpRequest();
    state.xhr = xhr;
    xhr.open('POST', '/api/jobs', true);
    xhr.setRequestHeader('X-Preview-Id', state.preview.id);
    for (const [k, v] of Object.entries(optionHeaders())) xhr.setRequestHeader(k, v);

    xhr.onload = () => {
      if (state.xhr !== xhr) return;
      state.xhr = null;
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 202 && data && data.job && data.job.id) {
        state.jobId = data.job.id;
        if (data.job.title) setWinTitle(data.job.title);
        renderJob(data.job);
        schedulePoll(100);
        return;
      }
      if (xhr.status === 0) {
        failGeneration('无法连接到本地生成服务，请确认启动页面的命令窗口仍在运行后重试。', { retry: true });
        return;
      }
      const msg = (data && data.error) || `提交生成任务失败（HTTP ${xhr.status}），请重试。`;
      // 预览会话失效（例如服务重启）：自动重新上传音频生成预览，让用户再确认一次
      if ((xhr.status === 400 || xhr.status === 404) && /预览/.test(msg) && state.currentFile) {
        flashStatus(msg);
        startPreview(state.currentFile);
        return;
      }
      failGeneration(msg, { retry: xhr.status >= 500 || xhr.status === 409 });
    };

    xhr.onerror = () => {
      if (state.xhr !== xhr) return;
      state.xhr = null;
      failGeneration('无法连接到本地生成服务，请确认启动页面的命令窗口仍在运行后重试。', { retry: true });
    };

    xhr.onabort = () => {
      if (state.xhr === xhr) state.xhr = null;
    };

    try {
      xhr.send();
    } catch {
      state.xhr = null;
      failGeneration('无法提交生成任务，请重试。', { retry: true });
    }
  }

  function failGeneration(message, { retry = false } = {}) {
    stopPolling();
    if (state.xhr) {
      const old = state.xhr;
      state.xhr = null;
      try {
        old.abort();
      } catch {}
    }
    state.phase = 'idle';
    state.jobId = null;
    state.bgDirty = false;
    state.errorAction = 'generate';
    if (!retry) state.currentFile = null;
    els.confirmPanel.hidden = true;
    setDropBusy(false);
    updateTemplateUI();
    updateSpecUI();
    updateTemplateHint();
    renderBgUI();
    showError(message, { retry: !!retry && !!state.currentFile });
    startIdleWave();
  }

  function finishJob(job) {
    stopPolling();
    const r = job.result;
    if (!r) {
      failGeneration('生成结果缺失，请重新生成。', { retry: true });
      return;
    }
    state.phase = 'done';
    state.jobId = job.id;
    stopIdleWave();
    hideVeil();

    els.statusPanel.hidden = true;
    els.statusPanel.classList.remove('is-error');
    els.dropSection.hidden = true;
    setDropBusy(false);

    // 标题区域与左上角窗口标题：优先用音频元数据里的标题（视频内歌名 / 窗口标题 / 结果区一致）
    const finalTitle = r.title || job.title || stripExt(job.fileName);
    setWinTitle(finalTitle);
    els.resultFile.textContent = resultTitle(finalTitle, r.artist) || job.fileName;
    const aspectTag = r.aspectName ? ` · ${r.aspectName} ${r.aspect}` : '';
    els.resultTpl.textContent = `模板 · ${r.templateName || tplName(job.template)}${aspectTag}`;

    // 结果播放器按成片真实宽高比展示（竖屏 9:16 不再套在 16:9 框里留黑边）
    const vr = Math.max(0.3, Math.min(2.4, (r.width || 16) / (r.height || 9)));
    els.videoFrame.style.aspectRatio = `${r.width} / ${r.height}`;
    els.videoFrame.style.width = `min(100%, ${Math.round(440 * vr)}px)`;
    els.preview.pause();
    els.preview.removeAttribute('src');
    if (r.posterUrl) els.preview.setAttribute('poster', r.posterUrl);
    else els.preview.removeAttribute('poster');
    els.preview.src = r.videoUrl;
    try {
      els.preview.load();
    } catch {}
    els.playCover.hidden = false;

    const meta = [r.durationText || fmtTime(r.duration), `${r.width}×${r.height}`, `${r.fps} fps`, fmtBytes(r.size)];
    if (r.bpm) meta.push(`${r.bpm} BPM`);
    if (r.background && r.background.applied) meta.push(`虚化背景 ${Math.round(r.background.blur)}`);
    if (r.background && r.background.res !== undefined && Math.round(r.background.res) !== 100) meta.push(`背景分辨率 ${Math.round(r.background.res)}%`);
    if (r.background && Math.round(Number(r.background.q) || 0) > 0) meta.push(`背景清晰 ${clarityLabel(r.background.q)}`);
    if (r.titleFont && r.titleFont !== 'caption') meta.push(`字体 ${r.titleFontName || titleFontName(r.titleFont)}`);
    const rCoverFx = coverFxSummary(r.coverFx);
    if (rCoverFx) meta.push(`封面 ${rCoverFx}`);
    if (r.coverMode && r.coverMode !== COVER_MODE_DEFAULT) meta.push(`旋转 ${coverModeLabel(r.coverMode)}`);
    if (r.customColors) meta.push(`自定义配色 ${r.customColors} 项`);
    const rFx = effectsSummary(r.effects);
    if (rFx) meta.push(`失真特效 ${rFx}`);
    if (r.dynamics !== undefined && Math.round(Number(r.dynamics) || 100) !== 100) meta.push(`动态 ${Math.round(Number(r.dynamics))}%`);
    els.resultMeta.textContent = '';
    for (const item of meta) {
      const li = document.createElement('li');
      li.textContent = item;
      els.resultMeta.appendChild(li);
    }

    els.downloadBtn.href = r.downloadUrl;
    els.downloadBtn.setAttribute('download', r.fileName || 'rhythm-scope.mp4');

    els.resultPanel.hidden = false;
    updateTemplateUI();
    updateTemplateHint();
    updateSpecUI();
    renderBgUI();
    setStatusbar('生成完成 — 可直接预览或下载 MP4');
    // 生成期间又改了背景设置 / 拖入了背景图：按最新设置刷新预览（而不是直接再生成一版）
    if ((state.bgDirty || state.previewDirty) && state.currentFile) {
      state.bgDirty = false;
      state.previewDirty = false;
      refreshPreview();
      return;
    }
    try {
      els.resultPanel.scrollIntoView({ behavior: REDUCED_MOTION ? 'auto' : 'smooth', block: 'nearest' });
    } catch {}
  }

  function clearVideo() {
    try {
      els.preview.pause();
    } catch {}
    els.videoFrame.style.aspectRatio = '16 / 9';
    els.videoFrame.style.width = '';
    els.preview.removeAttribute('src');
    els.preview.removeAttribute('poster');
    try {
      els.preview.load();
    } catch {}
    els.playCover.hidden = false;
    els.downloadBtn.href = '#';
    els.resultMeta.textContent = '';
  }

  function enterIdleShell() {
    stopPolling();
    stopPreviewPolling();
    abortPreviewXhr();
    state.previewReqSeq++;
    if (state.xhr) {
      const old = state.xhr;
      state.xhr = null;
      try {
        old.abort();
      } catch {}
    }
    state.phase = 'idle';
    state.jobId = null;
    state.pollFailures = 0;
    state.previewPollFailures = 0;
    state.preview = null;
    state.previewDirty = false;
    state.confirmIndex = 0;
    // 回到初始状态：窗口标题恢复默认，等下一首歌再更新
    setWinTitle('');
    clearVideo();
    els.confirmPanel.hidden = true;
    els.confirmThumbs.textContent = '';
    els.confirmFrame.removeAttribute('src');
    els.confirmFrame.classList.remove('is-stale');
    els.resultPanel.hidden = true;
    els.statusPanel.hidden = true;
    els.statusPanel.classList.remove('is-error');
    els.dropSection.hidden = false;
    els.fileInput.value = '';
    setDropBusy(false);
    updateSpecUI();
    renderBgUI();
    hideVeil();
    startIdleWave();
  }

  function resetAll({ clearFile = true, openPicker = false } = {}) {
    enterIdleShell();
    if (clearFile) state.currentFile = null;
    updateTemplateUI();
    updateTemplateHint();
    updateSpecUI();
    renderBgUI();
    setStatusbar(state.bg.id ? '就绪 — 等待拖入音频（虚化背景保留）' : '就绪 — 等待拖入音频');
    if (openPicker) {
      els.fileInput.click();
    } else {
      try {
        els.dropzone.focus({ preventScroll: true });
      } catch {}
    }
  }

  function rejectWith(message) {
    updateTemplateUI();
    updateTemplateHint();
    updateSpecUI();
    renderBgUI();
    showError(message, { retry: false });
    startIdleWave();
  }

  function validateFile(file) {
    const name = file.name || '未命名文件';
    const ext = extOf(name);
    if (!isAudioExt(ext)) {
      const shown = ext ? `.${ext}` : '无扩展名';
      return `不支持的文件类型（${shown}）：这里只接受 MP3 / WAV / FLAC 音频文件。`;
    }
    if (file.size === 0) return `「${name}」是空文件（0 字节），请换一个文件。`;
    if (file.size > MAX_UPLOAD_BYTES) {
      return `文件超过 200 MB 上限（当前 ${fmtBytes(file.size)}），请压缩或裁剪后再试。`;
    }
    return null;
  }

  /**
   * 统一处理拖入 / 选择的文件：
   *   音频（MP3 / WAV / FLAC）→ 上传并生成关键帧预览（确认后再生成视频）；
   *   图片（PNG / JPG / WebP / BMP / GIF）→ 设为窗口虚化背景并刷新预览；
   *   一次同时拖入一个音频 + 一张图片 → 先把背景传好，再只生成一次预览。
   */
  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (isBusy()) {
      flashStatus('正在生成中，完成后可继续拖入下一个文件或图片');
      return;
    }
    const audios = [];
    const images = [];
    const others = [];
    for (const f of files) {
      const ext = extOf(f.name);
      if (isAudioExt(ext)) audios.push(f);
      else if (isImageExt(ext)) images.push(f);
      else others.push(f);
    }
    const rejectFresh = (message) => {
      // 和旧行为一致：拖入无效文件时回到初始壳子并清掉上一首，避免旧结果与报错叠在一起
      enterIdleShell();
      state.currentFile = null;
      rejectWith(message);
    };
    if (others.length) {
      const shown = others.map((f) => (extOf(f.name) ? `.${extOf(f.name)}` : '无扩展名')).join('、');
      rejectFresh(`不支持的文件类型（${shown}）：这里接受 MP3 / WAV / FLAC 音频，或 PNG / JPG / WebP / BMP / GIF 图片。`);
      return;
    }
    if (audios.length > 1) {
      rejectFresh(`一次只能生成一个视频，你一次拖入了 ${audios.length} 个音频文件。请只保留一个 MP3 / WAV / FLAC 再拖入。`);
      return;
    }
    if (images.length > 1) {
      rejectFresh(`一次只能设置一张背景图，你一次拖入了 ${images.length} 张图片。请只保留一张再拖入。`);
      return;
    }

    const audio = audios[0] || null;
    const image = images[0] || null;

    if (audio) {
      const problem = validateFile(audio);
      if (problem) {
        rejectFresh(problem);
        return;
      }
      let imgProblem = null;
      if (image) imgProblem = validateImageFile(image);
      enterIdleShell();
      state.currentFile = audio;
      if (image && !imgProblem) {
        // 背景先上传（失败也会保留本地预览与错误提示），再启动唯一的一次预览
        await setBackgroundFromFile(image, { autoRegenerate: false });
      }
      startPreview(audio);
      if (imgProblem) flashStatus(`背景图未使用：${imgProblem}`);
      return;
    }

    if (image) {
      const problem = validateImageFile(image);
      if (problem) {
        rejectBackground(problem);
        return;
      }
      await setBackgroundFromFile(image);
    }
  }

  // ---------- 拖拽事件 ----------

  let dragDepth = 0;

  function hasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    return Array.from(dt.types || []).includes('Files');
  }

  function showVeil() {
    els.dropVeil.hidden = false;
    els.dropzone.classList.add('is-drag');
  }

  function hideVeil() {
    dragDepth = 0;
    els.dropVeil.hidden = true;
    els.dropzone.classList.remove('is-drag');
  }

  function bindEvents() {
    els.dropzone.addEventListener('click', () => {
      if (isBusy()) {
        flashStatus('正在生成中，完成后可继续拖入下一个文件或图片');
        return;
      }
      els.fileInput.click();
    });

    els.dropzone.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (isBusy()) {
        flashStatus('正在生成中，请稍候…');
        return;
      }
      els.fileInput.click();
    });

    els.fileInput.addEventListener('change', () => {
      const files = els.fileInput.files ? Array.from(els.fileInput.files) : [];
      els.fileInput.value = '';
      if (files.length) handleFiles(files);
    });

    // 背景图：点击 / 键盘选择
    els.bgDropzone.addEventListener('click', () => {
      if (isBusy()) {
        flashStatus('正在生成中，完成后可再更换背景图');
        return;
      }
      els.bgInput.click();
    });

    els.bgDropzone.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (isBusy()) {
        flashStatus('正在生成中，请稍候…');
        return;
      }
      els.bgInput.click();
    });

    els.bgInput.addEventListener('change', () => {
      const files = els.bgInput.files ? Array.from(els.bgInput.files) : [];
      els.bgInput.value = '';
      if (!files.length) return;
      if (isBusy()) {
        flashStatus('正在生成中，完成后可再更换背景图');
        return;
      }
      const file = files[0];
      const problem = validateImageFile(file);
      if (problem) {
        rejectBackground(problem);
        return;
      }
      setBackgroundFromFile(file);
    });

    for (const slider of [els.bgBlur, els.bgDim, els.bgSat, els.bgRes, els.bgQ]) {
      slider.addEventListener('input', onBgSliderInput);
    }
    els.bgDefaults.addEventListener('click', resetBgParams);
    els.bgRemove.addEventListener('click', removeBackground);

    // 自定义配色 / 标题字体 / 封面画面 / 失真特效
    els.colorReset.addEventListener('click', resetColors);
    els.titleFontSelect.addEventListener('change', onTitleFontChange);
    for (const slider of [els.coverBright, els.coverContrast, els.coverSat, els.coverScale, els.coverRes, els.coverQ]) {
      slider.addEventListener('input', onCoverSliderInput);
    }
    els.coverDefaults.addEventListener('click', resetCoverParams);
    els.coverMode.addEventListener('click', onCoverModeClick);
    els.fxGrid.addEventListener('change', onFxChange);
    els.fxAll.addEventListener('click', enableAllFx);
    els.fxDynamics.addEventListener('input', onFxDynamicsInput);

    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      if (!isBusy()) showVeil();
    });

    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      try {
        e.dataTransfer.dropEffect = isBusy() ? 'none' : 'copy';
      } catch {}
    });

    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) hideVeil();
    });

    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      hideVeil();
      handleFiles(e.dataTransfer.files);
    });

    els.errorRetry.addEventListener('click', () => {
      if (isBusy() || !state.currentFile) return;
      if (state.errorAction === 'preview') startPreview(state.currentFile);
      else startGeneration(state.currentFile);
    });

    els.errorReselect.addEventListener('click', () => {
      resetAll({ clearFile: true, openPicker: true });
    });

    els.confirmGenerate.addEventListener('click', confirmGenerate);

    els.confirmReselect.addEventListener('click', () => {
      resetAll({ clearFile: true, openPicker: true });
    });

    els.resetBtn.addEventListener('click', () => {
      resetAll({ clearFile: true });
    });

    els.playCover.addEventListener('click', () => {
      const p = els.preview.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    });

    els.preview.addEventListener('play', () => {
      els.playCover.hidden = true;
    });
  }

  // ---------- 启动 ----------

  function init() {
    renderTemplates();
    renderColorsUI();
    renderFontUI();
    renderSpecUI();
    renderCoverUI();
    renderFxUI();
    updateTemplateHint();
    renderBgUI();
    bindEvents();
    startIdleWave();
    fetchTemplates();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
