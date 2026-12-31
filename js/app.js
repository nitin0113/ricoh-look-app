/* Interface: photos, looks, panels, crop, export. */
(() => {
'use strict';
const { SIMS, CAMERAS, RECIPES, LIGHT, TEMP, TONE, HUES, controlsFor, fullLook, simOf } = Looks;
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
const newEdit = r => ({ cam: r.cam, recipe: r.id, look: fullLook(r.cam, r.look), strength: 100, frame: 'none', caption: 'GR', crop: { ...FULL }, masks: [] });
/* An edit for another photo. Shapes and found subjects carry over; what was painted by hand belongs to this photo. */
const forOther = (e, crop) => ({ ...copy(e), crop: { ...crop }, masks: copy(e.masks).filter(m => m.type !== 'brush').map(m => ({ ...m, strokes: [] })) });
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
  return fitted(bmp);
}
/* No larger than this device can handle. */
async function fitted(bmp) {
  const { width: w, height: h } = bmp, area = coarse.matches ? 25e6 : 64e6;
  const k = Math.min(1, engine.maxTex / Math.max(w, h), Math.sqrt(area / (w * h)));
  if (k === 1) return bmp;
  const small = await createImageBitmap(bmp, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: 'high' });
  bmp.close?.();
  return small;
}
/* Any photo's pixels. A RAW takes a few seconds, so draft() gets a half-size version of it first.
   Computers keep the last few, to switch between them at once. */
const developed = [];
async function pixels(p, draft) {
  if (!Raw.is(p.file)) return decode(p.file);
  const had = developed.find(d => d.p === p); if (had) return had.image;
  const r = await Raw.open(p.file, { phone: coarse.matches, draft }); p.raw = r;
  const image = await fitted(r.image);
  if (!coarse.matches && r.from !== 'preview') { developed.unshift({ p, image }); developed.length = Math.min(3, developed.length); }
  return image;
}
/* Puts a photo's pixels on screen. A finished RAW replaces its draft without anything moving. */
function put(p, image, draft) {
  const old = engine.img?.photo === p && engine.img;
  engine.setImage(image); Object.assign(engine.img, { photo: p, draft }); image.close?.();
  if (!old) return;
  if (view.z) view.z *= old.w / engine.img.w;
  if (String(old.mask) !== String(engine.img.mask)) p.found = p.finding = undefined;   // maps are stored at mask size
}
/* Resolves as soon as there is something to see; p.ready once it's the finished thing. */
let loading = 0;
function show(p) {
  const ticket = ++loading, raw = Raw.is(p.file); Raw.stop();
  if (raw) toast(`Developing ${p.name}…`, 0);
  return new Promise(seen => { p.ready = develop(p, ticket, raw, seen); });
}
async function develop(p, ticket, raw, seen) {
  let bmp, drafted = false;
  try {
    bmp = await pixels(p, image => { if (ticket !== loading) return; put(p, image, true); drafted = true; arrive(p); seen(true); });
  } catch (err) {
    const left = err.stopped || ticket !== loading; seen(left); if (left) return;
    toast(raw ? (err.message === 'offline' ? 'Couldn’t load the RAW developer. Check your connection and try again.' : `Couldn’t read ${p.name}. It may be damaged, or from a camera too new for this app.`)
      : /\.hei[cf]$/i.test(p.name) ? `This browser can’t read HEIC. Open it in Safari, or convert ${p.name} to JPEG.`
      : `Couldn’t open ${p.name}. It may be damaged or not a photo.`, 6000);
    photos.splice(photos.indexOf(p), 1); buildStrip();
    return;
  }
  if (ticket !== loading) { bmp.close?.(); return seen(true); }
  if (drafted) { await still(); if (ticket !== loading) return; put(p, bmp, false); draw(); photoThumb(); }
  else { put(p, bmp, false); arrive(p); }
  if (raw && p.raw.from === 'preview') toast(`${p.name} can’t be developed here, so this is the JPEG your camera stored inside it.`, 7000);
  seen(true);
}
/* Never swap the picture under a moving finger. */
let waiting = false;
const still = async () => { while (document.querySelector(':active') || busy && !waiting) await new Promise(r => setTimeout(r, 120)); };
function arrive(p) {
  if (Raw.is(p.file)) toast('', 1);
  cur = p; cam = p.edit.cam; view = { z: 0, x: .5, y: .5 }; tool = null; showMask = false;
  $('#hint').textContent = p.sample ? 'Sample photo. Open or drop your own.' : p.name;
  buildLooks(); buildPanel(); buildStrip(); afterCommit(); draw(); thumbs();
}
async function add(files) {
  files = [...files].filter(f => f.type.startsWith('image/') || Raw.is(f) || /\.(hei[cf]|jpe?g|png|webp|avif|tiff?)$/i.test(f.name));
  if (!files.length) return toast('No photos in there.');
  const base = cur ? cur.edit : newEdit(RECIPES[0]);
  const fresh = files.map(file => {
    const edit = forOther(base, FULL);
    return { id: nextId++, name: file.name, file, edit, saved: JSON.stringify(edit), past: [], future: [], thumb: el('canvas', { width: 228, height: 171 }) };
  });
  const sample = photos.findIndex(p => p.sample); if (sample >= 0) photos.splice(sample, 1);
  photos.push(...fresh);
  for (const p of [...fresh]) if (await show(p)) break;
  for (const p of fresh) if (photos.includes(p)) smallThumb(p);
}
async function smallThumb(p) {
  try { const b = Raw.is(p.file) ? await Raw.preview(p.file, 320) : await createImageBitmap(p.file, { resizeWidth: 320, resizeQuality: 'high' }); if (!p.graded) cover(p.thumb, b, b.width, b.height); b.close(); } catch { /* shown when opened */ }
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
function photoThumb() { clearTimeout(photoTimer); photoTimer = setTimeout(() => { if (live()) { syncMasks(); preview(cur.edit, cur.thumb); cur.graded = true; matchCards(); } }, 200); }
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
const live = () => cur && engine.img && engine.img.photo === cur;   // not while exporting another photo, whose pixels are loaded instead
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
  if (!live() || !canvas.width) return;
  const e = cur.edit, whole = cropping(), dpr = devicePixelRatio || 1, [pw, ph] = engine.outSize(e.crop, whole);
  const f = whole ? { l: 0, r: 0, t: 0, b: 0, cap: '' } : frameOf(e, pw, ph), W = pw + f.l + f.r, H = ph + f.t + f.b;
  const foot = tab === 'masks' && narrow.matches ? 46 * dpr : 0;   // room for the mask buttons
  const pad = (narrow.matches ? 14 : 34) * dpr, fit = Math.min((canvas.width - pad * 2) / W, (canvas.height - foot - pad * 2) / H);
  const z = whole || !view.z ? fit : view.z, free = !whole && view.z;
  const place = (len, room, c) => {                       // keep the photo in view when panning
    if (!free || len <= room) return (room - len) / 2;
    return clamp(room / 2 - c * len, room - len - pad, pad);
  };
  const x = Math.round(place(W * z, canvas.width, view.x)), y = Math.round(place(H * z, canvas.height - (free ? 0 : foot), view.y));
  if (free) { view.x = (canvas.width / 2 - x) / (W * z); view.y = (canvas.height / 2 - y) / (H * z); }
  const px = Math.round(x + f.l * z), py = Math.round(y + f.t * z);   // whole pixels, so no backing shows at the edges
  geo = { x, y, z, W, H, fit, px, py, pw: Math.round(x + (f.l + pw) * z) - px, ph: Math.round(y + (f.t + ph) * z) - py, dpr };
  syncMasks();
  engine.draw(e, { off: [geo.px, geo.py], size: [geo.pw, geo.ph], whole, split: holding ? 2 : split == null || whole ? -1 : split, show: tab === 'masks' && showMask ? e.masks.indexOf(picked()) : -1 });

  const css = (n, l, t, w, h) => { n.style.left = l / dpr + 'px'; n.style.top = t / dpr + 'px'; if (w != null) n.style.width = w / dpr + 'px'; if (h != null) n.style.height = h / dpr + 'px'; };
  css($('#mat'), x, y, Math.round(W * z), Math.round(H * z)); $('#mat').style.background = W > pw ? f.color : 'none';
  const cap = $('#caption'); cap.textContent = f.cap;
  if (f.cap) { cap.style.fontSize = f.capSize * z / dpr + 'px'; cap.style.top = (H - f.b / 2 - f.capSize / 2) * z / dpr + 'px'; cap.style.color = '#111'; }
  const d = $('#divider'); d.hidden = split == null || whole;
  if (!d.hidden) css(d, geo.px + geo.pw * split, geo.py, null, geo.ph);
  const c = $('#cropper'); c.hidden = !whole; if (whole) { css(c, geo.px, geo.py, geo.pw, geo.ph); placeCrop(); }
  placeMasker();
  $('#zoom').hidden = whole; pressed($('#fit'), !view.z); pressed($('#full'), view.z === 1);
  clearTimeout(histTimer); histTimer = setTimeout(histogram, 90);
}
function histogram() {
  const c = $('#hist'); if (!c || !live()) return;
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
  const e = cur.edit; e.masks = masksWith(r); e.cam = r.cam; e.recipe = r.id; e.look = fullLook(r.cam, copy(r.look)); e.strength = 100;
  commit(); buildPanel(); draw(); buildStrength();
  if (r.masks) findFor(cur, r);
}
/* Your own masks stay when the look changes. Those that came with the last look make way for the new one's. */
function masksWith(r) {
  const own = cur.edit.masks.filter(m => !m.auto), has = own.map(m => m.type);
  return [...own, ...Masks.auto((r.masks || []).filter(m => !has.includes(m.type)))].slice(0, Masks.MAX);
}
/* Say what's happening while a look finds the parts of the photo it edits on their own. */
async function findFor(p, r) {
  const kinds = [...new Set(r.masks.map(m => m.type))].filter(k => p.found?.[k] === undefined); if (!kinds.length) return;
  toast('Finding the subject…', 0);
  try { for (const k of kinds) await locate(p, k); if (cur === p) toast('', 1); }
  catch (err) { console.warn(err); if (cur === p) toast('Couldn’t find the subject, so this look covers the whole photo evenly.', 5000); }
  if (cur === p) { draw(); photoThumb(); }
}
/* Looks that edit the subject on its own need it found before their cards can be right. */
let earlyTimer;
function findEarly(p) {
  const kinds = [...new Set(cards.flatMap(c => c.r.masks || []).map(m => m.type))].filter(k => p.found?.[k] === undefined && !p.finding?.[k]); if (!kinds.length) return;
  clearTimeout(earlyTimer); earlyTimer = setTimeout(async () => {
    try { for (const k of kinds) if (cur === p && live() && engine.img.photo === p) await locate(p, k); } catch { return; }   // tapping the look tries again and says why
    if (cur === p) matchCards();
  }, 700);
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
/* A card shows what tapping it gives you. The one in use shows your photo as it is now, changes and all. */
const asTapped = r => ({ cam: r.cam, look: fullLook(r.cam, r.look), strength: 100, crop: cur.edit.crop, masks: masksWith(r).filter(m => !m.auto || cur.found?.[m.type]) });
const cardEdit = r => isSelected(r, cur.edit) ? cur.edit : asTapped(r);
const plain = ms => ms.map(({ id, ...m }) => m);         // masks made for a card get new ids each time
const stamp = r => { const { cam, look, strength, crop, masks } = cardEdit(r); return JSON.stringify([cam, look, strength, crop, plain(masks), masks.map(m => !!cur.found?.[m.type])]); };
/* Redraw the cards that no longer match: after a crop, a mask, an undo or a changed setting. */
function matchCards() { const old = cards.filter(c => c.shown !== stamp(c.r)); if (old.length) thumbs(old); }
function markCards() { if (cur) for (const { r, b } of cards) pressed(b, isSelected(r, cur.edit)); }
function thumbs(some = cards) {
  const run = ++thumbRun, p = cur, todo = some === cards ? [...cards] : [...new Set([...some, ...cards.filter(c => !c.shown)])], dpr = Math.min(3, devicePixelRatio || 1);
  const [w, h] = (narrow.matches ? [76, 76] : [160, 120]).map(v => Math.round(v * dpr));   // card shapes in style.css
  const next = () => {
    if (run !== thumbRun || !live()) return;
    for (let i = 0; i < 4 && todo.length; i++) { const card = todo.shift(), { r, c } = card; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } const e = cardEdit(r); syncMasks(e.masks); preview(e, c); card.shown = stamp(r); }
    syncMasks();
    if (todo.length) requestAnimationFrame(next); else findEarly(p);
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
const control = (c, L = cur.edit.look) => (c.type === 'pick' ? picker : slider)(c, () => L[c.id], v => L[c.id] = v);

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
function dials(list, key = tab) {
  const under = el('div', { className: 'under' });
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
function dialFor(c, L = cur.edit.look) {
  const get = () => L[c.id], pick = c.type === 'pick', fmt = pick ? v => c.opts[v] : c.fmt === 'ev' ? fmtEv : c.show || sign;
  return {
    id: c.id, label: c.label, text: () => fmt(get()), set: () => Math.abs(get() - (c.def || 0)) > 1e-6,
    part: () => pick ? get() / (c.opts.length - 1) : get() === c.def ? 0 : (get() - c.def) / (get() > c.def ? c.max - c.def : c.def - c.min),
    editor: all => { const set = v => { L[c.id] = v; all(); }; return pick ? picker(c, get, set) : ruler(c, get, set, fmt, c.def, false); },
  };
}
const controls = (list, L, key) => narrow.matches ? dials(list.map(c => dialFor(c, L)), key) : [el('div', { className: 'group' }, list.map(c => control(c, L)))];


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
  colour: ['Colour', 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11zM12 17a3 3 0 0 0 3-3'],
  light: ['Light', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2'],
  masks: ['Masks', 'M4 5h16v14H4zM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z'],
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
  const was = tab; tab = id; if (was !== id) { tool = null; showMask = false; } document.body.dataset.tab = id; buildTabs(); buildPanel();
  if (was === 'crop' && id !== 'crop' && cur) thumbs();
  layout();
}
function buildPanel() {
  if (!cur) return;
  if (!picked()) tool = null;
  const panel = $('#panel'), at = panel.scrollTop, same = panel.dataset.kind === tab + cur.id;
  const hist = el('canvas', { id: 'hist', width: 284, height: 64 }); hist.setAttribute('aria-label', 'Histogram'); hist.setAttribute('role', 'img');
  panel.replaceChildren(...({ adjust: () => narrow.matches ? [about(hist), ...adjustPanel()] : [hist, about(), ...adjustPanel()], colour: () => [!narrow.matches && hist, ...colourPanel()].filter(Boolean), light: () => [!narrow.matches && hist, ...lightPanel()].filter(Boolean), masks: masksPanel, crop: cropPanel, frame: framePanel }[tab === 'looks' ? 'adjust' : tab]()));
  panel.dataset.kind = tab + cur.id; panel.scrollTop = same ? at : 0;
  buildStrength(); buildTools();
  clearTimeout(histTimer); histTimer = setTimeout(histogram, 90);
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
  const found = e.masks.filter(m => m.on && Masks.TYPES[m.type].code === 5 && !m.strokes.length);   // a found subject or sky is part of the look
  if (found.length) { rec.masks = found.map(({ type, inv, adj }) => copy({ type, inv, adj })); for (const m of found) m.auto = true; }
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
  for (const p of photos) if (p !== cur) {
    const next = forOther(cur.edit, p.edit.crop), s = JSON.stringify(next);
    if (s !== p.saved) { p.past.push(p.saved); p.saved = s; p.future = []; p.edit = next; }
  }
  const painted = cur.edit.masks.some(m => m.type === 'brush' || m.strokes.length);
  toast(`Look applied to all ${photos.length} photos${painted ? ', without what you painted by hand' : ''}.`);
}
async function copySettings() {
  const e = cur.edit, L = e.look, r = recipeOf(e), C = CAMERAS[e.cam], lines = [`${r ? r.name : simOf(e).name} (${C.name})`, `${C.simLabel}: ${simOf(e).name}`];
  for (const c of controlsFor(e.cam, simOf(e).mono)) lines.push(`${c.label}: ${c.type === 'pick' ? c.opts[L[c.id]] : c.fmt ? fmtEv(L[c.id]) : sign(L[c.id])}`);
  const axis = (v, a) => v ? (v > 0 ? a[1] : a[2]) + Math.abs(v) : '';
  lines.push('WB shift: ' + (e.cam === 'x100v' ? `R ${sign(L.wx)}, B ${sign(L.wy)}` : axis(L.wy, C.wb.y) + axis(L.wx, C.wb.x) || '0'));
  if (r && r.wb) lines.push('White balance: ' + r.wb);
  for (const c of [TEMP, ...LIGHT, ...TONE]) if (L[c.id] !== c.def) lines.push(`${c.label} (editor only): ${sign(L[c.id])}`);
  for (const k in L.mix) lines.push(`Colour mixer, ${k} (editor only): hue ${sign(L.mix[k][0])}, saturation ${sign(L.mix[k][1])}, brightness ${sign(L.mix[k][2])}`);
  for (const [k, n] of ZONES) if (L.zones[k]) lines.push(`Grading, ${n.toLowerCase()} (editor only): hue ${L.zones[k][0]}°, strength ${L.zones[k][1]}, brightness ${sign(L.zones[k][2])}`);
  for (const k in L.curve) lines.push(`Curve, ${k.toUpperCase()} (editor only): ${L.curve[k].map(p => p.join('/')).join(' ')}`);
  for (const m of e.masks) if (m.on && Masks.ADJ.some(c => m.adj[c.id])) lines.push(`${nameOf(m)} mask (editor only): ` + Masks.ADJ.filter(c => m.adj[c.id]).map(c => `${c.label.toLowerCase()} ${c.fmt ? fmtEv(m.adj[c.id]) : sign(m.adj[c.id])}`).join(', '));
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
    const axes = wbAxes().map(c => dialFor(c)), shift = { id: 'wb', label: 'WB shift', text: () => axes.filter(a => a.set()).map(a => a.text()).join(' ') || '0', set: () => !!(L.wx || L.wy), part: () => 0, editor: wbPad };
    return dials([...list.map(c => dialFor(c)), shift, ...axes, dialFor(TEMP)]);
  }
  return [
    el('h3', { textContent: C.name }), el('div', { className: 'group' }, el('div', { className: 'row wide' }, el('label', { htmlFor: 'sim', textContent: C.simLabel }), simSelect()), list.map(c => control(c))),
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
    !narrow.matches && el('p', { className: 'foot', textContent: 'Depth shapes light and shade, so the photo looks less flat. Bloom spills light from windows and lamps and leaves blacks alone. Soft glow mists the whole frame. Halation adds the red ring film gives bright lights.' }),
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

/* ---------- Colour: tone, curve, mixer, grading ---------- */
let part = 'tone', swatch = 'red', zone = 'sh', channel = 'rgb';
const ZONES = [['sh', 'Shadows'], ['mid', 'Midtones'], ['hi', 'Highlights']];
const SWATCH = { red: '#e5484d', orange: '#f0883e', yellow: '#f0d13c', green: '#4cb050', cyan: '#35c2c9', blue: '#3f7df0', purple: '#8d5cf0', magenta: '#dd4fb8' };
function colourPanel() {
  const go = p => () => { part = p; buildPanel(); };
  return [
    segment([['Tone', 'tone'], ['Curve', 'curve'], ['Mixer', 'mix'], ['Grading', 'zones']].map(([n, p]) => [n, part === p, go(p)]), 'Colour tools'),
    ...{ tone: () => controls(TONE, cur.edit.look, 'tone'), curve: curvePanel, mix: mixPanel, zones: zonesPanel }[part](),
  ];
}
/* Three numbers kept under a name, and dropped again when they are all zero. */
function triple(store, name) {
  const at = i => ({ get: () => (store[name] || [0, 0, 0])[i], set: v => { const t = store[name] || [0, 0, 0]; t[i] = v; if (t.some(Boolean)) store[name] = t; else delete store[name]; } });
  return Object.defineProperties({}, Object.fromEntries(['h', 's', 'l'].map((k, i) => [k, at(i)])));
}
const pct = (id, label, min = -100, o = {}) => ({ id, label, type: 'range', min, max: 100, step: 1, def: 0, ...o });
function mixPanel() {
  const L = cur.edit.look, mono = simOf(cur.edit).mono, dots = HUES.map(h => { const b = el('button', { type: 'button', className: 'swatch', style: 'background:' + SWATCH[h], 'aria-label': h[0].toUpperCase() + h.slice(1), onclick: () => { swatch = h; buildPanel(); } }); pressed(b, h === swatch); b.classList.toggle('set', !!L.mix[h]); return b; });
  const list = [!mono && pct('h', 'Hue'), !mono && pct('s', 'Saturation'), pct('l', 'Brightness')].filter(Boolean);
  return [el('div', { className: 'swatches', role: 'group', 'aria-label': 'Colour to change' }, dots), ...controls(list, triple(L.mix, swatch), 'mix'),
    mono && !narrow.matches && el('p', { className: 'foot', textContent: 'In black and white, each colour can only be made lighter or darker.' })].filter(Boolean);
}
function zonesPanel() {
  const L = cur.edit.look, wheels = ZONES.map(([k, name]) => {
    const t = triple(L.zones, k), dot = el('i'), w = el('div', { className: 'wheel', role: 'img', 'aria-label': name + ' colour' }, dot), box = el('div', { className: 'zone' }, w, el('button', { type: 'button', textContent: name, onclick: () => choose() }));
    pressed(box.lastChild, k === zone);
    const place = () => { const a = t.h * Math.PI / 180; dot.style.left = 50 + Math.cos(a) * t.s / 2 + '%'; dot.style.top = 50 - Math.sin(a) * t.s / 2 + '%'; };
    const choose = () => { if (zone !== k) { zone = k; buildPanel(); } };
    const move = ev => {
      const b = w.getBoundingClientRect(), x = (ev.clientX - b.left) / b.width * 2 - 1, y = 1 - (ev.clientY - b.top) / b.height * 2, s = Math.min(100, Math.round(Math.hypot(x, y) * 100));
      t.s = s < 5 ? 0 : s; t.h = t.s ? Math.round((Math.atan2(y, x) * 180 / Math.PI + 360) % 360) : 0; place(); draw();
    };
    let on = false;
    w.addEventListener('pointerdown', ev => { on = true; w.setPointerCapture(ev.pointerId); move(ev); });
    w.addEventListener('pointermove', ev => on && move(ev));
    const end = () => { if (on) { on = false; zone = k; commit(); buildPanel(); } };
    w.addEventListener('pointerup', end); w.addEventListener('pointercancel', end);
    w.addEventListener('dblclick', () => { t.s = t.h = 0; draw(); commit(); buildPanel(); });
    w.sync = place; place(); return box;
  });
  const t = triple(L.zones, zone), live = Object.defineProperties({}, Object.fromEntries(['h', 's', 'l'].map(k => [k, { get: () => t[k], set: v => { t[k] = v; wheels.forEach(b => b.firstChild.sync()); } }])));
  const list = [pct('h', 'Hue', 0, { max: 360, show: v => v + '°' }), pct('s', 'Strength', 0), pct('l', 'Brightness')];
  return [el('div', { className: 'zones' }, wheels), ...(narrow.matches ? [ruler(list[2], () => live.l, v => live.l = v)] : [el('div', { className: 'group' }, list.map(c => slider(c, () => live[c.id], v => live[c.id] = v, c.show)))])];
}
function curvePanel() {
  const C = cur.edit.look.curve, NS = 'http://www.w3.org/2000/svg', flat = [[0, 0], [100, 100]], svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('class', 'curve ' + channel); svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', 'Tone curve');
  const node = (t, o) => { const n = document.createElementNS(NS, t); for (const k in o) n.setAttribute(k, o[k]); return n; };
  let pts = copy(C[channel] || flat), at = null, away = false;
  const reset = el('button', { type: 'button', textContent: 'Reset', onclick: () => { delete C[channel]; commit(); buildPanel(); draw(); } });
  const store = () => { if (JSON.stringify(pts) === JSON.stringify(flat)) delete C[channel]; else C[channel] = copy(pts); };
  const chans = [['RGB', 'rgb'], ['Red', 'r'], ['Green', 'g'], ['Blue', 'b']].map(([n, c]) => { const b = el('button', { type: 'button', textContent: n, onclick: () => { channel = c; buildPanel(); } }); pressed(b, channel === c); b.classList.toggle('set', !!C[c]); return b; });
  function show(focus) {
    const f = Looks.spline(pts), line = Array.from({ length: 101 }, (_, i) => `${i} ${(100 - f(i / 100) * 100).toFixed(2)}`).join('L');
    svg.replaceChildren(node('rect', { width: 100, height: 100, rx: 5 }), node('path', { class: 'grid', d: 'M25 0V100M50 0V100M75 0V100M0 25H100M0 50H100M0 75H100' }), node('path', { class: 'grid', d: 'M0 100L100 0' }), node('path', { class: 'line', d: 'M' + line }),
      ...pts.map(([x, y], i) => {
        const c = node('path', { class: 'dot', d: `M${x} ${100 - y}h.01`, tabindex: 0, role: 'slider', 'aria-label': 'Point ' + (i + 1), 'aria-valuenow': y, 'aria-valuetext': `in ${x}, out ${y}` });
        c.addEventListener('keydown', ev => {
          const d = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[ev.key];
          if (d) shift(i, x + d[0], y + d[1]); else if ((ev.key === 'Delete' || ev.key === 'Backspace') && i && i < pts.length - 1) pts.splice(i, 1); else return;
          ev.preventDefault(); ev.stopPropagation(); store(); show(i); draw(); commit(); reset.disabled = !C[channel];
        });
        return c;
      }));
    if (focus != null) svg.querySelectorAll('.dot')[Math.min(focus, pts.length - 1)].focus();
    reset.disabled = !C[channel];
  }
  const shift = (i, x, y) => { const lo = i ? pts[i - 1][0] + 2 : 0, hi = i < pts.length - 1 ? pts[i + 1][0] - 2 : 100; pts[i] = [clamp(Math.round(x), lo, hi), clamp(Math.round(y), 0, 100)]; };
  const spot = ev => { const b = svg.getBoundingClientRect(); return [(ev.clientX - b.left) / b.width * 100, 100 - (ev.clientY - b.top) / b.height * 100]; };
  svg.addEventListener('pointerdown', ev => {
    const [x, y] = spot(ev), near = coarse.matches ? 11 : 6; svg.setPointerCapture(ev.pointerId); ev.preventDefault();
    at = pts.reduce((b, p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); return d < near && (b < 0 || d < Math.hypot(pts[b][0] - x, pts[b][1] - y)) ? i : b; }, -1);
    if (at < 0) {                                         // a new point, on the curve where you touched
      if (pts.length >= 10 || pts.some(p => Math.abs(p[0] - x) < 3)) return at = null;
      at = pts.findIndex(p => p[0] > x); if (at < 0) return at = null; pts.splice(at, 0, [Math.round(x), Math.round(clamp(y, 0, 100))]);
    }
    away = false; store(); show(); draw();
  });
  svg.addEventListener('pointermove', ev => {
    if (at == null) return;
    const [x, y] = spot(ev); away = at > 0 && at < pts.length - 1 && (x < -12 || x > 112 || y < -12 || y > 112);
    shift(at, x, y); store(); show(); svg.querySelectorAll('.dot')[at].style.opacity = away ? .3 : 1; draw();
  });
  const end = () => { if (at == null) return; if (away) pts.splice(at, 1); at = null; store(); show(); draw(); commit(); chans.forEach((b, i) => b.classList.toggle('set', !!C[['rgb', 'r', 'g', 'b'][i]])); };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  show();
  return [el('div', { className: 'curves' }, svg, el('div', { className: 'chans', role: 'group', 'aria-label': 'Channel' }, chans, reset)),
    !narrow.matches && el('p', { className: 'foot', textContent: 'Click the line to add a point. Drag a point off the grid to remove it.' })].filter(Boolean);
}

/* ---------- Masks ---------- */
let tool = null, showMask = false;                        // tool: add, erase or pick
const brush = { size: 35, soft: 60 };
const BRUSH = [pct('size', 'Size', 1, { def: 35, show: String }), pct('soft', 'Softness', 0, { def: 60, show: String })];
const picked = () => cur.edit.masks.find(m => m.id === cur.mask) || cur.edit.masks.at(-1);
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const nameOf = m => { const back = o => o.type === 'subject' && o.inv, same = cur.edit.masks.filter(o => o.type === m.type && back(o) === back(m)), n = back(m) ? 'Background' : Masks.TYPES[m.type].name; return same.length > 1 ? `${n} ${same.indexOf(m) + 1}` : n; };
/* Bring the painted layers on the graphics chip up to date, and look for a subject or sky that isn't found yet. */
function syncMasks(list = cur.edit.masks) {
  const img = engine.img; if (!list.length) return;
  const kept = img.kept ||= [], [w, h] = img.mask;
  list.slice(0, Masks.MAX).forEach((m, i) => {
    const auto = Masks.TYPES[m.type].code === 5, map = auto ? cur.found?.[m.type] : null, k = kept[i];
    if (auto && map === undefined && img.photo === cur) locate(cur, m.type).then(() => draw(), () => {});
    const found = map || (m.auto && m.inv ? img.full ||= new Uint8Array(w * h).fill(255) : map);   // no subject: nothing counts as background either
    if (k && k.found === found && k.n === m.strokes.length && (k.strokes === m.strokes || JSON.stringify(k.strokes) === JSON.stringify(m.strokes))) { k.strokes = m.strokes; return; }
    const data = Masks.build(m, w, h, found); engine.setLayer(i, data); kept[i] = { found, strokes: m.strokes, n: m.strokes.length, data };
  });
}
/* Where the subject or sky is, remembered with the photo. null: there is none. */
function locate(p, kind) {
  p.finding ||= {}; p.found ||= {};
  return p.finding[kind] ||= Find.find(kind, engine.original()).then(map => p.found[kind] = map, err => { setTimeout(() => delete p.finding[kind], 4000); throw err; });
}
/* Find something because it was asked for, saying so if it isn't there. */
async function seek(p, type) {
  toast(type === 'sky' ? 'Finding the sky…' : 'Finding the subject…', 0);
  let map; try { map = await locate(p, type); }
  catch (err) { console.warn(err); toast(err.message === 'offline' ? 'Couldn’t load the finder. Check your connection and try again.' : 'This browser can’t do that. Use Radial or Brush instead.', 5000); return null; }
  if (cur !== p) { toast('', 1); return null; }
  if (!map) { toast(type === 'sky' ? 'No sky found in this photo. Try Gradient or Brush.' : 'Nothing stands out as the subject here. Try Radial or Brush.', 5000); return null; }
  $('#toast').classList.remove('on'); return map;
}
async function addMask(type) {
  const p = cur, t = Masks.TYPES[type];
  if (p.edit.masks.length >= Masks.MAX) return toast(`A photo can have ${Masks.MAX} masks. Delete one first.`);
  if (t.code === 5 && !await seek(p, type)) return;
  const [w, h] = [engine.img.w, engine.img.h], mid = toPhoto(.5, .5), given = {};
  if (type === 'radial') { const [cw, ch] = engine.outSize(p.edit.crop), r = Math.min(cw, ch) * .3 / w; Object.assign(given, { x: mid[0], y: mid[1], rx: r, ry: r }); }
  if (type === 'linear') { const a = toPhoto(.5, .15), b = toPhoto(.5, .6); Object.assign(given, { x: a[0], y: a[1], X: b[0], Y: b[1] }); }
  const m = Masks.make(type, given); p.edit.masks.push(m); p.mask = m.id; showMask = true; tool = { brush: 'add', color: 'pick' }[type] || null; dialAt.masks = null;
  commit(); buildPanel(); draw();
  const tap = coarse.matches ? 'Tap' : 'Click';
  if (type === 'brush') toast(coarse.matches ? 'Paint with one finger. Use two to zoom.' : 'Paint over the part to change. Scroll to zoom.');
  if (type === 'color') toast(tap + ' a colour in the photo.');
}
/* Any look: find the subject, lift it, and let the rest fall back. Two masks you can then adjust. */
async function standOut() {
  const p = cur, room = Masks.MAX - p.edit.masks.length; if (room < 2) return toast(`A photo can have ${Masks.MAX} masks. Delete one first.`);
  const map = await seek(p, 'subject'); if (!map) return;
  const made = Masks.auto(Masks.STANDOUT).map(({ auto, ...m }) => m); p.edit.masks.push(...made); p.mask = made[0].id; showMask = false; tool = null; dialAt.masks = null;
  commit(); buildPanel(); draw(); toast('The subject is lifted and the background falls back. Adjust either one here.', 5000);
}
function masksPanel() {
  const e = cur.edit, m = picked(), kinds = [['auto', { name: 'Auto', icon: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 3v4M17 5h4' }, standOut], ...Object.entries(Masks.TYPES).map(([id, t]) => [id, t, () => addMask(id)])];
  if (!m) return [
    el('p', { className: 'foot lead', textContent: 'Pick the part of the photo to change. Auto makes the subject stand out.' }),
    el('div', { className: 'kinds' }, kinds.map(([, t, go]) => { const b = el('button', { type: 'button', onclick: go }); b.innerHTML = icon(t.icon); b.append(t.name); return b; })),
  ];
  const plus = el('button', { type: 'button', className: 'icon', id: 'mask-add', 'aria-label': 'Add mask', onclick: () => openMenu(plus, [], kinds.map(([, t, go]) => [t.name, go])) }); plus.innerHTML = icon('M12 5v14M5 12h14');
  const more = el('button', { type: 'button', className: 'icon', id: 'mask-more', 'aria-label': 'Mask actions', onclick: () => openMenu(more, [], maskMenu(m)) }); more.innerHTML = DOTS;
  const chips = e.masks.map(o => { const b = el('button', { type: 'button', className: 'mask' + (o.on ? '' : ' off'), onclick: () => { cur.mask = o.id; tool = null; showMask = true; buildPanel(); draw(); } }); b.innerHTML = icon(Masks.TYPES[o.type].icon); b.append(nameOf(o)); pressed(b, o === m); return b; });
  // Changing the photo hides the red; changing the mask shows it.
  const watch = (o, on) => new Proxy(o, { set: (t, k, v) => { if (showMask !== on) { showMask = on; buildTools(); } t[k] = v; return true; } });
  const area = Masks.TYPES[m.type].area || [], shape = watch(m, true), adj = watch(m.adj, false), dab = watch(brush, true), paint = tool === 'add' || tool === 'erase';
  const bar = el('div', { className: 'maskbar' }, plus, el('div', { className: 'chips' }, chips), more);
  requestAnimationFrame(() => bar.querySelector('[aria-pressed=true]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
  if (narrow.matches) return [bar, ...dials([...paint ? BRUSH.map(c => dialFor(c, dab)) : [], ...area.map(c => dialFor({ ...c, show: String }, shape)), ...Masks.ADJ.map(c => dialFor(c, adj))])];
  return [bar,
    paint && [el('h3', { textContent: tool === 'add' ? 'Brush' : 'Eraser' }), el('div', { className: 'group' }, BRUSH.map(c => slider(c, () => dab[c.id], v => dab[c.id] = v, String, c.min)))],
    area.length && [el('h3', { textContent: Masks.TYPES[m.type].name }), el('div', { className: 'group' }, area.map(c => slider(c, () => shape[c.id], v => shape[c.id] = v, String, c.min)))],
    el('h3', { textContent: 'Adjust inside the mask' }), el('div', { className: 'group' }, Masks.ADJ.map(c => control(c, adj))),
  ].flat(2).filter(Boolean);
}
function maskMenu(m) {
  const list = cur.edit.masks, done = () => { commit(); buildPanel(); draw(); };
  return [
    [m.on ? 'Turn off' : 'Turn on', () => { m.on = !m.on; done(); }],
    ['Invert', () => { m.inv = !m.inv; showMask = true; done(); }],
    list.length < Masks.MAX && ['Duplicate', () => { const c = { ...copy(m), id: Date.now() }; list.splice(list.indexOf(m) + 1, 0, c); cur.mask = c.id; done(); }],
    Masks.ADJ.some(c => m.adj[c.id]) && ['Reset adjustments', () => { for (const c of Masks.ADJ) m.adj[c.id] = 0; done(); }],
    m.strokes.length > 0 && ['Clear painting', () => { m.strokes = []; done(); }],
    ['Delete mask', () => removeMask(m), 'danger'],
  ];
}
function removeMask(m) { const list = cur.edit.masks; list.splice(list.indexOf(m), 1); tool = null; showMask = false; commit(); buildPanel(); draw(); }
/* Buttons over the photo: paint, erase, invert, show the mask. */
function buildTools() {
  const box = $('#tools'), m = tab === 'masks' && cur && picked(); box.hidden = !m; document.body.classList.toggle('painting', !!(m && tool)); if (!m) return;
  const b = (label, d, on, f) => { const n = el('button', { type: 'button', className: 'icon', 'aria-label': label, title: label, onclick: () => { f(); buildPanel(); draw(); } }); n.innerHTML = icon(d); if (on != null) pressed(n, on); return n; };
  const use = t => () => { tool = tool === t ? null : t; showMask = true; dialAt.masks = tool && t !== 'pick' ? 'size' : null; };
  box.replaceChildren(...[
    m.type === 'color' && b('Pick a colour', Masks.TYPES.color.icon, tool === 'pick', use('pick')),
    b('Add with brush', Masks.TYPES.brush.icon, tool === 'add', use('add')),
    b('Erase with brush', 'M9 19h11M5.5 15.5l8-9a2 2 0 0 1 3 0L19 9a2 2 0 0 1 0 3l-7 7H8.5zM9.5 11l5.5 5.5', tool === 'erase', use('erase')),
    b('Invert mask', 'M12 4a8 8 0 1 0 0 16zM12 4a8 8 0 0 1 0 16M12 8h5M12 12h8M12 16h5', m.inv, () => { m.inv = !m.inv; showMask = true; commit(); }),
    b('Show mask', 'M2.5 12S6 5.5 12 5.5s9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', showMask, () => showMask = !showMask),
  ].filter(Boolean));
}
/* Between a point in the visible photo and the same point in the whole file, both 0..1. */
function toPhoto(x, y) { const m = engine.matrix(cur.edit.crop); return [m[0] * x + m[3] * y + m[6], m[1] * x + m[4] * y + m[7]]; }
function fromPhoto(u, v) { const [a, b, , c, d, , e, f] = engine.matrix(cur.edit.crop), k = a * d - b * c, x = u - e, y = v - f; return [(d * x - c * y) / k, (a * y - b * x) / k]; }
function placeMasker() {
  const box = $('#masker'), m = tab === 'masks' && !tool && !holding && split == null && picked(), shape = m && { radial: 1, linear: 1 }[m.type];
  box.hidden = !shape; if (!shape) return;
  const { px, py, pw, ph, dpr } = geo, W = pw / dpr, H = ph / dpr, asp = engine.img.h / engine.img.w, at = (x, y) => { const p = fromPhoto(x, y / asp); return [p[0] * W, p[1] * H]; };   // x, y in photo widths
  Object.assign(box.style, { left: px / dpr + 'px', top: py / dpr + 'px', width: W + 'px', height: H + 'px' });
  const path = (d, cls = '') => `<path class="${cls}" d="${d}"/>`, knobs = [], f = n => n.toFixed(1); let art = '';
  if (m.type === 'radial') {
    const a = m.a * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), Y = m.y * asp, on = (x, y) => at(m.x + x * c - y * s, Y + x * s + y * c);
    const ring = k => 'M' + Array.from({ length: 73 }, (_, i) => on(m.rx * k * Math.cos(i * Math.PI / 36), m.ry * k * Math.sin(i * Math.PI / 36)).map(f).join(' ')).join('L');
    art = path(ring(1)) + (m.soft > 2 && m.soft < 98 ? path(ring(1 - m.soft / 100), 'soft') : '');
    knobs.push(['move', at(m.x, Y)], ['wide', on(m.rx, 0)], ['tall', on(0, m.ry)]);
  } else {
    const A = at(m.x, m.y * asp), B = at(m.X, m.Y * asp), dx = B[0] - A[0], dy = B[1] - A[1], n = Math.hypot(dx, dy) || 1, far = 4 * (W + H), across = p => `M${f(p[0] - dy / n * far)} ${f(p[1] + dx / n * far)}L${f(p[0] + dy / n * far)} ${f(p[1] - dx / n * far)}`, M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    art = path(across(A)) + path(across(M), 'soft') + path(across(B)) + path(`M${A.map(f)}L${B.map(f)}`, 'soft');
    knobs.push(['from', A], ['move', M], ['to', B]);
  }
  box.firstChild.innerHTML = art;
  const bs = [...box.querySelectorAll('b')];
  bs.forEach((b, i) => { const [k, p] = knobs[i]; b.dataset.h = k; b.style.left = p[0] + 'px'; b.style.top = p[1] + 'px'; });
}
function buildMasker() {
  const box = $('#masker'), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); box.replaceChildren(svg, el('b'), el('b'), el('b'));
  let drag = null;
  box.addEventListener('pointerdown', ev => { if (!ev.target.dataset.h) return; ev.stopPropagation(); box.setPointerCapture(ev.pointerId); drag = { h: ev.target.dataset.h, m: { ...picked() }, x: ev.clientX, y: ev.clientY }; ev.target.classList.add('on'); if (!showMask) { showMask = true; buildTools(); } });
  box.addEventListener('pointermove', ev => {
    if (!drag) return;
    const r = box.getBoundingClientRect(), m = picked(), o = drag.m, asp = engine.img.h / engine.img.w, spot = (x, y) => { const p = toPhoto((x - r.left) / r.width, (y - r.top) / r.height); return [p[0], p[1] * asp]; };
    const p = spot(ev.clientX, ev.clientY), q = spot(drag.x, drag.y), dx = p[0] - q[0], dy = (p[1] - q[1]) / asp, cx = p[0] - o.x, cy = p[1] - o.y * asp;
    if (drag.h === 'move') { m.x = o.x + dx; m.y = o.y + dy; if (m.type === 'linear') { m.X = o.X + dx; m.Y = o.Y + dy; } }
    if (drag.h === 'from') { m.x = o.x + dx; m.y = o.y + dy; }
    if (drag.h === 'to') { m.X = o.X + dx; m.Y = o.Y + dy; }
    if (drag.h === 'wide') { m.rx = Math.max(.01, Math.hypot(cx, cy)); const a = Math.atan2(cy, cx) * 180 / Math.PI, near = Math.round(a / 90) * 90; m.a = Math.abs(a - near) < 5 ? near : +a.toFixed(1); }
    if (drag.h === 'tall') { const a = o.a * Math.PI / 180; m.ry = Math.max(.01, Math.abs(cy * Math.cos(a) - cx * Math.sin(a))); }
    for (const k of ['x', 'y', 'X', 'Y', 'rx', 'ry']) if (m[k] != null) m[k] = +m[k].toFixed(4);
    draw();
  });
  const end = () => { if (drag) { drag = null; box.querySelectorAll('.on').forEach(b => b.classList.remove('on')); commit(); } };
  box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
}
/* Painting on the photo. Points are in canvas pixels. The brush keeps its size on screen, so zooming in paints finer. */
let stroke = null;
const reach = () => (3 + brush.size * (narrow.matches ? .7 : 1.1)) * (devicePixelRatio || 1);
function ring(p) {
  const r = $('#ring'), on = p && (tool === 'add' || tool === 'erase'); r.hidden = !on; if (!on) return;
  const d = devicePixelRatio || 1, k = reach() / d; Object.assign(r.style, { left: p.x / d - k + 'px', top: p.y / d - k + 'px', width: k * 2 + 'px', height: k * 2 + 'px' });
}
function strokeTo(p, first) {
  const [u, v] = toPhoto((p.x - geo.px) / geo.pw, (p.y - geo.py) / geo.ph), { w, h, mask: [mw, mh] } = engine.img;
  if (first) {
    const m = picked(), i = cur.edit.masks.indexOf(m), k = engine.img.kept?.[i], M = engine.matrix(cur.edit.crop); if (!k) return;
    const s = { e: (tool === 'erase') !== m.inv ? 1 : 0, r: +(reach() / geo.pw * Math.hypot(M[0] * w, M[1] * h) / Math.max(w, h)).toFixed(4), s: brush.soft / 100, p: [] };
    stroke = { m, i, s, k, base: k.data.slice(), buf: new Uint8Array(mw * mh), before: k.data }; k.data = k.data.slice(); m.strokes.push(s); k.strokes = m.strokes; k.n = m.strokes.length;
    if (!showMask) { showMask = true; buildTools(); }
  }
  if (!stroke) return;
  const { s, k, base, buf, i } = stroke, n = s.p.length, x = Math.round(clamp(u, -.5, 1.5) * 1e4), y = Math.round(clamp(v, -.5, 1.5) * 1e4);
  if (n && Math.hypot((x - s.p[n - 2]) * w, (y - s.p[n - 1]) * h) / 1e4 < s.r * Math.max(w, h) * .12) return;
  s.p.push(x, y);
  const rect = Masks.cover(buf, mw, mh, s, n / 2); if (rect) { Masks.mix(k.data, base, buf, mw, s.e, rect); engine.setLayer(i, k.data, rect); }
  draw();
}
function strokeEnd(keep) {
  if (!stroke) return; const { m, k, i, before } = stroke; stroke = null;
  if (keep) return commit();
  m.strokes.pop(); k.n = m.strokes.length; k.data = before; engine.setLayer(i, before); draw();
}
function pickColour(p) {
  const x = (p.x - geo.px) / geo.pw, y = (p.y - geo.py) / geo.ph; if (x < 0 || y < 0 || x > 1 || y > 1) return;
  const [u, v] = toPhoto(x, y), o = engine.original(), X = clamp(Math.floor(u * o.w), 2, o.w - 3), Y = clamp(Math.floor(v * o.h), 2, o.h - 3), c = [0, 0, 0];
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) for (let k = 0; k < 3; k++) c[k] += o.data[((Y + j) * o.w + X + i) * 4 + k] / 25 / 255;
  picked().c = c.map(v => +v.toFixed(3)); tool = null; showMask = true; commit(); buildPanel(); draw();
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
  const pts = new Map(); let last = null, hold, tap = null;
  const at = ev => { const b = stage.getBoundingClientRect(), d = devicePixelRatio || 1; return { x: (ev.clientX - b.left) * d, y: (ev.clientY - b.top) * d }; };
  const state = () => { const p = [...pts.values()], a = p[0], b = p[1] || a; return { n: p.length, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  canvas.addEventListener('pointerdown', ev => {
    canvas.setPointerCapture(ev.pointerId); pts.set(ev.pointerId, at(ev)); last = state(); clearTimeout(hold);
    if (tab === 'masks' && tool && ev.button === 0) {
      if (pts.size === 1) { if (tool === 'pick') tap = at(ev); else { ring(at(ev)); strokeTo(at(ev), true); } }
      else { tap = null; ring(null); strokeEnd(false); }  // a second finger means zoom
      return;
    }
    if (pts.size === 1 && !view.z && !cropping()) hold = setTimeout(() => setHold(true), 180); else setHold(false);
  });
  canvas.addEventListener('pointermove', ev => {
    if (tool && (pts.size < 2) && (ev.pointerType !== 'touch' || pts.size)) ring(at(ev));
    if (!pts.has(ev.pointerId)) return;
    if (stroke) { pts.set(ev.pointerId, at(ev)); for (const c of ev.getCoalescedEvents?.() || []) strokeTo(at(c)); return strokeTo(at(ev)); }
    pts.set(ev.pointerId, at(ev)); const s = state();
    if (tool && s.n === 1) { last = s; return; }
    if (last && s.n === last.n && geo && !cropping()) {
      if (s.n === 2 && last.d > 0) zoomTo((view.z || geo.fit) * s.d / last.d, s.x, s.y);
      if (view.z) { view.x -= (s.x - last.x) / (geo.W * view.z); view.y -= (s.y - last.y) / (geo.H * view.z); draw(); }
    }
    last = s;
  });
  canvas.addEventListener('pointerleave', () => pts.size || ring(null));
  const up = ev => {
    if (stroke) strokeEnd(ev.type === 'pointerup'); if (tap && ev.type === 'pointerup') pickColour(at(ev)); tap = null; if (ev.pointerType === 'touch') ring(null);
    pts.delete(ev.pointerId); last = pts.size ? state() : null; clearTimeout(hold); setHold(false); };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('contextmenu', ev => coarse.matches && ev.preventDefault());
  canvas.addEventListener('dblclick', ev => { if (tool) return; const p = at(ev); view.z ? zoomTo(0) : zoomTo(1, p.x, p.y); });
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
  if (out.meta && out.type === 'image/jpeg') blob = await Exif.attach(blob, Raw.is(p.file) ? Raw.exif(p.raw?.meta) : await Exif.read(p.file));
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
      if (p !== home || engine.img.photo !== p) put(p, await pixels(p), false); else if (engine.img.draft) { waiting = true; await p.ready; waiting = false; }
      cur = p;                                            // masks are read from the photo being exported
      try { for (const m of p.edit.masks) if (Masks.TYPES[m.type].code === 5) await locate(p, m.type); syncMasks(); } finally { cur = home; }
      const { blob, name, w, h } = await render(p);
      await save(blob, name); done++;
      if (list.length === 1) toast(`Exported ${w} × ${h}, ${(blob.size / 1e6).toFixed(1)} MB.`);
    }
    if (list.length > 1) toast(`Exported ${done} photos.`);
  } catch (err) {
    console.error(err);
    toast(!err.code && /too-large|canvas/.test(err.message) ? 'That size is too big for this browser. Pick a smaller size and try again.'
      : err.code ? saveError(err) : 'Export failed. Try a smaller size.', 6000);
  } finally { busy = waiting = false; if (list.length > 1) await show(home); else draw(); }
}
async function exportLut() {
  const e = cur.edit, r = recipeOf(e), name = r ? r.name : simOf(e).name, n = 33;
  const text = `TITLE "${name.replace(/"/g, '')}"\nLUT_3D_SIZE ${n}\n` + engine.lut(e, n).map(c => c.map(v => clamp(v, 0, 1).toFixed(6)).join(' ')).join('\n') + '\n';
  $('#exporter').close();
  try {
    await save(new Blob([text], { type: 'text/plain' }), slug(name) + (downloads ? '.cube.txt' : '.cube'));   // claude.ai refuses .cube
    toast(`LUT saved.${downloads ? ' Remove “.txt” from its name before loading it.' : ''} It holds colour and tone only, without masks, depth, grain, glow or sharpness.`, 6000);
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
  const files = $('#files'); files.accept = ['image/*', ...Raw.KINDS.map(k => '.' + k)].join();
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
    if (tab === 'masks' && cur && picked()) {
      if (k === '[' || k === ']') { brush.size = clamp(brush.size + (k === ']' ? 5 : -5), 1, 100); return buildPanel(); }
      if (k === 'escape' && tool) { tool = null; buildPanel(); return draw(); }
      if (k === 'delete' && ev.target.type !== 'range') return removeMask(picked());
    }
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
  offline(); wire(); gestures(); buildCropper(); buildMasker(); setTab(narrow.matches ? 'looks' : 'adjust');
  window.claude?.use?.('downloads').then(d => { downloads = d; });
  const bin = atob(SAMPLE.split(',')[1]), file = new File([Uint8Array.from(bin, c => c.charCodeAt(0))], 'sample.jpg', { type: 'image/jpeg' });
  const edit = newEdit(RECIPES[0]);
  const p = { id: 0, name: file.name, sample: true, file, edit, saved: JSON.stringify(edit), past: [], future: [], thumb: el('canvas', { width: 228, height: 171 }) };
  photos.push(p); await show(p);
  document.documentElement.dataset.ready = '1';
}
start();
})();
