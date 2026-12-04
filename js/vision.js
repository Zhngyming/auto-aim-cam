// Auto Aim Cam — analisis gambar yang berjalan di HP:
// pencari objek menonjol (saliency), pelacak objek, dan pengukur cahaya.

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function iou(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const uni = a.w * a.h + b.w * b.h - inter;
  return uni > 0 ? inter / uni : 0;
}

// ---------- warna: sRGB -> Lab ----------
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
const fLab = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

function toLab(r, g, b, out, o) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = fLab((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = fLab(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = fLab((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  out[o] = 116 * y - 16;
  out[o + 1] = 500 * (x - y);
  out[o + 2] = 200 * (y - z);
}

function colorName(h, L) {
  if (h >= 20 && h < 55) return L < 45 ? 'cokelat' : 'merah';
  if (h >= 55 && h < 90) return L < 50 ? 'cokelat' : 'oranye';
  if (h >= 90 && h < 115) return 'kuning';
  if (h >= 115 && h < 175) return 'hijau';
  if (h >= 175 && h < 235) return 'tosca';
  if (h >= 235 && h < 315) return 'biru';
  if (h >= 315 && h < 345) return 'ungu';
  return 'merah muda';
}

/**
 * Cari bagian gambar yang paling menonjol (beda warna/terang dari sekitarnya).
 * rgba: data piksel gambar kecil W x H.
 * Hasil: {x,y,w,h} relatif 0..1, strength (makin besar makin menonjol), label.
 */
export function findSalient(rgba, W, H, dbg) {
  const n = W * H;
  const lab = new Float32Array(n * 3);
  let mL = 0, mA = 0, mB = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 4, o = i * 3;
    toLab(rgba[p], rgba[p + 1], rgba[p + 2], lab, o);
    mL += lab[o]; mA += lab[o + 1]; mB += lab[o + 2];
  }
  mL /= n; mA /= n; mB /= n;

  // Tabel jumlah (integral image) supaya rata-rata kotak bisa dihitung cepat.
  const W1 = W + 1;
  const integ = (get) => {
    const I = new Float64Array(W1 * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) { row += get(y * W + x); I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; }
    }
    return I;
  };
  const boxMean = (I, x, y, r) => {
    const x0 = x - r < 0 ? 0 : x - r, y0 = y - r < 0 ? 0 : y - r;
    const x1 = x + r > W - 1 ? W - 1 : x + r, y1 = y + r > H - 1 ? H - 1 : y + r;
    const s = I[(y1 + 1) * W1 + x1 + 1] - I[y0 * W1 + x1 + 1] - I[(y1 + 1) * W1 + x0] + I[y0 * W1 + x0];
    return s / ((x1 - x0 + 1) * (y1 - y0 + 1));
  };
  const IL = integ((i) => lab[i * 3]), IA = integ((i) => lab[i * 3 + 1]), IB = integ((i) => lab[i * 3 + 2]);

  // Tepi (Sobel pada terang-gelap) -> kepadatan detail: benda biasanya bertekstur, langit/dinding polos.
  const Lp = (y, x) => lab[((y < 0 ? 0 : y > H - 1 ? H - 1 : y) * W + (x < 0 ? 0 : x > W - 1 ? W - 1 : x)) * 3];
  const edge = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const gx = Lp(y - 1, x + 1) + 2 * Lp(y, x + 1) + Lp(y + 1, x + 1) - Lp(y - 1, x - 1) - 2 * Lp(y, x - 1) - Lp(y + 1, x - 1);
      const gy = Lp(y + 1, x - 1) + 2 * Lp(y + 1, x) + Lp(y + 1, x + 1) - Lp(y - 1, x - 1) - 2 * Lp(y - 1, x) - Lp(y - 1, x + 1);
      edge[y * W + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  const IE = integ((i) => edge[i]);

  // Kontras pusat-sekitar: warna di titik ini dibanding warna lingkungannya.
  const rs = Math.max(5, Math.round(Math.min(W, H) / 6));
  const col = new Float32Array(n), tex = new Float32Array(n);
  let maxC = 1e-3, maxT = 1e-3;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const cL = boxMean(IL, x, y, 1), cA = boxMean(IA, x, y, 1), cB = boxMean(IB, x, y, 1);
      const dL = cL - boxMean(IL, x, y, rs), dA = cA - boxMean(IA, x, y, rs), dB = cB - boxMean(IB, x, y, rs);
      const gL = cL - mL, gA = cA - mA, gB = cB - mB;
      // gabungan: beda dari lingkungan sekitar + beda dari rata-rata seluruh foto
      const cv = 0.5 * Math.sqrt(0.5 * dL * dL + dA * dA + dB * dB) + 0.5 * Math.sqrt(0.5 * gL * gL + gA * gA + gB * gB);
      col[i] = cv;
      if (cv > maxC) maxC = cv;
      const tv = boxMean(IE, x, y, 3);
      tex[i] = tv;
      if (tv > maxT) maxT = tv;
    }
  }
  const sal = new Float32Array(n);
  let sum = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const nx = (x + 0.5) / W - 0.5, ny = (y + 0.5) / H - 0.5;
      const t = tex[i] / maxT;
      const s = (0.55 * (col[i] / maxC) + 0.45 * t * t) * (1 - 0.9 * (nx * nx + ny * ny));
      sal[i] = s;
      sum += s;
    }
  }
  if (dbg) { dbg.sal = sal; dbg.col = col; dbg.ed = tex; }
  const mean = sum / n;
  let v = 0;
  for (let i = 0; i < n; i++) { const d = sal[i] - mean; v += d * d; }
  const sd = Math.sqrt(v / n);

  // Coba beberapa ambang: ambang tinggi memisahkan benda kecil dari latar yang luas.
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const SIDE = [1, 0.6, 0.35, 0.2, 0.12];
  let best = null;
  for (const k of [1.0, 1.6, 2.2]) {
    const thr = mean + k * sd;
    seen.fill(0);
    for (let i = 0; i < n; i++) {
      if (seen[i] || sal[i] < thr) continue;
      let sp = 0;
      stack[sp++] = i; seen[i] = 1;
      let mass = 0, cnt = 0, bx0 = W, by0 = H, bx1 = -1, by1 = -1, sL = 0, sA = 0, sB = 0;
      while (sp > 0) {
        const j = stack[--sp];
        const x = j % W, y = (j - x) / W;
        mass += sal[j]; cnt++;
        sL += lab[j * 3]; sA += lab[j * 3 + 1]; sB += lab[j * 3 + 2];
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
        if (x > 0 && !seen[j - 1] && sal[j - 1] >= thr) { seen[j - 1] = 1; stack[sp++] = j - 1; }
        if (x < W - 1 && !seen[j + 1] && sal[j + 1] >= thr) { seen[j + 1] = 1; stack[sp++] = j + 1; }
        if (y > 0 && !seen[j - W] && sal[j - W] >= thr) { seen[j - W] = 1; stack[sp++] = j - W; }
        if (y < H - 1 && !seen[j + W] && sal[j + W] >= thr) { seen[j + W] = 1; stack[sp++] = j + W; }
      }
      if (cnt < 4) continue;
      // bagian yang menempel di tepi foto biasanya latar (langit, tanah, dinding)
      const sides = (bx0 === 0) + (by0 === 0) + (bx1 === W - 1) + (by1 === H - 1);
      const frac = cnt / n;
      const areaF = frac > 0.3 ? 0.35 : frac > 0.15 ? 0.7 : 1;
      const score = (mass / cnt) * Math.pow(frac, 0.35) * SIDE[sides] * areaF;
      if (!best || score > best.score) best = { score, mass, cnt, bx0, by0, bx1, by1, L: sL / cnt, A: sA / cnt, B: sB / cnt };
    }
  }
  if (!best) return null;

  const padX = (best.bx1 - best.bx0 + 1) * 0.15, padY = (best.by1 - best.by0 + 1) * 0.15;
  const x0 = Math.max(0, best.bx0 - padX), y0 = Math.max(0, best.by0 - padY);
  const x1 = Math.min(W, best.bx1 + 1 + padX), y1 = Math.min(H, best.by1 + 1 + padY);
  const chroma = Math.hypot(best.A, best.B);
  let hue = Math.atan2(best.B, best.A) * 180 / Math.PI;
  if (hue < 0) hue += 360;
  let label = 'objek menonjol';
  if (best.L > 78 && best.L - mL > 12) label = 'area terang';
  else if (chroma > 22) label = 'objek ' + colorName(hue, best.L);
  return {
    x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H,
    strength: best.mass / best.cnt / (mean + 1e-3),
    label, kind: 'sal',
  };
}

/**
 * Pelacak objek: mencocokkan pola (template) objek di setiap frame baru
 * memakai korelasi silang ternormalisasi (NCC) pada gambar abu-abu kecil.
 */
export class Tracker {
  constructor() { this.active = false; }

  init(gray, W, H, box) {
    const bw = Math.max(8, Math.min(W, Math.round(box.w)));
    const bh = Math.max(8, Math.min(H, Math.round(box.h)));
    const bx = clamp(Math.round(box.x + box.w / 2 - bw / 2), 0, W - bw);
    const by = clamp(Math.round(box.y + box.h / 2 - bh / 2), 0, H - bh);
    const step = Math.max(1, Math.round(Math.sqrt((bw * bh) / 700)));
    const offs = [];
    for (let y = 0; y < bh; y += step) for (let x = 0; x < bw; x += step) offs.push(y * W + x);
    this.W = W; this.H = H; this.bw = bw; this.bh = bh; this.x = bx; this.y = by;
    this.offs = Int32Array.from(offs);
    this.n = offs.length;
    this.t = new Float32Array(this.n);
    this.vals = new Float32Array(this.n);
    this._setTemplate(gray, bx, by, 1);
    this.vx = 0; this.vy = 0; this.score = 1; this.active = true;
  }

  _setTemplate(gray, bx, by, blend) {
    const base = by * this.W + bx, n = this.n, t = this.t, offs = this.offs, vals = this.vals;
    let s = 0, s2 = 0;
    for (let i = 0; i < n; i++) { const v = gray[base + offs[i]]; vals[i] = v; s += v; s2 += v * v; }
    const m = s / n, sd = Math.sqrt(Math.max(1e-6, s2 / n - m * m));
    if (blend >= 1) {
      for (let i = 0; i < n; i++) t[i] = (vals[i] - m) / sd;
    } else {
      let a = 0, b = 0;
      for (let i = 0; i < n; i++) { const z = t[i] * (1 - blend) + ((vals[i] - m) / sd) * blend; t[i] = z; a += z; b += z * z; }
      const mm = a / n, ss = Math.sqrt(Math.max(1e-6, b / n - mm * mm));
      for (let i = 0; i < n; i++) t[i] = (t[i] - mm) / ss;
    }
    this.flat = sd < 0.015;
  }

  _ncc(gray, bx, by) {
    const base = by * this.W + bx, n = this.n, t = this.t, offs = this.offs;
    let s = 0, s2 = 0, st = 0;
    for (let i = 0; i < n; i++) { const v = gray[base + offs[i]]; s += v; s2 += v * v; st += v * t[i]; }
    const m = s / n, varI = s2 / n - m * m;
    if (varI < 1e-6) return 0;
    return st / (n * Math.sqrt(varI));
  }

  update(gray) {
    if (!this.active) return 0;
    const maxX = this.W - this.bw, maxY = this.H - this.bh;
    const px = clamp(Math.round(this.x + this.vx), 0, maxX);
    const py = clamp(Math.round(this.y + this.vy), 0, maxY);
    const R = Math.min(64, Math.max(8, Math.round(Math.max(this.bw, this.bh) * 0.45), Math.round(Math.hypot(this.vx, this.vy) * 1.5)));
    const cs = Math.max(1, Math.round(R / 10));
    let best = -2, bx = px, by = py;
    for (let dy = -R; dy <= R; dy += cs) {
      const y = py + dy;
      if (y < 0 || y > maxY) continue;
      for (let dx = -R; dx <= R; dx += cs) {
        const x = px + dx;
        if (x < 0 || x > maxX) continue;
        const sc = this._ncc(gray, x, y);
        if (sc > best) { best = sc; bx = x; by = y; }
      }
    }
    if (cs > 1) {
      const cx = bx, cy = by;
      for (let dy = 1 - cs; dy < cs; dy++) {
        const y = cy + dy;
        if (y < 0 || y > maxY) continue;
        for (let dx = 1 - cs; dx < cs; dx++) {
          const x = cx + dx;
          if (x < 0 || x > maxX || (dx === 0 && dy === 0)) continue;
          const sc = this._ncc(gray, x, y);
          if (sc > best) { best = sc; bx = x; by = y; }
        }
      }
    }
    this.score = best;
    if (best > 0.45) {
      this.vx = 0.6 * this.vx + 0.4 * (bx - this.x);
      this.vy = 0.6 * this.vy + 0.4 * (by - this.y);
      this.x = bx; this.y = by;
      if (best > 0.85) this._setTemplate(gray, bx, by, 0.12);
    } else {
      this.vx *= 0.5; this.vy *= 0.5;
    }
    return best;
  }
}

/**
 * Ukur cahaya di area yang terlihat (view) dan di objek (box).
 * view & box: koordinat relatif 0..1 terhadap gambar rgba (W x H).
 */
export function lightStats(rgba, W, H, view, box) {
  const vx0 = clamp(Math.floor(view.x * W), 0, W), vy0 = clamp(Math.floor(view.y * H), 0, H);
  const vx1 = clamp(Math.ceil((view.x + view.w) * W), 0, W), vy1 = clamp(Math.ceil((view.y + view.h) * H), 0, H);
  let bx0 = -1, by0 = -1, bx1 = -1, by1 = -1;
  if (box) {
    bx0 = Math.floor(box.x * W); by0 = Math.floor(box.y * H);
    bx1 = Math.ceil((box.x + box.w) * W); by1 = Math.ceil((box.y + box.h) * H);
  }
  let n = 0, sum = 0, clip = 0, dark = 0, sR = 0, sBl = 0, nb = 0, sumB = 0;
  for (let y = vy0; y < vy1; y += 2) {
    for (let x = vx0; x < vx1; x += 2) {
      const p = (y * W + x) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const L = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      n++; sum += L; sR += r; sBl += b;
      if (L > 0.96) clip++;
      if (L < 0.06) dark++;
      if (x >= bx0 && x < bx1 && y >= by0 && y < by1) { nb++; sumB += L; }
    }
  }
  if (!n) return null;
  const Lf = sum / n;
  return {
    Lf,
    Ls: nb ? sumB / nb : Lf,
    Lbg: n - nb > 0 ? (sum - sumB) / (n - nb) : Lf,
    clip: clip / n,
    dark: dark / n,
    warm: sR / Math.max(1, sBl),
  };
}
