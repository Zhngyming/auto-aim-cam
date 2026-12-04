// Auto Aim Cam — layar kamera: cari bidikan, arahan geser, zoom otomatis,
// cek cahaya & kemiringan, jepret otomatis, lalu buka editor.
import { clamp, iou, findSalient, Tracker, lightStats } from './vision.js';
import { loadDetector, labelId, classWeight } from './detector.js';
import { createEditor } from './editor.js';

const $ = (id) => document.getElementById(id);
const RATIOS = ['3:4', '4:5', '1:1', '9:16'];
const ZOOM_STEPS = [1, 1.5, 2, 3];
const MAX_ZOOM = 3;
const MAX_SIDE = 3000;
const PW = 192;
const RING = 2 * Math.PI * 35;
const COL = { aim: '#FF5A47', lock: '#3FD08A', ink: '#F4F2EE', aimDark: '#1A0A08', lockDark: '#0B2417' };

const store = {
  get(k, d) { try { const v = localStorage.getItem('aac.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('aac.' + k, JSON.stringify(v)); } catch (e) { /* abaikan */ } },
};

const els = {
  video: $('video'), overlay: $('overlay'), vf: $('vf'), stage: $('stage'),
  pill: $('pill'), pillText: $('pillText'), pillArrow: $('pillArrow'), zoomRow: $('zoomRow'),
  btnRatio: $('btnRatio'), btnGrid: $('btnGrid'), btnAuto: $('btnAuto'),
  chipLight: $('chipLight'), chipLightText: $('chipLightText'), chipLevel: $('chipLevel'), chipLevelText: $('chipLevelText'),
  btnShutter: $('btnShutter'), ring: $('ring'), btnScan: $('btnScan'), btnThumb: $('btnThumb'), thumbImg: $('thumbImg'),
  flash: $('flash'), camErr: $('camErr'), camErrText: $('camErrText'),
};
const octx = els.overlay.getContext('2d');

const S = {
  screen: 'welcome',
  stream: null, track: null, vw: 0, vh: 0,
  ratio: RATIOS.includes(store.get('ratio', '3:4')) ? store.get('ratio', '3:4') : '3:4',
  grid: store.get('grid', true) !== false,
  auto: store.get('auto', true) !== false,
  zoom: 1, zoomAnim: null, zoomBtns: [], lastZoomUi: 0,
  box: { w: 0, h: 0 },
  mode: 'off', idleMsg: '',
  target: null, tid: 0, candidates: [], scanT0: 0, candT0: 0,
  detector: null, ai: 'loading', aiPct: 0, aiStarted: false,
  tilt: null, motion: false, lastChips: 0,
  light: null, guide: null,
  lowSince: 0, lostSince: 0, centeredSince: 0, stableSince: 0, lastPos: null, speed: 9,
  zoomedFor: 0, countdown: null,
  lastProc: 0, lastLight: 0, lastRedetect: 0,
  autoScanned: false, lastPhoto: null, lastMeta: null, editing: null, editorFrom: 'camera',
  pill: '', pillKind: '',
};
if (/[?&]debug/.test(location.search)) window.__aac = S;

// ---------- kanvas pemrosesan ----------
const proc = document.createElement('canvas');
const pctx = proc.getContext('2d', { willReadFrequently: true });
let PH = 256;
let gray = new Float32Array(PW * PH);
let rgba = null;
let scanGray = null;
const ana = document.createElement('canvas');
const actx = ana.getContext('2d', { willReadFrequently: true });
const small = document.createElement('canvas');
const smctx = small.getContext('2d', { willReadFrequently: true });
const tracker = new Tracker();

// ---------- layar & notifikasi ----------
function show(name) {
  for (const id of ['welcome', 'camera', 'editor']) $(id).hidden = id !== name;
  S.screen = name;
}

let toastTimer = 0;
function toast(msg, ms = 3400) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  requestAnimationFrame(() => t.classList.add('on'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove('on');
    setTimeout(() => { t.hidden = true; }, 250);
  }, ms);
}

// ---------- AI ----------
function setAI(state, pct) {
  S.ai = state;
  if (pct != null) S.aiPct = pct;
  const p = Math.round(S.aiPct * 100);
  $('aiText').textContent = state === 'ready' ? 'AI siap' : state === 'basic' ? 'AI dasar' : 'Memuat AI ' + p + '%';
  $('aiStatus').dataset.state = state;
  $('wAi').textContent = state === 'ready'
    ? 'AI siap dipakai.'
    : state === 'basic'
      ? 'AI lengkap belum bisa dimuat. App tetap jalan dengan mode dasar (tanpa nama benda).'
      : 'Menyiapkan AI… ' + p + '% (hanya sekali, lalu tersimpan di HP)';
  if (S.mode === 'idle') updatePill();
}

async function loadAI() {
  if (S.aiStarted) return;
  S.aiStarted = true;
  setAI('loading', 0);
  try {
    S.detector = await loadDetector((p) => setAI('loading', p));
    setAI('ready');
  } catch (e) {
    console.warn('AI gagal dimuat', e);
    setAI('basic');
  }
}

// ---------- sensor gerak (garis level) ----------
function requestMotion() {
  try {
    const DM = window.DeviceMotionEvent;
    if (DM && typeof DM.requestPermission === 'function') {
      return DM.requestPermission().then((r) => { if (r === 'granted') listenMotion(); }).catch(() => {});
    }
    if (DM) listenMotion();
  } catch (e) { /* abaikan */ }
  return Promise.resolve();
}

function listenMotion() {
  if (S.motion) return;
  S.motion = true;
  window.addEventListener('devicemotion', (e) => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null || a.y == null) return;
    let gx = a.x, gy = a.y;
    if (gy < 0) { gx = -gx; gy = -gy; }
    if (Math.hypot(gx, gy) < 4) { S.tilt = null; return; }
    const deg = Math.atan2(-gx, gy) * 180 / Math.PI;
    S.tilt = S.tilt == null ? deg : S.tilt * 0.8 + deg * 0.2;
  });
}

// ---------- kamera ----------
function camError(msg) {
  els.camErrText.textContent = msg;
  els.camErr.hidden = false;
  S.mode = 'off';
  setPill('Kamera belum terbuka', 'warn');
}

async function startCamera() {
  els.camErr.hidden = true;
  setPill('Membuka kamera…', '');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    camError('Kamera tidak bisa dibuka di sini. Buka app ini lewat Safari di iPhone (alamat harus https).');
    return;
  }
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 4032 }, height: { ideal: 3024 }, frameRate: { ideal: 30 } },
    });
  } catch (e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
      camError('Izin kamera ditolak. Ketuk "Coba lagi" lalu pilih Izinkan. Kalau tidak muncul, buka Pengaturan → Safari → Kamera → Izinkan.');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment' } });
    } catch (e2) {
      camError('Kamera tidak bisa dibuka (' + (e2 && e2.name ? e2.name : 'error') + '). Tutup app lain yang memakai kamera, lalu coba lagi.');
      return;
    }
  }
  S.stream = stream;
  S.track = stream.getVideoTracks()[0];
  const v = els.video;
  v.srcObject = stream;
  try { await v.play(); } catch (e) { /* iOS kadang butuh ketukan */ }
  await new Promise((res) => {
    if (v.videoWidth) { res(); return; }
    const on = () => { v.removeEventListener('loadedmetadata', on); res(); };
    v.addEventListener('loadedmetadata', on);
    setTimeout(res, 3000);
  });
  onVideoSize();
  S.mode = 'idle';
  S.idleMsg = '';
  if (!S.autoScanned) {
    S.autoScanned = true;
    S.autoScanAt = performance.now() + 700; // dijalankan oleh loop; menunggu AI kalau masih dimuat
  }
  updatePill();
}

function onVideoSize() {
  const v = els.video;
  if (!v.videoWidth || (v.videoWidth === S.vw && v.videoHeight === S.vh)) return;
  S.vw = v.videoWidth;
  S.vh = v.videoHeight;
  PH = Math.max(16, Math.round((PW * S.vh) / S.vw));
  proc.width = PW;
  proc.height = PH;
  gray = new Float32Array(PW * PH);
  resetTarget();
  layout();
}
els.video.addEventListener('resize', onVideoSize);

// ---------- tata letak & zoom ----------
function ratioNum() { const [w, h] = S.ratio.split(':').map(Number); return w / h; }

function layout() {
  if (S.screen !== 'camera') return;
  const r = els.stage.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const ar = ratioNum();
  let w = r.width, h = w / ar;
  if (h > r.height) { h = r.height; w = h * ar; }
  w = Math.floor(w); h = Math.floor(h);
  els.vf.style.width = w + 'px';
  els.vf.style.height = h + 'px';
  S.box = { w, h };
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  els.overlay.width = Math.round(w * dpr);
  els.overlay.height = Math.round(h * dpr);
  els.overlay.style.width = w + 'px';
  els.overlay.style.height = h + 'px';
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  applyVideo();
}

function baseView() {
  const ar = S.box.w / S.box.h, va = S.vw / S.vh;
  return va > ar ? { fw: ar / va, fh: 1 } : { fw: 1, fh: va / ar };
}

function viewRect(z = S.zoom) {
  const b = baseView();
  const fw = b.fw / z, fh = b.fh / z;
  return { x: 0.5 - fw / 2, y: 0.5 - fh / 2, w: fw, h: fh };
}

function applyVideo() {
  if (!S.vw || !S.box.w) return;
  const b = baseView();
  const elW = S.box.w / b.fw, elH = S.box.h / b.fh;
  const left = -(0.5 - b.fw / 2) * elW, top = -(0.5 - b.fh / 2) * elH;
  const st = els.video.style;
  st.width = elW + 'px';
  st.height = elH + 'px';
  st.left = left + 'px';
  st.top = top + 'px';
  st.transformOrigin = (S.box.w / 2 - left) + 'px ' + (S.box.h / 2 - top) + 'px';
  st.transform = 'scale(' + S.zoom + ')';
}

function zoomLabel(z) {
  const r = Math.round(z * 10) / 10;
  return (Number.isInteger(r) ? String(r) : r.toFixed(1).replace('.', ',')) + '×';
}

function setZoom(z, animate = true) {
  z = clamp(z, 1, MAX_ZOOM);
  if (!animate) { S.zoomAnim = null; S.zoom = z; applyVideo(); updateZoomRow(); return; }
  S.zoomAnim = { from: S.zoom, to: z, t0: performance.now(), dur: 550 };
}

function stepZoom(now) {
  const a = S.zoomAnim;
  const k = clamp((now - a.t0) / a.dur, 0, 1);
  const e = 1 - Math.pow(1 - k, 3);
  S.zoom = a.from + (a.to - a.from) * e;
  applyVideo();
  if (k >= 1) { S.zoomAnim = null; updateZoomRow(); }
  else if (now - S.lastZoomUi > 90) { S.lastZoomUi = now; updateZoomRow(); }
}

function buildZoomRow() {
  els.zoomRow.textContent = '';
  S.zoomBtns = ZOOM_STEPS.map((z) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'zchip';
    b.addEventListener('click', () => {
      if (S.target) S.zoomedFor = S.target.id;
      setZoom(z);
    });
    els.zoomRow.append(b);
    return { z, b };
  });
  updateZoomRow();
}

function updateZoomRow() {
  let near = S.zoomBtns[0];
  for (const it of S.zoomBtns) if (Math.abs(it.z - S.zoom) < Math.abs(near.z - S.zoom)) near = it;
  for (const it of S.zoomBtns) {
    const on = it === near;
    it.b.textContent = on ? zoomLabel(S.zoom) : zoomLabel(it.z);
    it.b.setAttribute('aria-pressed', String(on));
    it.b.setAttribute('aria-label', 'Zoom ' + zoomLabel(it.z));
  }
}

// ---------- petunjuk (pill) ----------
function setPill(text, kind) {
  if (S.pill === text && S.pillKind === kind) return;
  S.pill = text;
  S.pillKind = kind;
  els.pillText.textContent = text;
  els.pill.dataset.kind = kind;
}

function guideText(g) {
  const h = Math.abs(g.dx) > 0.065 ? (g.dx > 0 ? 'kanan' : 'kiri') : '';
  const v = Math.abs(g.dy) > 0.065 ? (g.dy < 0 ? 'atas' : 'bawah') : '';
  const dir = h && v ? h + ' & ' + v : h || v || 'tengah';
  if (g.off) return 'Objek di luar layar — geser HP ke ' + dir;
  return Math.max(Math.abs(g.dx), Math.abs(g.dy)) > 0.18 ? 'Geser HP ke ' + dir : 'Geser sedikit ke ' + dir;
}

function lightInfo(L) {
  if (!L) return { text: 'Pas — tahan posisi', chip: 'Cahaya cukup', kind: 'lock' };
  if (L.Lf < 0.14) return { text: 'Terlalu gelap — cari cahaya lebih terang', chip: 'Terlalu gelap', kind: 'warn' };
  if (L.clip > 0.16) return { text: 'Terlalu silau — ubah sudut sedikit', chip: 'Silau', kind: 'warn' };
  if (L.Ls < 0.6 * L.Lbg && L.Lbg > 0.45) return { text: 'Objek melawan cahaya — coba pindah posisi', chip: 'Melawan cahaya', kind: 'warn' };
  if (L.warm > 1.18 && L.Ls > 0.3 && L.Ls < 0.85) return { text: 'Cahaya hangat, bagus — tahan posisi', chip: 'Cahaya hangat', kind: 'lock' };
  return { text: 'Cahaya bagus — tahan posisi', chip: 'Cahaya bagus', kind: 'lock' };
}

function updatePill() {
  switch (S.mode) {
    case 'off': setPill('Membuka kamera…', ''); break;
    case 'idle':
      if (!S.idleMsg && S.ai === 'loading' && S.autoScanAt) setPill('Menyiapkan AI ' + Math.round(S.aiPct * 100) + '%… (sekali saja)', 'scan');
      else setPill(S.idleMsg || 'Ketuk ✦ untuk mencari bidikan', '');
      break;
    case 'scanning': setPill('Mencari bidikan…', 'scan'); break;
    case 'guiding': {
      setPill(guideText(S.guide), 'aim');
      const ang = Math.atan2(S.guide.dy, S.guide.dx) * 180 / Math.PI;
      els.pillArrow.style.transform = 'rotate(' + ang.toFixed(0) + 'deg)';
      break;
    }
    case 'framing': setPill('Pas! Membingkai… ' + zoomLabel(S.zoomAnim ? S.zoomAnim.to : S.zoom), 'lock'); break;
    case 'ready': {
      const li = lightInfo(S.light);
      setPill(S.countdown ? 'Tahan… jepret otomatis' : li.text, li.kind);
      break;
    }
    case 'lost': setPill('Objek hilang — arahkan lagi', 'warn'); break;
    default: break;
  }
}

function setMode(m) {
  if (S.mode !== m) S.mode = m;
  updatePill();
}

function updateChips() {
  const showLight = S.mode === 'ready' || S.mode === 'framing';
  if (showLight && S.light) {
    const li = lightInfo(S.light);
    els.chipLightText.textContent = li.chip;
    els.chipLight.dataset.kind = li.kind;
    els.chipLight.hidden = false;
  } else {
    els.chipLight.hidden = true;
  }
  if (S.tilt != null && Math.abs(S.tilt) < 30 && S.mode !== 'scanning') {
    const a = Math.abs(S.tilt);
    els.chipLevelText.textContent = a < 1.5 ? 'Lurus' : 'Miring ' + Math.round(a) + '°';
    els.chipLevel.dataset.kind = a < 1.5 ? 'lock' : 'warn';
    els.chipLevel.hidden = false;
  } else {
    els.chipLevel.hidden = true;
  }
}

// ---------- cari bidikan ----------
function resetTarget() {
  S.target = null;
  tracker.active = false;
  S.candidates = [];
  cancelCountdown();
  if (S.mode !== 'off') { S.mode = 'idle'; updatePill(); }
}

function scan() {
  if (!S.vw || S.screen !== 'camera' || els.video.readyState < 2) return;
  cancelCountdown();
  S.target = null;
  tracker.active = false;
  S.mode = 'scanning';
  S.scanT0 = performance.now();
  S.candidates = [];
  updatePill();
  updateChips();

  const vr = viewRect();
  const sw = vr.w * S.vw, sh = vr.h * S.vh;
  const sc = 320 / Math.max(sw, sh);
  ana.width = Math.max(32, Math.round(sw * sc));
  ana.height = Math.max(32, Math.round(sh * sc));
  actx.drawImage(els.video, vr.x * S.vw, vr.y * S.vh, sw, sh, 0, 0, ana.width, ana.height);
  scanGray = Float32Array.from(gray);

  const cands = [];
  if (S.detector) {
    for (const d of S.detector.detect(ana)) {
      const a = (d.w * d.h) / (ana.width * ana.height);
      const size = a < 0.003 ? 0.25 : a < 0.015 ? 0.6 : a <= 0.45 ? 1 : a <= 0.7 ? 0.7 : 0.45;
      const nx = (d.x + d.w / 2) / ana.width - 0.5, ny = (d.y + d.h / 2) / ana.height - 0.5;
      const center = 1 - Math.min(1, (nx * nx + ny * ny) / 0.25);
      cands.push({
        x: d.x / ana.width, y: d.y / ana.height, w: d.w / ana.width, h: d.h / ana.height,
        label: labelId(d.label), en: d.label, kind: 'det',
        score: d.score * classWeight(d.label) * size * (0.75 + 0.25 * center),
      });
    }
  }
  const SW = 72, SH = Math.max(8, Math.round((72 * ana.height) / ana.width));
  small.width = SW;
  small.height = SH;
  smctx.drawImage(ana, 0, 0, SW, SH);
  const sal = findSalient(smctx.getImageData(0, 0, SW, SH).data, SW, SH);
  if (sal) {
    // area yang terlalu lebar dipersempit ke bagian tengahnya supaya bidikannya jelas
    const cx = sal.x + sal.w / 2, cy = sal.y + sal.h / 2;
    const w = Math.min(sal.w, 0.5), h = Math.min(sal.h, 0.5);
    cands.push({
      x: cx - w / 2, y: cy - h / 2, w, h, label: sal.label, en: '', kind: 'sal',
      score: clamp((sal.strength - 1) * 0.15, 0.05, 0.45),
    });
  }
  for (const c of cands) { c.x = vr.x + c.x * vr.w; c.y = vr.y + c.y * vr.h; c.w *= vr.w; c.h *= vr.h; }
  cands.sort((a, b) => b.score - a.score);
  S.candidates = cands.slice(0, 4);
  const best = cands[0] || null;
  const wait = Math.max(0, 900 - (performance.now() - S.scanT0));
  setTimeout(() => lockTarget(best), wait);
}

function lockTarget(c) {
  if (S.mode !== 'scanning' || S.screen !== 'camera') return;
  if (!c) {
    S.mode = 'idle';
    S.idleMsg = 'Belum ketemu objek yang jelas — arahkan ke sesuatu lalu ketuk ✦';
    S.candidates = [];
    updatePill();
    return;
  }
  const src = scanGray || gray;
  tracker.init(src, PW, PH, { x: c.x * PW, y: c.y * PH, w: c.w * PW, h: c.h * PH });
  S.target = {
    x: tracker.x / PW, y: tracker.y / PH, w: tracker.bw / PW, h: tracker.bh / PH,
    label: c.label, en: c.en, kind: c.kind, id: ++S.tid,
  };
  S.candT0 = performance.now();
  S.lowSince = 0; S.lostSince = 0; S.centeredSince = 0; S.stableSince = 0; S.lastPos = null; S.speed = 9;
  S.guide = { dx: 0, dy: 0, off: false };
  S.mode = 'guiding';
  evaluate(performance.now());
}

function detectFull() {
  const sc = 320 / Math.max(S.vw, S.vh);
  ana.width = Math.max(32, Math.round(S.vw * sc));
  ana.height = Math.max(32, Math.round(S.vh * sc));
  actx.drawImage(els.video, 0, 0, ana.width, ana.height);
  return S.detector.detect(ana).map((d) => ({
    label: d.label, score: d.score,
    x: d.x / ana.width, y: d.y / ana.height, w: d.w / ana.width, h: d.h / ana.height,
  }));
}

function relock(b) {
  const t = S.target;
  tracker.init(gray, PW, PH, { x: b.x * PW, y: b.y * PH, w: b.w * PW, h: b.h * PH });
  t.x = tracker.x / PW; t.y = tracker.y / PH; t.w = tracker.bw / PW; t.h = tracker.bh / PH;
  S.lowSince = 0;
}

function redetect() {
  const t = S.target;
  let best = null, bi = 0;
  for (const d of detectFull()) {
    if (d.label !== t.en) continue;
    const v = iou(d, t);
    if (v > bi) { bi = v; best = d; }
  }
  if (best && bi > 0.2) {
    relock({
      x: t.x * 0.4 + best.x * 0.6, y: t.y * 0.4 + best.y * 0.6,
      w: t.w * 0.4 + best.w * 0.6, h: t.h * 0.4 + best.h * 0.6,
    });
  }
}

// Pelacak kehilangan jejak sebentar: cari benda sejenis yang paling dekat dan kunci ulang.
function reacquire() {
  const t = S.target;
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
  let best = null, bestD = Infinity;
  for (const d of detectFull()) {
    if (d.label !== t.en || d.score < 0.4) continue;
    const dist = Math.hypot(d.x + d.w / 2 - cx, d.y + d.h / 2 - cy);
    if (dist < bestD) { bestD = dist; best = d; }
  }
  if (best) relock(best);
}

function tryRecover(now) {
  const t = S.target;
  if (now - S.lostSince > 4000) {
    S.target = null;
    tracker.active = false;
    S.mode = 'idle';
    S.idleMsg = 'Ketuk ✦ untuk mencari bidikan lagi';
    updatePill();
    return;
  }
  if (!S.detector || t.kind !== 'det' || now - S.lastRedetect < 700) return;
  S.lastRedetect = now;
  let best = null;
  for (const d of detectFull()) if (d.label === t.en && d.score > 0.45 && (!best || d.score > best.score)) best = d;
  if (best) {
    relock(best);
    S.lostSince = 0; S.centeredSince = 0; S.stableSince = 0; S.lastPos = null; S.speed = 9;
    S.mode = 'guiding';
    evaluate(now);
  }
}

// ---------- logika arahan ----------
function evaluate(now) {
  const t = S.target, vr = viewRect();
  if (S.lowSince) {
    // pelacak sedang ragu: jangan beri arahan yang mungkin salah
    cancelCountdown();
    if (now - S.lowSince > 800) {
      S.lostSince = now;
      setMode('lost');
    }
    return;
  }
  const sx = (t.x + t.w / 2 - vr.x) / vr.w, sy = (t.y + t.h / 2 - vr.y) / vr.h;
  const px = (t.x + t.w / 2) * PW, py = (t.y + t.h / 2) * PH;
  if (S.lastPos) S.speed = S.speed * 0.6 + Math.hypot(px - S.lastPos[0], py - S.lastPos[1]) * 0.4;
  S.lastPos = [px, py];
  const dx = sx - 0.5, dy = sy - 0.5;
  const tol = S.mode === 'ready' || S.mode === 'framing' ? 0.1 : 0.065;
  const off = sx < 0 || sx > 1 || sy < 0 || sy > 1;
  if (off || Math.abs(dx) > tol || Math.abs(dy) > tol) {
    S.centeredSince = 0;
    S.stableSince = 0;
    cancelCountdown();
    S.guide = { dx, dy, off };
    setMode('guiding');
    return;
  }
  if (!S.centeredSince) S.centeredSince = now;
  if (S.zoomAnim) { setMode('framing'); return; }
  if (S.zoomedFor !== t.id && now - S.centeredSince > 250) {
    S.zoomedFor = t.id;
    const size = Math.max(t.w / vr.w, t.h / vr.h);
    const want = clamp((S.zoom * 0.5) / size, 1, MAX_ZOOM);
    if (want > S.zoom * 1.12 || want < S.zoom / 1.12) {
      setZoom(want);
      setMode('framing');
      return;
    }
  }
  if (S.speed < 1.2) { if (!S.stableSince) S.stableSince = now; }
  else { S.stableSince = 0; cancelCountdown(); }
  const dark = S.light && S.light.Lf < 0.14;
  if (dark) cancelCountdown();
  else if (S.auto && S.stableSince && now - S.stableSince > 500 && !S.countdown) startCountdown(now);
  setMode('ready');
}

// ---------- jepret ----------
function startCountdown(now) {
  S.countdown = { t0: now, dur: 1000 };
  els.btnShutter.classList.add('counting');
}

function cancelCountdown() {
  if (!S.countdown) return;
  S.countdown = null;
  els.btnShutter.classList.remove('counting');
  els.ring.style.strokeDashoffset = String(RING);
}

function stepCountdown(now) {
  const k = clamp((now - S.countdown.t0) / S.countdown.dur, 0, 1);
  els.ring.style.strokeDashoffset = String(RING * (1 - k));
  if (k >= 1) { cancelCountdown(); capture(); }
}

function capture() {
  if (!S.vw || els.video.readyState < 2) return;
  cancelCountdown();
  const vr = viewRect();
  const sx = vr.x * S.vw, sy = vr.y * S.vh, sw = vr.w * S.vw, sh = vr.h * S.vh;
  const s = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * s));
  c.height = Math.max(1, Math.round(sh * s));
  c.getContext('2d', { willReadFrequently: true }).drawImage(els.video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  els.flash.classList.remove('go');
  void els.flash.offsetWidth;
  els.flash.classList.add('go');
  const meta = { date: new Date(), label: S.target ? S.target.label : '' };
  S.lastPhoto = c;
  S.lastMeta = meta;
  setThumb(c);
  setTimeout(() => openEditor(c, meta), 180);
}

function setThumb(canvas) {
  if (!canvas) {
    els.thumbImg.removeAttribute('src');
    els.btnThumb.classList.remove('has');
    return;
  }
  const t = document.createElement('canvas');
  const s = 112 / Math.max(canvas.width, canvas.height);
  t.width = Math.max(1, Math.round(canvas.width * s));
  t.height = Math.max(1, Math.round(canvas.height * s));
  t.getContext('2d').drawImage(canvas, 0, 0, t.width, t.height);
  els.thumbImg.src = t.toDataURL('image/jpeg', 0.8);
  els.btnThumb.classList.add('has');
}

// ---------- editor ----------
const editor = createEditor({
  toast,
  onClose(reason) {
    editor.release();
    if (reason === 'delete' && S.editing && S.editing === S.lastPhoto) {
      S.lastPhoto = null;
      S.lastMeta = null;
      setThumb(null);
      toast('Foto dihapus.');
    }
    S.editing = null;
    if (S.editorFrom === 'camera') {
      show('camera');
      setZoom(1, false);
      S.zoomedFor = 0;
      if (S.track && S.track.readyState === 'live') {
        S.track.enabled = true;
        els.video.play().catch(() => {});
        resetTarget();
        S.idleMsg = '';
        updatePill();
      } else {
        startCamera();
      }
      requestAnimationFrame(layout);
    } else {
      show('welcome');
    }
  },
});

function openEditor(canvas, meta) {
  S.editorFrom = S.screen === 'camera' ? 'camera' : 'welcome';
  cancelCountdown();
  if (S.track) S.track.enabled = false;
  S.editing = canvas;
  show('editor');
  requestAnimationFrame(() => editor.open(canvas, meta));
}

function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); rej(e); };
    img.src = url;
  });
}

$('pick').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const img = await loadImage(f);
    const s = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * s));
    c.height = Math.max(1, Math.round(img.naturalHeight * s));
    c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
    openEditor(c, { date: f.lastModified ? new Date(f.lastModified) : new Date() });
  } catch (err) {
    toast('Foto itu tidak bisa dibuka. Coba foto lain.');
  }
});

// ---------- gambar overlay ----------
function rr(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function brackets(c, b, color, lw) {
  const L = clamp(Math.min(b.w, b.h) * 0.22, 10, 26);
  c.strokeStyle = color;
  c.lineWidth = lw;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(b.x, b.y + L); c.lineTo(b.x, b.y); c.lineTo(b.x + L, b.y);
  c.moveTo(b.x + b.w - L, b.y); c.lineTo(b.x + b.w, b.y); c.lineTo(b.x + b.w, b.y + L);
  c.moveTo(b.x + b.w, b.y + b.h - L); c.lineTo(b.x + b.w, b.y + b.h); c.lineTo(b.x + b.w - L, b.y + b.h);
  c.moveTo(b.x + L, b.y + b.h); c.lineTo(b.x, b.y + b.h); c.lineTo(b.x, b.y + b.h - L);
  c.stroke();
}

function crosshair(c, x, y, color) {
  c.strokeStyle = color;
  c.lineWidth = 2;
  c.lineCap = 'round';
  c.beginPath();
  c.arc(x, y, 13, 0, Math.PI * 2);
  c.moveTo(x, y - 19); c.lineTo(x, y - 11);
  c.moveTo(x, y + 11); c.lineTo(x, y + 19);
  c.moveTo(x - 19, y); c.lineTo(x - 11, y);
  c.moveTo(x + 11, y); c.lineTo(x + 19, y);
  c.stroke();
}

function labelChip(c, text, b, bg, fg) {
  c.font = '600 13px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
  const w = c.measureText(text).width + 20, h = 24;
  const W = S.box.w, H = S.box.h;
  let x = clamp(b.x, 4, W - w - 4);
  let y = b.y + b.h + 6;
  if (y + h > H - 4) y = b.y - h - 6;
  y = clamp(y, 4, H - h - 4);
  rr(c, x, y, w, h, 12);
  c.fillStyle = bg;
  c.fill();
  c.fillStyle = fg;
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  c.fillText(text, x + 10, y + h / 2 + 0.5);
}

function edgeArrow(c, cx, cy) {
  const W = S.box.w, H = S.box.h;
  const dx = cx - W / 2, dy = cy - H / 2;
  const k = Math.min((W / 2 - 28) / Math.max(1e-3, Math.abs(dx)), (H / 2 - 28) / Math.max(1e-3, Math.abs(dy)));
  const x = W / 2 + dx * Math.min(1, k), y = H / 2 + dy * Math.min(1, k);
  const a = Math.atan2(dy, dx);
  c.save();
  c.translate(x, y);
  c.rotate(a);
  c.fillStyle = COL.aim;
  c.beginPath();
  c.moveTo(14, 0); c.lineTo(-8, -11); c.lineTo(-3, 0); c.lineTo(-8, 11);
  c.closePath();
  c.fill();
  c.restore();
}

function draw(now) {
  const W = S.box.w, H = S.box.h, c = octx;
  if (!W) return;
  c.clearRect(0, 0, W, H);
  if (S.grid) {
    c.strokeStyle = 'rgba(255,255,255,0.22)';
    c.lineWidth = 1;
    c.beginPath();
    for (const f of [1 / 3, 2 / 3]) {
      c.moveTo(Math.round(W * f) + 0.5, 0); c.lineTo(Math.round(W * f) + 0.5, H);
      c.moveTo(0, Math.round(H * f) + 0.5); c.lineTo(W, Math.round(H * f) + 0.5);
    }
    c.stroke();
  }
  const vr = viewRect();
  const toS = (b) => ({ x: ((b.x - vr.x) / vr.w) * W, y: ((b.y - vr.y) / vr.h) * H, w: (b.w / vr.w) * W, h: (b.h / vr.h) * H });

  if (S.tilt != null && Math.abs(S.tilt) < 25 && S.mode !== 'scanning') {
    const ok = Math.abs(S.tilt) < 1.5;
    c.save();
    c.translate(W / 2, H / 2);
    c.rotate((-S.tilt * Math.PI) / 180);
    c.strokeStyle = ok ? COL.lock : 'rgba(255,255,255,0.7)';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(-W * 0.42, 0); c.lineTo(-W * 0.2, 0);
    c.moveTo(W * 0.2, 0); c.lineTo(W * 0.42, 0);
    c.stroke();
    c.restore();
  }

  if (S.mode === 'scanning') {
    c.fillStyle = 'rgba(0,0,0,0.16)';
    c.fillRect(0, 0, W, H);
    const y = (((now - S.scanT0) % 1100) / 1100) * H;
    const g = c.createLinearGradient(0, y - 42, 0, y);
    g.addColorStop(0, 'rgba(255,90,71,0)');
    g.addColorStop(1, 'rgba(255,90,71,0.38)');
    c.fillStyle = g;
    c.fillRect(0, y - 42, W, 42);
    c.strokeStyle = COL.aim;
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke();
    c.setLineDash([5, 5]);
    for (const cd of S.candidates) {
      const s = toS(cd);
      c.strokeStyle = 'rgba(255,255,255,0.65)';
      c.lineWidth = 1.6;
      rr(c, s.x, s.y, s.w, s.h, 8);
      c.stroke();
    }
    c.setLineDash([]);
    crosshair(c, W / 2, H / 2, 'rgba(244,242,238,0.9)');
    return;
  }

  const t = S.target;
  if (S.candT0 && now - S.candT0 < 500 && t) {
    c.setLineDash([5, 5]);
    c.globalAlpha = 1 - (now - S.candT0) / 500;
    for (const cd of S.candidates) {
      if (Math.abs(cd.x - t.x) < 0.02 && Math.abs(cd.y - t.y) < 0.02) continue;
      const s = toS(cd);
      c.strokeStyle = 'rgba(255,255,255,0.6)';
      c.lineWidth = 1.4;
      rr(c, s.x, s.y, s.w, s.h, 8);
      c.stroke();
    }
    c.globalAlpha = 1;
    c.setLineDash([]);
  }
  if (!t) {
    crosshair(c, W / 2, H / 2, 'rgba(244,242,238,0.9)');
    return;
  }
  const s = toS(t);
  const ready = S.mode === 'ready';
  const lost = S.mode === 'lost';
  const color = ready || S.mode === 'framing' ? COL.lock : lost ? 'rgba(244,242,238,0.55)' : COL.aim;
  if (!ready) crosshair(c, W / 2, H / 2, 'rgba(244,242,238,0.9)');
  if (S.mode === 'guiding') {
    const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
    c.strokeStyle = COL.aim;
    c.lineWidth = 2;
    c.setLineDash([6, 5]);
    c.beginPath(); c.moveTo(cx, cy); c.lineTo(W / 2, H / 2); c.stroke();
    c.setLineDash([]);
    c.fillStyle = COL.aim;
    c.beginPath(); c.arc(cx, cy, 4, 0, Math.PI * 2); c.fill();
    if (S.guide && S.guide.off) edgeArrow(c, cx, cy);
  }
  if (lost || S.lowSince) c.setLineDash([6, 6]);
  brackets(c, s, color, ready ? 3.5 : 3);
  c.setLineDash([]);
  if (!lost) {
    labelChip(c, t.label, s, ready || S.mode === 'framing' ? COL.lock : COL.aim, ready || S.mode === 'framing' ? COL.lockDark : COL.aimDark);
  }
}

// ---------- loop utama ----------
function processFrame(now) {
  const v = els.video;
  if (v.readyState < 2 || !S.vw) return;
  pctx.drawImage(v, 0, 0, PW, PH);
  rgba = pctx.getImageData(0, 0, PW, PH).data;
  const n = PW * PH;
  for (let i = 0, p = 0; i < n; i++, p += 4) gray[i] = (rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114) / 255;
  if (now - S.lastLight > 300) {
    S.lastLight = now;
    S.light = lightStats(rgba, PW, PH, viewRect(), S.target);
  }
  if (S.mode === 'scanning' || !S.target || !tracker.active) return;
  if (S.mode === 'lost') { tryRecover(now); return; }
  const sc = tracker.update(gray);
  S.target.x = tracker.x / PW;
  S.target.y = tracker.y / PH;
  if (sc < 0.45) { if (!S.lowSince) S.lowSince = now; } else S.lowSince = 0;
  if (S.detector && S.target.kind === 'det') {
    if (S.lowSince && now - S.lastRedetect > 300) {
      S.lastRedetect = now;
      reacquire();
    } else if (now - S.lastRedetect > 900) {
      S.lastRedetect = now;
      redetect();
    }
  }
  evaluate(now);
}

function loop(now) {
  requestAnimationFrame(loop);
  if (S.screen !== 'camera' || !S.vw || document.hidden) return;
  if (S.zoomAnim) stepZoom(now);
  if (now - S.lastProc > 62) {
    S.lastProc = now;
    processFrame(now);
  }
  if (S.countdown) stepCountdown(now);
  if (S.autoScanAt && now > S.autoScanAt && S.ai !== 'loading') {
    S.autoScanAt = 0;
    if (S.mode === 'idle') scan();
  }
  if (now - S.lastChips > 200) { S.lastChips = now; updateChips(); }
  draw(now);
}

// ---------- tombol ----------
function syncTopButtons() {
  els.btnRatio.textContent = S.ratio;
  els.btnRatio.setAttribute('aria-label', 'Rasio foto ' + S.ratio);
  els.btnGrid.setAttribute('aria-pressed', String(S.grid));
  els.btnAuto.setAttribute('aria-pressed', String(S.auto));
}

els.btnRatio.addEventListener('click', () => {
  S.ratio = RATIOS[(RATIOS.indexOf(S.ratio) + 1) % RATIOS.length];
  store.set('ratio', S.ratio);
  syncTopButtons();
  layout();
});
els.btnGrid.addEventListener('click', () => {
  S.grid = !S.grid;
  store.set('grid', S.grid);
  syncTopButtons();
});
els.btnAuto.addEventListener('click', () => {
  S.auto = !S.auto;
  store.set('auto', S.auto);
  syncTopButtons();
  if (!S.auto) cancelCountdown();
  toast(S.auto ? 'Jepret otomatis aktif' : 'Jepret otomatis mati — tekan tombol jepret sendiri', 2200);
});
els.btnShutter.addEventListener('click', capture);
els.btnScan.addEventListener('click', scan);
els.btnThumb.addEventListener('click', () => {
  if (S.lastPhoto) openEditor(S.lastPhoto, S.lastMeta);
  else $('pick').click();
});
$('camErrRetry').addEventListener('click', () => startCamera());

$('btnStart').addEventListener('click', () => {
  const motion = requestMotion(); // harus dipanggil langsung saat diketuk (aturan iPhone)
  show('camera');
  requestAnimationFrame(layout);
  loadAI();
  motion.then(() => startCamera());
});
$('btnGallery').addEventListener('click', () => $('pick').click());

window.addEventListener('resize', () => requestAnimationFrame(layout));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { cancelCountdown(); return; }
  if (S.screen !== 'camera') return;
  if (!S.track || S.track.readyState === 'ended') startCamera();
  else els.video.play().catch(() => {});
});

// ---------- mulai ----------
const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
$('installHint').hidden = standalone;
syncTopButtons();
buildZoomRow();
els.ring.style.strokeDasharray = String(RING);
els.ring.style.strokeDashoffset = String(RING);
requestAnimationFrame(loop);
loadAI();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service worker gagal', e));
  });
}
