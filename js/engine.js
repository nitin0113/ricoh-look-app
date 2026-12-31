/* WebGL2 renderer. One shader does the whole grade, so the preview, the thumbnails, the export
   and the .cube LUT can never disagree about colour. */
(() => {
'use strict';

const VERT = `#version 300 es
void main(){ vec2 p=vec2(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.); gl_Position=vec4(p,0.,1.); }`;

const COMMON = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;
const vec3 LUMA=vec3(.2126,.7152,.0722);
vec3 enc(vec3 c){ c=max(c,0.); return mix(12.92*c, 1.055*pow(c,vec3(1./2.4))-.055, step(.0031308,c)); }
vec3 dec(vec3 c){ c=max(c,0.); return mix(c/12.92, pow((c+.055)/1.055,vec3(2.4)), step(.04045,c)); }
`;

/* A RAW photo is kept as the sensor's own colours, and developed here, for each pixel. Your exposure, white balance,
   highlights and shadows are applied to that light first, where they work as they would have in the camera, and only
   then does the tone curve turn it into a picture (js/raw.js has the same curve). Any other photo passes straight through.
   Each pixel calls expose() once, and then shot() for every colour it reads. */
const SENSOR = `
uniform int u_raw; uniform float u_clip,u_rich; uniform mat3 u_rgb,u_cam; uniform vec3 u_dev,u_bal;
vec3 bal; float gain,top;                         /* what this pixel's light is multiplied by, and how much the curve lifts to reach white */
const float LOW=.712661,RISE=.307163;
vec3 light(vec3 v){ vec3 s=min(v,LOW); return pow(.102*s/(1.-s),vec3(2./3.))*exp((v-s)/RISE); }
/* dev: exposure in stops, highlights, shadows. warm: white balance, as logs of the gains. tone: how light the area around this pixel is,
   so that a whole sky comes down or a whole shadow comes up, and the detail in it stays. */
void expose(vec3 dev,vec3 warm,float tone){
  vec3 g=exp(warm); bal=u_cam*(g/dot(g,LUMA));
  float room=max(0.,log2(u_clip)+max(dev.x,0.)), l=log2(max(light(dec(vec3(tone))).x,1e-6))+dev.x, h=clamp(dev.y,-1.4,1.4), s=clamp(dev.z,-1.4,1.4);
  gain=exp2(dev.x+h*(h<0.?1.6+.5*room:1.)*smoothstep(-3.2,.5+room,l)+s*2.4*(1.-smoothstep(-8.,-2.2,l)));
  float w=u_clip*exp2(max(dev.x,0.)); w*=sqrt(w); w/=w+.102; top=(1./w-1.)/(w*w*w*w);
}
vec3 shot(vec3 v){
  if(u_raw==0) return v;
  vec3 x=max(u_rgb*(bal*light(v)),0.)*gain, p=x*sqrt(x), s=p/(p+.102), q=s*s;
  s=min(s*(1.+top*q*q),1.);
  if(u_rich>1.){ vec3 e=enc(s); float y=dot(e,vec3(.25,.5,.25)); s=dec(clamp(y+(e-y)*u_rich,0.,1.)); }
  return s;
}
`;

/* Small blurred copies of the photo: one for clarity, one of everything for soft glow, and two of
   just the lights for bloom. Glow is blurred in linear light, as glass would scatter it, so a
   lamp spreads much further than a white wall. Values are stored divided by 4 for headroom.
   Picks 4 and 5 build the edge-aware bases behind Depth (a guided filter): brightness and its square,
   then, once those are blurred, the line a*y+b that smooths flat areas and leaves strong edges alone. */
const BLUR = COMMON + SENSOR + `
uniform sampler2D u_tex,u_form; uniform vec2 u_dir; uniform float u_sigma,u_eps; uniform int u_pick,u_lin; uniform vec2 u_res; out vec4 o;
void main(){
  vec2 uv=gl_FragCoord.xy/u_res;
  if(u_pick==1){ o=vec4(enc(texture(u_tex,uv).rgb),1.); return; }
  if(u_pick==4){ float y=dot(enc(texture(u_tex,uv).rgb),LUMA); o=vec4(y,y*y,0.,1.); return; }
  if(u_pick==5){ vec2 m=texture(u_tex,uv).rg; float v=max(m.y-m.x*m.x,0.), a=v/(v+u_eps); o=vec4(a,m.x*(1.-a),0.,1.); return; }
  if(u_raw==1&&(u_pick==2||u_pick==3)){ vec2 n=texture(u_form,uv).rg; expose(u_dev,u_bal,n.x*dot(enc(texture(u_tex,uv).rgb),LUMA)+n.y); }
  if(u_pick==2){ o=vec4(enc(shot(texture(u_tex,uv).rgb)*.25),1.); return; }
  if(u_pick==3){                                  /* clipped whites were brighter than white: give some back */
    vec3 c=shot(texture(u_tex,uv).rgb); float y=dot(c,LUMA);
    o=vec4(enc(c*smoothstep(.35,.8,y)*(1.+2.5*smoothstep(.75,1.,y))*.25),1.); return; }
  vec3 s=vec3(0.); float w=0.; int r=int(ceil(u_sigma*2.5));
  for(int i=-r;i<=r;i++){ float k=exp(-.5*float(i*i)/(u_sigma*u_sigma)); vec3 c=texture(u_tex,uv+u_dir*float(i)).rgb; s+=k*(u_lin==1?dec(c):c); w+=k; }
  o=vec4(u_lin==1?enc(s/w):s/w,1.);
}`;

const GRADE = COMMON + SENSOR + `
uniform sampler2D u_src,u_soft,u_mist,u_near,u_far,u_form,u_mass;
uniform mat3 u_m; uniform vec2 u_off,u_size,u_step; uniform float u_flipH,u_split,u_dims;
uniform int u_mode;
uniform vec3 u_wb,u_filter; uniform float u_ev,u_ct,u_hi,u_sh,u_key,u_black,u_white,u_chan;
uniform float u_sat,u_satSh,u_satHi,u_rot,u_cce,u_ccfx,u_mono,u_strength;
uniform vec2 u_tsh,u_thi; uniform vec3 u_hue[8];
uniform sampler2DArray u_layers; uniform int u_masks,u_show; uniform vec4 u_mg[8],u_mk[8],u_ma[24]; uniform float u_aspect;
uniform vec4 u_tune[3]; uniform int u_tuned,u_curved; uniform float u_vib; uniform sampler2D u_curve; uniform vec2 u_tmi; uniform vec3 u_zone,u_fine;
uniform float u_depth,u_clar,u_sharp,u_vig,u_halo,u_glow,u_bloom,u_spread,u_grain,u_cells;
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
/* How much mask i covers a point. p: the photo coordinate, px: the photo's own colour there, linear. */
float maskAt(int i,vec2 p,vec3 px){
  vec4 g=u_mg[i], k=u_mk[i], s=textureLod(u_layers,vec3(p,float(i)),0.); float w=0.; vec2 q=p*vec2(1.,u_aspect);
  if(k.x==1.){ vec2 d=q-g.xy; float a=cos(k.z), b=sin(k.z); w=1.-smoothstep(1.-k.w,1.,length(vec2(d.x*a+d.y*b,d.y*a-d.x*b)/g.zw)); }
  else if(k.x==2.){ vec2 d=g.zw-g.xy; w=1.-smoothstep(0.,1.,dot(q-g.xy,d)/max(dot(d,d),1e-7)); }
  else if(k.x==3.) w=1.-smoothstep(g.w*.45,g.w,length((toLab(px)-toLab(dec(g.xyz)))*vec3(.5,1.,1.)));
  else if(k.x==4.){ float l=toLab(px).x; w=smoothstep(g.x-g.z,g.x,l)*(1.-smoothstep(g.y,g.y+g.z,l)); }
  else if(k.x==5.) w=s.b;
  w=clamp(w*s.g+s.r,0.,1.);
  return k.y>.5?1.-w:w;
}
/* Exposure, tone, white balance, detail and saturation, for the whole photo or summed over masks.
   A: exposure, contrast, highlights, shadows. B: whites, blacks, warmth, tint. C: saturation, clarity, texture, dehaze.
   b is the blurred photo, which decides what counts as a shadow so detail inside it survives. fine: small detail. */
void adjust(inout vec3 c,inout vec3 b,float fine,vec4 A,vec4 B,vec4 C){
  if(C.w>0.){ float t=max(1.-.62*C.w*clamp(min(b.r,min(b.g,b.b))*1.15,0.,1.),.45); vec3 a=vec3(.92)*(1.-t); c=max((c-a)/t,0.); b=max((b-a)/t,0.); }
  if(C.w<0.){ c=mix(c,vec3(.72),-C.w*.36); b=mix(b,vec3(.72),-C.w*.36); }
  vec3 g=exp(vec3(.26*B.z+.09*B.w,-.18*B.w,-.36*B.z+.09*B.w)); g*=exp2(A.x)/dot(g,LUMA);
  c*=g; b*=g;
  float m=max(g.r,max(g.g,g.b)); const float k=.35;
  if(m>1.){ float T=(m-k)/(1.-k); vec3 t=max((c-k)/(1.-k),0.); c=min(c,vec3(k))+(1.-k)*t*(1.+t/(T*T))/(1.+t); }
  vec3 e=enc(c); float y=dot(e,LUMA), n=min(dot(enc(b),LUMA),1.);
  if(C.y!=0.||C.z!=0.){
    float d=y-n; d/=1.+3.*abs(d);
    float add=d*C.y*(C.y>0.?.55*(1.-pow(abs(2.*min(y,1.)-1.),3.)):.45)+fine*C.z*(C.z>0.?1.3:.85);
    e+=add; y+=add;
  }
  float t=clamp(mix(y,n,.5),0.,1.), r=1.-t;
  float gain=1.+9.48*(t*t*r*A.z*(A.z>0.?.1:.2)+r*r*r*A.w*(A.w>0.?.2:.1))+B.x*.18*t*t;
  e*=gain; e+=B.y*.11*r*r*r*r;
  if(A.y!=0.){ y=clamp(dot(e,LUMA),1e-4,1.); const float p=.46; float s=exp2(A.y*.75), z=y<p?p*pow(y/p,s):1.-(1.-p)*pow((1.-y)/(1.-p),s); e*=mix(1.,z/y,.75); e+=(z-dot(e,LUMA)); }
  c=dec(e);
  if(C.x!=0.){ vec3 l=toLab(c); l.yz*=1.+C.x; c=max(fromLab(l),0.); }
}
/* Depth: model the forms in a photo, with very little halo. The large base says how light an area is, the small one how
   light each shape in it is. What stands out from its surroundings gets lighter, warmer and richer; what falls
   back gets darker and cooler. Fine detail follows, except in flat areas, where it would only be noise.
   t: how light this pixel, its shape and its area are. edge: near 1 on edges, 0 in flat areas. */
vec3 depth(vec3 c,vec3 t,float edge){
  vec3 e=enc(c); float y=dot(e,LUMA);
  float form=t.y-t.z, detail=t.x-t.y, room=1.-pow(abs(2.*clamp(y,0.,1.)-1.),3.);
  float add=u_depth*room*(1.5*form/(1.+3.*abs(form))+1.1*smoothstep(.02,.3,edge)*detail/(1.+4.*abs(detail)));
  float z=clamp(y+add,0.,1.);
  e=mix(e*z/max(y,1e-3),e+(z-y),.3);
  vec3 lab=toLab(dec(max(e,0.))); float s=clamp(form*7.,-1.,1.)*u_depth*room;
  lab.yz*=1.+.22*s+.1*u_depth*room; lab.yz+=s*vec2(.004,.014);
  return max(fromLab(lab),0.);
}
/* Linear RGB in, display-encoded RGB out. */
vec3 grade(vec3 c,vec3 blur,float fine){
  if(u_tuned==1) adjust(c,blur,fine,u_tune[0],u_tune[1],u_tune[2]);
  c*=u_wb*exp2(u_ev);
  /* Roll highlights off when gain pushes them past white. With no gain this is the identity. */
  float m=max(u_wb.r,max(u_wb.g,u_wb.b))*exp2(u_ev); const float k=.35;
  if(m>1.){ float T=(m-k)/(1.-k); vec3 t=max((c-k)/(1.-k),0.); c=min(c,vec3(k))+(1.-k)*t*(1.+t/(T*T))/(1.+t); }
  float own=0.;                                   /* the colour mixer can still lighten or darken each colour in black and white */
  if(u_mono>.5){ vec3 l=toLab(c); own=smoothstep(.01,.09,length(l.yz))*hueTable(mod(degrees(atan(l.z,l.y))+360.,360.)).z*1.6; c=vec3(dot(c,u_filter)); }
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
    C*=1.+u_vib*(1.-smoothstep(.02,.2,C))*(u_vib>0.?1.-.6*smoothstep(20.,40.,h)*(1.-smoothstep(65.,95.,h)):1.);   /* vibrance: dull colours first, skin least */
    C*=u_sat*max(1.+t.y,0.)*(1.+deep*.06*(u_cce*(1.-blue)+u_ccfx*blue));
    C*=mix(u_satSh,1.,smoothstep(.05,.4,L))*mix(1.,u_satHi,smoothstep(.7,1.,L));
    C=C<.2?C:.2+(C-.2)/(1.+(C-.2)*2.5);
    h=radians(h+on*t.x+u_rot);
    lab.yz=C*vec2(cos(h),sin(h));
  } else { lab.yz=vec2(0.); L+=own; }
  lab.yz+=u_tsh*(1.-smoothstep(.05,.6,L))*smoothstep(0.,.12,L)+u_thi*smoothstep(.45,.95,L);
  float low=1.-smoothstep(.2,.55,L), high=smoothstep(.5,.85,L), mid=smoothstep(.12,.42,L)*(1.-smoothstep(.62,.92,L));
  lab.yz+=u_tmi*mid;
  L+=(u_zone.x*low*smoothstep(-.02,.2,L)+u_zone.y*mid+u_zone.z*high*(1.-smoothstep(.85,1.02,L)*step(0.,u_zone.z)));
  lab.x=clamp(L,0.,1.);
  vec3 r=enc(fit(fromLab(lab)));
  if(u_curved==1){ vec3 x=r*(255./256.)+.5/256.; r=vec3(textureLod(u_curve,vec2(x.r,.5),0.).r,textureLod(u_curve,vec2(x.g,.5),0.).g,textureLod(u_curve,vec2(x.b,.5),0.).b); }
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
float look(float tone){ return dot(enc(shot(dec(vec3(tone)))),LUMA); }   /* a grey, as this pixel is developed */
void main(){
  if(u_mode==1){                                  /* LUT lattice: n*n wide, n tall */
    float n=u_dims; vec2 q=floor(gl_FragCoord.xy);
    vec3 s=vec3(mod(q.x,n),q.y,floor(q.x/n))/(n-1.);
    frag=vec4(mix(s,grade(dec(s),dec(s),0.),u_strength),1.); return;
  }
  vec2 fc=gl_FragCoord.xy; if(u_flipH>0.) fc.y=u_flipH-fc.y;
  vec2 o=(fc-u_off)/u_size;
  vec2 uv=(u_m*vec3(o,1.)).xy, gx=u_m[0].xy/u_size.x, gy=u_m[1].xy/u_size.y;   /* exact; dFdx is undefined at the photo's edges and drew a line there */
  if(o.x<0.||o.y<0.||o.x>1.||o.y>1.){ frag=vec4(0.); return; }
  vec3 v=textureGrad(u_src,uv,gx,gy).rgb; if(u_raw==1) expose(vec3(0.),vec3(0.),0.);
  vec3 c=shot(v); float tone=dot(enc(v),LUMA), fine=0., shown=0.; vec4 A=vec4(0.),B=vec4(0.),C=vec4(0.);
  if(o.x<u_split){ frag=vec4(enc(c),1.); return; }
  for(int i=0;i<u_masks;i++){ float w=maskAt(i,uv,c); A+=w*u_ma[i*3]; B+=w*u_ma[i*3+1]; C+=w*u_ma[i*3+2]; if(i==u_show) shown=w; }
  vec2 near=texture(u_form,uv).rg;
  if(u_raw==1){ expose(u_dev+A.xzw,u_bal+vec3(.26*B.z+.09*B.w,-.18*B.w,-.36*B.z+.09*B.w),near.x*tone+near.y); c=shot(v); A.xzw=vec3(0.); B.zw=vec2(0.); }
  vec3 blur=shot(dec(texture(u_soft,uv).rgb));
  if(u_fine.x>0.) fine=dot(enc(c),LUMA)-dot(enc(shot((textureLod(u_src,uv+u_fine.xy,u_fine.z).rgb+textureLod(u_src,uv-u_fine.xy,u_fine.z).rgb+textureLod(u_src,uv+u_fine.xy*vec2(1.,-1.),u_fine.z).rgb+textureLod(u_src,uv-u_fine.xy*vec2(1.,-1.),u_fine.z).rgb)*.25)),LUMA);
  if(A!=vec4(0.)||B!=vec4(0.)||C!=vec4(0.)) adjust(c,blur,fine,A,B,clamp(C,-1.,1.));
  vec3 orig=clamp(enc(c),0.,1.);

  vec3 e=orig;
  if(u_sharp!=0.){
    vec3 a=textureGrad(u_src,uv+vec2(u_step.x,0.),gx,gy).rgb+textureGrad(u_src,uv-vec2(u_step.x,0.),gx,gy).rgb+textureGrad(u_src,uv+vec2(0.,u_step.y),gx,gy).rgb+textureGrad(u_src,uv-vec2(0.,u_step.y),gx,gy).rgb;
    vec3 d=e-enc(shot(a*.25));
    e+= u_sharp>0. ? vec3(clamp(dot(d,LUMA)*u_sharp*.28,-.12,.12)) : d*u_sharp*.17;
  }
  if(u_clar!=0.){
    float l=dot(e,LUMA), d=l-dot(enc(blur),LUMA);
    if(u_clar>0.){ d=d/(1.+3.*abs(d)); e+=d*u_clar*.11*(1.-pow(abs(2.*l-1.),3.)); }
    else e+=d*u_clar*.055;
  }
  c=dec(clamp(e,0.,1.));
  if(u_depth>0.){
    vec2 far=texture(u_mass,uv).rg; float y=dot(enc(c),LUMA);
    c=depth(c,u_raw==1?vec3(look(tone),look(near.x*tone+near.y),look(far.x*tone+far.y)):vec3(y,near.x*y+near.y,far.x*y+far.y),near.x);
  }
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

  vec3 g=grade(c,blur,fine);
  if(u_grain>0.){
    vec2 q=o*u_size/max(u_size.x,u_size.y)*u_cells;
    float n=noise(q,7u)+.7*noise(mat2(.8,-.6,.6,.8)*q*1.9+17.3,23u);
    float l=dot(g,LUMA), fine=clamp(max(u_size.x,u_size.y)/u_cells,.3,1.);
    g+=n*u_grain*fine*(.3+2.8*l*(1.-l));
  }
  g=mix(orig,g,u_strength);
  if(u_show>=0) g=mix(g,vec3(1.,.15,.2)*(.35+.65*dot(g,LUMA)),shown*.62);
  g+=(hash(ivec2(fc),3u)-.5)/255.;                 /* dither, so skies don't band */
  frag=vec4(clamp(g,0.,1.),1.);
}`;

const inverse = ([[a, b, c], [d, e, f], [g, h, i]]) => { const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, k = 1 / (a * A + b * B + c * C); return [[A, c * h - b * i, b * f - c * e], [B, a * i - c * g, c * d - a * f], [C, b * g - a * h, a * e - b * d]].map(r => r.map(v => v * k)); };

class Engine {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) throw new Error('no-webgl2');
    this.canvas = canvas;
    this.maxTex = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 16384);
    this.floats = !!gl.getExtension('EXT_color_buffer_float');
    this.halves = this.floats || !!gl.getExtension('EXT_color_buffer_half_float');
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
  /* A bitmap, or a RAW as raw.js hands it over: sensor colours packed into 32 bits, with smaller copies. */
  setImage(photo) {
    const gl = this.gl, raw = photo.sizes && photo, [w, h] = raw ? raw.sizes[0] : [photo.width, photo.height];
    if (this.img) { for (const t of ['src', 'soft', 'form', 'mass', 'layers']) gl.deleteTexture(this.img[t]); for (const set of this.img.lights.values()) Object.values(set).forEach(t => gl.deleteTexture(t)); }
    const src = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src);
    if (raw) {
      gl.texStorage2D(gl.TEXTURE_2D, raw.sizes.length, gl.RGB9_E5, w, h);
      const strip = 1024;                                 // rows at a time, which needs less memory
      raw.sizes.forEach(([w, h, at], i) => { for (let y = 0; y < h; y += strip) { const n = Math.min(strip, h - y); gl.texSubImage2D(gl.TEXTURE_2D, i, 0, y, w, n, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, raw.data.subarray(at + y * w, at + (y + n) * w)); } });
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, photo);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    this.sampling(gl.LINEAR_MIPMAP_LINEAR);
    this.img = { src, w, h, raw: raw && { clip: raw.clip, rich: raw.rich, rgb: raw.rgb.flat(), cam: inverse(raw.rgb).flat() }, soft: null, form: null, mass: null, lights: new Map(), layers: null, mask: Masks.size(w, h) };
    this.img.soft = this.small(512, 1, 7);
  }
  /* A blurred copy of the photo. Sizes are fractions of the photo, so preview and export glow by the same amount. */
  small(edge, pick, sigma) { const { src, w, h } = this.img, k = edge / Math.max(w, h); return this.blurred(src, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), pick, sigma); }
  /* Everything a drawing needs before it starts. Returns the edit as numbers. */
  prepare(edit) {
    const P = Looks.resolve(edit, !!this.img?.raw); if (!this.img) return P;
    this.gl.activeTexture(this.gl.TEXTURE0); this.bases(edit); this.scatter(P); return P;
  }
  /* The light that Soft glow, Bloom and Halation spread. A RAW's depends on how it is exposed, so the last few are kept. */
  scatter(P) {
    const i = this.img, all = i.lights, key = i.raw ? String([P.dev, P.bal]) : ''; if (!P.glow && !P.bloom && !P.halo) return;
    let set = all.get(key); all.delete(key);
    if (!set) { this.sensor(this.blur, P); set = { mist: this.small(512, 2, 5), near: this.small(512, 3, 5), far: this.small(256, 3, 13) }; }
    all.set(key, set); Object.assign(i, set);
    if (all.size > 3) { const [old, gone] = all.entries().next().value; all.delete(old); Object.values(gone).forEach(t => this.gl.deleteTexture(t)); }
  }
  /* How a RAW is developed, for either program. */
  sensor({ p, u }, P) {
    const gl = this.gl, raw = P.dev && this.img?.raw; gl.useProgram(p); gl.uniform1i(u.u_raw, raw ? 1 : 0); gl.uniform1i(u.u_form, 7); if (!raw) return;
    gl.uniform1f(u.u_clip, raw.clip); gl.uniform1f(u.u_rich, raw.rich); gl.uniformMatrix3fv(u.u_rgb, true, raw.rgb); gl.uniformMatrix3fv(u.u_cam, true, raw.cam); gl.uniform3fv(u.u_dev, P.dev); gl.uniform3fv(u.u_bal, P.bal);
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, this.img.form); gl.activeTexture(gl.TEXTURE0);
  }
  /* What Depth needs, and a RAW's highlights and shadows, made the first time a photo uses it. */
  bases(edit) {
    const i = this.img; if (i.form || !edit.look.depth && !i.raw) return;
    const base = (edge, sigma, eps) => {
      const gl = this.gl, k = Math.min(1, edge / Math.max(i.w, i.h)), w = Math.max(1, Math.round(i.w * k)), h = Math.max(1, Math.round(i.h * k));
      const m = this.blurred(i.src, w, h, 4, sigma), t = this.blurred(m, w, h, 5, sigma, this.halves ? eps : 1e6);
      gl.deleteTexture(m); return t;
    };
    i.form = base(512, 5, .006); i.mass = base(256, 14, .03);
  }
  /* The painted part of mask i: RGBA bytes at mask size, or just a [x, y, w, h] piece of it. */
  setLayer(i, data, [x, y, w, h] = [0, 0, ...this.img.mask]) {
    const gl = this.gl, [W, H] = this.img.mask;
    gl.activeTexture(gl.TEXTURE5);
    if (!this.img.layers) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.img.layers = gl.createTexture());
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, W, H, Masks.MAX);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    } else gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.img.layers);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, W); gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, H); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, i, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (const k of [gl.UNPACK_ROW_LENGTH, gl.UNPACK_IMAGE_HEIGHT, gl.UNPACK_SKIP_PIXELS, gl.UNPACK_SKIP_ROWS]) gl.pixelStorei(k, 0);
    gl.activeTexture(gl.TEXTURE0);
  }
  /* The untouched photo at mask size, for finding things and picking colours. */
  original() {
    const [w, h] = this.img.mask, plain = { cam: 'gr4', look: Looks.fullLook('gr4'), strength: 0, crop: { turn: 0, flip: false, angle: 0, x: 0, y: 0, w: 1, h: 1 } };
    return { data: this.read(plain, [w, h], 0, 0, w, h, 2).data, w, h };
  }
  /* Tone curves as a 256-step table, kept until they change. */
  curves(c) {
    const gl = this.gl, key = JSON.stringify(c);
    gl.activeTexture(gl.TEXTURE6);
    if (!this.curveTex) { this.curveTex = this.texture(256, 1, gl.RGBA16F); }
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    if (key !== this.curveKey) {
      const f = ['rgb', 'r', 'g', 'b'].map(k => Looks.spline(c[k])), d = new Float32Array(1024);
      for (let i = 0; i < 256; i++) { const y = f[0](i / 255); d.set([f[1](y), f[2](y), f[3](y), 1], i * 4); }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.FLOAT, d); this.curveKey = key;
    }
    gl.activeTexture(gl.TEXTURE0);
  }
  blurred(src, w, h, pick, sigma, eps = 0) {
    const gl = this.gl, { p, u } = this.blur, fmt = (pick > 3 || pick === 1 && this.img.raw) && this.halves ? gl.RGBA16F : gl.RGBA8, a = this.texture(w, h, fmt), b = this.texture(w, h, fmt);
    gl.useProgram(p); gl.uniform1i(u.u_tex, 0); gl.uniform2f(u.u_res, w, h); gl.uniform1f(u.u_sigma, sigma); gl.uniform1i(u.u_lin, pick > 1 && pick < 4 ? 1 : 0); gl.uniform1f(u.u_eps, eps);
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

  uniforms(edit, whole, P) {
    const gl = this.gl, { u } = this.grade;
    this.sensor(this.grade, P);
    ['src', 'soft', 'mist', 'near', 'far'].forEach((k, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.img && this.img[k]); gl.uniform1i(u['u_' + k], i);
    });
    ['form', 'mass'].forEach((k, i) => { gl.activeTexture(gl.TEXTURE7 + i); gl.bindTexture(gl.TEXTURE_2D, this.img && this.img[k]); gl.uniform1i(u['u_' + k], 7 + i); });
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.u_mode, 0);
    gl.uniform3fv(u.u_wb, P.wb); gl.uniform3fv(u.u_filter, P.filter); gl.uniform3fv(u.u_hue, P.hue);
    gl.uniform2fv(u.u_tsh, P.tsh); gl.uniform2fv(u.u_thi, P.thi);
    for (const k of ['ev', 'ct', 'hi', 'sh', 'key', 'black', 'white', 'chan', 'sat', 'satSh', 'satHi', 'rot', 'cce', 'ccfx', 'mono', 'strength', 'depth', 'clar', 'sharp', 'vig', 'halo', 'glow', 'bloom', 'spread', 'grain', 'cells'])
      gl.uniform1f(u['u_' + k], P[k]);
    const t = P.tune; gl.uniform4fv(u.u_tune, t); gl.uniform1i(u.u_tuned, t.some(Boolean) ? 1 : 0); gl.uniform1f(u.u_vib, P.vib);
    gl.uniform2fv(u.u_tmi, P.tmi); gl.uniform3fv(u.u_zone, P.zone);
    this.curves(P.curve); gl.uniform1i(u.u_curve, 6); gl.uniform1i(u.u_curved, Object.keys(P.curve).length ? 1 : 0);
    const list = this.img && this.img.layers && edit.masks || [], M = Masks.pack(list, this.img ? this.img.h / this.img.w : 1, edit.strength / 100);
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.img && this.img.layers); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.u_layers, 5); gl.uniform1i(u.u_masks, M.n); gl.uniform1i(u.u_show, -1); gl.uniform4fv(u.u_mg, M.g); gl.uniform4fv(u.u_mk, M.k); gl.uniform4fv(u.u_ma, M.a);
    if (this.img) {
      const { w, h } = this.img, long = Math.max(w, h), detail = t[10] || list.some(m => m.on && m.adj.tex);
      gl.uniform1f(u.u_aspect, h / w); gl.uniform3f(u.u_fine, detail ? .8 / 1400 * long / w : 0, .8 / 1400 * long / h, Math.max(0, Math.log2(long / 1400)));
    }
    if (this.img) gl.uniformMatrix3fv(u.u_m, false, this.matrix(edit.crop, whole));
    return u;
  }
  place(u, edit, whole, off, size, flipH, split) {
    const gl = this.gl, [ow] = this.outSize(edit.crop, whole), { w, h } = this.img, px = Math.max(1, ow / size[0]);
    gl.uniform2fv(u.u_off, off); gl.uniform2fv(u.u_size, size); gl.uniform2f(u.u_step, px / w, px / h);
    gl.uniform1f(u.u_flipH, flipH); gl.uniform1f(u.u_split, split);
  }
  /* Draw to the visible canvas. off/size place the photo, in device pixels from the top left. */
  draw(edit, { off, size, split = -1, whole = false, show = -1 }) {
    const P = this.prepare(edit), gl = this.gl, { width, height } = this.canvas;
    this.target(null, width, height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.img) return;
    const u = this.uniforms(edit, whole, P);
    this.place(u, edit, whole, off, size, height, split); gl.uniform1i(u.u_show, show);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /* Render a w×h window of the finished photo, scaled to `size`, and read it back. */
  read(edit, size, x = 0, y = 0, w = size[0], h = size[1], split = -1) {
    const P = this.prepare(edit), gl = this.gl, key = w + 'x' + h;
    if (this.targets.key !== key) { if (this.targets.tex) gl.deleteTexture(this.targets.tex); this.targets = { key, tex: this.texture(w, h) }; }
    const u = this.uniforms(edit, false, P);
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
    const P = Looks.resolve(edit), u = this.uniforms(edit, false, P);
    gl.uniform1i(u.u_mode, 1); gl.uniform1f(u.u_dims, n);
    const t = Float32Array.from(P.tune); t[11] = 0; gl.uniform4fv(u.u_tune, t);   // dehaze depends on the photo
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
