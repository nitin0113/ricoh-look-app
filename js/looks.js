/* Colour data: film responses, camera controls and recipes, and the function that
   turns an edit into numbers for the shader. No DOM and no WebGL in this file. */
(() => {
'use strict';

/* ---------- Film responses ----------
   ct      contrast (exponent, log2)         hi / sh  highlight / shadow curve (+ is harder)
   key     brightness                        black / white  output levels
   chan    0 = tone moves luma only, 1 = per channel, like dye layers (shifts colour too)
   sat     overall chroma                    satSh / satHi  chroma kept in shadows / highlights
   tsh/thi shadow and highlight tint, OKLab [a, b]: +a red, -a green, +b yellow, -b blue
   hue     per colour [hue shift in degrees, chroma change, lightness change]            */
const HUES = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'magenta'];
const film = o => ({
  ct: 0, hi: 0, sh: 0, key: 0, black: 0, white: 1, chan: .5, sat: 1, satSh: 1, satHi: 1,
  tsh: [0, 0], thi: [0, 0], hue: {}, mono: false, clar: 0, ...o,
});

const SIMS = {
  x100v: {
    provia:   film({ name: 'Provia', ct: .08, sat: 1.04, hue: { blue: [2, .04, -.01] } }),
    velvia:   film({ name: 'Velvia', ct: .24, sh: .25, chan: .7, sat: 1.28, hue: { red: [-3, .08, -.02], green: [3, .1, -.03], cyan: [6, .05, -.03], blue: [6, .1, -.05], magenta: [0, .1, 0] } }),
    astia:    film({ name: 'Astia', ct: .04, sh: -.2, hi: .1, sat: 1.08, hue: { red: [-4, .02, .01], orange: [-4, -.05, .015], green: [2, .08, 0], blue: [3, .08, 0] } }),
    chrome:   film({ name: 'Classic Chrome', ct: .13, hi: -.3, sh: .3, chan: .4, sat: .82, satHi: .85, thi: [0, .004], tsh: [-.002, -.004], hue: { red: [4, -.06, -.02], orange: [3, -.08, -.005], yellow: [-6, -.14, -.02], green: [-9, -.22, -.03], cyan: [-6, -.1, -.03], blue: [-9, -.08, -.045], magenta: [6, -.25, 0] } }),
    neghi:    film({ name: 'PRO Neg. Hi', ct: .12, hi: -.1, sh: .1, chan: .35, sat: .92, hue: { orange: [-2, -.05, .015], blue: [0, -.05, 0] } }),
    negstd:   film({ name: 'PRO Neg. Std', ct: -.08, hi: -.25, sh: -.1, chan: .3, sat: .86, hue: { orange: [-2, -.05, .015], green: [-3, -.08, 0], blue: [0, -.06, .01] } }),
    neg:      film({ name: 'Classic Neg.', ct: .24, hi: -.15, sh: .2, chan: .6, sat: .9, satSh: .8, tsh: [-.010, -.004], thi: [.003, .008], hue: { red: [4, .12, -.03], orange: [-3, -.02, -.01], yellow: [-8, -.12, -.01], green: [14, -.26, -.045], cyan: [-6, -.12, -.03], blue: [-14, -.16, -.03], purple: [-6, -.15, 0], magenta: [8, -.1, 0] } }),
    nostalgic: film({ name: 'Nostalgic Neg.', ct: .06, hi: -.4, sh: .1, white: .985, chan: .5, sat: .94, satSh: 1.08, tsh: [.004, .004], thi: [.004, .022], hue: { red: [5, .08, -.02], orange: [3, .05, -.005], yellow: [-5, -.04, -.01], green: [-14, -.16, -.03], cyan: [-6, -.16, -.02], blue: [-10, -.16, -.02], magenta: [6, -.1, 0] } }),
    eterna:   film({ name: 'ETERNA', ct: -.16, hi: -.5, sh: -.25, black: .025, white: .975, chan: .2, sat: .7, tsh: [-.004, -.004], hue: { red: [2, -.05, 0], green: [-4, -.1, 0], cyan: [-3, .05, 0], blue: [-6, -.02, -.01] } }),
    acros:    film({ name: 'ACROS', mono: true, ct: .16, hi: .05, sh: .1 }),
    mono:     film({ name: 'Monochrome', mono: true, ct: .06 }),
    sepia:    film({ name: 'Sepia', mono: true, ct: .04, tsh: [.014, .040], thi: [.006, .024] }),
  },
  gr4: {
    standard: film({ name: 'Standard', ct: .08, hi: -.25, white: .99, sat: .98, sh: .1 }),
    vivid:    film({ name: 'Vivid', ct: .18, sh: .15, sat: 1.22, hue: { green: [3, .06, -.01], blue: [3, .08, -.03] } }),
    monotone: film({ name: 'Monotone', mono: true, ct: .1 }),
    softmono: film({ name: 'Soft Monotone', mono: true, ct: -.14, hi: -.35, sh: -.3, black: .02 }),
    hardmono: film({ name: 'Hard Monotone', mono: true, ct: .4, hi: .2, sh: .45 }),
    hicon:    film({ name: 'Hi-Contrast B&W', mono: true, ct: .72, hi: .5, sh: .7, clar: 2, grain: .5 }),
    negative: film({ name: 'Negative Film', ct: -.02, hi: -.25, sh: -.15, black: .03, white: .985, chan: .4, sat: .84, satHi: .9, tsh: [-.006, .004], thi: [.004, .012], hue: { red: [6, -.02, 0], orange: [2, -.04, .01], yellow: [-4, -.05, 0], green: [6, -.2, .005], cyan: [-8, -.12, 0], blue: [-12, -.2, .01], magenta: [6, -.12, 0] } }),
    // Tuned against the reference post: blacks reach zero, warm shadows, cream highlights,
    // greens pulled toward yellow and dulled, reds left vivid.
    positive: film({ name: 'Positive Film', ct: .15, hi: -.55, sh: .4, white: .985, chan: .5, sat: .9, satHi: .9, tsh: [.004, .009], thi: [.002, .010], hue: { red: [3, .1, -.015], orange: [-1, .02, -.01], yellow: [-7, -.14, -.02], green: [-13, -.3, -.045], cyan: [8, -.34, -.07], blue: [-6, -.2, -.05], purple: [3, -.02, -.03], magenta: [0, -.05, -.01] } }),
    cinyel:   film({ name: 'Cinema (Yellow)', ct: .02, hi: -.4, sh: -.05, black: .02, white: .97, chan: .4, sat: .78, tsh: [-.002, .010], thi: [.002, .034], hue: { red: [6, -.02, -.01], green: [-14, -.2, -.02], cyan: [-14, -.25, 0], blue: [-10, -.32, -.01] } }),
    cingrn:   film({ name: 'Cinema (Green)', ct: .06, hi: -.4, sh: .05, black: .02, white: .965, chan: .4, sat: .74, tsh: [-.020, .002], thi: [-.012, .012], hue: { red: [6, -.05, -.01], orange: [2, -.06, 0], green: [6, -.1, -.02], cyan: [-6, -.05, 0], blue: [-20, -.2, -.02] } }),
    bleach:   film({ name: 'Bleach Bypass', ct: .42, hi: .1, sh: .3, chan: .25, sat: .42, tsh: [-.003, -.005] }),
    retro:    film({ name: 'Retro', ct: -.12, hi: -.4, sh: -.35, black: .075, white: .95, chan: .4, sat: .72, tsh: [.004, -.012], thi: [.006, .028], hue: { green: [-8, -.15, 0], blue: [-14, -.25, .01] } }),
    cross:    film({ name: 'Cross Processing', ct: .36, hi: .2, sh: .2, chan: .95, sat: 1.12, tsh: [-.016, -.030], thi: [-.018, .040], hue: { red: [-8, .1, 0], green: [6, .1, 0], blue: [-16, 0, 0] } }),
    hdr:      film({ name: 'HDR Tone', ct: -.1, hi: -.6, sh: -.9, sat: 1.14, clar: 6 }),
  },
  g7x: {
    standard:  film({ name: 'Standard', ct: .12, sh: .1, sat: 1.06, hue: { red: [2, .04, 0], orange: [-2, 0, .01] } }),
    portrait:  film({ name: 'Portrait', ct: .06, sh: -.05, sat: 1.02, hue: { red: [-3, -.02, .01], orange: [-4, -.06, .02] } }),
    landscape: film({ name: 'Landscape', ct: .16, sh: .15, sat: 1.1, hue: { green: [4, .14, -.02], cyan: [3, .1, -.02], blue: [3, .14, -.03] } }),
    neutral:   film({ name: 'Neutral', ct: -.1, hi: -.2, sh: -.15, sat: .86 }),
    faithful:  film({ name: 'Faithful', ct: -.02, sat: .94 }),
    mono:      film({ name: 'Monochrome', mono: true, ct: .1 }),
    // Measured from the photos in the reference post: blacks reach zero and lean brown, highlights
    // go cream, greens turn olive, blues stay soft. Not Canon styles, so not listed on their own.
    teru:      film({ name: 'Teru, warm', own: true, ct: .32, hi: -.45, sh: .5, key: -.3, chan: .5, sat: .9, tsh: [.009, .018], thi: [.003, .017], hue: { red: [6, .08, -.02], orange: [4, .1, -.02], yellow: [-9, -.08, -.035], green: [-24, -.4, -.05], cyan: [-2, -.36, -.05], blue: [-6, -.38, -.02], purple: [6, -.3, -.02], magenta: [6, -.15, -.01] } }),
    teruday:   film({ name: 'Teru, daylight', own: true, ct: .32, hi: -.35, sh: .5, key: -.12, chan: .45, sat: .92, tsh: [.004, .009], thi: [0, .004], hue: { red: [5, .06, -.02], orange: [2, .04, -.01], yellow: [-8, -.14, -.02], green: [-20, -.38, -.045], cyan: [-8, -.28, -.04], blue: [-8, -.32, -.01], purple: [0, -.25, 0], magenta: [4, -.12, 0] } }),
  },
  edit: {
    natural: film({ name: 'Natural' }),
    bw:      film({ name: 'Black & white', mono: true }),
    // Matched to the before and after in the reel: dusk pinks to amber, lilac and blue to teal, dark shadows.
    tealsun: film({ name: 'Teal and amber', own: true, ct: .72, hi: .75, sh: -.3, sat: 1.32, satSh: .95, tsh: [-.038, -.004], thi: [.019, .078], hue: { red: [9, .1, 0], orange: [4, .2, .01], yellow: [-6, .1, 0], green: [6, -.15, -.03], cyan: [6, 0, -.03], blue: [-28, .06, -.12], purple: [-66, .1, -.04], magenta: [40, 0, 0] } }),
  },
};

/* ---------- Camera controls ----------
   Names, order and ranges follow each camera's own menu. */
const range = (id, label, min, max, o = {}) => ({ id, label, type: 'range', min, max, step: 1, def: 0, ...o });
const pick = (id, label, opts, o = {}) => ({ id, label, type: 'pick', opts, def: 0, ...o });
const EV = range('ev', 'Exposure', -3, 3, { step: .1, fmt: 'ev' });

const CAMERAS = {
  x100v: {
    name: 'Fujifilm X100V', simLabel: 'Film simulation', first: 'provia',
    controls: [
      EV,
      pick('dr', 'Dynamic range', ['100', '200', '400']),
      range('hi', 'Highlight', -2, 4, { step: .5 }), range('sh', 'Shadow', -2, 4, { step: .5 }),
      range('color', 'Color', -4, 4, { color: 1 }),
      pick('cce', 'Color Chrome', ['Off', 'Weak', 'Strong'], { color: 1 }),
      pick('ccfx', 'Chrome FX Blue', ['Off', 'Weak', 'Strong'], { color: 1 }),
      pick('filter', 'Filter', ['None', 'Ye', 'R', 'G'], { mono: 1 }),
      range('wc', 'Warm / cool', -18, 18, { mono: 1 }), range('mg', 'Magenta / green', -18, 18, { mono: 1 }),
      range('sharp', 'Sharpness', -4, 4), range('clarity', 'Clarity', -5, 5),
      pick('grain', 'Grain', ['Off', 'Weak', 'Strong']), pick('gsize', 'Grain size', ['Small', 'Large']),
    ],
    wb: { max: 9, x: ['Red', 'R', 'R'], y: ['Blue', 'B', 'B'] },
  },
  gr4: {
    name: 'Ricoh GR IV', simLabel: 'Image control', first: 'positive',
    controls: [
      EV,
      range('sat', 'Saturation', -4, 4, { color: 1 }), range('hue', 'Hue', -4, 4, { color: 1 }),
      range('key', 'High/low key', -4, 4), range('con', 'Contrast', -4, 4),
      range('hi', 'Contrast (highlight)', -4, 4), range('sh', 'Contrast (shadow)', -4, 4),
      pick('filter', 'Filter effect', ['None', 'Ye', 'R', 'G'], { mono: 1 }),
      pick('tone', 'Toning', ['Off', 'Sepia', 'Red', 'Purple', 'Blue', 'Green'], { mono: 1 }),
      range('sharp', 'Sharpness', -4, 4), range('shade', 'Shading', -4, 4), range('clarity', 'Clarity', -4, 4),
      pick('grain', 'Grain', ['Off', '1', '2', '3']), pick('gsize', 'Grain size', ['1', '2', '3']),
      pick('sc', 'Shadow correction', ['Off', 'Low', 'Med', 'High']),
    ],
    wb: { max: 14, x: ['Amber', 'A', 'B'], y: ['Green', 'G', 'M'] },
  },
  g7x: {
    name: 'Canon G7 X Mark II', simLabel: 'Picture style', first: 'standard',
    controls: [
      EV,
      range('con', 'Contrast', -4, 4), range('sat', 'Saturation', -4, 4, { color: 1 }), range('hue', 'Color tone', -4, 4, { color: 1 }),
      pick('filter', 'Filter effect', ['None', 'Ye', 'R', 'G'], { mono: 1 }),
      pick('tone', 'Toning', ['Off', 'Sepia', 'Red', 'Purple', 'Blue', 'Green'], { mono: 1 }),
      range('sharp', 'Sharpness', -4, 4), pick('sc', 'Auto lighting', ['Off', 'Low', 'Std', 'High']),
      pick('grain', 'Grain', ['Off', '1', '2', '3']),
    ],
    wb: { max: 9, x: ['Amber', 'A', 'B'], y: ['Green', 'G', 'M'] },
  },
};
/* Looks made in an editor rather than a camera. */
CAMERAS.edit = {
  name: 'Photo edits', simLabel: 'Base', first: 'natural',
  controls: [EV, ...CAMERAS.gr4.controls.filter(c => ['con', 'hi', 'sh', 'sat', 'hue', 'filter', 'tone', 'sharp', 'clarity', 'grain', 'gsize'].includes(c.id)), pick('sc', 'Lift shadows', ['Off', 'Low', 'Med', 'High'])],
  wb: CAMERAS.gr4.wb,
};
/* Glass and light, which neither camera menu covers.
   Bloom: only bright things spill, blacks stay black (the GR IV HDF filter).
   Soft glow: the whole frame scatters a little, like a mist filter.
   Depth: light and shade on the shapes in the photo, so it looks less flat. */
const LIGHT = [
  range('depth', 'Depth', 0, 10),
  range('bloom', 'Bloom', 0, 10), range('glow', 'Soft glow', 0, 10), range('spread', 'Glow spread', 0, 10, { def: 5 }),
  range('halo', 'Halation', 0, 10), range('vig', 'Vignette', 0, 10),
];
const TEMP = range('temp', 'Warmth', -100, 100);
/* The usual photo editor's tone and colour sliders, on top of whatever the camera offers. */
const TONE = [
  range('tcon', 'Contrast', -100, 100), range('thi', 'Highlights', -100, 100), range('tsh', 'Shadows', -100, 100),
  range('twh', 'Whites', -100, 100), range('tbl', 'Blacks', -100, 100), range('vib', 'Vibrance', -100, 100), range('tsat', 'Saturation', -100, 100),
  range('tex', 'Texture', -100, 100), range('haze', 'Dehaze', -100, 100),
];
const EXTRAS = [TEMP, ...LIGHT, ...TONE];
/* Kept only where changed. mix: colour → [hue, saturation, brightness]. zones: part → [hue°, strength, brightness].
   curve: rgb, r, g, b → [[x, y], …], 0 to 100. */
const NESTED = ['mix', 'zones', 'curve'];
/* What can be set on a RAW file's sensor data, before it is developed. A look's own values were matched on finished photos
   and stay where they were; `own` remembers them, and only what you change from there goes to the sensor. */
const DEEP = ['ev', 'temp', 'wx', 'wy', 'thi', 'tsh'];

/* ---------- Recipes ----------
   Settings are as published at `src`. wb is the white balance the recipe asks for in camera;
   a finished photo is already balanced, so `temp` stands in for the preset's leftover warmth.
   masks: parts the look finds and edits on their own: { type: 'subject' or 'sky', inv, adj }. */
const fxw = 'https://fujixweekly.com/', rr = 'https://ricohrecipes.com/', ig = 'https://www.instagram.com/p/';
const th = 'https://www.threads.com/@oterucoffeee/post/Dhir9DTmUIj';
const matched = 'The author hasn’t published any settings. This look was matched to the photos in the post by eye and by measuring them.';
const danny = 'https://www.instagram.com/reel/Dgj89Wlojdu/';
const shado = 'https://www.instagram.com/reel/DfYKXZ0goHd/';
const snow = 'https://www.instagram.com/reel/Dgy_2YdTFDL/', snowy = 'Made for snow. The author shoots it ⅔ to 1 stop brighter. The settings are as published; the finish was matched to their photos.';
const cards = 'The settings are from the creator’s own card. The finish, with its light and depth, was matched to their sample photos.';
const published = 'The settings are as published. The finish was matched to sample photos.';
const mist = 'The settings are the creator’s own, and the finish was matched to their photos. They shot with a 1/4 Black Mist filter; bloom and soft glow stand in for it.';
const RECIPES = [
  { id: 'rai', cam: 'gr4', name: 'Räi Ricoh', by: 'rai.ricoh', src: ig + 'Dge6OXlGIcd/', wb: 'Auto',
    look: { sim: 'positive', sat: 3, hue: 2, key: 1, con: 2, hi: 0, sh: 2, wx: 2, wy: 2, ev: .3 } },
  { id: 'raihdf', cam: 'gr4', name: 'Räi Home HDF', by: 'rai.ricoh', src: ig + 'Dg0Em6EmKrr/', wb: 'Auto',
    note: 'Shot on the GR IV HDF, whose built-in filter blooms highlights. Bloom and soft glow here stand in for that filter.',
    look: { sim: 'positive', sat: 2, hue: 1, key: 1, con: 2, hi: 1, sh: 0, wx: -2, wy: 3, ev: .2, bloom: 4, glow: 1, spread: 3 } },
  { id: 'raitrip', cam: 'gr4', name: 'Räi Trip', by: 'rai.ricoh', src: ig + 'Dg7Iwj0GAuL/', wb: 'Auto',
    look: { sim: 'positive', sat: 1, hue: 0, key: -1, con: 3, hi: -1, sh: -2, wx: -2, wy: 2, ev: .2 } },
  { id: 'raimuse', cam: 'gr4', name: 'Räi Muse', by: 'rai.ricoh', src: ig + 'DhNS6H7mG_f/', wb: 'Auto',
    look: { sim: 'standard', sat: 1, hue: 0, key: 1, con: 1, hi: 1, sh: -1, wx: 3, wy: -2, ev: .3 } },
  { id: 'raimuse2', cam: 'gr4', name: 'Räi Muse II', by: 'rai.ricoh', src: ig + 'Dhh3CmrGDMx/', wb: 'Auto',
    look: { sim: 'positive', sat: 2, hue: 2, key: -1, con: 2, hi: -1, sh: -2, wx: -2, wy: -2, ev: .3 } },
  { id: 'sweethome', cam: 'gr4', name: 'Sweet Home', by: 'sun.daisy__', src: ig + 'DgZe7bsAXEE/', wb: 'Cloudy',
    note: 'Shot with a 1/4 mist filter on the lens. Bloom and soft glow here stand in for it. The settings are the creator’s own, and the finish was matched to the photos in the post.',
    look: { sim: 'positive', sat: -2, hue: 1, con: -2, hi: -1, sh: -1, sharp: -1, clarity: -1, temp: 20, depth: 4, glow: 3, bloom: 4,
      fit: { sim: 'positive', ct: .1, hi: .05, black: .014, sat: -.05, tsh: [-.005, .009], thi: [-.003, .006], hue: { red: [-2, .04, .05], orange: [-8, -.1, .02], yellow: [-3, -.08, .01], green: [-3, .02, .02], cyan: [-6, -.1, .03], blue: [-6, -.3, .03], purple: [24, -.3, .02], magenta: [26, .02, .04] } } } },
  { id: 'onset', cam: 'gr4', name: 'On Set', by: 'sosaintnick', src: 'https://www.instagram.com/reel/DekAN9zRd6X/', note: matched + ' It finds the subject, the background and the sky, and edits each one separately. You can change them under Masks.',
    look: { sim: 'positive', sat: -2, con: 2, hi: -1, sh: 2, sharp: 1, ev: .1, temp: -8, depth: 4,
      fit: { sim: 'positive', ct: .02, sh: -.04, black: .008, tsh: [.004, -.002], thi: [-.001, .005], hue: { red: [-2, .04, -.03], orange: [2, .1, -.01], yellow: [-1, -.06, -.01], green: [0, .02, 0], cyan: [8, .14, 0], blue: [2, -.28, .08] } } },
    masks: [{ type: 'subject', adj: { ev: .15, con: 10, clar: 10 } }, { type: 'subject', inv: true, adj: { ev: -.12, sat: -10 } }, { type: 'sky', adj: { ev: .1, hi: -10, sat: -20 } }] },
  { id: 'lauren', cam: 'gr4', name: 'Lauren’s Vibrant', by: 'laurenthelolife', src: ig + 'DfGfrHkEzZ3/', note: matched,
    look: { sim: 'positive', sat: 2, con: 2, sh: 1, sharp: 1, ev: -.1, depth: 4,
      fit: { sim: 'positive', ct: .03, tsh: [.005, .002], thi: [.002, 0], hue: { red: [0, .05, 0], orange: [0, .08, 0], yellow: [6, .18, .02], green: [6, .08, 0], cyan: [6, .32, 0], blue: [4, .26, -.02], purple: [0, .1, 0] } } } },
  { id: 'tom', cam: 'gr4', name: 'Tom’s Soft Film', by: 'tomtakesshots', src: ig + 'DfGfrHkEzZ3/', note: matched,
    look: { sim: 'positive', sat: -1, con: 1, hi: -2, clarity: -3, sharp: -1, depth: 4, glow: 3, bloom: 2,
      fit: { sim: 'positive', ct: .08, sh: -.1, black: .02, sat: .06, tsh: [.006, .005], thi: [.002, .002], hue: { red: [0, .05, 0], orange: [0, .06, 0], yellow: [4, .06, 0], green: [4, .06, .01], cyan: [2, .24, .05], blue: [2, .18, .04], purple: [0, .2, .02], magenta: [0, .14, .01] } } } },
  { id: 'reggieneg', cam: 'gr4', name: 'Reggie’s Negative', by: 'Reggie Ballesteros', src: rr + 'the-analog-collection/', wb: 'Auto', note: published,
    look: { sim: 'negative', sat: 2, con: 3, hi: -4, sh: -1, sharp: 1, sc: 2, wx: 6, ev: -.1, depth: 4,
      fit: { sim: 'negative', ct: .1, hi: .2, sh: .5, black: -.02, sat: .12, tsh: [.01, -.002], thi: [0, -.002], hue: { red: [2, .14, -.01], orange: [2, .16, 0], yellow: [2, .08, 0], green: [-2, -.02, -.02], cyan: [4, .08, -.02], blue: [8, .2, -.04] } } } },
  { id: 'neg86', cam: 'gr4', name: '1986 Negative', by: 'Oliver Chen', src: rr + 'the-adventure-collection/', wb: '6700K', note: published,
    look: { sim: 'negative', sat: 4, hue: -2, key: -1, con: 2, hi: 2, sh: -3, sharp: -1, clarity: -2, wx: -10, wy: 8, ev: -.05, temp: 60, depth: 4,
      fit: { sim: 'negative', ct: .16, hi: -.4, sh: .7, black: -.015, white: -.02, sat: .06, tsh: [.004, .008], thi: [.001, .008], hue: { red: [4, .14, -.02], orange: [4, .16, 0], yellow: [2, .12, 0], green: [-4, .06, -.02], cyan: [2, 0, -.03], blue: [-10, .02, -.03] } } } },
  { id: 'bwfilm', cam: 'gr4', name: 'B&W Film', by: 'Ricoh Recipes', src: rr + 'the-analog-collection/', wb: 'Cloudy', note: published,
    look: { sim: 'hardmono', key: 1, con: 4, hi: 2, sh: 3, clarity: -2, grain: 2, sc: 1, wx: 10, wy: 10, ev: -.25, depth: 4,
      fit: { sim: 'hardmono', ct: -.18, hi: -.4, sh: -.5 } } },
  { id: 'kodakchrome', cam: 'gr4', name: 'Kodak Chrome', by: 'Ricoh Recipes', src: rr + 'the-street-collection/', wb: 'Daylight',
    look: { sim: 'positive', sat: 3, hue: -1, key: -2, con: -2, hi: 2, sh: -4, sharp: 1, clarity: 2, sc: 1, wx: 10, wy: 4, ev: 2 / 3 } },
  { id: 'travelog', cam: 'gr4', name: 'Travelog', by: 'Ricoh Recipes', src: rr + 'the-starter-collection/', wb: 'Cloudy',
    look: { sim: 'positive', sat: 4, hue: -1, key: 3, hi: -3, sh: 1, sharp: -1, clarity: -2, grain: 2, gsize: 1, sc: 2, wx: -9, wy: 8, temp: 40 } },
  { id: 'ektaslide', cam: 'gr4', name: 'EktaSlide', by: 'Ricoh Recipes', src: rr + 'the-starter-collection/', wb: 'Auto, white priority',
    look: { sim: 'positive', sat: 2, hue: 2, key: 2, con: 4, hi: -4, sharp: 1, clarity: 1, grain: 1, sc: 3, wx: 8, wy: 6, temp: -10, ev: 1 / 3 } },
  { id: 'procolor', cam: 'gr4', name: 'Pro Color', by: 'Ricoh Recipes', src: rr + 'the-starter-collection/', wb: 'Daylight',
    look: { sim: 'negative', sat: 4, hue: -2, key: 3, con: 3, hi: -2, sh: 4, sharp: -1, clarity: -1, grain: 1, gsize: 1, sc: 3, wx: 10, wy: 5 } },
  { id: 'classicem', cam: 'gr4', name: 'Classic Emulsion', by: 'Ricoh Recipes', src: rr + 'film-collection/', wb: 'Daylight',
    look: { sim: 'negative', sat: 1, hue: -3, key: 1, con: 2, hi: -3, sh: 1, sharp: -1, clarity: -2, sc: 3, wx: -5, wy: 12 } },
  { id: 'pushedbw', cam: 'gr4', name: 'Pushed B&W', by: 'Ricoh Recipes', src: rr + 'the-starter-collection/', wb: 'Cloudy',
    look: { sim: 'hicon', con: -2, hi: -2, sh: 2, sharp: 1, filter: 2, clarity: 1, grain: 3, gsize: 1, sc: 2, wx: -5, wy: 14, temp: 40 } },

  { id: 'alpine', cam: 'x100v', name: 'Alpine Negative', by: 'visualsof.astrid', src: ig + 'DBeYTi8oomi/', wb: 'Shade',
    note: 'The author also lowered clarity and added warmth in Lightroom. Soft glow and bloom here stand in for that step.',
    look: { sim: 'neg', dr: 2, ccfx: 2, wx: 2, wy: -4, hi: -2, sh: 1, color: 4, clarity: -4, temp: 34, ev: .4, glow: 4, bloom: 3 } },
  { id: 'ultramax', cam: 'x100v', name: 'Kodak Ultramax 400', by: 'ianparikesit.jrnl', src: ig + 'DR1hckmkpE4/', wb: 'Daylight',
    look: { sim: 'chrome', dr: 1, hi: 1, sh: 1, color: 2, clarity: 2, cce: 1, ccfx: 1, wx: 1, wy: -5 } },
  { id: 'leicax', cam: 'x100v', name: 'Leica X', by: 'byduck.film', src: ig + 'DgieGUIElL0/', wb: 'Auto',
    look: { sim: 'chrome', dr: 1, hi: -1, sh: 0, color: 4, cce: 2, ccfx: 2, wx: 1, wy: -2 } },
  { id: 'ncfuji', cam: 'x100v', name: 'Cinematic Neg.', by: 'hmfarisan', src: ig + 'DWRCEARGCVl/', wb: '6600K',
    look: { sim: 'neg', dr: 1, hi: -2, sh: -.5, color: -1, sharp: 1, cce: 1, ccfx: 1, grain: 1, wx: 2, wy: -3, temp: 18 } },
  // One post shows one photo before and after each of these five. ev, temp and fit (added to the film's
  // own numbers) were tuned against those pairs; the rest is as published.
  { id: 'lastsummer', cam: 'x100v', name: 'Last Summer Roll', by: 'emadeluca89', src: ig + 'DgsjGq1CCTC/', wb: 'Auto',
    look: { sim: 'neg', dr: 1, grain: 1, cce: 2, ccfx: 1, wx: 3, wy: -5, hi: -2, sh: .5, color: 4, ev: -.2, temp: 16, fit: { sim: 'neg', ct: .14, hi: .28, sh: .05, white: .01, thi: [.009, -.002], hue: { orange: [-1.2, 0, 0], blue: [1.2, 0, 0] } } } },
  { id: 'softember', cam: 'x100v', name: 'Soft Ember', by: 'dannys.frames', src: ig + 'DgsjGq1CCTC/', wb: '6500K',
    look: { sim: 'neg', dr: 2, grain: 1, gsize: 1, cce: 1, ccfx: 1, wx: 2, wy: -3, hi: -2, sh: -1, color: 4, sharp: -1, clarity: -3, ev: -.7, temp: 68, fit: { sim: 'neg', ct: .35, hi: .3, sh: .14, white: -.015, sat: .02, tsh: [.002, 0], thi: [.012, .002], hue: { orange: [-2.2, .03, 0], cyan: [0, -.05, 0], blue: [0, -.04, 0] } } } },
  { id: 'softember2', cam: 'x100v', name: 'Soft Ember II', by: 'dannys.frames', src: 'https://www.instagram.com/reel/DhhdrorgWkP/', wb: '6500K',
    note: 'The settings are from the creator’s own card. The finish, with its brown shadows, teal skies and light glow, was matched to the photos in the reel.',
    look: { sim: 'neg', dr: 2, grain: 1, gsize: 1, cce: 1, ccfx: 1, wx: 2, wy: -1, hi: -2, sh: -.5, color: 4, sharp: -1, clarity: -3, ev: -.4, temp: 48, glow: 2, bloom: 3,
      fit: { sim: 'neg', ct: .4, hi: .55, sh: .35, key: -.18, sat: .02, tsh: [.012, .017], thi: [-.002, .018], hue: { red: [8, .06, 0], orange: [1, .08, 0], yellow: [-3, 0, -.01], green: [-42, -.1, -.01], cyan: [-8, -.24, -.02], blue: [-20, -.2, -.03] } } } },
  { id: 'patinaneg', cam: 'x100v', name: 'Patina Negative', by: 'dannys.frames', src: danny, wb: '6150K', note: cards,
    look: { sim: 'neg', dr: 2, grain: 1, cce: 2, ccfx: 1, wx: 4, wy: -5, hi: -2, sh: 1, color: 4, clarity: -3, ev: -.2, temp: 30, depth: 3, glow: 1, bloom: 2,
      fit: { sim: 'neg', ct: .28, hi: .5, sh: -.25, key: -.12, black: .012, sat: .03, tsh: [.005, .01], thi: [0, .014], hue: { red: [12, .08, -.01], orange: [1, .08, 0], yellow: [-3, 0, -.01], green: [-24, -.12, -.02], cyan: [2, -.28, -.05], blue: [-4, -.24, -.05] } } } },
  { id: 'veloura', cam: 'x100v', name: 'Veloura', by: 'dannys.frames', src: danny, wb: 'Auto', note: cards,
    look: { sim: 'neg', dr: 2, grain: 2, gsize: 1, cce: 2, ccfx: 2, wx: 5, wy: -5, hi: -2, sh: 2, color: 4, sharp: -1, clarity: -1, ev: -.35, temp: 10, depth: 3, glow: 2, bloom: 3,
      fit: { sim: 'neg', ct: .26, hi: .6, sh: -.5, key: -.18, black: .046, white: .012, sat: -.03, tsh: [-.001, .009], thi: [.012, .022], hue: { red: [6, 0, 0], orange: [-6, .05, .01], yellow: [-8, -.04, 0], green: [-14, -.26, -.02], cyan: [6, -.36, -.06], blue: [-4, -.3, -.06] } } } },
  { id: 'cinder', cam: 'x100v', name: 'Cinder Chrome', by: 'dannys.frames', src: danny, wb: 'Auto', note: cards,
    look: { sim: 'chrome', dr: 2, grain: 1, cce: 2, wx: 4, wy: -5, hi: -2, sh: 1, color: 4, sharp: -2, clarity: -3, ev: -.2, temp: 22, depth: 3, glow: 2, bloom: 2,
      fit: { sim: 'chrome', ct: .34, hi: .35, sh: .05, key: -.1, black: .006, sat: .06, tsh: [.017, .015], thi: [.003, .021], hue: { red: [2, .16, -.01], orange: [0, .12, 0], yellow: [-3, .06, 0], green: [-16, 0, -.01], cyan: [2, 0, -.03], blue: [-16, 0, -.03] } } } },
  { id: 'mystical', cam: 'x100v', name: 'Classic Mystical', by: 'shadovisuals', src: shado, wb: 'Auto', note: cards,
    look: { sim: 'neg', dr: 1, grain: 1, cce: 2, ccfx: 2, wx: 3, wy: -2, hi: -1, sh: -.5, color: 4, sharp: -2, clarity: -1, ev: -.2, temp: 6, depth: 4, glow: 1,
      fit: { sim: 'neg', ct: .1, hi: .15, black: .022, sat: -.03, tsh: [.003, .006], thi: [.007, .001], hue: { red: [-3, .05, .01], orange: [0, .04, 0], green: [-20, -.14, -.01], cyan: [4, -.22, -.03], blue: [6, -.14, -.02] } } } },
  { id: 'chromebaby', cam: 'x100v', name: 'Chrome for me Baby', by: 'shadovisuals', src: shado, wb: 'Auto', note: cards,
    look: { sim: 'chrome', dr: 1, grain: 1, cce: 2, ccfx: 2, wx: 5, wy: -6, hi: -2, sh: -1.5, color: 3, clarity: -4, ev: -.35, temp: 10, depth: 4, glow: 2, bloom: 1,
      fit: { sim: 'chrome', ct: .24, hi: .2, sh: .2, sat: .02, tsh: [.017, .014], thi: [.002, .008], hue: { red: [4, .08, -.01], orange: [-2, .14, 0], yellow: [-3, .06, 0], green: [-16, .04, 0], cyan: [4, -.34, -.03], blue: [-2, -.34, -.02] } } } },
  { id: 'albuquerque', cam: 'x100v', name: 'Albuquerque 35', by: 'shadovisuals', src: shado, wb: 'Fluorescent 1', note: cards + ' Nostalgic Neg. is on newer cameras, such as the X100VI.',
    look: { sim: 'nostalgic', dr: 2, grain: 1, cce: 2, wx: -4, wy: -2, hi: -2, sh: 1, color: 4, clarity: -2, ev: -.2, temp: 38, depth: 4, glow: 1, bloom: 1,
      fit: { sim: 'nostalgic', ct: .1, hi: .1, sh: -.1, black: .022, tsh: [.013, .013], thi: [.002, .002], hue: { red: [8, .08, -.01], orange: [2, .12, 0], yellow: [-2, .04, 0], green: [-16, -.06, -.01], cyan: [-4, -.36, -.01], blue: [-10, -.36, -.01] } } } },
  { id: 'graymatter', cam: 'x100v', name: 'Acros Gray Matter', by: 'shadovisuals', src: shado, wb: 'Auto', note: cards,
    look: { sim: 'acros', filter: 2, grain: 1, wx: 4, wy: -6, hi: -1.5, sh: 3.5, sharp: 3, clarity: -2, ev: -.35, depth: 4, glow: 1, bloom: 2,
      fit: { sim: 'acros', ct: .22, hi: .15, sh: -.45, key: -.22, black: .016 } } },
  { id: 'dreamcars', cam: 'x100v', name: 'Dream Cars Astia', by: 'shadovisuals', src: shado, wb: '5700K', note: cards,
    look: { sim: 'astia', dr: 1, cce: 1, wx: -1, wy: 1, hi: 1, sh: 2, color: 4, sharp: 2, clarity: 2, ev: -.1, temp: 8, depth: 4,
      fit: { sim: 'astia', ct: .1, sh: -.15, sat: -.1, tsh: [-.003, -.002], thi: [-.002, .004], hue: { red: [0, .06, -.01], green: [-6, -.24, -.02], cyan: [2, -.22, -.03], blue: [-10, -.34, -.06], purple: [-6, -.3, 0] } } } },
  { id: 'amalfi', cam: 'x100v', name: 'Amalfi Classic', by: 'bennyloader_', src: ig + 'DbFlbKaE8En/', wb: 'Auto', note: mist,
    look: { sim: 'chrome', dr: 2, grain: 1, cce: 2, ccfx: 2, wx: 4, wy: -5, hi: -2, sh: 1, color: 4, sharp: -2, clarity: -2, ev: -.2, temp: 12, depth: 4, glow: 2, bloom: 3,
      fit: { sim: 'chrome', ct: .26, hi: .3, key: -.08, black: .014, white: -.03, sat: .14, tsh: [.008, .012], thi: [.002, .007], hue: { red: [9, .24, .01], orange: [0, .14, 0], yellow: [-4, .06, 0], green: [-10, 0, -.01], cyan: [2, -.2, .02], blue: [-4, -.12, .04] } } } },
  { id: 'post', cam: 'x100v', name: 'Vintage Postcards', by: 'shadesofgrainy', src: ig + 'DYKe1AxiAxY/', wb: 'Auto', note: mist,
    look: { sim: 'chrome', dr: 2, grain: 1, wx: 5, wy: -8, hi: -1, sh: -1, color: -1, sharp: -2, clarity: -3, ev: -.3, temp: 14, depth: 4, glow: 2, bloom: 3,
      fit: { sim: 'chrome', ct: .32, hi: .25, sh: .15, key: -.1, black: .012, sat: .2, tsh: [.003, .012], thi: [-.004, .008], hue: { red: [-6, .18, -.01], orange: [2, .14, 0], yellow: [-2, .08, 0], green: [-10, -.08, -.03], cyan: [2, 0, -.02], blue: [-26, 0, -.02] } } } },
  { id: 'anime', cam: 'x100v', name: 'Anime', by: 'dianetraan', src: ig + 'DUYtVyyD055/', wb: '6100K', note: cards,
    look: { sim: 'chrome', dr: 2, cce: 2, hi: -2, sh: -2, color: 4, sharp: -2, temp: 18, depth: 4, glow: 1,
      fit: { sim: 'chrome', ct: .24, hi: .35, sh: .3, black: .012, sat: .1, tsh: [.003, .012], thi: [-.002, .008], hue: { red: [4, .14, 0], orange: [0, .18, .01], yellow: [2, .18, .01], green: [-4, .14, .01], cyan: [2, -.04, .03], blue: [-12, -.04, .04] } } } },
  { id: 'shadi', cam: 'x100v', name: 'Shadi’s Negative', by: 'shadi.3001', src: ig + 'DP7CR_uiG04/', wb: 'Auto', note: cards,
    look: { sim: 'neg', dr: 1, wx: 4, wy: -5, hi: -2, sh: 1, color: 3, sharp: -2, ev: -.2, temp: 14, depth: 4,
      fit: { sim: 'neg', ct: .24, hi: .3, sh: .15, satHi: -.5, tsh: [.003, .009], thi: [-.003, -.008], hue: { red: [-2, -.14, .03], orange: [-6, -.12, .01], yellow: [-8, -.05, -.01], green: [-9, -.08, -.01], cyan: [10, -.1, -.02], blue: [-12, -.14, -.01], purple: [16, -.2, 0], magenta: [12, -.08, 0] } } } },
  { id: 'cwalpine', cam: 'x100v', name: 'Clockwise Alpine', by: 'clockwise_yvr', src: snow, wb: 'Auto', note: snowy,
    look: { sim: 'neg', dr: 2, cce: 2, ccfx: 1, wx: -1, wy: -3, hi: -1, sh: -1.5, color: 4, sharp: -2, ev: .2, temp: 5, depth: 4,
      fit: { sim: 'neg', ct: .4, hi: .42, sh: .38, key: -.03, white: -.01, tsh: [-.003, .002], thi: [.009, 0], hue: { red: [2, .08, -.01], orange: [0, .04, 0], green: [-6, -.06, -.02], cyan: [18, -.08, -.03], blue: [12, -.12, -.04], purple: [-10, -.12, 0] } } } },
  { id: 'cwportra', cam: 'x100v', name: 'Clockwise Portra 400', by: 'clockwise_yvr', src: snow, wb: 'Auto', note: snowy,
    look: { sim: 'chrome', dr: 2, grain: 2, cce: 2, wx: 2, wy: -4, hi: -1, sh: -1, color: 2, sharp: -2, clarity: -2, temp: 6, depth: 4,
      fit: { sim: 'chrome', ct: .42, hi: .34, sh: .42, white: -.012, tsh: [.004, .014], thi: [.004, .009], hue: { red: [4, .1, 0], orange: [2, .12, 0], yellow: [-3, .04, 0], green: [-8, -.04, -.02], cyan: [14, -.05, -.03], blue: [-5, -.06, -.04] } } } },
  { id: 'summerchrome', cam: 'x100v', name: 'Summer Chrome', by: 'osanbilgi', src: ig + 'DgsjGq1CCTC/', wb: 'Auto',
    look: { sim: 'chrome', dr: 2, grain: 2, gsize: 1, cce: 2, wx: 5, wy: -6, hi: -2, sh: -2, color: 4, clarity: -4, ev: -.5, temp: -36, fit: { sim: 'chrome', ct: .08, sh: .14, white: -.01, sat: .13, clar: 2, tsh: [.002, .001], hue: { orange: [-2.4, .03, 0], yellow: [-1.9, .06, 0], blue: [-6, .02, 0] } } } },
  { id: 'cubanneg', cam: 'x100v', name: 'Classic Cuban Neg.', by: 'osanbilgi', src: ig + 'DgsjGq1CCTC/', wb: 'Auto',
    look: { sim: 'neg', dr: 2, grain: 2, gsize: 1, cce: 2, ccfx: 2, wx: 4, wy: -5, hi: -2, sh: 1, color: 4, ev: -.4, temp: 10, fit: { sim: 'neg', ct: .34, hi: .27, sh: .11, thi: [.009, -.001], hue: { orange: [-2.3, 0, 0], blue: [2, 0, 0] } } } },
  { id: 'gold200ii', cam: 'x100v', name: 'Kodak Gold 200 II', by: 'rawgrainpixel', src: ig + 'DgsjGq1CCTC/', wb: 'Daylight',
    note: 'In camera, the author adds +2/3 to +1 of exposure. A finished photo is already exposed, so here it follows the result in the post.',
    look: { sim: 'chrome', dr: 2, grain: 2, cce: 1, wx: 4, wy: -5, hi: -1.5, sh: .5, color: 3, sharp: -2, clarity: -2, ev: -.6, temp: 14, fit: { sim: 'chrome', ct: .34, hi: -.15, sh: .35, sat: .08, clar: .6, tsh: [.002, -.001], thi: [-.003, -.004], hue: { orange: [-2.4, .05, 0], yellow: [-.8, .04, 0], blue: [.6, .03, 0] } } } },
  { id: 'k64', cam: 'x100v', name: 'Kodachrome 64', by: 'Fuji X Weekly', src: fxw + '2020/05/27/my-fujifilm-x100v-kodachrome-64-film-simulation-recipe/', wb: 'Daylight',
    look: { sim: 'chrome', dr: 1, grain: 1, cce: 2, ccfx: 1, wx: 2, wy: -5, color: 2, sharp: 1, clarity: 3, ev: 1 / 3 } },
  { id: 'portra400', cam: 'x100v', name: 'Portra 400', by: 'Fuji X Weekly', src: fxw + '2020/06/10/fujifilm-x100v-film-simulation-kodak-portra-400/', wb: 'Daylight',
    look: { sim: 'chrome', dr: 2, grain: 2, cce: 2, ccfx: 1, wx: 3, wy: -5, hi: -1, sh: -2, color: 2, sharp: -2, clarity: 2, ev: 2 / 3 } },
  { id: 'portra2', cam: 'x100v', name: 'Portra 400 v2', by: 'Fuji X Weekly', src: fxw + '2020/12/30/fujifilm-x100v-film-simulation-recipe-kodak-portra-400-v2/', wb: '5200K',
    look: { sim: 'chrome', dr: 2, grain: 2, cce: 2, ccfx: 1, wx: 1, wy: -6, sh: -2, color: 2, sharp: -2, clarity: -2, ev: 2 / 3 } },
  { id: 'reggie', cam: 'x100v', name: 'Reggie’s Portra', by: 'Fuji X Weekly', src: fxw + '2022/06/11/fujifilm-x-trans-iv-film-simulation-recipe-reggies-portra/', wb: 'Auto',
    look: { sim: 'chrome', dr: 1, grain: 1, cce: 2, ccfx: 1, wx: 2, wy: -4, hi: -1, sh: -1, color: 2, sharp: -2 } },
  { id: 'gold200', cam: 'x100v', name: 'Kodak Gold 200', by: 'Fuji X Weekly', src: fxw + '2020/04/16/my-fujifilm-x-t30-kodak-gold-200-film-simulation-recipe/', wb: 'Daylight',
    look: { sim: 'chrome', dr: 1, grain: 2, wx: 4, wy: -5, hi: -2, sh: 1, color: 3, sharp: -2, ev: 2 / 3 } },
  { id: 'superia', cam: 'x100v', name: 'Superia 100', by: 'Fuji X Weekly', src: fxw + '2020/06/09/fujifilm-x100v-film-simulation-recipe-fujicolor-superia-100/', wb: 'Daylight',
    look: { sim: 'neg', dr: 1, grain: 1, cce: 2, ccfx: 1, wy: -1, hi: -1, sh: -2, color: 1, sharp: -2, clarity: -2, ev: 1 / 3 } },
  { id: 'nostalgic', cam: 'x100v', name: 'Nostalgic Negative', by: 'Fuji X Weekly', src: fxw + '2021/02/07/new-nostalgic-negative-film-simulation-x-trans-iv-nostalgic-negative-recipe/', wb: 'Auto',
    look: { sim: 'chrome', dr: 1, grain: 1, gsize: 1, cce: 2, ccfx: 2, wx: 3, wy: -5, hi: -1, color: 4, clarity: -5, ev: 2 / 3 } },
  { id: 'pacific', cam: 'x100v', name: 'Pacific Blues', by: 'Fuji X Weekly', src: fxw + '2022/08/04/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-pacific-blues/', wb: '5800K',
    look: { sim: 'neg', dr: 2, grain: 2, gsize: 1, cce: 2, ccfx: 2, wx: 1, wy: -3, hi: -2, sh: 3, color: 4, sharp: -2, clarity: -3, temp: 8, ev: 2 / 3 } },
  { id: 'fxpositive', cam: 'x100v', name: 'Positive Film', by: 'Fuji X Weekly', src: fxw + '2021/06/01/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-positive-film/', wb: '2950K',
    look: { sim: 'neg', dr: 2, grain: 1, gsize: 1, cce: 2, ccfx: 2, wx: 7, wy: -9, hi: 1, sh: 2, color: 4, sharp: -2, clarity: -4, temp: -45, ev: 1 / 3 } },
  { id: 'cinestill', cam: 'x100v', name: 'CineStill 800T', by: 'Fuji X Weekly', src: fxw + '2020/10/06/fujifilm-x100v-film-simulation-recipe-cinestill-800t/', wb: 'Fluorescent 3',
    look: { sim: 'eterna', dr: 2, grain: 2, gsize: 1, cce: 2, ccfx: 2, wx: -6, wy: -4, sh: 2, color: 4, sharp: -3, clarity: -5, temp: -18, halo: 6, bloom: 2 } },
  { id: 'trix', cam: 'x100v', name: 'Tri-X 400', by: 'Fuji X Weekly', src: fxw + '2020/06/18/fujifilm-x100v-film-simulation-recipe-kodak-tri-x-400/', wb: 'Daylight',
    look: { sim: 'acros', filter: 1, dr: 1, grain: 2, gsize: 1, cce: 2, wx: 9, wy: -9, sh: 3, sharp: 1, clarity: 4, ev: 1 / 3 } },

  { id: 'teru', cam: 'g7x', name: 'Teru Warm', by: 'oterucoffeee', src: th, note: matched,
    look: { sim: 'teru', wx: 3, temp: 14, ev: -.2 } },
  { id: 'teruday', cam: 'g7x', name: 'Teru Daylight', by: 'oterucoffeee', src: th, note: matched,
    look: { sim: 'teruday' } },

  { id: 'tealsun', cam: 'edit', name: 'Teal Sunset', by: 'austinjrupp', src: 'https://www.instagram.com/reel/DePWacLsVrh/',
    note: 'Based on the before and after in the reel. The author also brightens the sky and the subject by hand, which one look can’t do.',
    look: { sim: 'tealsun', ev: -.7, wy: 4, temp: -6 } },
  { id: 'fujis', cam: 'edit', name: 'Fuji-Inspired', by: 'timavisual', src: ig + 'DeWQ8x8jK9f/', note: 'Uses the Lightroom sliders shown in the post, eased for photos that are already finished; the author starts from a dark RAW file. The film profile underneath was matched by eye.',
    look: { sim: 'natural', clarity: -1, grain: 2, temp: 44, ev: -.2, depth: 4, tcon: 35, thi: -60, tsh: 25, twh: -45, tbl: 5, tex: 2, mix: { red: [0, 0, 33], orange: [0, 40, 31], yellow: [0, 30, 32], blue: [0, -16, 0], purple: [0, -4, 0], magenta: [0, -4, 0] },
      fit: { sim: 'natural', ct: .2, sh: .2, white: -.03, sat: .06, tsh: [-.006, -.004], thi: [.014, .018], hue: { red: [5, .1, -.03], orange: [2, -.02, -.03], yellow: [-6, -.06, -.03], green: [-6, -.04, -.03], cyan: [0, 0, -.05], blue: [-28, -.02, -.08], purple: [10, 0, 0] } } } },
  { id: 'vinla', cam: 'edit', name: 'Vintage LA', by: 'onhelo_visual', src: ig + 'DKe25htCn3V/', note: 'Matched to the finished frame in the author’s DaVinci Resolve breakdown, with its teal sky and halation.',
    look: { sim: 'natural', ev: -.1, temp: 14, depth: 4, halo: 3, bloom: 2, grain: 1,
      fit: { sim: 'natural', ct: .26, hi: .1, sh: .15, black: .012, white: -.03, sat: .06, tsh: [-.004, -.002], thi: [.004, .018], hue: { red: [-2, .12, -.02], orange: [-3, .2, .01], yellow: [-14, 0, 0], green: [-18, -.3, -.04], cyan: [-2, .04, -.03], blue: [-34, -.02, -.05], purple: [-40, -.3, 0] } } } },
];

/* ---------- Edits ---------- */
const controlsFor = (cam, mono) => CAMERAS[cam].controls.filter(c => mono ? !c.color : !c.mono);
function fullLook(cam, look = {}) {
  const out = { sim: CAMERAS[cam].first, wx: 0, wy: 0 };
  for (const c of [...CAMERAS[cam].controls, ...EXTRAS]) out[c.id] = c.def;
  Object.assign(out, look);
  for (const k of NESTED) out[k] = JSON.parse(JSON.stringify(out[k] || {}));
  out.own = { ...out.own || Object.fromEntries(DEEP.map(k => [k, out[k]])) };
  return out;
}
/* A smooth curve through points that never overshoots (Fritsch and Carlson). 0..1 in and out. */
function spline(pts) {
  if (!pts || pts.length < 2) return x => x;
  const X = pts.map(p => p[0] / 100), Y = pts.map(p => p[1] / 100), n = X.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d[i] = (Y[i + 1] - Y[i]) / Math.max(1e-6, X[i + 1] - X[i]);
  for (let i = 0; i < n; i++) m[i] = i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) { if (!d[i]) { m[i] = m[i + 1] = 0; continue; } const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b; if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; } }
  return x => {
    if (x <= X[0]) return Y[0]; if (x >= X[n - 1]) return Y[n - 1];
    let i = 0; while (x > X[i + 1]) i++;
    const h = X[i + 1] - X[i], t = (x - X[i]) / h, u = 1 - t;
    return clamp(u * u * (1 + 2 * t) * Y[i] + t * u * u * h * m[i] + t * t * (3 - 2 * t) * Y[i + 1] - t * t * u * h * m[i + 1], 0, 1);
  };
}
const simOf = e => SIMS[e.cam][e.look.sim];

/* ---------- Edit → shader numbers ---------- */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const TONES = [[0, 0], [.012, .038], [.034, .016], [.022, -.026], [-.006, -.036], [-.026, .010]];
const FILTERS = [[.25, .65, .10], [.36, .60, .04], [.68, .30, .02], [.14, .78, .08]];

/* White balance as logs of the gains for red, green and blue. */
function balance(cam, { wx, wy, temp }) {
  const [r, g, b] = cam === 'x100v' ? [wx * .018, 0, wy * .022] : [wx * .009, wy * .0075, wx * -.013];
  return [r + temp * .0026, g, b - temp * .0036];
}
/* raw: the photo is sensor data, so your own changes are split off into dev (exposure, highlights, shadows) and bal. */
function resolve(edit, raw) {
  const L = raw ? { ...edit.look, ...edit.look.own } : edit.look, f = simOf(edit), fuji = edit.cam === 'x100v';
  const p = {
    ct: f.ct, hi: f.hi, sh: f.sh, key: f.key, black: f.black, white: f.white, chan: f.chan,
    sat: f.sat, satSh: f.satSh, satHi: f.satHi, tsh: [...f.tsh], thi: [...f.thi], mono: f.mono ? 1 : 0,
    filter: FILTERS[L.filter || 0], rot: 0, cce: 0, ccfx: 0, ev: L.ev,
    clar: f.clar + (L.clarity || 0), sharp: L.sharp, vig: L.vig * .06, halo: L.halo / 10, depth: L.depth / 10, glow: L.glow / 10, bloom: L.bloom / 10, spread: L.spread / 10,
    hue: new Float32Array(24), strength: edit.strength / 100, grain: 0, cells: 2600,
  };
  // A recipe can carry small corrections for the film it was tuned on; they go if you change film.
  const { sim, hue = {}, ...fit } = L.fit && L.fit.sim === L.sim ? L.fit : {};
  for (const k in fit) p[k] = Array.isArray(p[k]) ? p[k].map((v, i) => v + fit[k][i]) : p[k] + fit[k];
  HUES.forEach((h, i) => p.hue.set((f.hue[h] || [0, 0, 0]).map((v, j) => v + (hue[h] || [0, 0, 0])[j]), i * 3));
  for (const k in L.mix) { const i = HUES.indexOf(k) * 3, [h, s, l] = L.mix[k]; p.hue[i] += h * .3; p.hue[i + 1] += s * (s > 0 ? .008 : .01); p.hue[i + 2] += l * .0013; }
  const T = k => (L[k] || 0) / 100;
  p.tune = [0, T('tcon'), T('thi'), T('tsh'), T('twh'), T('tbl'), 0, 0, T('tsat'), 0, T('tex'), T('haze')]; p.vib = T('vib'); p.curve = L.curve || {};
  p.tmi = [0, 0]; p.zone = [0, 0, 0];
  for (const k in L.zones) {
    const [h, s, l] = L.zones[k], a = h * Math.PI / 180, to = { sh: p.tsh, mid: p.tmi, hi: p.thi }[k];
    to[0] += Math.cos(a) * s * .0011; to[1] += Math.sin(a) * s * .0011; p.zone[['sh', 'mid', 'hi'].indexOf(k)] = l * .0015;
  }
  if (fuji) {
    p.hi += L.hi * .2 - L.dr * .3; p.sh += L.sh * .2 - L.dr * .06;
    p.sat *= 1 + L.color * .06; p.cce = L.cce / 2; p.ccfx = L.ccfx / 2;
    p.tsh[0] += L.mg * .0016; p.thi[0] += L.mg * .0012; p.tsh[1] += L.wc * .0022; p.thi[1] += L.wc * .0018;
    p.grain = [0, .045, .085][L.grain]; p.cells = [2600, 1700][L.gsize];
  } else {
    p.sat *= 1 + L.sat * .055; p.rot = L.hue * 1.6; p.key += (L.key || 0) * .08; p.ct += L.con * .055;
    p.hi += (L.hi || 0) * .18; p.sh += (L.sh || 0) * .18 - L.sc * .16; p.vig += (L.shade || 0) * .05;   // the G7 X has no such dials
    if (f.mono) { const t = TONES[L.tone]; p.tsh[0] += t[0]; p.tsh[1] += t[1]; p.thi[0] += t[0] * .5; p.thi[1] += t[1] * .5; }
    p.grain = [0, .04, .07, .11][L.grain]; p.cells = [2600, 1900, 1350][L.gsize || 0];
  }
  if (f.grain && !L.grain) { p.grain = f.grain * .1; }
  if (raw) {
    const you = Object.fromEntries(DEEP.map(k => [k, (edit.look[k] - L[k]) * p.strength]));
    p.dev = [you.ev, you.thi / 100, you.tsh / 100]; p.bal = balance(edit.cam, you);
  }
  const wb = balance(edit.cam, L).map(Math.exp), y = wb[0] * .2126 + wb[1] * .7152 + wb[2] * .0722;
  p.wb = wb.map(v => v / y);                                  // keep brightness steady while colour moves
  p.hi = clamp(p.hi, -2.6, .97); p.sh = clamp(p.sh, -2.6, .97);
  return p;
}

globalThis.Looks = { SIMS, CAMERAS, EXTRAS, LIGHT, TEMP, TONE, HUES, RECIPES, controlsFor, fullLook, simOf, resolve, spline };
})();
