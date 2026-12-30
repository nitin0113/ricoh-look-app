/* WebGL2 renderer. One shader does the whole grade, so the preview, the thumbnails, the export
   and the .cube LUT can never disagree about colour. */
(() => {
'use strict';

const VERT = `#version 300 es
void main(){ vec2 p=vec2(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.); gl_Position=vec4(p,0.,1.); }`;

const COMMON = `#version 300 es
precision highp float; precision highp int;
const vec3 LUMA=vec3(.2126,.7152,.0722);
vec3 enc(vec3 c){ c=max(c,0.); return mix(12.92*c, 1.055*pow(c,vec3(1./2.4))-.055, step(.0031308,c)); }
vec3 dec(vec3 c){ c=max(c,0.); return mix(c/12.92, pow((c+.055)/1.055,vec3(2.4)), step(.04045,c)); }
`;

/* Small blurred copies of the photo: one for clarity, one of everything for soft glow, and two of
   just the lights for bloom. Glow is blurred in linear light, as glass would scatter it, so a
   lamp spreads much further than a white wall. Values are stored divided by 4 for headroom. */
const BLUR = COMMON + `
uniform sampler2D u_tex; uniform vec2 u_dir; uniform float u_sigma; uniform int u_pick,u_lin; uniform vec2 u_res; out vec4 o;
void main(){
  vec2 uv=gl_FragCoord.xy/u_res;
  if(u_pick==1){ o=vec4(enc(texture(u_tex,uv).rgb),1.); return; }
  if(u_pick==2){ o=vec4(enc(texture(u_tex,uv).rgb*.25),1.); return; }
  if(u_pick==3){                                  /* clipped whites were brighter than white: give some back */
    vec3 c=texture(u_tex,uv).rgb; float y=dot(c,LUMA);
    o=vec4(enc(c*smoothstep(.35,.8,y)*(1.+2.5*smoothstep(.75,1.,y))*.25),1.); return; }
  vec3 s=vec3(0.); float w=0.; int r=int(ceil(u_sigma*2.5));
  for(int i=-r;i<=r;i++){ float k=exp(-.5*float(i*i)/(u_sigma*u_sigma)); vec3 c=texture(u_tex,uv+u_dir*float(i)).rgb; s+=k*(u_lin==1?dec(c):c); w+=k; }
  o=vec4(u_lin==1?enc(s/w):s/w,1.);
}`;

const GRADE = COMMON + `
uniform sampler2D u_src,u_soft,u_mist,u_near,u_far;
uniform mat3 u_m; uniform vec2 u_off,u_size,u_step; uniform float u_flipH,u_split,u_dims;
uniform int u_mode;
uniform vec3 u_wb,u_filter; uniform float u_ev,u_ct,u_hi,u_sh,u_key,u_black,u_white,u_chan;
uniform float u_sat,u_satSh,u_satHi,u_rot,u_cce,u_ccfx,u_mono,u_strength;
uniform vec2 u_tsh,u_thi; uniform vec3 u_hue[8];
uniform float u_clar,u_sharp,u_vig,u_halo,u_glow,u_bloom,u_spread,u_grain,u_cells;
out vec4 frag;

const float HC[8]=float[8](29.,60.,105.,140.,195.,255.,300.,345.);

vec3 toLab(vec3 c){
  vec3 l=vec3(dot(c,vec3(.4122214708,.5363325363,.0514459929)),dot(c,vec3(.2119034982,.6806995451,.1073969566)),dot(c,vec3(.0883024619,.2817188376,.6299787005)));
  l=pow(max(l,0.),vec3(1./3.));
  return vec3(dot(l,vec3(.2104542553,.7936177850,-.0040720468)),dot(l,vec3(1.9779984951,-2.4285922050,.4505937099)),dot(l,vec3(.0259040371,.7827717662,-.8086757660)));
}
vec3 fromLab(vec3 c){
  vec3 l=vec3(c.x+.3963377774*c.y+.2158037573*c.z,c.x-.1055613458*c.y-.0638541728*c.z,c.x-.0894841775*c.y-1.2914855480*c.z);
  l=l*l*l;
  return vec3(dot(l,vec3(4.0767416621,-3.3077115913,.2309699292)),dot(l,vec3(-1.2684380046,2.6097574011,-.3413193965)),dot(l,vec3(-.0041960863,-.7034186147,1.7076147010)));
}
/* Pull out-of-range colours toward their own grey instead of clipping a channel, which would shift hue. */
vec3 fit(vec3 c){
  float y=clamp(dot(c,LUMA),0.,1.), lo=min(c.r,min(c.g,c.b)), hi=max(c.r,max(c.g,c.b)), s=1.;
  if(lo<0.) s=min(s,y/max(y-lo,1e-6));
  if(hi>1.) s=min(s,(1.-y)/max(hi-y,1e-6));
  return clamp(vec3(y)+(c-y)*s,0.,1.);
}
float curve(float x){
  x=clamp(x,0.,1.);
  x=pow(x,exp2(-u_key));
  float g=exp2(u_ct); const float p=.46;
  x = x<p ? p*pow(x/p,g) : 1.-(1.-p)*pow((1.-x)/(1.-p),g);
  if(x>.5){ float t=(x-.5)*2.; t+=u_hi*t*t*(1.-t); return .5+.5*t; }
  float t=(.5-x)*2.; t+=u_sh*t*t*(1.-t); return .5-.5*t;
}
vec3 hueTable(float h){
  for(int i=0;i<8;i++){
    int j=(i+1)&7; float a=HC[i], b=HC[j]; if(b<a) b+=360.;
    float x=h; if(x<a) x+=360.;
    if(x>=a&&x<b) return mix(u_hue[i],u_hue[j],smoothstep(0.,1.,(x-a)/(b-a)));
  }
  return vec3(0.);
}
/* Linear RGB in, display-encoded RGB out. */
vec3 grade(vec3 c){
  c*=u_wb*exp2(u_ev);
  /* Roll highlights off when gain pushes them past white. With no gain this is the identity. */
  float m=max(u_wb.r,max(u_wb.g,u_wb.b))*exp2(u_ev); const float k=.35;
  if(m>1.){ float T=(m-k)/(1.-k); vec3 t=max((c-k)/(1.-k),0.); c=min(c,vec3(k))+(1.-k)*t*(1.+t/(T*T))/(1.+t); }
  if(u_mono>.5) c=vec3(dot(c,u_filter));
  vec3 e=clamp(enc(c),0.,1.);
  float y=dot(e,LUMA);
  vec3 per=vec3(curve(e.r),curve(e.g),curve(e.b));
  e=clamp(mix(e+(curve(y)-y),per,u_chan),0.,1.);
  vec3 lab=toLab(dec(e));
  float L=lab.x;
  if(u_mono<.5){
    float C=length(lab.yz), h=mod(degrees(atan(lab.z,lab.y))+360.,360.);
    vec3 t=hueTable(h); float on=smoothstep(.01,.09,C);
    float blue=smoothstep(205.,235.,h)*(1.-smoothstep(285.,315.,h)), deep=smoothstep(.07,.24,C);
    L+=on*t.z - deep*.075*(u_cce*(1.-blue)+u_ccfx*blue);
    C*=u_sat*(1.+t.y)*(1.+deep*.06*(u_cce*(1.-blue)+u_ccfx*blue));
    C*=mix(u_satSh,1.,smoothstep(.05,.4,L))*mix(1.,u_satHi,smoothstep(.7,1.,L));
    C=C<.2?C:.2+(C-.2)/(1.+(C-.2)*2.5);
    h=radians(h+on*t.x+u_rot);
    lab.yz=C*vec2(cos(h),sin(h));
  } else lab.yz=vec2(0.);
  lab.yz+=u_tsh*(1.-smoothstep(.05,.6,L))*smoothstep(0.,.12,L)+u_thi*smoothstep(.45,.95,L);
  lab.x=clamp(L,0.,1.);
  vec3 r=enc(fit(fromLab(lab)));
  return u_black+(u_white-u_black)*r;
}
float hash(ivec2 p,uint s){
  uvec3 v=uvec3(uint(p.x+32768),uint(p.y+32768),s); v=v*1664525u+1013904223u;
  v.x+=v.y*v.z; v.y+=v.z*v.x; v.z+=v.x*v.y; v^=v>>16u; v.x+=v.y*v.z; v.y+=v.z*v.x;
  return float(v.y>>8u)/16777215.;
}
float noise(vec2 p,uint s){
  vec2 f=fract(p); ivec2 i=ivec2(floor(p)); f=f*f*(3.-2.*f);
  return mix(mix(hash(i,s),hash(i+ivec2(1,0),s),f.x),mix(hash(i+ivec2(0,1),s),hash(i+ivec2(1,1),s),f.x),f.y)-.5;
}
void main(){
  if(u_mode==1){                                  /* LUT lattice: n*n wide, n tall */
    float n=u_dims; vec2 q=floor(gl_FragCoord.xy);
    vec3 s=vec3(mod(q.x,n),q.y,floor(q.x/n))/(n-1.);
    frag=vec4(mix(s,grade(dec(s)),u_strength),1.); return;
  }
  vec2 fc=gl_FragCoord.xy; if(u_flipH>0.) fc.y=u_flipH-fc.y;
  vec2 o=(fc-u_off)/u_size;
  vec2 uv=(u_m*vec3(o,1.)).xy, gx=u_m[0].xy/u_size.x, gy=u_m[1].xy/u_size.y;   /* exact; dFdx is undefined at the photo's edges and drew a line there */
  if(o.x<0.||o.y<0.||o.x>1.||o.y>1.){ frag=vec4(0.); return; }
  vec3 c=textureGrad(u_src,uv,gx,gy).rgb;
  vec3 orig=enc(c);
  if(o.x<u_split){ frag=vec4(orig,1.); return; }

  vec3 e=orig;
  if(u_sharp!=0.){
    vec3 a=textureGrad(u_src,uv+vec2(u_step.x,0.),gx,gy).rgb+textureGrad(u_src,uv-vec2(u_step.x,0.),gx,gy).rgb+textureGrad(u_src,uv+vec2(0.,u_step.y),gx,gy).rgb+textureGrad(u_src,uv-vec2(0.,u_step.y),gx,gy).rgb;
    vec3 d=e-enc(a*.25);
    e+= u_sharp>0. ? vec3(clamp(dot(d,LUMA)*u_sharp*.28,-.12,.12)) : d*u_sharp*.17;
  }
  if(u_clar!=0.){
    float l=dot(e,LUMA), d=l-dot(texture(u_soft,uv).rgb,LUMA);
    if(u_clar>0.){ d=d/(1.+3.*abs(d)); e+=d*u_clar*.11*(1.-pow(abs(2.*l-1.),3.)); }
    else e+=d*u_clar*.055;
  }
  c=dec(clamp(e,0.,1.));
  if(u_glow>0.){
    vec3 m=dec(texture(u_mist,uv).rgb)*4.;
    c=mix(c,m,u_glow*.3);                          /* scatter: detail softens, light is only moved around */
    c=c+(1.-c)*m*m*u_glow*.35;
  }
  if(u_halo>0.||u_bloom>0.){
    vec3 n=dec(texture(u_near,uv).rgb)*4., f=dec(texture(u_far,uv).rgb)*4., b=mix(n,f,.15+.7*u_spread);
    c+=(1.-min(c,1.))*(1.-exp(-dot(n,LUMA)*vec3(1.,.2,.03)*u_halo*.9))*(1.-smoothstep(.4,.95,dot(c,LUMA)));
    c+=(1.-min(c,1.))*(1.-exp(-b*u_bloom*.55));
  }
  if(u_vig!=0.){ vec2 q=(o-.5)*2.; float r=dot(q,q)*.5; c*=exp2(-u_vig*4.*r*r); }

  vec3 g=grade(c);
  if(u_grain>0.){
    vec2 q=o*u_size/max(u_size.x,u_size.y)*u_cells;
    float n=noise(q,7u)+.7*noise(mat2(.8,-.6,.6,.8)*q*1.9+17.3,23u);
    float l=dot(g,LUMA), fine=clamp(max(u_size.x,u_size.y)/u_cells,.3,1.);
    g+=n*u_grain*fine*(.3+2.8*l*(1.-l));
  }
  g=mix(orig,g,u_strength);
  g+=(hash(ivec2(fc),3u)-.5)/255.;                 /* dither, so skies don't band */
  frag=vec4(clamp(g,0.,1.),1.);
}`;

class Engine {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) throw new Error('no-webgl2');
    this.canvas = canvas;
    this.maxTex = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 16384);
    this.floats = !!gl.getExtension('EXT_color_buffer_float');
    this.grade = this.program(GRADE); this.blur = this.program(BLUR);
    gl.bindVertexArray(gl.createVertexArray());
    this.fbo = gl.createFramebuffer();
    this.img = null; this.targets = {};
  }
  program(fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i).name.replace('[0]', ''); u[a] = gl.getUniformLocation(p, a); }
    return { p, u };
  }
  texture(w, h, fmt = this.gl.RGBA8, filter = this.gl.LINEAR) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
    this.sampling(filter);
    return t;
  }
  sampling(min) {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, min === gl.NEAREST ? min : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  target(tex, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, tex ? this.fbo : null);
    if (tex) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h);
  }
  setImage(bitmap) {
    const gl = this.gl, w = bitmap.width, h = bitmap.height;
    if (this.img) for (const t of ['src', 'soft', 'mist', 'near', 'far']) gl.deleteTexture(this.img[t]);
    const src = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.sampling(gl.LINEAR_MIPMAP_LINEAR);
    // Sizes are fractions of the photo, so preview and export glow by the same amount.
    const blur = (edge, pick, sigma) => {
      const k = edge / Math.max(w, h);
      return this.blurred(src, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), pick, sigma);
    };
    this.img = { src, w, h, soft: blur(512, 1, 7), mist: blur(512, 2, 5), near: blur(512, 3, 5), far: blur(256, 3, 13) };
  }
  blurred(src, w, h, pick, sigma) {
    const gl = this.gl, { p, u } = this.blur, a = this.texture(w, h), b = this.texture(w, h);
    gl.useProgram(p); gl.uniform1i(u.u_tex, 0); gl.uniform2f(u.u_res, w, h); gl.uniform1f(u.u_sigma, sigma); gl.uniform1i(u.u_lin, pick > 1 ? 1 : 0);
    const pass = (from, to, mode, dx, dy) => {
      this.target(to, w, h); gl.bindTexture(gl.TEXTURE_2D, from);
      gl.uniform1i(u.u_pick, mode); gl.uniform2f(u.u_dir, dx, dy); gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    pass(src, a, pick, 0, 0); pass(a, b, 0, 1 / w, 0); pass(b, a, 0, 0, 1 / h);
    gl.deleteTexture(b);
    return a;
  }

  /* Geometry. `crop` = { turn, flip, angle, x, y, w, h }; the rect is a fraction of the turned photo. */
  turned(crop) { const { w, h } = this.img; return crop.turn % 2 ? [h, w] : [w, h]; }
  outSize(crop, whole) {
    const [w, h] = this.turned(crop);
    return whole ? [w, h] : [Math.max(1, Math.round(w * crop.w)), Math.max(1, Math.round(h * crop.h))];
  }
  matrix(crop, whole) {
    const [W, H] = this.turned(crop), a = crop.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const zoom = c + Math.abs(s) * Math.max(W / H, H / W), r = whole ? { x: 0, y: 0, w: 1, h: 1 } : crop;
    const at = (ox, oy) => {
      const X = (r.x + ox * r.w - .5) * W, Y = (r.y + oy * r.h - .5) * H;
      let x = (X * c + Y * s) / zoom / W + .5, y = (-X * s + Y * c) / zoom / H + .5;
      if (crop.flip) x = 1 - x;
      for (let i = 0; i < crop.turn; i++) [x, y] = [y, 1 - x];
      return [x, y];
    };
    const o = at(0, 0), x = at(1, 0), y = at(0, 1);
    return [x[0] - o[0], x[1] - o[1], 0, y[0] - o[0], y[1] - o[1], 0, o[0], o[1], 1];
  }

  uniforms(edit, whole) {
    const gl = this.gl, { p, u } = this.grade, P = Looks.resolve(edit);
    gl.useProgram(p);
    ['src', 'soft', 'mist', 'near', 'far'].forEach((k, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.img && this.img[k]); gl.uniform1i(u['u_' + k], i);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.u_mode, 0);
    gl.uniform3fv(u.u_wb, P.wb); gl.uniform3fv(u.u_filter, P.filter); gl.uniform3fv(u.u_hue, P.hue);
    gl.uniform2fv(u.u_tsh, P.tsh); gl.uniform2fv(u.u_thi, P.thi);
    for (const k of ['ev', 'ct', 'hi', 'sh', 'key', 'black', 'white', 'chan', 'sat', 'satSh', 'satHi', 'rot', 'cce', 'ccfx', 'mono', 'strength', 'clar', 'sharp', 'vig', 'halo', 'glow', 'bloom', 'spread', 'grain', 'cells'])
      gl.uniform1f(u['u_' + k], P[k]);
    if (this.img) gl.uniformMatrix3fv(u.u_m, false, this.matrix(edit.crop, whole));
    return u;
  }
  place(u, edit, whole, off, size, flipH, split) {
    const gl = this.gl, [ow] = this.outSize(edit.crop, whole), { w, h } = this.img, px = Math.max(1, ow / size[0]);
    gl.uniform2fv(u.u_off, off); gl.uniform2fv(u.u_size, size); gl.uniform2f(u.u_step, px / w, px / h);
    gl.uniform1f(u.u_flipH, flipH); gl.uniform1f(u.u_split, split);
  }
  /* Draw to the visible canvas. off/size place the photo, in device pixels from the top left. */
  draw(edit, { off, size, split = -1, whole = false }) {
    const gl = this.gl, { width, height } = this.canvas;
    this.target(null, width, height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.img) return;
    this.place(this.uniforms(edit, whole), edit, whole, off, size, height, split);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /* Render a w×h window of the finished photo, scaled to `size`, and read it back. */
  read(edit, size, x = 0, y = 0, w = size[0], h = size[1], split = -1) {
    const gl = this.gl, key = w + 'x' + h;
    if (this.targets.key !== key) { if (this.targets.tex) gl.deleteTexture(this.targets.tex); this.targets = { key, tex: this.texture(w, h) }; }
    const u = this.uniforms(edit, false);
    this.place(u, edit, false, [-x, -y], size, 0, split);
    this.target(this.targets.tex, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Uint8ClampedArray(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return new ImageData(px, w, h);
  }
  /* Full-size render, in tiles so it isn't limited by the drawing buffer. */
  async paint(ctx, edit, size, dx, dy, tile = 2048) {
    for (let y = 0; y < size[1]; y += tile) for (let x = 0; x < size[0]; x += tile) {
      const w = Math.min(tile, size[0] - x), h = Math.min(tile, size[1] - y);
      ctx.putImageData(this.read(edit, size, x, y, w, h), dx + x, dy + y);
      await new Promise(r => setTimeout(r));
      if (this.gl.isContextLost()) throw new Error('context-lost');
    }
  }
  /* The colour part of the look as an n³ lattice, red fastest, for a .cube file. */
  lut(edit, n = 33) {
    const gl = this.gl, f = this.floats, tex = this.texture(n * n, n, f ? gl.RGBA32F : gl.RGBA8, gl.NEAREST);
    const u = this.uniforms(edit, false);
    gl.uniform1i(u.u_mode, 1); gl.uniform1f(u.u_dims, n);
    this.target(tex, n * n, n); gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = f ? new Float32Array(n ** 3 * 4) : new Uint8Array(n ** 3 * 4);
    gl.readPixels(0, 0, n * n, n, gl.RGBA, f ? gl.FLOAT : gl.UNSIGNED_BYTE, px);
    gl.deleteTexture(tex);
    const out = [];
    for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
      const i = (g * n * n + b * n + r) * 4;
      out.push([px[i], px[i + 1], px[i + 2]].map(v => f ? v : v / 255));
    }
    return out;
  }
}
globalThis.Engine = Engine;
})();
