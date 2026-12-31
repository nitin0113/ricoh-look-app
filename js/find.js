/* Finds the subject or the sky in a photo, for masks, with two small neural networks.
   Everything runs on this device. Results are 0..1 maps as Uint8Array, one value per mask pixel. */
(() => {
'use strict';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
`;
const VERT = `#version 300 es
void main(){ gl_Position=vec4(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.,0.,1.); }`;
/* Channels are packed four to a layer. Up to four input layers and sixteen output channels per draw;
   draws for further inputs are added on top by blending, over a clear to the bias. */
const CONV = K => HEAD + `
uniform sampler2DArray u_in; uniform int u_first,u_layers,u_dil; uniform float u_floor;
layout(std140) uniform Weights{ mat4 w[${K * K * 16}]; };
layout(location=0) out vec4 a; layout(location=1) out vec4 b; layout(location=2) out vec4 c; layout(location=3) out vec4 d;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy), s=textureSize(u_in,0).xy; a=b=c=d=vec4(0.);
  for(int t=0;t<${K * K};t++){
    ivec2 q=p+(ivec2(t%${K},t/${K})-${K >> 1})*u_dil;
    if(q.x<0||q.y<0||q.x>=s.x||q.y>=s.y) continue;
    for(int l=0;l<u_layers;l++){
      vec4 v=max(texelFetch(u_in,ivec3(q,u_first+l),0),u_floor); int i=(l*${K * K}+t)*4;
      a+=w[i]*v; b+=w[i+1]*v; c+=w[i+2]*v; d+=w[i+3]*v;
    }
  }
}`;
const EACH = HEAD + `
uniform sampler2DArray u_in; uniform int u_layer,u_op; uniform float u_floor; uniform vec2 u_scale; out vec4 o;
vec4 at(ivec2 q,ivec2 s){ return max(texelFetch(u_in,ivec3(clamp(q,ivec2(0),s-1),u_layer),0),u_floor); }
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy), s=textureSize(u_in,0).xy;
  if(u_op==0){ ivec2 q=p*2; o=max(max(at(q,s),at(q+ivec2(1,0),s)),max(at(q+ivec2(0,1),s),at(q+1,s))); return; }
  if(u_op==1){ vec2 f=max((vec2(p)+.5)*u_scale-.5,0.); ivec2 q=ivec2(f); f-=vec2(q);
    o=mix(mix(at(q,s),at(q+ivec2(1,0),s),f.x),mix(at(q+ivec2(0,1),s),at(q+1,s),f.x),f.y); return; }
  o=at(p,s);
}`;
const bytes = s => { const t = atob(s), o = new Uint8Array(t.length); for (let i = 0; i < o.length; i++) o[i] = t.charCodeAt(i); return o; };
const nap = () => new Promise(r => setTimeout(r));
/* All the long work here gives way every few milliseconds, so the page stays smooth while it runs. */
let since = 0;
const breathe = async () => { if (performance.now() - since > 7) { await nap(); since = performance.now(); } };
const each = async (list, f) => { const o = []; for (const a of list) { o.push(f(a)); await breathe(); } return o; };

async function network(M, rgb) {                          // rgb: Float32Array RGBA, size × size
  const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2', { antialias: false, depth: false });
  if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) throw new Error('unsupported');
  const aside = gl.getExtension('KHR_parallel_shader_compile');
  const program = async fs => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p); if (aside) while (!gl.getProgramParameter(p, aside.COMPLETION_STATUS_KHR) && !gl.isContextLost()) await nap();
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link');
    return { p, u: n => gl.getUniformLocation(p, n) };
  };
  /* Wait for the graphics chip to finish what it was given, so the page's own drawing gets its turn. */
  const settle = async () => { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); do await nap(); while (gl.clientWaitSync(f, 0, 0) === gl.TIMEOUT_EXPIRED); gl.deleteSync(f); since = performance.now(); };
  const conv = {}, plain = await program(EACH), S = M.size, weights = new Int8Array(bytes(M.weights).buffer), floats = new Float32Array(bytes(M.floats).buffer);
  gl.bindVertexArray(gl.createVertexArray()); gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer()); gl.blendFunc(gl.ONE, gl.ONE);
  gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, gl.createBuffer());
  const T = {}, uses = {}, spare = [];
  for (const [, ins] of M.steps) for (const [id] of ins) uses[id] = (uses[id] || 0) + 1;
  const make = (id, w, ch) => {
    const layers = Math.ceil(ch / 4), i = spare.findIndex(t => t.w === w && t.layers === layers);
    if (i >= 0) return T[id] = { ...spare.splice(i, 1)[0], ch };
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, w, w, layers);
    return T[id] = { tex, w, layers, ch };
  };
  const attach = (t, first, n) => {
    for (let i = 0; i < 4; i++) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, i < n ? t.tex : null, 0, i < n ? first + i : 0);
    gl.drawBuffers([0, 1, 2, 3].slice(0, Math.max(n, 1)).map(i => gl.COLOR_ATTACHMENT0 + i)); gl.viewport(0, 0, t.w, t.w);
  };
  const input = make(0, S, 3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, input.tex);
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, S, S, 1, gl.RGBA, gl.FLOAT, rgb);
  let wp = 0, fp = 0, last, count = 0;
  const cube = Float32Array.from({ length: 256 }, (_, i) => ((i - 128) / 127) ** 3);   // weights are stored as cube roots
  const block = new Float32Array(9 * 16 * 16);
  for (const [op, ins, id, ch, K, dil, w] of M.steps) {
    const out = last = make(id, w, ch);
    if (op === 'c') {
      const c = conv[K] ||= await program(CONV(K)), inCh = ins.reduce((n, [i]) => n + T[i].ch, 0), taps = K * K, per = inCh * taps, scale = floats.subarray(fp, fp + ch), bias = floats.subarray(fp + ch, fp + 2 * ch);
      gl.useProgram(c.p); gl.uniform1i(c.u('u_dil'), dil); gl.enable(gl.BLEND);
      for (let o = 0; o < out.layers; o += 4) {
        const n = Math.min(4, out.layers - o); attach(out, o, n);
        for (let i = 0; i < n; i++) gl.clearBufferfv(gl.COLOR, i, [0, 1, 2, 3].map(k => bias[(o + i) * 4 + k] || 0));
        let base = 0;
        for (const [inId, relu] of ins) {
          const t = T[inId]; gl.bindTexture(gl.TEXTURE_2D_ARRAY, t.tex); gl.uniform1f(c.u('u_floor'), relu ? 0 : -1e4);
          for (let l = 0; l < t.layers; l += 4) {
            const m = Math.min(4, t.layers - l); block.fill(0);
            for (let L = 0; L < m; L++) for (let k = 0; k < 4; k++) {
              const from = (l + L) * 4 + k; if (from >= t.ch) continue;
              for (let q = 0; q < taps; q++) for (let r = 0; r < n * 4; r++) {
                const to = o * 4 + r; if (to >= ch) continue;
                block[((L * taps + q) * 4 + (r >> 2)) * 16 + k * 4 + (r & 3)] = cube[weights[wp + to * per + (base + from) * taps + q] + 128] * scale[to];
              }
            }
            gl.bufferData(gl.UNIFORM_BUFFER, taps * 16 * 64 > block.byteLength ? block : block.subarray(0, taps * 16 * 16), gl.STREAM_DRAW);
            gl.uniform1i(c.u('u_first'), l); gl.uniform1i(c.u('u_layers'), m); gl.drawArrays(gl.TRIANGLES, 0, 3); await breathe();
          }
          base += t.ch;
        }
      }
      gl.disable(gl.BLEND); wp += per * ch; fp += 2 * ch;
    } else {
      gl.useProgram(plain.p); gl.uniform1i(plain.u('u_op'), 'pra'.indexOf(op));
      for (let l = 0; l < out.layers; l++) {
        attach(out, l, 1);
        ins.forEach(([i, relu], k) => {
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, T[i].tex); gl.uniform1i(plain.u('u_layer'), l); gl.uniform1f(plain.u('u_floor'), relu ? 0 : -1e4); gl.uniform2f(plain.u('u_scale'), T[i].w / w, T[i].w / w);
          if (k) gl.enable(gl.BLEND); gl.drawArrays(gl.TRIANGLES, 0, 3);
        });
        gl.disable(gl.BLEND);
      }
    }
    for (const [i] of ins) if (!--uses[i]) { spare.push(T[i]); delete T[i]; }
    if (++count % 4 === 0) await settle();
  }
  attach(last, 0, 1); await settle();
  const px = new Float32Array(S * S * 4); gl.readPixels(0, 0, S, S, gl.RGBA, gl.FLOAT, px);
  const err = gl.getError(); if (err || gl.isContextLost()) throw new Error('gl ' + err);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return Float32Array.from({ length: S * S }, (_, i) => 1 / (1 + Math.exp(-px[i * 4])));
}

/* ---------- Edges ---------- */
/* Mean over a (2r+1)² square, by running sums. */
function box(a, w, h, r) {
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0, i = y * w; for (let x = 0; x <= Math.min(r, w - 1); x++) s += a[i + x];
    for (let x = 0; x < w; x++) { t[i + x] = s / (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1); if (x + r + 1 < w) s += a[i + x + r + 1]; if (x >= r) s -= a[i + x - r]; }
  }
  for (let x = 0; x < w; x++) {
    let s = 0; for (let y = 0; y <= Math.min(r, h - 1); y++) s += t[y * w + x];
    for (let y = 0; y < h; y++) { o[y * w + x] = s / (Math.min(h - 1, y + r) - Math.max(0, y - r) + 1); if (y + r + 1 < h) s += t[(y + r + 1) * w + x]; if (y >= r) s -= t[(y - r) * w + x]; }
  }
  return o;
}
function resize(a, w, h, W, H) {
  if (w === W && h === H) return a;
  const o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const v = clamp((y + .5) * h / H - .5, 0, h - 1), j = Math.min(h - 1, v | 0), J = Math.min(h - 1, j + 1), fy = v - j;
    for (let x = 0; x < W; x++) {
      const u = clamp((x + .5) * w / W - .5, 0, w - 1), i = Math.min(w - 1, u | 0), I = Math.min(w - 1, i + 1), fx = u - i;
      o[y * W + x] = (a[j * w + i] * (1 - fx) + a[j * w + I] * fx) * (1 - fy) + (a[J * w + i] * (1 - fx) + a[J * w + I] * fx) * fy;
    }
  }
  return o;
}
/* Snap a rough map to the photo's own edges: He, Sun and Tang's guided filter, with colour as the guide.
   The fit is done at reduced size and applied at full mask size. */
async function snap(map, w, h, photo, r, eps) {
  const n = w * h, C = await each([0, 1, 2], k => { const c = new Float32Array(photo.w * photo.h); for (let i = 0; i < c.length; i++) c[i] = photo.data[i * 4 + k] / 255; return c; });
  const I = await each(C, c => resize(c, photo.w, photo.h, w, h)), mul = (a, b) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = a[i] * b[i]; return o; };
  const mI = await each(I, c => box(c, w, h, r)), mp = box(map, w, h, r), Ip = await each(I, c => box(mul(c, map), w, h, r));
  const II = await each([[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]], ([a, b]) => box(mul(I[a], I[b]), w, h, r));
  const A = [0, 1, 2].map(() => new Float32Array(n)), B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!(i & 8191)) await breathe();
    const R = mI[0][i], G = mI[1][i], L = mI[2][i], a = II[0][i] - R * R + eps, b = II[1][i] - R * G, c = II[2][i] - R * L, d = II[3][i] - G * G + eps, e = II[4][i] - G * L, f = II[5][i] - L * L + eps;
    const p = Ip[0][i] - R * mp[i], q = Ip[1][i] - G * mp[i], s = Ip[2][i] - L * mp[i];
    const u = d * f - e * e, v = c * e - b * f, z = b * e - c * d, det = a * u + b * v + c * z || 1e-9;
    const x0 = (u * p + v * q + z * s) / det, x1 = (v * p + (a * f - c * c) * q + (b * c - a * e) * s) / det, x2 = (z * p + (b * c - a * e) * q + (a * d - b * b) * s) / det;
    A[0][i] = x0; A[1][i] = x1; A[2][i] = x2; B[i] = mp[i] - x0 * R - x1 * G - x2 * L;
  }
  const big = await each([...A, B], a => resize(box(a, w, h, r), w, h, photo.w, photo.h)), o = new Uint8Array(photo.w * photo.h);
  for (let i = 0; i < o.length; i++) o[i] = clamp(((big[0][i] * C[0][i] + big[1][i] * C[1][i] + big[2][i] * C[2][i] + big[3][i]) - .08) / .84, 0, 1) * 255;
  return o;
}
const half = photo => [Math.max(1, photo.w >> 1), Math.max(1, photo.h >> 1)];

/* ---------- Networks ---------- */
const MODELS = {
  subject: { file: 'js/subject-model.js', name: 'SUBJECT_MODEL', mean: [.485, .456, .406], dev: [.229, .224, .225], least: .002, soft: 64 },
  sky: { file: 'js/sky-model.js', name: 'SKY_MODEL', mean: [.485, .456, .406], dev: [.229, .224, .225], least: .004, soft: 90 },
};
const load = m => m.wait ||= new Promise((ok, no) => {
  const s = document.createElement('script'); s.src = m.file;
  s.onload = () => ok(globalThis[m.name]); s.onerror = () => { m.wait = null; s.remove(); no(new Error('offline')); };
  document.head.append(s);
});
/* kind: 'subject' or 'sky'. photo: { data, w, h }, RGBA bytes. Resolves to null when there is none. */
async function find(kind, photo) {
  const m = MODELS[kind], M = await load(m), S = M.size, n = S * S, x = new Float32Array(n * 4);
  const r = Math.floor(Math.max(photo.w, photo.h) / S / 2);
  for (let k = 0; k < 3; k++) {
    let c = new Float32Array(photo.w * photo.h); for (let i = 0; i < c.length; i++) c[i] = photo.data[i * 4 + k] / 255;
    await breathe(); if (r) c = box(c, photo.w, photo.h, r); await breathe();
    const s = resize(c, photo.w, photo.h, S, S); for (let i = 0; i < n; i++) x[i * 4 + k] = (s[i] - m.mean[k]) / m.dev[k];
  }
  const y = await network(M, x); let sum = 0;
  for (const v of y) sum += v > .5;
  if (sum < n * m.least) return null;
  const [w, h] = half(photo);
  return snap(resize(y, S, S, w, h), w, h, photo, Math.round(Math.max(w, h) / m.soft), 1e-4);
}
globalThis.Find = { find };
})();
