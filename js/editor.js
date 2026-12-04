// Auto Aim Cam — editor foto: gaya (filter), atur (slider), bingkai, cap tanggal, simpan.

const PREVIEW_MAX = 1080;

export const PRESETS = [
  { id: 'asli', name: 'Asli' },
  { id: 'cerah', name: 'Cerah', exp: 6, con: 14, sat: 28 },
  { id: 'hangat', name: 'Hangat', warm: 24, sat: 12, exp: 3 },
  { id: 'senja', name: 'Senja', warm: 30, sat: 22, con: 10, sh: [26, -6, 38], hi: [34, 14, -12], split: 0.5 },
  { id: 'pudar', name: 'Pudar', con: -20, sat: -24, fade: 24, warm: 6 },
  { id: 'teal', name: 'Teal', con: 12, sat: 8, sh: [-28, 18, 34], hi: [30, 10, -22], split: 0.6 },
  { id: 'perak', name: 'Perak', bw: true, con: 28, exp: 4 },
  { id: 'film', name: 'Film', warm: 14, con: -6, sat: 6, fade: 12, grain: 14, vig: 30 },
];

const FRAMES = [
  { id: 'tanpa', name: 'Tanpa' },
  { id: 'tipis', name: 'Tipis' },
  { id: 'polaroid', name: 'Polaroid' },
  { id: 'hitam', name: 'Hitam' },
];

const SLIDERS = [
  { key: 'exp', id: 'sExp', out: 'vExp' },
  { key: 'con', id: 'sCon', out: 'vCon' },
  { key: 'sat', id: 'sSat', out: 'vSat' },
  { key: 'warm', id: 'sWarm', out: 'vWarm' },
  { key: 'vin', id: 'sVin', out: 'vVin' },
];

const defaultState = () => ({ preset: 'asli', adj: { exp: 0, con: 0, sat: 0, warm: 0, vin: 0 }, frame: 'tanpa', date: false });

function params(presetId, adj) {
  const p = PRESETS.find((x) => x.id === presetId) || PRESETS[0];
  return {
    exp: (p.exp || 0) + adj.exp,
    con: (p.con || 0) + adj.con,
    sat: (p.sat || 0) + adj.sat,
    warm: (p.warm || 0) + adj.warm,
    fade: p.fade || 0,
    vig: (p.vig || 0) + adj.vin,
    sh: p.sh || null,
    hi: p.hi || null,
    split: p.split || 0,
    bw: !!p.bw,
    grain: p.grain || 0,
  };
}

const c01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function makeLUTs(p) {
  const R = new Uint8ClampedArray(256), G = new Uint8ClampedArray(256), B = new Uint8ClampedArray(256);
  const gain = Math.pow(2, p.exp / 100);
  const k = Math.max(0, 1 + p.con / 100);
  const lift = (p.fade / 100) * 0.1, drop = (p.fade / 100) * 0.06;
  const wr = 1 + (p.warm / 100) * 0.12, wg = 1 + (p.warm / 100) * 0.02, wb = 1 - (p.warm / 100) * 0.14;
  for (let i = 0; i < 256; i++) {
    let v = (i / 255) * gain;
    if (v > 0.85) v = 0.85 + (v - 0.85) / (1 + (v - 0.85) / 0.15);
    v = 0.5 + (v - 0.5) * k;
    v = lift + v * (1 - lift - drop);
    R[i] = Math.round(c01(v * wr) * 255);
    G[i] = Math.round(c01(v * wg) * 255);
    B[i] = Math.round(c01(v * wb) * 255);
  }
  return [R, G, B];
}

/** Terapkan gaya + atur ke piksel. src & dst: Uint8ClampedArray RGBA ukuran w x h. */
export function renderPixels(src, dst, w, h, p) {
  const [LR, LG, LB] = makeLUTs(p);
  const S = Math.max(0, 1 + p.sat / 100);
  const split = p.split, sh = p.sh, hi = p.hi;
  const vig = (Math.max(0, Math.min(100, p.vig)) / 100) * 0.6;
  const grain = p.grain;
  const cx = w / 2, cy = h / 2, rx = 2 / w, ry = 2 / h;
  let seed = 1234567;
  for (let y = 0; y < h; y++) {
    const ny = (y - cy) * ry, ny2 = ny * ny;
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      let r = LR[src[i]], g = LG[src[i + 1]], b = LB[src[i + 2]];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (p.bw) { r = l; g = l; b = l; }
      else if (S !== 1) { r = l + (r - l) * S; g = l + (g - l) * S; b = l + (b - l) * S; }
      if (split) {
        const t = l / 255, ws = (1 - t) * (1 - t) * split, wh = t * t * split;
        r += sh[0] * ws + hi[0] * wh; g += sh[1] * ws + hi[1] * wh; b += sh[2] * ws + hi[2] * wh;
      }
      if (vig > 0) {
        const nx = (x - cx) * rx, d2 = nx * nx + ny2;
        if (d2 > 0.35) { const f = 1 - vig * Math.min(1, (d2 - 0.35) / 1.3); r *= f; g *= f; b *= f; }
      }
      if (grain) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const nz = (seed / 0x7fffffff - 0.5) * grain;
        r += nz; g += nz; b += nz;
      }
      dst[i] = r; dst[i + 1] = g; dst[i + 2] = b; dst[i + 3] = 255;
    }
  }
}

/** Gambar foto + bingkai + cap tanggal ke canvas target (ukurannya diatur ulang). */
export function composeInto(target, photo, frame, dateText) {
  const W = photo.width, H = photo.height, m = Math.min(W, H);
  let l = 0, t = 0, r = 0, b = 0, bg = null;
  if (frame === 'tipis') { l = t = r = b = Math.round(m * 0.03); bg = '#FBFAF7'; }
  else if (frame === 'polaroid') { l = t = r = Math.round(W * 0.05); b = Math.round(W * 0.2); bg = '#FBFAF7'; }
  else if (frame === 'hitam') { l = t = r = b = Math.round(m * 0.035); bg = '#111214'; }
  target.width = W + l + r;
  target.height = H + t + b;
  const ctx = target.getContext('2d');
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, target.width, target.height); }
  ctx.drawImage(photo, l, t);
  if (dateText) {
    const fs = Math.max(12, Math.round(W * 0.045));
    ctx.save();
    ctx.font = '700 ' + fs + 'px "Courier New", Courier, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'rgba(255,140,40,0.85)';
    ctx.shadowBlur = fs * 0.45;
    ctx.fillStyle = '#FF9F43';
    ctx.fillText(dateText, l + W - Math.round(W * 0.05), t + H - Math.round(W * 0.05));
    ctx.restore();
  }
}

const pad = (n) => String(n).padStart(2, '0');
const dateStamp = (d) => '’' + String(d.getFullYear()).slice(2) + ' ' + pad(d.getMonth() + 1) + ' ' + pad(d.getDate());
const fileName = (d) => 'AutoAimCam_' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.jpg';

function scaled(src, maxSide) {
  const s = Math.min(1, maxSide / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * s));
  c.height = Math.max(1, Math.round(src.height * s));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}

const fmt = (n) => (n > 0 ? '+' + n : String(n));

export function createEditor(hooks) {
  const $ = (id) => document.getElementById(id);
  const stage = $('edCanvas');
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d');
  let full = null, base = null, baseData = null, workImage = null, meta = null;
  let st = defaultState();
  let version = 0, ready = null, preparing = false, prepTimer = 0, raf = 0, delTimer = 0;

  // --- tombol gaya ---
  const presetList = $('presetList');
  const presetBtns = PRESETS.map((p) => {
    const btn = document.createElement('button');
    btn.className = 'preset';
    btn.type = 'button';
    const cv = document.createElement('canvas');
    cv.width = 96; cv.height = 120;
    cv.className = 'pthumb';
    const label = document.createElement('span');
    label.textContent = p.name;
    btn.append(cv, label);
    btn.addEventListener('click', () => { st.preset = p.id; syncControls(); changed(); });
    presetList.append(btn);
    return { id: p.id, btn, cv };
  });

  // --- tombol bingkai ---
  const frameList = $('frameList');
  const frameBtns = FRAMES.map((f) => {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.type = 'button';
    btn.textContent = f.name;
    btn.addEventListener('click', () => { st.frame = f.id; syncControls(); changed(); });
    frameList.append(btn);
    return { id: f.id, btn };
  });
  $('btnDate').addEventListener('click', () => { st.date = !st.date; syncControls(); changed(); });

  // --- slider ---
  for (const s of SLIDERS) {
    $(s.id).addEventListener('input', (e) => {
      st.adj[s.key] = Number(e.target.value);
      $(s.out).textContent = s.key === 'vin' ? String(st.adj[s.key]) : fmt(st.adj[s.key]);
      changed();
    });
  }

  // --- tab ---
  const tabGaya = $('tabGaya'), tabAtur = $('tabAtur');
  function showTab(which) {
    const g = which === 'gaya';
    tabGaya.setAttribute('aria-selected', String(g));
    tabAtur.setAttribute('aria-selected', String(!g));
    $('panelGaya').hidden = !g;
    $('panelAtur').hidden = g;
    requestAnimationFrame(render);
  }
  tabGaya.addEventListener('click', () => showTab('gaya'));
  tabAtur.addEventListener('click', () => showTab('atur'));

  function syncControls() {
    for (const b of presetBtns) b.btn.setAttribute('aria-pressed', String(b.id === st.preset));
    for (const b of frameBtns) b.btn.setAttribute('aria-pressed', String(b.id === st.frame));
    $('btnDate').setAttribute('aria-pressed', String(st.date));
    for (const s of SLIDERS) {
      $(s.id).value = String(st.adj[s.key]);
      $(s.out).textContent = s.key === 'vin' ? String(st.adj[s.key]) : fmt(st.adj[s.key]);
    }
  }

  function renderThumbs() {
    // potongan tengah foto (4:5) untuk tiap gaya
    const tw = 96, th = 120;
    const ar = tw / th;
    let sw = base.width, sh = sw / ar;
    if (sh > base.height) { sh = base.height; sw = sh * ar; }
    const tmp = document.createElement('canvas');
    tmp.width = tw; tmp.height = th;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(base, (base.width - sw) / 2, (base.height - sh) / 2, sw, sh, 0, 0, tw, th);
    const src = tctx.getImageData(0, 0, tw, th);
    for (const b of presetBtns) {
      const ctx = b.cv.getContext('2d');
      const out = ctx.createImageData(tw, th);
      renderPixels(src.data, out.data, tw, th, params(b.id, { exp: 0, con: 0, sat: 0, warm: 0, vin: 0 }));
      ctx.putImageData(out, 0, 0);
    }
  }

  function render() {
    if (!baseData) return;
    renderPixels(baseData.data, workImage.data, base.width, base.height, params(st.preset, st.adj));
    wctx.putImageData(workImage, 0, 0);
    composeInto(stage, work, st.frame, st.date ? dateStamp(meta.date) : '');
  }

  function changed() {
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); });
    version++;
    ready = null;
    clearTimeout(prepTimer);
    prepTimer = setTimeout(prepare, 650);
    updateSave();
  }

  const saveBtn = $('edSave');
  function updateSave() {
    const ok = !!ready && ready.version === version;
    saveBtn.disabled = !ok;
    saveBtn.textContent = ok ? 'Simpan ke Foto' : 'Menyiapkan…';
  }

  async function prepare() {
    if (!full) return;
    const v = version;
    preparing = true;
    try {
      const w = full.width, h = full.height;
      const src = full.getContext('2d').getImageData(0, 0, w, h);
      const outC = document.createElement('canvas');
      outC.width = w; outC.height = h;
      const octx = outC.getContext('2d');
      const outI = octx.createImageData(w, h);
      renderPixels(src.data, outI.data, w, h, params(st.preset, st.adj));
      octx.putImageData(outI, 0, 0);
      const comp = document.createElement('canvas');
      composeInto(comp, outC, st.frame, st.date ? dateStamp(meta.date) : '');
      outC.width = 0; outC.height = 0;
      const blob = await new Promise((res) => comp.toBlob(res, 'image/jpeg', 0.92));
      comp.width = 0; comp.height = 0;
      if (v === version && blob) ready = { version: v, file: new File([blob], fileName(meta.date), { type: 'image/jpeg' }) };
    } catch (e) {
      console.warn('Gagal menyiapkan foto', e);
      hooks.toast('Foto gagal disiapkan. Coba ubah sedikit lalu simpan lagi.');
    } finally {
      preparing = false;
      updateSave();
    }
  }

  async function save() {
    if (!ready || ready.version !== version) return;
    const file = ready.file;
    if (navigator.share && navigator.canShare) {
      let can = false;
      try { can = navigator.canShare({ files: [file] }); } catch (e) { can = false; }
      if (can) {
        try {
          await navigator.share({ files: [file] });
          hooks.toast('Kalau tadi kamu pilih “Simpan Gambar”, fotonya sudah ada di app Foto.');
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;
          console.warn('Share gagal', e);
        }
      }
    }
    showSheet(file);
  }

  let sheetUrl = '';
  function showSheet(file) {
    if (sheetUrl) URL.revokeObjectURL(sheetUrl);
    sheetUrl = URL.createObjectURL(file);
    $('saveImg').src = sheetUrl;
    const dl = $('saveDl');
    dl.href = sheetUrl;
    dl.download = file.name;
    $('saveSheet').hidden = false;
  }
  $('saveClose').addEventListener('click', () => {
    $('saveSheet').hidden = true;
    $('saveImg').removeAttribute('src');
    if (sheetUrl) { URL.revokeObjectURL(sheetUrl); sheetUrl = ''; }
  });

  saveBtn.addEventListener('click', save);
  $('edReset').addEventListener('click', () => { st = defaultState(); syncControls(); changed(); });
  $('edBack').addEventListener('click', () => hooks.onClose('back'));
  const delBtn = $('edDelete');
  delBtn.addEventListener('click', () => {
    if (delBtn.dataset.confirm === '1') {
      clearTimeout(delTimer);
      delBtn.dataset.confirm = '';
      delBtn.textContent = 'Hapus';
      hooks.onClose('delete');
      return;
    }
    delBtn.dataset.confirm = '1';
    delBtn.textContent = 'Yakin hapus?';
    clearTimeout(delTimer);
    delTimer = setTimeout(() => { delBtn.dataset.confirm = ''; delBtn.textContent = 'Hapus'; }, 2500);
  });

  return {
    open(canvas, m) {
      full = canvas;
      meta = m && m.date ? m : { date: new Date() };
      base = scaled(full, PREVIEW_MAX);
      baseData = base.getContext('2d').getImageData(0, 0, base.width, base.height);
      work.width = base.width;
      work.height = base.height;
      workImage = wctx.createImageData(base.width, base.height);
      st = defaultState();
      delBtn.dataset.confirm = '';
      delBtn.textContent = 'Hapus';
      syncControls();
      renderThumbs();
      showTab('gaya');
      render();
      changed();
    },
    release() {
      clearTimeout(prepTimer);
      ready = null;
      baseData = null;
      workImage = null;
      if (base) { base.width = 0; base.height = 0; base = null; }
      full = null;
    },
    get busy() { return preparing; },
  };
}
