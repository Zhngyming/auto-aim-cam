// Auto Aim Cam — pendeteksi objek di HP (MediaPipe + EfficientDet-Lite0, 80 jenis benda umum).
// Semua file AI ada di repo ini, jadi foto tidak pernah dikirim ke server mana pun.

const LABELS_ID = {
  person: 'orang', bicycle: 'sepeda', car: 'mobil', motorcycle: 'motor', airplane: 'pesawat', bus: 'bus',
  train: 'kereta', truck: 'truk', boat: 'perahu', 'traffic light': 'lampu lalu lintas', 'fire hydrant': 'hidran',
  'stop sign': 'rambu stop', 'parking meter': 'meteran parkir', bench: 'bangku', bird: 'burung', cat: 'kucing',
  dog: 'anjing', horse: 'kuda', sheep: 'domba', cow: 'sapi', elephant: 'gajah', bear: 'beruang', zebra: 'zebra',
  giraffe: 'jerapah', backpack: 'ransel', umbrella: 'payung', handbag: 'tas tangan', tie: 'dasi', suitcase: 'koper',
  frisbee: 'frisbee', skis: 'ski', snowboard: 'papan seluncur', 'sports ball': 'bola', kite: 'layangan',
  'baseball bat': 'tongkat bisbol', 'baseball glove': 'sarung tangan bisbol', skateboard: 'skateboard',
  surfboard: 'papan selancar', 'tennis racket': 'raket tenis', bottle: 'botol', 'wine glass': 'gelas kaki',
  cup: 'gelas', fork: 'garpu', knife: 'pisau', spoon: 'sendok', bowl: 'mangkuk', banana: 'pisang', apple: 'apel',
  sandwich: 'roti lapis', orange: 'jeruk', broccoli: 'brokoli', carrot: 'wortel', 'hot dog': 'hot dog',
  pizza: 'pizza', donut: 'donat', cake: 'kue', chair: 'kursi', couch: 'sofa', 'potted plant': 'tanaman',
  bed: 'kasur', 'dining table': 'meja', toilet: 'toilet', tv: 'TV', laptop: 'laptop', mouse: 'mouse',
  remote: 'remote', keyboard: 'keyboard', 'cell phone': 'HP', microwave: 'microwave', oven: 'oven',
  toaster: 'pemanggang roti', sink: 'wastafel', refrigerator: 'kulkas', book: 'buku', clock: 'jam', vase: 'vas',
  scissors: 'gunting', 'teddy bear': 'boneka', 'hair drier': 'pengering rambut', toothbrush: 'sikat gigi',
};

const ANIMALS = ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe'];
const FOOD = ['banana', 'apple', 'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake'];
const FURNITURE = ['chair', 'couch', 'bed', 'dining table', 'bench', 'toilet', 'sink', 'refrigerator', 'oven', 'microwave', 'toaster'];
const NICE = ['potted plant', 'vase', 'clock', 'teddy bear', 'book', 'cup', 'wine glass', 'bottle', 'bowl', 'umbrella', 'kite', 'bicycle', 'motorcycle', 'car', 'boat'];

export function labelId(en) { return LABELS_ID[en] || en; }

// Seberapa "layak jadi objek foto" tiap jenis benda.
export function classWeight(en) {
  if (en === 'person') return 1.25;
  if (ANIMALS.includes(en)) return 1.35;
  if (FOOD.includes(en)) return 1.15;
  if (NICE.includes(en)) return 1.0;
  if (FURNITURE.includes(en)) return 0.55;
  return 0.8;
}

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Gagal mengunduh ' + url + ' (' + res.status + ')');
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !res.body.getReader || !total) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (onProgress) onProgress(1);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (onProgress) onProgress(Math.min(1, got / total));
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/**
 * Muat pendeteksi. onProgress(0..1) dipanggil selama model diunduh.
 * Hasil: { detect(canvas) -> [{label (Inggris), score, x, y, w, h}] dalam piksel canvas }
 */
export async function loadDetector(onProgress) {
  const root = new URL('../', import.meta.url);
  const mp = await import(new URL('vendor/mediapipe/vision_bundle.mjs', root).href);
  const fileset = await mp.FilesetResolver.forVisionTasks(new URL('vendor/mediapipe/wasm', root).href);
  // Unduh mesin AI (wasm) dulu supaya progresnya kelihatan; MediaPipe nanti memakai salinan yang sudah tersimpan.
  const report = (from, span) => (p) => { if (onProgress) onProgress(from + p * span); };
  try {
    if (fileset.wasmBinaryPath) await fetchWithProgress(fileset.wasmBinaryPath, report(0, 0.55));
  } catch (e) {
    console.warn('Pra-unduh mesin AI gagal, lanjut biasa', e);
  }
  const model = await fetchWithProgress(new URL('models/efficientdet_lite0.tflite', root).href, report(0.55, 0.42));

  const make = (delegate) => mp.ObjectDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: model, delegate },
    scoreThreshold: 0.3,
    maxResults: 10,
    runningMode: 'IMAGE',
  });

  let det = null;
  let usingGpu = false;
  try {
    det = await make('GPU');
    usingGpu = true;
  } catch (e) {
    console.warn('GPU tidak bisa dipakai, pindah ke CPU', e);
    det = await make('CPU');
  }

  // Uji sekali; kalau GPU bermasalah, pindah ke CPU.
  const probe = document.createElement('canvas');
  probe.width = 64; probe.height = 64;
  try {
    det.detect(probe);
  } catch (e) {
    if (!usingGpu) throw e;
    console.warn('Deteksi GPU gagal, pindah ke CPU', e);
    try { det.close(); } catch (_) { /* abaikan */ }
    det = await make('CPU');
    usingGpu = false;
    det.detect(probe);
  }

  return {
    gpu: usingGpu,
    detect(source) {
      try {
        const res = det.detect(source);
        return (res.detections || []).map((d) => {
          const c = d.categories && d.categories[0];
          const b = d.boundingBox;
          return { label: c ? c.categoryName : '', score: c ? c.score : 0, x: b.originX, y: b.originY, w: b.width, h: b.height };
        }).filter((d) => d.label && d.w > 2 && d.h > 2);
      } catch (e) {
        console.warn('Deteksi gagal', e);
        return [];
      }
    },
  };
}
