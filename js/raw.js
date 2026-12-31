/* Opens camera RAW files. LibRaw (js/raw-decoder.js, loaded with the first RAW) reads the sensor data in a worker, which
   hands over the sensor's own red, green and blue at full depth. The shader develops them with one neutral tone curve, a
   plain, natural picture for the looks to start from, so exposure, white balance, highlights and shadows are set before
   anything is lost. If a file can't be developed, the JPEG that the camera stored inside it is used instead. */
(() => {
'use strict';
const KINDS = 'dng raf cr2 cr3 crw nef nrw arw sr2 srf srw rw2 rwl orf ori pef 3fr fff iiq erf mrw mos mef kdc dcr gpr'.split(' ');
const is = file => KINDS.includes(file.name.split('.').pop().toLowerCase());

/* ---------- In the worker ----------
   This function's source is copied into the worker, after LibRaw's, so it can't use anything from outside itself. */
function worker() {
  let M, lib, meta, map;
  const call = (name, ...a) => M.cwrap(name, 'number', a.map(() => 'number'))(...a);
  const words = (name, a) => M.cwrap(name, 'string', ['number'])(a);
  const must = code => { if (code) throw new Error(words('libraw_strerror', code)); };
  const picture = maker => {
    const err = M._malloc(4), at = call(maker, lib, err), code = new DataView(M.HEAPU8.buffer).getInt32(err, true); M._free(err);
    if (!at) throw new Error(code ? words('libraw_strerror', code) : 'out of memory');
    return { at, jpeg: call('wlibraw_image_type', at) === 1, w: call('wlibraw_image_width', at), h: call('wlibraw_image_height', at), colors: call('wlibraw_image_colors', at), size: call('wlibraw_image_data_size', at), data: call('wlibraw_image_data', at) };
  };
  const free = pic => M.cwrap('libraw_dcraw_clear_mem', null, ['number'])(pic.at);

  async function open({ wasm, file, shading }) {
    M = await Module({ wasmBinary: wasm, locateFile: name => name, print() {}, printErr() {} }); map = shading;
    const at = M._malloc(file.length); if (!at) throw new Error('out of memory');
    M.HEAPU8.set(file, at);
    lib = call('libraw_init', 0); must(call('libraw_open_buffer', lib, at, file.length));
    meta = JSON.parse(words('wlibraw_metadata_json', lib));
    let thumb = null;
    try { must(call('libraw_unpack_thumb', lib)); const t = picture('libraw_dcraw_make_mem_thumb'); if (t.jpeg) thumb = M.HEAPU8.slice(t.data, t.data + t.size); free(t); } catch { /* not every file has one */ }
    postMessage({ meta, thumb });
  }
  const xtrans = () => /fuji/i.test(meta.normalizedMake) && !meta.dngVersion;   // three passes instead of one would take twice as long for no visible gain
  /* Linear 16-bit colours of the sensor itself, with the camera's white balance. Highlights are blended where one colour clipped before the others. */
  function process(half) {
    const p = M._malloc(80), v = new DataView(M.HEAPU8.buffer, p, 80);
    for (let i = 0; i < 80; i += 4) v.setInt32(i, 0, true);
    [half, 16, 0, xtrans() ? 2 : 3, 1, 0, 1, 2, -1, 0].forEach((x, i) => v.setInt32(i * 4, x, true));   // half size, bits, colours as they are, quality, camera WB, auto WB, no auto brightness, highlights, flip, four colours
    v.setFloat32(40, 1, true); v.setInt32(60, 1, true); v.setFloat64(64, 1, true); v.setFloat64(72, 1, true);   // brightness, own gamma: none
    M.cwrap('wlibraw_apply_params', null, ['number', 'number'])(lib, p); M._free(p);
    must(call('libraw_dcraw_process', lib));
    return picture('libraw_dcraw_make_mem_image');
  }
  /* The curve that camera JPEGs share, once brightness is lined up: measured from eight makers' files. The exposure is the
     one that brings this photo closest to the camera's own preview, given as luminance at evenly spaced percentiles. */
  const S = x => { const p = x ** 1.5; return p / (p + .102); };
  const code = y => y <= .0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - .055, light = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  /* How light is stored: along that curve up to KNEE, which spreads the steps the way the eye does, then evenly in stops,
     so highlights that the curve squeezes into white keep their detail. light() in engine.js is the way back. */
  const KNEE = .4, LOW = S(KNEE), RISE = 1.5 * LOW * (1 - LOW), keep = x => x < KNEE ? S(x) : LOW + RISE * Math.log(x / KNEE);
  const matrix = () => { const m = meta.rgbCam?.map(r => r.slice(0, 3)); return m?.length === 3 && m.every(r => Math.abs(r[0] + r[1] + r[2] - 1) < .05) ? m : [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; };   // sensor colours to sRGB
  const perGreen = () => { const m = meta.cameraMultipliers; return (m[1] > 0 ? Math.max(m[0], m[1], m[2]) / m[1] : 2) / 65535; };   // makes 1 the value where green clips
  /* Sensors clip a little earlier than the file says, and not each colour alike, which leaves blown-out areas slightly pink.
     The brightest pixels, when many share one colour, show by how much. */
  function clean(src) {
    const step = 3 * Math.max(1, Math.floor(src.length / 3 / 2e5)), y = [], low = .9 / perGreen(); for (let i = 0; i < src.length - 2; i += step) y.push(src[i] + src[i + 1] + src[i + 2]);
    const edge = .99 * Float32Array.from(y).sort()[Math.floor(y.length * .9999)]; if (edge < 3.3 * low) return;
    const sum = [0, 0, 0]; let n = 0; y.forEach((v, i) => { if (v >= edge) { for (let c = 0; c < 3; c++) sum[c] += src[i * step + c]; n++; } }); if (n < y.length * 5e-4) return;
    const mean = (sum[0] + sum[1] + sum[2]) / 3 / n, off = sum.map(v => mean - v / n), most = off.map(v => 65535 - v); if (off.some(v => Math.abs(v) > .04 * mean)) return;   // more than that is a real colour
    for (let i = 0; i < src.length; i += 3) {
      const t = ((src[i] + src[i + 1] + src[i + 2]) / 3 / low - 1) * 5; if (t <= 0) continue;
      for (let c = 0; c < 3; c++) src[i + c] = Math.min(most[c], src[i + c]) + off[c] * Math.min(1, t);
    }
  }
  function curveFor(src, aim, rgb) {
    const unit = perGreen();
    let gain = 1;
    if (aim) {
      const lum = [], step = 3 * Math.max(1, Math.floor(src.length / 3 / 60000)), [r, g, b] = [0, 1, 2].map(i => .2126 * rgb[0][i] + .7152 * rgb[1][i] + .0722 * rgb[2][i]);
      for (let i = 0; i < src.length - 2; i += step) lum.push(Math.max(0, r * src[i] + g * src[i + 1] + b * src[i + 2]) * unit);
      lum.sort((a, b) => a - b);
      const x = aim.map((_, i) => lum[Math.floor((i + 1) / (aim.length + 1) * lum.length)]), want = aim.map(code);
      let best = Infinity;
      for (let e = -1.5; e <= 4; e += .05) {
        let d = 0; for (let i = 0; i < x.length; i++) d += (code(S(x[i] * 2 ** e)) - want[i]) ** 2;
        if (d < best) { best = d; gain = 2 ** e; }
      }
    }
    const white = S(gain), k = (1 / white - 1) / white ** 4, seen = x => { const s = S(x); return s * (1 + k * s ** 4); };   // reaches white exactly where the sensor clips
    /* T: sensor value → step on an even scale to the eye. Y: step → stored value. C: step → what the curve makes of it. B: the way back from C, by square root. */
    const T = new Int32Array(65536); for (let i = 0; i < 65536; i++) T[i] = 65280 * code(keep(i * unit * gain));
    const n = T[65535] + 1, Y = new Float32Array(n), C = new Float32Array(n), B = new Float32Array(4097);
    for (let i = 0; i < n; i++) { const y = Y[i] = light(i / 65280); C[i] = y < LOW ? y * (1 + k * y ** 4) : seen(KNEE * Math.exp((y - LOW) / RISE)); }
    const most = Math.sqrt(C[n - 1]); for (let i = 0, j = 0; i <= 4096; i++) { const c = (i / 4096 * most) ** 2; while (j < n - 2 && C[j + 1] < c) j++; const d = C[j + 1] - C[j]; B[i] = Y[j] + (Y[j + 1] - Y[j]) * (d > 0 ? Math.min(1, Math.max(0, (c - C[j]) / d)) : 0); }
    return { T, Y, C, B, most, gain, unit, seen };
  }
  /* An iPhone builds its RAW from several exposures, which leaves it paler than any other camera's: bring its colour level with Apple's own version. */
  function vividness(src, { gain, unit, seen }, want, rgb) {
    if (!want || !/apple/i.test(meta.make)) return 1;
    const step = 3 * Math.max(1, Math.floor(src.length / 3 / 20000)); let sum = 0, n = 0;
    for (let i = 0; i < src.length - 2; i += step, n++) { const c = rgb.map(r => code(Math.min(1, seen(Math.max(0, r[0] * src[i] + r[1] * src[i + 1] + r[2] * src[i + 2]) * unit * gain)))); sum += Math.max(...c) - Math.min(...c); }
    return Math.min(1.4, Math.max(1, want * n / sum));
  }
  /* Lens shading that phones leave for the editor to correct: gains on a small grid, one set per colour, laid over the sensor. */
  function shade(src, W, H) {
    const { w, h, gains } = map, turn = meta.flip, at = (g, u, v) => {
      const x = Math.min(w - 1, Math.max(0, u * (w - 1))), y = Math.min(h - 1, Math.max(0, v * (h - 1))), i = Math.min(w - 2, x | 0), j = Math.min(h - 2, y | 0), a = x - i, b = y - j;
      return (g[j * w + i] * (1 - a) + g[j * w + i + 1] * a) * (1 - b) + (g[(j + 1) * w + i] * (1 - a) + g[(j + 1) * w + i + 1] * a) * b;
    };
    const cells = 64, line = [0, 1, 2].map(() => new Float32Array(cells + 1)), low = Math.min(...gains.map(g => g.reduce((a, b) => Math.min(a, b))));
    for (let y = 0, o = 0; y < H; y++) {
      for (let c = 0; c <= cells; c++) {
        const X = c / cells, Y = y / H, [u, v] = turn === 6 ? [Y, 1 - X] : turn === 5 ? [1 - Y, X] : turn === 3 ? [1 - X, 1 - Y] : [X, Y];
        for (let k = 0; k < 3; k++) line[k][c] = at(gains[k], u, v) / low;
      }
      for (let x = 0; x < W; x++) {
        const f = x / W * cells, i = f | 0, a = f - i;
        for (let k = 0; k < 3; k++, o++) src[o] = Math.min(65535, src[o] * (line[k][i] + (line[k][i + 1] - line[k][i]) * a));
      }
    }
  }
  /* The picture, and smaller copies of it for the shader to draw small views from. Each number is a 9-bit fraction with an
     exponent shared by the three colours: steps of a third of a percent from the deepest shadow to the brightest light,
     finer than the sensor's own noise. A little noise hides them. Colour, not detail, is averaged over a few pixels, which
     removes the false colours of fine patterns and most colour noise. Full-size photos also get the light sharpening every camera applies. */
  function finish(src, W, H, { T, Y, C, B, most }, { sharp, soft }) {
    const sizes = [[W, H, 0]]; let all = W * H;
    for (let w = W >> 1, h = H >> 1; Math.min(w, h) >= 8; w >>= 1, h >>= 1) { sizes.push([w, h, all]); all += w * h; }
    const out = new Uint32Array(all), dots = Float32Array.from(crypto.getRandomValues(new Uint8Array(65536)), v => (v + .5) / 256), SCALE = Float64Array.from({ length: 32 }, (_, e) => 2 ** (24 - e)); let n = 0;
    const put = (o, r, g, b) => {
      const e = Math.max(0, 23 - Math.clz32((r > g ? r > b ? r : b : g > b ? g : b) * 16777216)), k = SCALE[e]; n = (n + 3) & 65535;
      out[o] = (e << 27 | Math.min(511, b * k + dots[n]) << 18 | Math.min(511, g * k + dots[n + 1 & 65535]) << 9 | Math.min(511, r * k + dots[n + 2 & 65535])) >>> 0;
    };
    /* Takes a picture row by row, and stores it at half the size. What is averaged is what you see, after the curve, as when a finished photo is made smaller. */
    const smaller = i => {
      if (!sizes[i]) return () => {};
      const [w, h, at] = sizes[i], [W, H] = sizes[i - 1], fx = W / w, fy = H / h, sum = new Float32Array(w * 3 + 3), next = smaller(i + 1), from = new Int32Array(w), a = new Float32Array(w), z = new Float32Array(w), k = 4096 / most; let y = 0, j = 0;
      for (let x = 0; x < w; x++) { const s = x * fx, f = Math.floor(s + 1e-6); from[x] = f * 3; a[x] = 1 - (s - f); z[x] = Math.max(0, fx - 1 - a[x]); }
      const add = (row, part) => { const p = part / fx / fy; for (let x = 0, o = 0; x < w; x++) { const i = from[x], A = a[x], Z = z[x]; for (let c = 0; c < 3; c++, o++) sum[o] += p * (A * row[i + c] + row[i + 3 + c] + Z * row[i + 6 + c]); } };
      const back = c => { const x = Math.sqrt(c) * k, i = x | 0; return i > 4095 ? B[4096] : B[i] + (B[i + 1] - B[i]) * (x - i); };
      return row => {
        const end = (j + 1) * fy, part = Math.min(1, end - y); add(row, part); if (++y < end - 1e-6) return;
        for (let x = 0, o = at + j * w; x < w; x++, o++) put(o, back(sum[x * 3]), back(sum[x * 3 + 1]), back(sum[x * 3 + 2]));
        next(sum); sum.fill(0); j++; if (part < 1 - 1e-6) add(row, 1 - part);
      };
    };
    const half = smaller(1), seen = new Float32Array(W * 3 + 3), last = Y.length - 1, reach = Math.max(1, soft), K = 2 * reach + 2;
    const ring = Array.from({ length: K }, () => ({ l: new Int32Array(W + 2), a: new Int32Array(W), b: new Int32Array(W) })), row = y => ring[(y + K) % K];
    const load = at => {
      const { l, a, b } = row(at);
      for (let x = 0, i = Math.min(H - 1, Math.max(0, at)) * W * 3; x < W; x++, i += 3) {
        const R = T[src[i]], G = T[src[i + 1]], B = T[src[i + 2]]; l[x + 1] = (R + 2 * G + B) >> 2; a[x] = R - G; b[x] = B - G;
      }
      l[0] = l[1]; l[W + 1] = l[W];
    };
    const sumA = new Int32Array(W), sumB = new Int32Array(W), each = 1 / (2 * soft + 1) ** 2;
    for (let y = -reach; y <= reach; y++) load(y);
    for (let y = -soft; y <= soft; y++) { const r = row(y); for (let x = 0; x < W; x++) { sumA[x] += r.a[x]; sumB[x] += r.b[x]; } }
    for (let y = 0, o = 0; y < H; y++) {
      const p = row(y - 1).l, q = row(y).l, r = row(y + 1).l;
      let a = 0, b = 0;
      for (let x = -soft; x <= soft; x++) { const i = Math.min(W - 1, Math.max(0, x)); a += sumA[i]; b += sumB[i]; }
      for (let x = 0, t = 0; x < W; x++, o++, t += 3) {
        const l = q[x + 1]; let add = 0;
        if (sharp) {
          const d = l - ((p[x] + p[x + 2] + r[x] + r[x + 2] + 2 * (p[x + 1] + q[x] + q[x + 2] + r[x + 1]) + 4 * l) >> 4);
          add = d * sharp * Math.min(1, Math.abs(d) / 300); add = add > 4000 ? 4000 : add < -4000 ? -4000 : add;   // leaves faint noise alone, and bright edges without halos
        }
        const A = a * each, B = b * each, g = l - (A + B) / 4 + add;
        const R = Math.min(last, Math.max(0, g + A)) | 0, G = Math.min(last, Math.max(0, g)) | 0, V = Math.min(last, Math.max(0, g + B)) | 0;
        put(o, Y[R], Y[G], Y[V]); seen[t] = C[R]; seen[t + 1] = C[G]; seen[t + 2] = C[V];
        const i = x + soft + 1 < W ? x + soft + 1 : W - 1, j = x > soft ? x - soft : 0; a += sumA[i] - sumA[j]; b += sumB[i] - sumB[j];
      }
      half(seen);
      load(y + 1 + reach);
      const come = row(y + 1 + soft), go = row(y - soft); for (let x = 0; x < W; x++) { sumA[x] += come.a[x] - go.a[x]; sumB[x] += come.b[x] - go.b[x]; }
    }
    return { data: out, sizes };
  }
  function develop({ aim, full }) {
    must(call('libraw_unpack', lib));
    const iso = Math.log2(Math.max(1, meta.isoSpeed / 200)); const rgb = matrix(); let curve = null, rich = 1;
    for (const half of full ? [1, 0] : [1]) {
      const pic = process(half), { w, h } = pic, whole = !half || w * h > meta.width * meta.height * .6;   // files that are already full colour have no half size
      let src = new Uint16Array(M.HEAPU8.buffer, pic.data, w * h * pic.colors);
      if (pic.colors === 1) { const g = src; src = new Uint16Array(w * h * 3); for (let i = 0; i < g.length; i++) src[i * 3] = src[i * 3 + 1] = src[i * 3 + 2] = g[i]; }
      clean(src); if (map) shade(src, w, h);
      if (!curve) { curve = curveFor(src, aim?.light, rgb); rich = vividness(src, curve, aim?.color, rgb); }
      const image = finish(src, w, h, curve, { sharp: whole ? 1.1 * Math.min(1, Math.max(.25, 1.25 - iso * .22)) : 0, soft: !whole ? 0 : iso >= 5 ? 3 : iso >= 3 || xtrans() ? 2 : 1 });
      free(pic);
      const last = whole || !full; postMessage({ image: { ...image, clip: curve.gain, rgb, rich }, w, h, draft: !last }, [image.data.buffer]);
      if (last) return;
    }
  }
  onmessage = async ({ data }) => { try { await (data.file ? open(data) : develop(data)); } catch (err) { postMessage({ error: String(err?.message || err) }); } };
}

/* ---------- On the page ---------- */
let loading = null, turn = 0, stopNow = null;
const decoder = () => loading ||= new Promise((ok, no) => {
  const s = document.createElement('script'); s.src = 'js/raw-decoder.js';
  s.onload = () => ok({ url: URL.createObjectURL(new Blob([RawDecoder.glue, `\n(${worker})();`], { type: 'text/javascript' })), wasm: Uint8Array.from(atob(RawDecoder.wasm), c => c.charCodeAt(0)) });
  s.onerror = () => { loading = null; s.remove(); no(new Error('offline')); };
  document.head.append(s);
});
const stopped = () => Object.assign(new Error('stopped'), { stopped: true });
const stop = () => { turn++; stopNow?.(); };              // one at a time, because each needs several hundred MB

/* Develops a file. draft(image, meta) is called with a half-size version first; the result is { image, meta, from }, where
   from is 'sensor', 'half' (a phone short of memory) or 'preview' (the camera's own JPEG).
   An image from the sensor is { data, sizes, clip, rgb, rich }: packed colours, [width, height, start] of each size of the
   picture from the largest down, the stored light at which the sensor clips, the matrix that turns its colours into sRGB,
   and how much richer to make them. */
async function open(file, { phone = false, draft } = {}) {
  stop();
  const mine = turn; let w = null, meta = null, best = null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer()), shading = shadingOf(bytes), D = await decoder(); if (mine !== turn) throw stopped();
    return await new Promise((ok, no) => {
      stopNow = () => no(stopped());
      w = new Worker(D.url); w.onerror = ev => { ev.preventDefault?.(); no(new Error(ev.message || 'worker')); };
      w.onmessage = async ({ data: m }) => {
        if (m.error) return no(new Error(m.error));
        if (m.meta) {
          meta = m.meta; const px = meta.width * meta.height, need = px * 16 + file.size, apple = /apple/i.test(meta.make) && meta.dngVersion;
          if (phone && apple && px > 3e7) return no(new Error('too big for a phone'));   // 48 MP ProRAW is full colour already, so there is no half size
          const aim = m.thumb && await levels(new Blob([m.thumb], { type: 'image/jpeg' })).catch(() => null);
          w.postMessage({ aim, full: !phone || need < 6e8 }); return;
        }
        const { image } = m;
        if (m.draft) { best = image; draft?.(image, meta); } else ok({ image, meta, from: m.w * m.h > meta.width * meta.height * .6 ? 'sensor' : 'half' });
      };
      w.postMessage({ wasm: D.wasm, file: bytes, shading });
    });
  } catch (err) {
    if (err.stopped) throw err;
    console.warn('RAW:', err.message);
    if (best) return { image: best, meta, from: 'half' };
    const p = await preview(file); if (!p) throw err;
    return { image: p, meta, from: 'preview', why: err.message };
  } finally { w?.terminate(); if (mine === turn) stopNow = null; }
}
/* What the camera made of it. light: linear luminance at 19 evenly spaced percentiles. color: average distance between the strongest and weakest primary. */
async function levels(blob) {
  const b = await createImageBitmap(blob, { resizeWidth: 320, resizeQuality: 'high' }), c = document.createElement('canvas'); c.width = b.width; c.height = b.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(b, 0, 0); b.close();
  const d = g.getImageData(0, 0, c.width, c.height).data, l = Float32Array.from({ length: 256 }, (_, i) => (i /= 255) <= .04045 ? i / 12.92 : ((i + .055) / 1.055) ** 2.4), y = new Float32Array(d.length / 4); let color = 0;
  for (let i = 0; i < y.length; i++) { const [R, G, B] = [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]; y[i] = .2126 * l[R] + .7152 * l[G] + .0722 * l[B]; color += (Math.max(R, G, B) - Math.min(R, G, B)) / 255; }
  y.sort(); return { light: Array.from({ length: 19 }, (_, i) => y[Math.floor((i + 1) / 20 * y.length)]), color: color / y.length };
}

/* ---------- Reading the file itself ---------- */
const tiff = (d, at = 0) => {                             // the first directory of a TIFF block: tag → [type, count, where its value is]
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength), le = d[at] === 0x49; if (d[at] !== d[at + 1] || !le && d[at] !== 0x4D) return null;
  const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4], u16 = o => v.getUint16(o, le), u32 = o => v.getUint32(o, le);
  const dir = o => { const t = new Map(); for (let i = 0, n = u16(o); i < n; i++) { const e = o + 2 + i * 12, k = u16(e + 2), c = u32(e + 4); t.set(u16(e), [k, c, (SIZE[k] || 1) * c <= 4 ? e + 8 : at + u32(e + 8)]); } return t; };
  return { v, u16, u32, dir, first: dir(at + u32(at + 4)) };
};
/* Lens shading map of an Android phone's DNG (a GainMap for each colour of the sensor's mosaic). */
function shadingOf(d) {
  try {
    const t = tiff(d); if (!t) return null; const dirs = [t.first], sub = t.first.get(330);
    if (sub) for (let i = 0; i < sub[1]; i++) dirs.push(t.dir(t.u32(sub[2] + i * 4)));
    const ops = dirs.map(x => x.get(51009)).find(Boolean); if (!ops) return null;
    const found = [], v = t.v; let o = ops[2] + 4;
    for (let i = 0, n = v.getUint32(ops[2]); i < n; i++) {
      const id = v.getUint32(o), p = o + 16;
      if (id === 9 && v.getUint32(p + 24) === 2) { const h = v.getUint32(p + 32), w = v.getUint32(p + 36); found.push({ row: v.getUint32(p), col: v.getUint32(p + 4), w, h, g: Float32Array.from({ length: w * h }, (_, k) => v.getFloat32(p + 76 + k * 4)) }); }
      o = p + v.getUint32(o + 12);
    }
    const cfa = dirs.map(x => x.get(33422)).find(Boolean); if (found.length !== 4 || !cfa) return null;
    const of = c => found.filter(f => d[cfa[2] + (f.row & 1) * 2 + (f.col & 1)] === c), green = of(1); if (green.length !== 2 || !of(0)[0] || !of(2)[0]) return null;
    return { w: found[0].w, h: found[0].h, gains: [of(0)[0].g, green[0].g.map((x, i) => (x + green[1].g[i]) / 2), of(2)[0].g] };
  } catch { return null; }
}
/* The largest JPEG stored in the file, turned upright. Needs no decoder, so it's also what thumbnails use. */
async function preview(file, wide) {
  const d = new Uint8Array(await file.arrayBuffer()); let best = null;
  for (let i = d.indexOf(255); i >= 0 && i < d.length - 12; i = d.indexOf(255, i + 1)) {
    if (d[i + 1] !== 0xD8 || d[i + 2] !== 0xFF) continue;
    for (let j = i + 2, exif = 0; j < d.length - 9 && d[j] === 0xFF;) {
      const m = d[j + 1]; if (m === 0xDA || m === 0xD9) break;
      if (m === 0xE1 && d[j + 4] === 0x45 && d[j + 5] === 0x78) exif = j + 10;
      if (m >= 0xC0 && m <= 0xC2) { const area = (d[j + 5] << 8 | d[j + 6]) * (d[j + 7] << 8 | d[j + 8]); if (d[j + 4] === 8 && d[j + 9] === 3 && area > (best?.area || 0)) best = { i, area, exif }; break; }
      j += 2 + (d[j + 2] << 8 | d[j + 3]);
    }
  }
  if (!best) return null;
  const way = at => { try { const t = tiff(d, at), o = t?.first.get(0x112); return o ? t.u16(o[2]) : 0; } catch { return 0; } };
  let turn = 0;
  if (!best.exif || !way(best.exif)) {                    // otherwise the browser turns it
    let at = 0; if (String.fromCharCode(...d.subarray(4, 11)) === 'ftypcrx') for (let i = 0; i < 4096 && !at; i++) if (d[i] === 67 && d[i + 1] === 77 && d[i + 2] === 84 && d[i + 3] === 49) at = i + 4;   // CMT1 in a CR3
    turn = { 3: 2, 6: 1, 8: 3 }[way(at)] || 0;
  }
  const b = await createImageBitmap(new Blob([d.subarray(best.i)], { type: 'image/jpeg' }), wide ? { resizeWidth: wide, resizeQuality: 'high' } : {}); if (!turn) return b;
  const c = document.createElement('canvas'), g = c.getContext('2d'); [c.width, c.height] = turn & 1 ? [b.height, b.width] : [b.width, b.height];
  g.translate(c.width / 2, c.height / 2); g.rotate(turn * Math.PI / 2); g.drawImage(b, -b.width / 2, -b.height / 2); b.close();
  return createImageBitmap(c);
}
/* The camera, lens, date and exposure, as an EXIF block for the exported JPEG. */
function exif(m) {
  if (!m) return null;
  const main = [], more = [], text = (list, tag, s) => s && list.push([tag, 2, [...String(s).replace(/[^\x20-\x7e]/g, '?')].map(c => c.charCodeAt(0)).concat(0)]);
  const ratio = (list, tag, a, b) => list.push([tag, 5, [a, b]]), when = m.timestamp > 0 && new Date(m.timestamp * 1000), two = n => String(n).padStart(2, '0');
  const date = when && `${when.getFullYear()}:${two(when.getMonth() + 1)}:${two(when.getDate())} ${two(when.getHours())}:${two(when.getMinutes())}:${two(when.getSeconds())}`;
  text(main, 0x10F, m.make); text(main, 0x110, m.model); main.push([0x112, 3, [1]]); text(main, 0x132, date);
  if (m.shutter > 0) m.shutter < .5 ? ratio(more, 0x829A, 1, Math.round(1 / m.shutter)) : ratio(more, 0x829A, Math.round(m.shutter * 1000), 1000);
  if (m.aperture > 0) ratio(more, 0x829D, Math.round(m.aperture * 100), 100);
  if (m.isoSpeed > 0) more.push([0x8827, 3, [Math.min(65535, Math.round(m.isoSpeed))]]);
  text(more, 0x9003, date); if (m.focalLength > 0) ratio(more, 0x920A, Math.round(m.focalLength * 100), 100);
  if (m.focalLength35mm > 0) more.push([0xA405, 3, [Math.round(m.focalLength35mm)]]); text(more, 0xA434, m.lens);
  const wide = { 2: 1, 3: 2, 4: 4, 5: 4 }, bytes = ([, t, x]) => x.length * wide[t], room = l => 2 + l.length * 12 + 4 + l.reduce((n, e) => n + (bytes(e) > 4 ? bytes(e) + (bytes(e) & 1) : 0), 0);
  main.push([0x8769, 4, [8 + room([...main, [0x8769, 4, [0]]])]]);
  const seg = new Uint8Array(10 + 8 + room(main) + room(more)), v = new DataView(seg.buffer, 10);
  seg.set([0xFF, 0xE1, seg.length - 2 >> 8, seg.length - 2 & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]); v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, 8, true);
  const write = (l, at) => {
    let far = at + 2 + l.length * 12 + 4; v.setUint16(at, l.length, true);
    l.forEach((e, i) => {
      const [tag, t, x] = e, o = at + 2 + i * 12, n = bytes(e); let to = o + 8;
      v.setUint16(o, tag, true); v.setUint16(o + 2, t, true); v.setUint32(o + 4, t === 5 ? 1 : x.length, true);
      if (n > 4) { v.setUint32(o + 8, far, true); to = far; far += n + (n & 1); }
      x.forEach((y, k) => t === 2 ? v.setUint8(to + k, y) : t === 3 ? v.setUint16(to + k * 2, y, true) : v.setUint32(to + k * 4, y, true));
    });
  };
  write(main, 8); write(more, 8 + room(main)); return seg;
}
globalThis.Raw = { KINDS, is, open, stop, preview, exif };
})();
