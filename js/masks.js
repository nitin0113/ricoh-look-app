/* Masks: which part of a photo a set of adjustments touches.
   Positions are fractions of the uncropped photo, so masks stay put when you crop, turn or flip. */
(() => {
'use strict';
const MAX = 8, LONG = 1024;                               // masks per photo; longest side of the painted layer
const range = (id, label, min, max, o = {}) => ({ id, label, type: 'range', min, max, step: 1, def: 0, ...o });
const ADJ = [
  range('ev', 'Exposure', -3, 3, { step: .05, fmt: 'ev' }), range('con', 'Contrast', -100, 100),
  range('hi', 'Highlights', -100, 100), range('sh', 'Shadows', -100, 100), range('wh', 'Whites', -100, 100), range('bl', 'Blacks', -100, 100),
  range('temp', 'Warmth', -100, 100), range('tint', 'Tint', -100, 100), range('sat', 'Saturation', -100, 100),
  range('clar', 'Clarity', -100, 100), range('tex', 'Texture', -100, 100), range('haze', 'Dehaze', -100, 100),
];
/* code: what the shader tests. area: settings of the shape itself. */
const TYPES = {
  subject: { name: 'Subject', code: 5, icon: 'M12 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM5 20c0-4 3-6.5 7-6.5s7 2.5 7 6.5' },
  sky: { name: 'Sky', code: 5, icon: 'M7 18a4 4 0 0 1-.5-8A5.5 5.5 0 0 1 17 8.6 4.7 4.7 0 0 1 17 18z' },
  radial: { name: 'Radial', code: 1, icon: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7zM12 12h.01', make: () => ({ x: .5, y: .5, rx: .25, ry: .25, a: 0, soft: 60 }), area: [range('soft', 'Feather', 0, 100, { def: 60 })] },
  linear: { name: 'Gradient', code: 2, icon: 'M4 5h16v14H4zM4 9h16M4 12h16M4 14.5h16M4 16.8h16', make: () => ({ x: .5, y: .25, X: .5, Y: .6 }) },
  brush: { name: 'Brush', code: 0, icon: 'M20 4c-5 2-9 6-11 9l3 3c3-2 7-7 8-12zM8 14c-2 0-3 1.5-3 3 0 1-.5 2-2 2.5 3 1 7 0 7-3' },
  color: { name: 'Colour', code: 3, icon: 'M14 6l4 4M15.5 4.5a2.1 2.1 0 0 1 4 4L17 11l-4-4zM13 8l-8 8-1 4 4-1 8-8', make: () => ({ c: null, soft: 40 }), area: [range('soft', 'Range', 1, 100, { def: 40 })] },
  light: { name: 'Brightness', code: 4, icon: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18', make: () => ({ lo: 60, hi: 100, soft: 20 }), area: [range('lo', 'From', 0, 100, { def: 60 }), range('hi', 'To', 0, 100, { def: 100 }), range('soft', 'Feather', 0, 100, { def: 20 })] },
};
let next = Date.now();
const make = (type, given = {}) => ({ id: next++, type, on: true, inv: false, ...(TYPES[type].make ? TYPES[type].make() : {}), ...given, strokes: [], adj: Object.fromEntries(ADJ.map(a => [a.id, 0])) });
/* Masks that come with a look: found again on every photo, and replaced along with the look. */
const auto = (list = []) => list.map(({ type, inv = false, adj }) => { const m = make(type, { auto: true }); m.inv = inv; Object.assign(m.adj, adj); return m; });
/* For any look: lift the subject, let the rest fall back. */
const STANDOUT = [{ type: 'subject', adj: { ev: .25, con: 12, clar: 14, sat: 6 } }, { type: 'subject', inv: true, adj: { ev: -.3, con: -6, sat: -14, clar: -10 } }];
const size = (w, h) => { const k = Math.min(1, LONG / Math.max(w, h)); return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]; };

/* ---------- Painting ----------
   A stroke is { e: erase, r: radius as a fraction of the long side, s: softness 0..1, p: [x, y, …] in 1/10000 }.
   The layer keeps, per pixel, how to finish the mask: final = shape * G + R. B holds a found subject or sky. */
function blank(w, h, found) {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { d[i * 4 + 1] = 255; if (found) d[i * 4 + 2] = found[i]; }
  return d;
}
/* Cover the strip from point j-1 to j (or a dot). Overlapping strips of one stroke don't build up. */
function cover(buf, w, h, s, j) {
  const L = Math.max(w, h), r = Math.max(.7, s.r * L), at = i => [s.p[i * 2] / 1e4 * w, s.p[i * 2 + 1] / 1e4 * h], [x1, y1] = at(j), [x0, y0] = at(Math.max(0, j - 1));
  const X0 = Math.max(0, Math.floor(Math.min(x0, x1) - r)), Y0 = Math.max(0, Math.floor(Math.min(y0, y1) - r)), X1 = Math.min(w, Math.ceil(Math.max(x0, x1) + r) + 1), Y1 = Math.min(h, Math.ceil(Math.max(y0, y1) + r) + 1);
  const dx = x1 - x0, dy = y1 - y0, len = dx * dx + dy * dy || 1, hard = Math.min(1 - 1 / r, 1 - s.s), span = 1 - hard;
  for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) {
    const px = x + .5 - x0, py = y + .5 - y0, t = Math.min(1, Math.max(0, (px * dx + py * dy) / len)), d = Math.hypot(px - t * dx, py - t * dy) / r;
    if (d >= 1) continue;
    const u = d <= hard ? 1 : (1 - d) / span, v = u * u * (3 - 2 * u) * 255, i = y * w + x;
    if (v > buf[i]) buf[i] = v;
  }
  return X1 > X0 && Y1 > Y0 ? [X0, Y0, X1 - X0, Y1 - Y0] : null;
}
function mix(layer, base, buf, w, erase, [x0, y0, cw, ch]) {
  for (let y = y0; y < y0 + ch; y++) for (let x = x0; x < x0 + cw; x++) {
    const i = y * w + x, k = i * 4, s = buf[i], a = 255 - s;
    layer[k] = (base[k] * a + (erase ? 0 : 255 * s)) / 255 + .5; layer[k + 1] = base[k + 1] * a / 255 + .5;
  }
}
function build(m, w, h, found) {
  const layer = blank(w, h, found);
  for (const s of m.strokes) {
    const buf = new Uint8Array(w * h), n = s.p.length / 2; for (let j = 0; j < n; j++) cover(buf, w, h, s, j);
    mix(layer, layer, buf, w, s.e, [0, 0, w, h]);
  }
  return layer;
}

/* ---------- Numbers for the shader ---------- */
function pack(list, aspect, strength = 1) {               // aspect: photo height over width. strength: of the look, for masks that came with it
  const n = Math.min(MAX, list.length), g = new Float32Array(MAX * 4), k = new Float32Array(MAX * 4), a = new Float32Array(MAX * 12);
  list.slice(0, MAX).forEach((m, i) => {
    const t = TYPES[m.type], set = { radial: () => [m.x, m.y * aspect, Math.max(.002, m.rx), Math.max(.002, m.ry)], linear: () => [m.x, m.y * aspect, m.X, m.Y * aspect], color: () => m.c ? [...m.c, .012 + m.soft * .0024] : [0, 0, 0, 0], light: () => [m.lo / 100, m.hi / 100, Math.max(.004, m.soft * .003), 0] }[m.type];
    if (set) g.set(set(), i * 4);
    k.set([m.type === 'color' && !m.c ? 0 : t.code, m.inv ? 1 : 0, m.type === 'radial' ? m.a * Math.PI / 180 : 0, m.type === 'radial' ? Math.max(.01, m.soft / 100) : 0], i * 4);
    if (m.on) ADJ.forEach((c, j) => a[i * 12 + j] = (c.id === 'ev' ? m.adj.ev : m.adj[c.id] / 100) * (m.auto ? strength : 1));
  });
  return { n, g, k, a };
}
globalThis.Masks = { MAX, ADJ, TYPES, STANDOUT, make, auto, size, build, cover, mix, pack };
})();
