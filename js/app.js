/* Interface: photos, looks, panels, crop, export. */
(() => {
'use strict';
const { SIMS, CAMERAS, RECIPES, LIGHT, TEMP, controlsFor, fullLook, simOf } = Looks;
const $ = s => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const copy = o => JSON.parse(JSON.stringify(o));
const narrow = matchMedia('(max-width:899px),(max-width:959px) and (orientation:landscape) and (max-height:500px),(orientation:portrait) and (max-width:1100px)');   // phones, and an iPad held upright; same test as in style.css
const coarse = matchMedia('(pointer:coarse)');
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list') n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
const pressed = (b, on) => b.setAttribute('aria-pressed', String(!!on));

/* ---------- State ---------- */
const FULL = { turn: 0, flip: false, angle: 0, ratio: 'free', x: 0, y: 0, w: 1, h: 1 };
const newEdit = r => ({ cam: r.cam, recipe: r.id, look: fullLook(r.cam, r.look), strength: 100, frame: 'none', caption: 'GR', crop: { ...FULL } });
const photos = [];              // { id, name, file, sample, edit, saved, past, future, thumb }
let cur = null, tab = 'looks', cam = 'gr4', nextId = 1;
let view = { z: 0, x: .5, y: .5 };          // z 0 = fit; otherwise device pixels per photo pixel
let split = null, holding = false, engine = null, saved = [];
const KEY = 'ricoh-look:recipes';
try { saved = JSON.parse(localStorage.getItem(KEY)) || []; } catch { saved = []; }
const storeSaved = () => { try { localStorage.setItem(KEY, JSON.stringify(saved)); return true; } catch { return false; } };
const recipeOf = e => RECIPES.find(r => r.id === e.recipe) || saved.find(r => r.id === e.recipe);

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); if (ms) toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

/* ---------- Undo ---------- */
function commit() {
  if (!cur) return;
  const now = JSON.stringify(cur.edit);
  if (now === cur.saved) return;
  cur.past.push(cur.saved); if (cur.past.length > 100) cur.past.shift();
  cur.saved = now; cur.future = [];
  afterCommit();
}
function step(from, to) {
  if (!cur || !cur[from].length) return;
  cur[to].push(cur.saved); cur.saved = cur[from].pop(); cur.edit = JSON.parse(cur.saved);
  afterCommit(); buildPanel(); draw();
}
function afterCommit() {
  $('#undo').disabled = !cur.past.length; $('#redo').disabled = !cur.future.length;
  markCards(); photoThumb();
}

/* ---------- Opening photos ---------- */
async function decode(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); }
  catch {
    // Safari can show HEIC in an <img> even where createImageBitmap refuses it.
    const url = URL.createObjectURL(file), img = new Image();
    try { img.src = url; await img.decode(); bmp = await createImageBitmap(img); }
    finally { URL.revokeObjectURL(url); }
  }
  const { width: w, height: h } = bmp, area = coarse.matches ? 25e6 : 64e6;
  const k = Math.min(1, engine.maxTex / Math.max(w, h), Math.sqrt(area / (w * h)));
  if (k === 1) return bmp;
  const small = await createImageBitmap(bmp, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: 'high' });
  bmp.close();
  return small;
}
let loading = 0;
async function show(p) {
  const ticket = ++loading;
  let bmp;
  try { bmp = await decode(p.file); }
  catch {
    if (ticket !== loading) return false;
    toast(/\.(dng|raf|cr[23]|nef|arw|rw2|orf)$/i.test(p.name) ? `${p.name} is a RAW file. Export a JPEG from it first.`
      : /\.hei[cf]$/i.test(p.name) ? `This browser can’t read HEIC. Open it in Safari, or convert ${p.name} to JPEG.`
      : `Couldn’t open ${p.name}. It may be damaged or not a photo.`, 6000);
    photos.splice(photos.indexOf(p), 1); buildStrip();
    return false;
  }
  if (ticket !== loading) { bmp.close(); return true; }
  engine.setImage(bmp); engine.img.photo = p; bmp.close();
  cur = p; cam = p.edit.cam; view = { z: 0, x: .5, y: .5 };
  $('#hint').textContent = p.sample ? 'Sample photo. Open or drop your own.' : p.name;
  buildLooks(); buildPanel(); buildStrip(); afterCommit(); draw(); thumbs();
  return true;
}
async function add(files) {
  files = [...files].filter(f => f.type.startsWith('image/') || /\.(hei[cf]|dng|raf|cr[23]|nef|arw|rw2|orf|jpe?g|png|webp)$/i.test(f.name));
  if (!files.length) return toast('No photos in there.');
  const base = cur ? cur.edit : newEdit(RECIPES[0]);
  const fresh = files.map(file => {
    const edit = { ...copy(base), crop: { ...FULL } };
    return { id: nextId++, name: file.name, file, edit, saved: JSON.stringify(edit), past: [], future: [], thumb: el('canvas', { width: 228, height: 171 }) };
  });
  const sample = photos.findIndex(p => p.sample); if (sample >= 0) photos.splice(sample, 1);
  photos.push(...fresh);
  for (const p of [...fresh]) if (await show(p)) break;
  for (const p of fresh) if (photos.includes(p)) smallThumb(p);
}
async function smallThumb(p) {
  try { const b = await createImageBitmap(p.file, { resizeWidth: 320, resizeQuality: 'high' }); if (!p.graded) cover(p.thumb, b, b.width, b.height); b.close(); } catch { /* shown when opened */ }
}
function cover(canvas, src, w, h) {
  const k = Math.max(canvas.width / w, canvas.height / h);
  canvas.getContext('2d').drawImage(src, (canvas.width - w * k) / 2, (canvas.height - h * k) / 2, w * k, h * k);
}
/* Previews are graded larger than shown, then shrunk. The other way round, shrinking first averages
   away the contrast and deep colour that the look works on, and the preview comes out pale. */
const scratch = el('canvas'), OVER = 2;
function preview(edit, into) {
  const [w, h] = engine.outSize(edit.crop), W = into.width * OVER, H = into.height * OVER, k = Math.max(W / w, H / h);
  const size = [Math.max(W, Math.round(w * k)), Math.max(H, Math.round(h * k))];
  const px = engine.read(edit, size, Math.floor((size[0] - W) / 2), Math.floor((size[1] - H) / 2), W, H);
  if (scratch.width !== W || scratch.height !== H) { scratch.width = W; scratch.height = H; }
  scratch.getContext('2d').putImageData(px, 0, 0);
  const g = into.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(scratch, 0, 0, into.width, into.height);
}
let photoTimer;
function photoThumb() { clearTimeout(photoTimer); photoTimer = setTimeout(() => { if (cur && engine.img) { preview(cur.edit, cur.thumb); cur.graded = true; } }, 200); }
function buildStrip() {
  const s = $('#strip'); s.hidden = photos.length < 2;
  s.replaceChildren(...photos.map(p => {
    const b = el('button', { type: 'button', title: p.name, 'aria-label': p.name, onclick: () => p !== cur && show(p) }, p.thumb);
    pressed(b, p === cur); return b;
  }));
  requestAnimationFrame(layout);
}

/* ---------- Drawing ---------- */
const canvas = $('#view'), stage = $('#stage');
let queued = false, geo = null, histTimer;
const cropping = () => tab === 'crop';
function draw() {
  if (queued) return; queued = true;
  requestAnimationFrame(() => { queued = false; paint(); });
}
function layout() {
  const dpr = devicePixelRatio || 1, w = Math.round(stage.clientWidth * dpr), h = Math.round(stage.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  draw();
}
/* Border around the photo, in photo pixels. "Print" follows the white GR border in the reference posts. */
function frameOf(e, w, h) {
  const m = Math.min(w, h), all = v => ({ l: v, r: v, t: v, b: v });
  const f = {
    none: all(0), print: { ...all(m * .033), b: m * .065 }, thin: all(m * .02), black: all(m * .033),
    square: { l: (Math.max(w, h) * 1.08 - w) / 2, r: (Math.max(w, h) * 1.08 - w) / 2, t: (Math.max(w, h) * 1.08 - h) / 2, b: (Math.max(w, h) * 1.08 - h) / 2 },
  }[e.frame];
  for (const k in f) f[k] = Math.round(f[k]);
  return { ...f, color: e.frame === 'black' ? '#0b0b0b' : '#fff', cap: e.frame === 'print' ? e.caption : '', capSize: m * .019 };
}
function paint() {
  if (!cur || !engine.img || !canvas.width) return;
  const e = cur.edit, whole = cropping(), dpr = devicePixelRatio || 1, [pw, ph] = engine.outSize(e.crop, whole);
  const f = whole ? { l: 0, r: 0, t: 0, b: 0, cap: '' } : frameOf(e, pw, ph), W = pw + f.l + f.r, H = ph + f.t + f.b;
  const pad = (narrow.matches ? 14 : 34) * dpr, fit = Math.min((canvas.width - pad * 2) / W, (canvas.height - pad * 2) / H);
  const z = whole || !view.z ? fit : view.z, free = !whole && view.z;
  const place = (len, room, c) => {                       // keep the photo in view when panning
    if (!free || len <= room) return (room - len) / 2;
    return clamp(room / 2 - c * len, room - len - pad, pad);
  };
  const x = Math.round(place(W * z, canvas.width, view.x)), y = Math.round(place(H * z, canvas.height, view.y));
  if (free) { view.x = (canvas.width / 2 - x) / (W * z); view.y = (canvas.height / 2 - y) / (H * z); }
  const px = Math.round(x + f.l * z), py = Math.round(y + f.t * z);   // whole pixels, so no backing shows at the edges
  geo = { x, y, z, W, H, fit, px, py, pw: Math.round(x + (f.l + pw) * z) - px, ph: Math.round(y + (f.t + ph) * z) - py, dpr };
  engine.draw(e, { off: [geo.px, geo.py], size: [geo.pw, geo.ph], whole, split: holding ? 2 : split == null || whole ? -1 : split });

  const css = (n, l, t, w, h) => { n.style.left = l / dpr + 'px'; n.style.top = t / dpr + 'px'; if (w != null) n.style.width = w / dpr + 'px'; if (h != null) n.style.height = h / dpr + 'px'; };
  css($('#mat'), x, y, Math.round(W * z), Math.round(H * z)); $('#mat').style.background = W > pw ? f.color : 'none';
  const cap = $('#caption'); cap.textContent = f.cap;
  if (f.cap) { cap.style.fontSize = f.capSize * z / dpr + 'px'; cap.style.top = (H - f.b / 2 - f.capSize / 2) * z / dpr + 'px'; cap.style.color = '#111'; }
  const d = $('#divider'); d.hidden = split == null || whole;
  if (!d.hidden) css(d, geo.px + geo.pw * split, geo.py, null, geo.ph);
  const c = $('#cropper'); c.hidden = !whole; if (whole) { css(c, geo.px, geo.py, geo.pw, geo.ph); placeCrop(); }
  $('#zoom').hidden = whole; pressed($('#fit'), !view.z); pressed($('#full'), view.z === 1);
  clearTimeout(histTimer); histTimer = setTimeout(histogram, 90);
}
function histogram() {
  const c = $('#hist'); if (!c || !cur || !engine.img) return;
  const [ow, oh] = engine.outSize(cur.edit.crop), k = 220 / Math.max(ow, oh);
  const d = engine.read(cur.edit, [Math.max(1, Math.round(ow * k)), Math.max(1, Math.round(oh * k))]).data, bins = [0, 1, 2].map(() => new Float32Array(64));
  for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) bins[k][d[i + k] >> 2]++;
  const g = c.getContext('2d'), w = c.width, h = c.height, top = Math.max(...bins.map(b => [...b].sort((a, z) => z - a)[2])) || 1;
  g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, w, h); g.globalCompositeOperation = 'lighter';
  ['#b03a3a', '#3a9a4a', '#3a5ec0'].forEach((col, k) => {
    g.fillStyle = col; g.beginPath(); g.moveTo(0, h);
    bins[k].forEach((v, i) => g.lineTo(i / 63 * w, h - Math.min(1, v / top) * (h - 4)));
    g.lineTo(w, h); g.fill();
  });
}

/* ---------- Looks list ---------- */
let cards = [], thumbRun = 0;
const simRecipes = c => Object.entries(SIMS[c]).filter(([, s]) => !s.own).map(([id, s]) => ({ id: 'sim:' + id, cam: c, name: s.name, look: { sim: id } }));
function applyRecipe(r) {
  const e = cur.edit; e.cam = r.cam; e.recipe = r.id; e.look = fullLook(r.cam, copy(r.look)); e.strength = 100;
  commit(); buildPanel(); draw(); buildStrength();
}
function buildLooks() {
  const tabsFor = [['gr4', 'GR IV'], ['x100v', 'X100V'], ['g7x', 'G7 X'], ['edit', 'Edits'], ['saved', 'Saved']];
  $('#cams').replaceChildren(...tabsFor.map(([id, label]) => {
    const b = el('button', { type: 'button', textContent: label, onclick: () => { cam = id; buildLooks(); thumbs(); } });
    pressed(b, cam === id); return b;
  }));
  cards = [];
  const grid = list => el('div', { className: 'cards' }, list.map(r => {
    const c = el('canvas', { width: 200, height: 150 });
    const b = el('button', { type: 'button', className: 'card', onclick: () => applyRecipe(r) }, c, r.name);
    cards.push({ r, c, b }); return b;
  }));
  $('#list').replaceChildren(...(cam === 'saved'
    ? saved.length ? [grid(saved)] : [el('p', { className: 'empty', textContent: 'Nothing saved yet. Change a look in Adjust, then choose Save as recipe from its ••• menu.' })]
    : [el('h2', { textContent: 'Recipes' }), grid(RECIPES.filter(r => r.cam === cam)), el('h2', { textContent: CAMERAS[cam].simLabel + 's' }), grid(simRecipes(cam))]));
  markCards(); buildStrength();
}
const isSelected = (r, e) => r.id === e.recipe;
function markCards() { if (cur) for (const { r, b } of cards) pressed(b, isSelected(r, cur.edit)); }
function thumbs() {
  const run = ++thumbRun, todo = [...cards], crop = cur.edit.crop, dpr = Math.min(3, devicePixelRatio || 1);
  const [w, h] = (narrow.matches ? [76, 76] : [160, 120]).map(v => Math.round(v * dpr));   // card shapes in style.css
  const next = () => {
    if (run !== thumbRun || !engine.img) return;
    for (let i = 0; i < 4 && todo.length; i++) { const { r, c } = todo.shift(); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } preview({ cam: r.cam, look: fullLook(r.cam, r.look), strength: 100, crop }, c); }
    if (todo.length) requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}
function buildStrength() {
  if (cur) $('#strength').replaceChildren(single({ id: 'strength', label: 'Strength', min: 0, max: 100, step: 1, def: 100 }, () => cur.edit.strength, v => cur.edit.strength = v, v => v + '%', 0));
}

/* ---------- Controls ---------- */
const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v);
const fmtEv = v => Math.abs(v) < .05 ? '0' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(1);
function slider(c, get, set, fmt = c.fmt === 'ev' ? fmtEv : sign, origin = c.def) {
  const out = el('output'), id = 'c-' + c.id, input = el('input', { type: 'range', id, min: c.min, max: c.max, step: c.step });
  const pct = v => (v - c.min) / (c.max - c.min) * 100;
  const row = el('div', { className: 'row' }, el('label', { htmlFor: id, textContent: c.label, title: 'Double-click to reset' }), input, out);
  const sync = () => {
    const v = get(), a = pct(v), b = pct(origin); input.value = v; out.textContent = fmt(v); input.setAttribute('aria-valuetext', fmt(v));
    row.style.setProperty('--a', Math.min(a, b) + '%'); row.style.setProperty('--b', Math.max(a, b) + '%');
    row.classList.toggle('set', Math.abs(v - c.def) > 1e-6);
  };
  input.addEventListener('input', () => { set(+(+input.value).toFixed(3)); sync(); draw(); });
  input.addEventListener('change', commit);
  const reset = () => { set(c.def); sync(); draw(); commit(); };
  row.firstChild.addEventListener('dblclick', reset); input.addEventListener('dblclick', reset);
  row.sync = sync; sync();
  return row;
}
function picker(c, get, set) {
  const bs = c.opts.map((o, i) => el('button', { type: 'button', textContent: o, onclick: () => { set(i); sync(); draw(); commit(); } }));
  const sync = () => bs.forEach((b, i) => pressed(b, i === get()));
  sync();
  return el('div', { className: 'row wide' }, el('span', { textContent: c.label }), el('div', { className: 'seg', role: 'group', 'aria-label': c.label }, bs));
}
const control = c => (c.type === 'pick' ? picker : slider)(c, () => cur.edit.look[c.id], v => cur.edit.look[c.id] = v);

/* The ruler from the iPhone's photo editor: ticks slide under a fixed needle. A real range input sits
   beneath it, so the keyboard and screen readers work as usual. */
function ruler(c, get, set, fmt = c.fmt === 'ev' ? fmtEv : sign, origin = c.def, caption = true) {
  const id = 'c-' + c.id, input = el('input', { type: 'range', id, min: c.min, max: c.max, step: c.step, 'aria-label': c.label }), out = el('output');
  const range = c.max - c.min, n = range / c.step, few = n <= 20, count = few ? n * 5 : 50, wide = few ? clamp(n * 44, 280, 520) : 460, per = wide / range;
  const ticks = el('div', { className: 'ticks', style: `width:${wide}px` }, Array.from({ length: count + 1 }, (_, i) => el('i', { className: i % 5 ? '' : 'big', style: `left:${i / count * 100}%` })), el('b', { style: `left:${(origin - c.min) / range * 100}%` }));
  const face = el('div', { className: 'face' }, ticks);
  const row = el('div', { className: 'ruler' }, caption && el('label', { htmlFor: id }, c.label + ' ', out), input, face);
  const slide = v => ticks.style.transform = `translateX(${-(v - c.min) * per}px)`;
  const sync = () => { const v = get(); input.value = v; out.textContent = fmt(v); input.setAttribute('aria-valuetext', fmt(v)); slide(v); row.classList.toggle('set', Math.abs(v - c.def) > 1e-6); };
  const put = raw => { const v = clamp(+(Math.round((raw - c.min) / c.step) * c.step + c.min).toFixed(3), c.min, c.max); if (v !== get()) { set(v); draw(); out.textContent = fmt(v); } };
  input.addEventListener('input', () => { put(+input.value); sync(); }); input.addEventListener('change', commit);
  let from = null;
  face.addEventListener('pointerdown', ev => { face.setPointerCapture(ev.pointerId); from = { x: ev.clientX, v: get(), moved: false }; });
  face.addEventListener('pointermove', ev => {
    if (!from) return;
    const dx = ev.clientX - from.x; if (Math.abs(dx) > 3) { from.moved = true; row.classList.add('drag'); }
    if (from.moved) { const raw = clamp(from.v - dx / per, c.min, c.max); put(raw); slide(raw); }
  });
  const end = ev => {
    if (!from) return;
    if (!from.moved && ev.type === 'pointerup') { const b = face.getBoundingClientRect(); put(from.v + (ev.clientX - b.left - b.width / 2) / per); }   // tap to jump
    from = null; row.classList.remove('drag'); sync(); commit();
  };
  face.addEventListener('pointerup', end); face.addEventListener('pointercancel', end);
  face.addEventListener('dblclick', () => { set(c.def); sync(); draw(); commit(); });
  row.sync = sync; sync();
  return row;
}
const single = (...a) => narrow.matches ? ruler(...a) : slider(...a);

/* A row of round dials; the chosen one is edited underneath. */
const dialAt = {}, dialScroll = {};
function dials(list) {
  const key = tab, L = cur.edit.look, under = el('div', { className: 'under' });
  if (!list.some(d => d.id === dialAt[key])) dialAt[key] = list[0].id;
  const bs = list.map(d => {
    const b = el('button', { type: 'button', className: 'dial', onclick: () => { dialAt[key] = d.id; choose(); b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); } });
    b.innerHTML = '<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="26"/><circle class="arc" cx="28" cy="28" r="26" pathLength="100" transform="rotate(-90 28 28)"/></svg>';
    const num = el('b'), arc = b.querySelector('.arc'); b.append(num, el('span', { textContent: d.label }));
    b.sync = () => {
      const f = d.part(); num.textContent = d.text(); b.classList.toggle('set', d.set()); num.classList.toggle('word', num.textContent.length > 4);
      arc.style.strokeDasharray = Math.abs(f) * 100 + ' 200'; arc.style.opacity = f ? 1 : 0; arc.setAttribute('transform', (f < 0 ? 'translate(56 0) scale(-1 1) ' : '') + 'rotate(-90 28 28)');
    };
    b.sync(); return b;
  });
  const all = () => bs.forEach(b => b.sync());
  function choose() { list.forEach((d, i) => pressed(bs[i], d.id === dialAt[key])); under.replaceChildren(list.find(d => d.id === dialAt[key]).editor(all)); }
  const strip = el('div', { className: 'dials', onscroll: () => dialScroll[key] = strip.scrollLeft }, bs);
  choose(); requestAnimationFrame(() => strip.scrollLeft = dialScroll[key] || 0);
  return [strip, under];
}
function dialFor(c) {
  const L = cur.edit.look, get = () => L[c.id], pick = c.type === 'pick', fmt = pick ? v => c.opts[v] : c.fmt === 'ev' ? fmtEv : c.show || sign;
  return {
    id: c.id, label: c.label, text: () => fmt(get()), set: () => Math.abs(get() - (c.def || 0)) > 1e-6,
    part: () => pick ? get() / (c.opts.length - 1) : get() === c.def ? 0 : (get() - c.def) / (get() > c.def ? c.max - c.def : c.def - c.min),
    editor: all => { const set = v => { L[c.id] = v; all(); }; return pick ? picker(c, get, set) : ruler(c, get, set, fmt, c.def, false); },
  };
}
const controls = list => narrow.matches ? dials(list.map(dialFor)) : [el('div', { className: 'group' }, list.map(control))];


/* The camera's white balance shift screen: a two-axis pad, with a slider for each axis beneath. */
const wbAxes = () => {
  const { max, x, y } = CAMERAS[cur.edit.cam].wb, fuji = cur.edit.cam === 'x100v', fmt = a => fuji ? sign : v => v ? (v > 0 ? a[1] : a[2]) + Math.abs(v) : '0';
  return [['wx', x, ' / blue'], ['wy', y, ' / magenta']].map(([id, a, other]) => ({ id, label: fuji ? a[0] : a[0] + other, min: -max, max, step: 1, def: 0, show: fmt(a) }));
};
function wbPad(changed = () => {}) {
  const e = cur.edit, L = e.look, { max } = CAMERAS[e.cam].wb, fuji = e.cam === 'x100v';
  const dot = el('i'), pad = el('div', { id: 'pad', role: 'img', 'aria-label': 'White balance shift' }, dot);
  pad.style.background = fuji
    ? 'linear-gradient(90deg,#7fb5b5,#0000 45% 55%,#c98a8a),linear-gradient(#8a93c9,#aaa 45% 55%,#c4bd7c)'
    : 'linear-gradient(90deg,#8a9cc9,#0000 45% 55%,#cda673),linear-gradient(#86b98a,#aaa 45% 55%,#c088b8)';
  for (const [t, s] of fuji ? [['R', 'right:5px;top:62px'], ['B', 'left:50%;top:3px;margin-left:5px']] : [['A', 'right:5px;top:calc(50% - 20px)'], ['B', 'left:5px;top:calc(50% - 20px)'], ['G', 'left:50%;top:3px;margin-left:5px'], ['M', 'left:50%;bottom:3px;margin-left:5px']])
    pad.append(el('span', { textContent: t, style: fuji && t === 'R' ? 'right:5px;top:calc(50% - 20px)' : s }));
  const rows = narrow.matches ? [] : wbAxes().map(c => slider(c, () => L[c.id], v => { L[c.id] = v; place(); }, c.show));
  function place() { dot.style.left = (L.wx / max + 1) * 50 + '%'; dot.style.top = (1 - L.wy / max) * 50 + '%'; }
  const move = ev => {
    const b = pad.getBoundingClientRect();
    L.wx = clamp(Math.round(((ev.clientX - b.left) / b.width * 2 - 1) * max), -max, max);
    L.wy = clamp(Math.round((1 - (ev.clientY - b.top) / b.height * 2) * max), -max, max);
    place(); rows.forEach(r => r.sync()); changed(); draw();
  };
  pad.addEventListener('pointerdown', ev => { pad.setPointerCapture(ev.pointerId); move(ev); });
  pad.addEventListener('pointermove', ev => pad.hasPointerCapture(ev.pointerId) && move(ev));
  pad.addEventListener('pointerup', commit);
  pad.addEventListener('dblclick', () => { L.wx = L.wy = 0; place(); rows.forEach(r => r.sync()); changed(); draw(); commit(); });
  place();
  return rows.length ? [el('div', { className: 'group' }, pad, rows)] : pad;
}

/* ---------- Panels ---------- */
const TABS = {
  looks: ['Looks', 'M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z'],
  adjust: ['Adjust', 'M4 7h9M17 7h3M4 12h3M11 12h9M4 17h8M16 17h4M15 5v4M9 10v4M14 15v4'],
  light: ['Light', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2'],
  crop: ['Crop', 'M7 2v15h15M2 7h15v15'],
  frame: ['Frame', 'M4 3h16v18H4zM7 6h10v10H7z'],
};
function buildTabs() {
  $('#tabs').replaceChildren(...Object.entries(TABS).map(([id, [label, d]]) => {
    const b = el('button', { type: 'button', onclick: () => setTab(id) });
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`; b.append(label);
    b.dataset.tab = id; pressed(b, tab === id); return b;
  }));
}
function setTab(id) {
  if (!narrow.matches && id === 'looks') id = 'adjust';
  const was = tab; tab = id; document.body.dataset.tab = id; buildTabs(); buildPanel();
  if (was === 'crop' && id !== 'crop' && cur) thumbs();
  layout();
}
function buildPanel() {
  if (!cur) return;
  const panel = $('#panel'), at = panel.scrollTop, same = panel.dataset.kind === tab + cur.id;
  const hist = el('canvas', { id: 'hist', width: 284, height: 64 }); hist.setAttribute('aria-label', 'Histogram'); hist.setAttribute('role', 'img');
  panel.replaceChildren(...({ adjust: () => narrow.matches ? [about(hist), ...adjustPanel()] : [hist, about(), ...adjustPanel()], light: () => [!narrow.matches && hist, ...lightPanel()].filter(Boolean), crop: cropPanel, frame: framePanel }[tab === 'looks' ? 'adjust' : tab]()));
  panel.dataset.kind = tab + cur.id; panel.scrollTop = same ? at : 0;
  buildStrength();
}
const DOTS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="2.8"/></svg>';
function about(hist) {
  const e = cur.edit, r = recipeOf(e), sim = simOf(e), changed = r && JSON.stringify(e.look) !== JSON.stringify(fullLook(r.cam, r.look));
  const words = () => [r && r.src && el('p', {}, r.wb ? 'Recipe by ' : 'Matched to photos by ', el('a', { href: r.src, target: '_blank', rel: 'noopener', textContent: r.by }), r.wb ? `. In camera, white balance ${r.wb}.` : '.'), r && r.note && el('p', { textContent: r.note })].filter(Boolean);
  const more = el('button', { type: 'button', id: 'more', className: 'icon', 'aria-label': 'Recipe actions', onclick: () => openMenu(more, hist ? words() : [], [
    changed && ['Reset to recipe', () => applyRecipe(r)],
    ['Save as recipe…', saveRecipe], ['Copy settings', copySettings],
    photos.length > 1 && [`Apply to all ${photos.length} photos`, applyAll],
    saved.includes(r) && ['Delete recipe', () => deleteRecipe(r), 'danger'],
  ]) });
  more.innerHTML = DOTS;
  return el('div', { className: 'about' },
    el('div', { className: 'name' }, el('h2', {}, r ? r.name : sim.name, changed && el('small', { textContent: 'Edited' })), hist ? simSelect() : words()), hist, more);
}
async function saveRecipe() {
  const n = await ask({ title: 'Save as recipe', text: 'It’s kept in this browser, under Saved.', ok: 'Save', field: 'Recipe name' });
  if (!n) return;
  const e = cur.edit, rec = { id: 'my:' + Date.now(), cam: e.cam, name: n, look: copy(e.look) };
  saved.unshift(rec); e.recipe = rec.id; const ok = storeSaved(); commit(); cam = 'saved'; buildLooks(); buildPanel(); thumbs();
  toast(ok ? `Saved “${n}”` : `“${n}” is here until you close the page. This browser blocks storage.`);
}
async function deleteRecipe(r) {
  if (!await ask({ title: `Delete “${r.name}”?`, text: 'You can’t undo this. Photos keep the look.', ok: 'Delete', danger: true })) return;
  const e = cur.edit; saved.splice(saved.indexOf(r), 1); storeSaved();
  if (e.recipe === r.id) { e.recipe = 'sim:' + e.look.sim; commit(); }
  buildLooks(); buildPanel(); thumbs();
}
const open = d => { d.showModal(); d.focus(); };         // focus the dialog, so its first button isn't ringed
/* A menu that opens from its button. */
function openMenu(from, head, items) {
  const d = $('#menu');
  d.replaceChildren(el('div', {}, head.length > 0 && el('div', { className: 'head' }, head),
    items.filter(Boolean).map(([t, f, cls]) => el('button', { type: 'button', className: cls || '', textContent: t, onclick: () => { d.close(); f(); } }))));
  open(d);
  const b = from.getBoundingClientRect(), w = d.offsetWidth, h = d.offsetHeight, up = b.bottom + 8 + h > innerHeight - 8;
  d.style.left = clamp(b.right - w, 8, innerWidth - w - 8) + 'px'; d.style.top = Math.max(8, up ? b.top - h - 8 : b.bottom + 8) + 'px';
  d.style.transformOrigin = up ? '100% 100%' : '100% 0';
}
/* An alert. Resolves to the text typed, true, or null when cancelled. */
function ask({ title, text, ok, field, danger }) {
  return new Promise(done => {
    const d = $('#alert'), input = field && el('input', { type: 'text', id: 'save-name', placeholder: field, 'aria-label': field, maxLength: 40, autocomplete: 'off' });
    let answer = null;
    d.setAttribute('aria-label', title);
    d.replaceChildren(el('form', { onsubmit: ev => { ev.preventDefault(); answer = field ? input.value.trim() : true; if (answer) d.close(); else input.focus(); } },
      el('h2', { textContent: title }), el('p', { textContent: text }), input,
      el('div', { className: 'pairs' }, el('button', { type: 'button', textContent: 'Cancel', onclick: () => d.close() }), el('button', { type: 'submit', className: danger ? 'danger' : 'strong', textContent: ok }))));
    d.onclose = () => done(answer);
    open(d); if (input) input.focus();
  });
}
function applyAll() {
  const { crop, ...look } = cur.edit;
  for (const p of photos) if (p !== cur) {
    const next = { ...copy(look), crop: p.edit.crop }, s = JSON.stringify(next);
    if (s !== p.saved) { p.past.push(p.saved); p.saved = s; p.future = []; p.edit = next; }
  }
  toast(`Look applied to all ${photos.length} photos.`);
}
async function copySettings() {
  const e = cur.edit, L = e.look, r = recipeOf(e), C = CAMERAS[e.cam], lines = [`${r ? r.name : simOf(e).name} (${C.name})`, `${C.simLabel}: ${simOf(e).name}`];
  for (const c of controlsFor(e.cam, simOf(e).mono)) lines.push(`${c.label}: ${c.type === 'pick' ? c.opts[L[c.id]] : c.fmt ? fmtEv(L[c.id]) : sign(L[c.id])}`);
  const axis = (v, a) => v ? (v > 0 ? a[1] : a[2]) + Math.abs(v) : '';
  lines.push('WB shift: ' + (e.cam === 'x100v' ? `R ${sign(L.wx)}, B ${sign(L.wy)}` : axis(L.wy, C.wb.y) + axis(L.wx, C.wb.x) || '0'));
  if (r && r.wb) lines.push('White balance: ' + r.wb);
  for (const c of [TEMP, ...LIGHT]) if (L[c.id] !== c.def) lines.push(`${c.label} (editor only): ${sign(L[c.id])}`);
  try { await navigator.clipboard.writeText(lines.join('\n')); toast('Settings copied.'); } catch { toast('This browser blocked the clipboard.'); }
}
function simSelect() {
  const e = cur.edit, C = CAMERAS[e.cam];
  const sel = el('select', { id: 'sim', 'aria-label': C.simLabel, onchange: () => { e.look.sim = sel.value; if (e.recipe.startsWith('sim:')) e.recipe = 'sim:' + sel.value; commit(); buildPanel(); draw(); } },
    Object.entries(SIMS[e.cam]).map(([id, s]) => el('option', { value: id, textContent: s.name, selected: id === e.look.sim })));
  return sel;
}
function adjustPanel() {
  const e = cur.edit, L = e.look, C = CAMERAS[e.cam], list = controlsFor(e.cam, simOf(e).mono);
  if (narrow.matches) {
    const axes = wbAxes().map(dialFor), shift = { id: 'wb', label: 'WB shift', text: () => axes.filter(a => a.set()).map(a => a.text()).join(' ') || '0', set: () => !!(L.wx || L.wy), part: () => 0, editor: wbPad };
    return dials([...list.map(dialFor), shift, ...axes, dialFor(TEMP)]);
  }
  return [
    el('h3', { textContent: C.name }), el('div', { className: 'group' }, el('div', { className: 'row wide' }, el('label', { htmlFor: 'sim', textContent: C.simLabel }), simSelect()), list.map(control)),
    el('h3', { textContent: 'White balance shift' }), ...wbPad(), el('div', { className: 'group' }, control(TEMP)),
  ];
}
const segment = (list, label) => el('div', { className: 'seg', role: 'group', 'aria-label': label }, list.map(([n, on, f]) => { const b = el('button', { type: 'button', textContent: n, onclick: f }); pressed(b, on); return b; }));
function lightPanel() {
  const L = cur.edit.look, set = o => { Object.assign(L, o); commit(); buildPanel(); draw(); };
  const quick = [['Off', { bloom: 0, glow: 0, spread: 5, halo: 0 }], ['HDF', { bloom: 4, glow: 1, spread: 3, halo: 0 }], ['Dreamy', { bloom: 4, glow: 7, spread: 6, halo: 0 }], ['Night', { bloom: 4, glow: 0, spread: 6, halo: 8 }]];
  return [
    segment(quick.map(([n, o]) => [n, Object.keys(o).every(k => L[k] === o[k]), () => set(o)]), 'Light presets'),
    ...controls(LIGHT),
    !narrow.matches && el('p', { className: 'foot', textContent: 'Bloom spills light from windows and lamps and leaves blacks alone. Soft glow mists the whole frame. Halation adds the red ring film gives bright lights.' }),
  ].filter(Boolean);
}
function framePanel() {
  const e = cur.edit, kinds = [['none', 'None'], ['print', 'Print'], ['thin', 'Thin'], ['square', 'Square'], ['black', 'Black']];
  const cap = el('input', { type: 'text', id: 'cap', value: e.caption, maxLength: 40, oninput: () => { e.caption = cap.value; draw(); }, onchange: commit });
  return [
    segment(kinds.map(([k, n]) => [n, e.frame === k, () => { e.frame = k; commit(); buildPanel(); draw(); }]), 'Frame'),
    e.frame === 'print' && el('div', { className: 'group' }, el('div', { className: 'row wide' }, el('label', { htmlFor: 'cap', textContent: 'Caption' }), cap)),
  ].filter(Boolean);
}

/* ---------- Crop ---------- */
const RATIOS = [['free', 'Free'], ['orig', 'Original'], ['1:1', '1:1'], ['4:5', '4:5'], ['3:4', '3:4'], ['2:3', '2:3'], ['9:16', '9:16'], ['5:4', '5:4'], ['4:3', '4:3'], ['3:2', '3:2'], ['16:9', '16:9']];
/* Width over height as fractions of the turned photo, or 0 when free. */
function lock(c) {
  if (c.ratio === 'free') return 0;
  const [W, H] = engine.turned(c); if (c.ratio === 'orig') return 1;
  const [a, b] = c.ratio.split(':'); return a / b * H / W;
}
function refit(c) {
  const r = lock(c); if (!r) return;
  const cx = c.x + c.w / 2, cy = c.y + c.h / 2, w = Math.min(1, r), h = w / r;
  Object.assign(c, { w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) });
}
function cropPanel() {
  const c = cur.edit.crop, done = () => { commit(); buildPanel(); draw(); };
  const act = (t, f) => el('button', { type: 'button', textContent: t, onclick: () => { f(); done(); } });
  return [
    el('div', { className: 'btns chips' }, RATIOS.map(([id, n]) => { const b = act(n, () => { c.ratio = id; refit(c); }); pressed(b, c.ratio === id); return b; })),
    single({ id: 'angle', label: 'Straighten', min: -20, max: 20, step: .1, def: 0 }, () => c.angle, v => c.angle = v, v => (v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + '°'),
    el('div', { className: 'btns' },
      act('Rotate 90°', () => {
        const { x, y, w, h } = c; Object.assign(c, { turn: (c.turn + 1) % 4, x: 1 - y - h, y: x, w: h, h: w });
        if (c.ratio.includes(':')) { const f = c.ratio.split(':').reverse().join(':'); c.ratio = RATIOS.some(r => r[0] === f) ? f : 'free'; }
      }),
      act('Flip', () => { c.flip = !c.flip; c.x = 1 - c.x - c.w; c.angle = -c.angle; }),
      act('Reset', () => Object.assign(c, FULL))),
  ];
}
const HANDLES = { nw: [0, 0], n: [.5, 0], ne: [1, 0], e: [1, .5], se: [1, 1], s: [.5, 1], sw: [0, 1], w: [0, .5] };
function buildCropper() {
  const box = el('div', { className: 'box' }, Object.entries(HANDLES).map(([k, [x, y]]) => { const b = el('b', { style: `left:${x * 100}%;top:${y * 100}%;cursor:${k}-resize` }); b.dataset.h = k; return b; }));
  let drag = null;
  box.addEventListener('pointerdown', ev => { ev.stopPropagation(); box.setPointerCapture(ev.pointerId); drag = { h: ev.target.dataset.h, x: ev.clientX, y: ev.clientY, c: { ...cur.edit.crop } }; });
  box.addEventListener('pointermove', ev => {
    if (!drag) return;
    const r = $('#cropper').getBoundingClientRect(), dx = (ev.clientX - drag.x) / r.width, dy = (ev.clientY - drag.y) / r.height, o = drag.c, c = cur.edit.crop;
    if (!drag.h) { c.x = clamp(o.x + dx, 0, 1 - o.w); c.y = clamp(o.y + dy, 0, 1 - o.h); return placeCrop(); }
    const [hx, hy] = HANDLES[drag.h], min = .05, k = lock(c);
    let l = o.x, t = o.y, R = o.x + o.w, B = o.y + o.h;
    if (hx === 0) l = clamp(l + dx, 0, R - min); if (hx === 1) R = clamp(R + dx, l + min, 1);
    if (hy === 0) t = clamp(t + dy, 0, B - min); if (hy === 1) B = clamp(B + dy, t + min, 1);
    if (k) {                                              // corner drag, opposite corner pinned
      const roomW = hx ? 1 - o.x : o.x + o.w, roomH = hy ? 1 - o.y : o.y + o.h;
      const w = clamp(Math.max(R - l, (B - t) * k), min, Math.min(roomW, roomH * k)), h = w / k;
      if (hx) R = l + w; else l = R - w; if (hy) B = t + h; else t = B - h;
    }
    Object.assign(c, { x: l, y: t, w: R - l, h: B - t }); placeCrop();
  });
  const end = () => { if (drag) { drag = null; commit(); } };
  box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  $('#cropper').replaceChildren(box);
}
function placeCrop() {
  const c = cur.edit.crop, box = $('#cropper .box'), pc = v => v * 100 + '%';
  Object.assign(box.style, { left: pc(c.x), top: pc(c.y), width: pc(c.w), height: pc(c.h) });
  for (const b of box.children) b.hidden = b.dataset.h.length === 1 && c.ratio !== 'free';
}

/* ---------- Zoom, pan, compare ---------- */
function zoomTo(z, cx = canvas.width / 2, cy = canvas.height / 2) {
  if (!geo || cropping()) return;
  z = clamp(z, geo.fit, 8);
  if (z <= geo.fit * 1.001) { view.z = 0; return draw(); }
  const u = (cx - geo.x) / geo.z, v = (cy - geo.y) / geo.z;   // photo point under the cursor stays put
  view.z = z; view.x = (u + (canvas.width / 2 - cx) / z) / geo.W; view.y = (v + (canvas.height / 2 - cy) / z) / geo.H;
  draw();
}
function setHold(on) { if (holding !== on) { holding = on; draw(); } }
function gestures() {
  const pts = new Map(); let last = null, hold;
  const at = ev => { const b = stage.getBoundingClientRect(), d = devicePixelRatio || 1; return { x: (ev.clientX - b.left) * d, y: (ev.clientY - b.top) * d }; };
  const state = () => { const p = [...pts.values()], a = p[0], b = p[1] || a; return { n: p.length, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  canvas.addEventListener('pointerdown', ev => {
    canvas.setPointerCapture(ev.pointerId); pts.set(ev.pointerId, at(ev)); last = state(); clearTimeout(hold);
    if (pts.size === 1 && !view.z && !cropping()) hold = setTimeout(() => setHold(true), 180); else setHold(false);
  });
  canvas.addEventListener('pointermove', ev => {
    if (!pts.has(ev.pointerId)) return;
    pts.set(ev.pointerId, at(ev)); const s = state();
    if (last && s.n === last.n && geo && !cropping()) {
      if (s.n === 2 && last.d > 0) zoomTo((view.z || geo.fit) * s.d / last.d, s.x, s.y);
      if (view.z) { view.x -= (s.x - last.x) / (geo.W * view.z); view.y -= (s.y - last.y) / (geo.H * view.z); draw(); }
    }
    last = s;
  });
  const up = ev => { pts.delete(ev.pointerId); last = pts.size ? state() : null; clearTimeout(hold); setHold(false); };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('contextmenu', ev => coarse.matches && ev.preventDefault());
  canvas.addEventListener('dblclick', ev => { const p = at(ev); view.z ? zoomTo(0) : zoomTo(1, p.x, p.y); });
  stage.addEventListener('wheel', ev => { ev.preventDefault(); if (!geo) return; const p = at(ev); zoomTo((view.z || geo.fit) * Math.exp(-ev.deltaY * .0016), p.x, p.y); }, { passive: false });
  const d = $('#divider');
  d.addEventListener('pointerdown', ev => d.setPointerCapture(ev.pointerId));
  d.addEventListener('pointermove', ev => { if (d.hasPointerCapture(ev.pointerId)) { split = clamp((at(ev).x - geo.px) / geo.pw, 0, 1); draw(); } });
}

/* ---------- Export ---------- */
const out = { type: 'image/jpeg', quality: 92, size: 0, meta: true };
let downloads = null;                                     // set when running as a claude.ai page
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const slug = name => name.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
const saveError = err => ({
  declined: 'Not saved.', too_large: 'That file is too big to save here. Pick a smaller size and try again.',
  rate_limited: 'Another download is waiting for your answer. Finish it, then try again.',
  host_unavailable: 'This app can’t save files. Open the page in your phone’s browser to export.',
}[err?.code] || 'Couldn’t save the file here. Open the page in a browser and try again.');
async function save(blob, filename) {
  if (downloads) return downloads.save({ filename, data: blob });
  if (coarse.matches && navigator.canShare) {             // on a phone the share sheet can save to Photos
    const file = new File([blob], filename, { type: blob.type });
    if (navigator.canShare({ files: [file] })) try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob); const a = el('a', { href: url, download: filename }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function render(p) {
  const e = p.edit; let [w, h] = engine.outSize(e.crop);
  if (out.size && out.size < Math.max(w, h)) { const k = out.size / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
  const f = frameOf(e, w, h), c = el('canvas', { width: w + f.l + f.r, height: h + f.t + f.b }), g = c.getContext('2d');
  if (!g) throw new Error('canvas');
  g.fillStyle = f.color; g.fillRect(0, 0, c.width, c.height);
  await engine.paint(g, e, [w, h], f.l, f.t);
  if (f.cap) {
    await document.fonts.load(`600 20px Barlow`).catch(() => {});
    g.fillStyle = '#111'; g.font = `600 ${f.capSize}px Barlow, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(f.cap, c.width / 2, c.height - f.b / 2);
  }
  let blob = await new Promise(r => c.toBlob(r, out.type, out.quality / 100));
  c.width = c.height = 0;
  if (!blob) throw new Error('too-large');
  if (out.meta && out.type === 'image/jpeg') blob = await Exif.attach(blob, await Exif.read(p.file));
  const r = recipeOf(e), tag = slug(r ? r.name : simOf(e).name);
  return { blob, name: `${p.name.replace(/\.[^.]+$/, '')}-${tag}.${EXT[blob.type] || 'png'}`, w: w + f.l + f.r, h: h + f.t + f.b };
}
let busy = false;
async function exportPhotos(list) {
  if (busy) return; busy = true; $('#exporter').close();
  const home = cur; let done = 0;
  try {
    for (const p of list) {
      toast(list.length > 1 ? `Exporting ${done + 1} of ${list.length}…` : 'Exporting…', 0);
      await new Promise(r => setTimeout(r, 30));
      if (p !== cur || engine.img.photo !== p) { const b = await decode(p.file); engine.setImage(b); b.close(); engine.img.photo = p; }
      const { blob, name, w, h } = await render(p);
      await save(blob, name); done++;
      if (list.length === 1) toast(`Exported ${w} × ${h}, ${(blob.size / 1e6).toFixed(1)} MB.`);
    }
    if (list.length > 1) toast(`Exported ${done} photos.`);
  } catch (err) {
    console.error(err);
    toast(!err.code && /too-large|canvas/.test(err.message) ? 'That size is too big for this browser. Pick a smaller size and try again.'
      : err.code ? saveError(err) : 'Export failed. Try a smaller size.', 6000);
  } finally { busy = false; if (list.length > 1) await show(home); else draw(); }
}
async function exportLut() {
  const e = cur.edit, r = recipeOf(e), name = r ? r.name : simOf(e).name, n = 33;
  const text = `TITLE "${name.replace(/"/g, '')}"\nLUT_3D_SIZE ${n}\n` + engine.lut(e, n).map(c => c.map(v => clamp(v, 0, 1).toFixed(6)).join(' ')).join('\n') + '\n';
  $('#exporter').close();
  try {
    await save(new Blob([text], { type: 'text/plain' }), slug(name) + (downloads ? '.cube.txt' : '.cube'));   // claude.ai refuses .cube
    toast(`LUT saved.${downloads ? ' Remove “.txt” from its name before loading it.' : ''} It holds colour and tone only, without grain, glow or sharpness.`, 6000);
  } catch (err) { toast(saveError(err), 5000); }
}
function openExport() {
  if (!cur) return;
  const d = $('#exporter'), [w, h] = engine.outSize(cur.edit.crop), long = Math.max(w, h);
  const q = slider({ id: 'quality', label: 'Quality', min: 60, max: 100, step: 1, def: 92 }, () => out.quality, v => out.quality = v, v => String(v), 60);
  const meta = el('input', { type: 'checkbox', id: 'x-meta', className: 'switch', role: 'switch', checked: out.meta, onchange: () => out.meta = meta.checked });
  const sizes = [[0, `Full size, ${w} × ${h}`], ...[4096, 3000, 2048, 1350, 1080].filter(s => s < long).map(s => [s, `${s} px long edge`])], jpeg = out.type === 'image/jpeg', many = photos.length > 1;
  if (!sizes.some(s => s[0] === out.size)) out.size = 0;
  const size = el('select', { id: 'x-size', onchange: () => out.size = +size.value }, sizes.map(([v, n]) => el('option', { value: v, textContent: n, selected: out.size === v })));
  const bar = el('div', { className: 'bar' }, el('button', { type: 'button', textContent: 'Cancel', onclick: () => d.close() }), el('h2', { textContent: 'Export' }),
    el('button', { type: 'button', className: 'main', textContent: many ? 'Save this' : 'Save', onclick: () => exportPhotos([cur]) }));
  d.replaceChildren(el('div', { className: 'body' }, bar,
    segment([['JPEG', 'image/jpeg'], ['PNG', 'image/png'], ['WebP', 'image/webp']].map(([n, t]) => [n, out.type === t, () => { out.type = t; openExport(); }]), 'Format'),
    el('div', { className: 'group' }, el('div', { className: 'row wide' }, el('label', { htmlFor: 'x-size', textContent: 'Size' }), size), out.type !== 'image/png' && q,
      jpeg && el('div', { className: 'row wide' }, el('label', { htmlFor: 'x-meta', textContent: 'Keep EXIF' }), meta)),
    jpeg && el('p', { className: 'foot', textContent: 'EXIF holds the camera, date and exposure, and the location if your camera recorded one.' }),
    el('div', { className: 'group' }, many && el('button', { type: 'button', className: 'line', textContent: `Save all ${photos.length} photos`, onclick: () => exportPhotos([...photos]) }),
      el('button', { type: 'button', className: 'line', textContent: 'Save look as LUT', onclick: exportLut }))));
  let from = null;                                        // pull the sheet down to close it
  bar.onpointerdown = ev => { if (ev.target.tagName !== 'BUTTON' && narrow.matches) { bar.setPointerCapture(ev.pointerId); from = ev.clientY; } };
  bar.onpointermove = ev => { if (from != null) d.style.translate = `0 ${Math.max(0, ev.clientY - from)}px`; };
  bar.onpointerup = bar.onpointercancel = ev => { if (from == null) return; const far = ev.clientY - from > 90; from = null; d.style.translate = ''; if (far && ev.type === 'pointerup') d.close(); };
  if (!d.open) open(d);
}

/* ---------- Start ---------- */
function wire() {
  const files = $('#files');
  $('#open').onclick = () => files.click();
  files.onchange = () => { add(files.files); files.value = ''; };
  $('#undo').onclick = () => step('past', 'future'); $('#redo').onclick = () => step('future', 'past');
  $('#split').onclick = () => { split = split == null ? .5 : null; pressed($('#split'), split != null); draw(); };
  $('#fit').onclick = () => { view.z = 0; draw(); }; $('#full').onclick = () => zoomTo(1);
  $('#export').onclick = openExport;
  for (const d of [$('#exporter'), $('#menu')]) d.addEventListener('click', ev => ev.target === d && d.close());
  let depth = 0; const isFile = ev => ev.dataTransfer && [...ev.dataTransfer.types].includes('Files');
  addEventListener('dragenter', ev => { if (isFile(ev)) { depth++; document.body.classList.add('dragging'); } });
  addEventListener('dragleave', () => { if (depth && !--depth) document.body.classList.remove('dragging'); });
  addEventListener('dragover', ev => ev.preventDefault());
  addEventListener('drop', ev => { ev.preventDefault(); depth = 0; document.body.classList.remove('dragging'); if (isFile(ev)) add(ev.dataTransfer.files); });
  addEventListener('paste', ev => { const f = [...(ev.clipboardData?.files || [])]; if (f.length) add(f); });
  addEventListener('keydown', ev => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName) && ev.target.type !== 'range', k = ev.key.toLowerCase();
    if ($('dialog[open]')) return;
    if (ev.ctrlKey || ev.metaKey) {
      if (typing && k === 'z') return;
      const f = { z: () => ev.shiftKey ? step('future', 'past') : step('past', 'future'), y: () => step('future', 'past'), o: () => files.click(), e: openExport }[k];
      if (f) { ev.preventDefault(); f(); }
      return;
    }
    if (typing || ev.altKey) return;
    if (k === '\\') setHold(true); else if (k === '0') $('#fit').click(); else if (k === '1') $('#full').click();
    else if ((k === 'arrowleft' || k === 'arrowright') && ev.target.type !== 'range' && photos.length > 1) {
      const p = photos[photos.indexOf(cur) + (k === 'arrowleft' ? -1 : 1)]; if (p) show(p);
    }
  });
  addEventListener('keyup', ev => ev.key === '\\' && setHold(false)); addEventListener('blur', () => setHold(false));
  canvas.addEventListener('webglcontextlost', ev => { ev.preventDefault(); toast('The graphics chip reset. Restoring…', 0); });
  canvas.addEventListener('webglcontextrestored', () => { engine = new Engine(canvas); if (cur) show(cur).then(() => toast('Restored.')); });
  new ResizeObserver(layout).observe(stage);
  narrow.addEventListener('change', () => { setTab(tab === 'looks' || tab === 'adjust' ? (narrow.matches ? 'looks' : 'adjust') : tab); if (cur) thumbs(); });
}
/* Store the app on the device and keep it current. Skipped where it can't work: opened as a file, or inside claude.ai. */
async function offline() {
  const sw = navigator.serviceWorker;
  if (location.protocol === 'file:' || !sw) return;
  let installed = !!sw.controller; const first = !installed;
  sw.addEventListener('controllerchange', () => {         // a new version has just been stored
    if (!installed) { installed = true; return; }
    const untouched = !cur || photos.length === 1 && cur.sample && !cur.past.length && !$('dialog[open]');
    if (untouched) location.reload(); else toast('A new version is ready. You’ll get it next time you open the app.', 5000);
  });
  try {
    const reg = await sw.register('sw.js', { updateViaCache: 'none' });
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reg.update().catch(() => {}));   // a Home Screen app can stay open for days
    await sw.ready; if (first && await caches.match('index.html', { ignoreSearch: true })) toast('Ready to use offline.');
  } catch { /* online only */ }
}
async function start() {
  try { engine = new Engine(canvas); }
  catch (err) { console.error(err); return toast('This editor needs WebGL 2. Turn on hardware acceleration, or try another browser.', 0); }
  if (location.protocol !== 'file:') document.head.append(el('link', { rel: 'manifest', href: 'manifest.webmanifest' }));
  offline(); wire(); gestures(); buildCropper(); setTab(narrow.matches ? 'looks' : 'adjust');
  window.claude?.use?.('downloads').then(d => { downloads = d; });
  const bin = atob(SAMPLE.split(',')[1]), file = new File([Uint8Array.from(bin, c => c.charCodeAt(0))], 'sample.jpg', { type: 'image/jpeg' });
  const edit = newEdit(RECIPES[0]);
  const p = { id: 0, name: file.name, sample: true, file, edit, saved: JSON.stringify(edit), past: [], future: [], thumb: el('canvas', { width: 228, height: 171 }) };
  photos.push(p); await show(p);
  document.documentElement.dataset.ready = '1';
}
start();
})();
