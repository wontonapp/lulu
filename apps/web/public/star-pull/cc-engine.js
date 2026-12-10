// cc-engine.js — Shared Capsule Club 3D Colorfigures Toon Engine, WebGL2 MRT Ink Pipeline, Anime VFX & Toy Sprite Loader
import * as THREE from 'three';

export const INK = '#3d2470';
export const INK_COL = new THREE.Color(INK);
export const LIGHT = new THREE.Vector3(0.54, 0.78, 0.60).normalize();
export const holoTime = { value: 0 };

export const TIERS = [null,
  { id: 1, tag: '1★ COMMON',     cap: '#68c3ff', capShade: '#488ed6', tagBg: '#99d6ff', main: '#68c3ff', core: '#e8f8ff',
    fx: ['#68c3ff','#aee3ff','#e6f6ff','#ffffff'], smoke: ['#9ed8ff','#d9f1ff','#ffffff'] },
  { id: 2, tag: '2★ UNCOMMON',   cap: '#5ce09e', capShade: '#37a86f', tagBg: '#82f2b8', main: '#5ce09e', core: '#e6fff2',
    fx: ['#5ce09e','#adffd5','#ffe878','#ffffff'], smoke: ['#87f0ba','#d6ffea','#ffffff'] },
  { id: 3, tag: '3★ RARE',       cap: '#b07aff', capShade: '#7844cc', tagBg: '#c59cff', main: '#b07aff', core: '#f3e8ff',
    fx: ['#b07aff','#ddc2ff','#ff9ae8','#ffffff'], smoke: ['#c79eff','#eadbff','#ffffff'] },
  { id: 4, tag: '4★ SUPER RARE', cap: '#ff5268', capShade: '#bd243c', tagBg: '#ff7a8c', main: '#ff5268', core: '#fff1c2',
    fx: ['#ff5268','#ff99a8','#ffbe55','#fff0b3','#ffffff'], smoke: ['#ff7588','#ffb494','#ffe8a6','#ffffff'] },
  { id: 5, tag: '5★ MYTHICAL',   cap: 'holo',    capShade: '#a3aed6', tagBg: 'holo',    main: '#dce8ff', core: '#ffffff',
    fx: ['#eef4ff','#a6e4ff','#ffb8ee','#b5ffd8','#fff0a6','#cfb5ff','#ffffff'], smoke: ['#e8efff','#c2ecff','#ffd4f4','#fff5c4','#ffffff'] },
];

const TOON_VERT = /* glsl */`
  out vec3 vN; out vec2 vUv; out vec3 vLocal; out vec3 vViewDir; out float vLinZ;
  void main(){
    vUv = uv; vLocal = position;
    vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mv.xyz);
    vLinZ = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const TOON_FRAG = /* glsl */`
  precision highp float;
  uniform vec3 color, shade, deepShade, hiColor, light, ink;
  uniform float hiThresh, directShade, partId, strokeScale, seamWidth, flatFill, holo, uTime, boxLineW;
  uniform vec4 boxEdge;
  uniform vec3 cylRim;
  in vec3 vN, vLocal, vViewDir; in vec2 vUv; in float vLinZ;
  layout(location = 0) out vec4 gColor;
  layout(location = 1) out vec4 gNormDepth;
  layout(location = 2) out vec4 gMeta;

  float sdRoundRect2D(vec2 p, vec2 b, float r){
    vec2 q = abs(p) - (b - vec2(r));
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  vec3 holoSpectrum(float t){
    float k = fract(t) * 6.0;
    vec3 c0 = vec3(0.40, 0.84, 1.00), c1 = vec3(0.98, 0.48, 0.88), c2 = vec3(1.00, 0.88, 0.42);
    vec3 c3 = vec3(0.45, 0.96, 0.72), c4 = vec3(0.66, 0.56, 1.00), c5 = vec3(0.86, 0.92, 1.00);
    if (k < 1.0) return mix(c0, c1, smoothstep(0.0, 1.0, k));
    if (k < 2.0) return mix(c1, c2, smoothstep(0.0, 1.0, k - 1.0));
    if (k < 3.0) return mix(c2, c3, smoothstep(0.0, 1.0, k - 2.0));
    if (k < 4.0) return mix(c3, c4, smoothstep(0.0, 1.0, k - 3.0));
    if (k < 5.0) return mix(c4, c5, smoothstep(0.0, 1.0, k - 4.0));
    return mix(c5, c0, smoothstep(0.0, 1.0, k - 5.0));
  }
  void main(){
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    vec3 c = color;
    if (holo > 0.5){
      vec3 v = normalize(vViewDir);
      float ndl = dot(n, light);
      float fwL = max(fwidth(ndl), 0.015);
      c = mix(vec3(0.46, 0.50, 0.68), vec3(0.84, 0.89, 0.98), smoothstep(0.02 - fwL, 0.02 + fwL, ndl));
      float fres = 1.0 - clamp(dot(n, v), 0.0, 1.0);
      float diag = dot(n, normalize(vec3(0.62, 0.74, 0.26)));
      vec3 irid = holoSpectrum(diag * 0.95 + fres * 0.85 - uTime * 0.34);
      float wave = sin(diag * 7.2 + fres * 3.8 - uTime * 2.6);
      float fwW = max(fwidth(wave), 0.04);
      float holoMix = clamp(smoothstep(-0.18 - fwW, -0.18 + fwW, wave) * 0.65 + smoothstep(0.32, 0.82, fres) * 0.44, 0.0, 0.84);
      c = mix(c, irid, holoMix);
      float sp = dot(n, normalize(light + v));
      float fwS = max(fwidth(sp), 0.015);
      c = mix(c, vec3(1.0), smoothstep(0.92 - fwS, 0.92 + fwS, sp) * 0.92);
      if (!gl_FrontFacing) c *= 0.72;
    } else if (flatFill < 0.5){
      float ndl = dot(n, light);
      float band = max(max(fwidth(ndl), 0.014), 0.042);
      if (directShade > 0.5){
        float litHi = smoothstep(0.04 - band, 0.04 + band, ndl);
        float litLo = smoothstep(-0.56 - band, -0.56 + band, ndl);
        c = mix(deepShade, mix(shade, color, litHi), litLo);
        if (hiThresh < 1.0) c = mix(c, hiColor, smoothstep(hiThresh - band, hiThresh + band, ndl) * 0.62);
      } else {
        float litHi = smoothstep(0.12 - band, 0.12 + band, ndl);
        float litLo = smoothstep(-0.36 - band, -0.36 + band, ndl);
        c = mix(color * deepShade, mix(color * shade, color, litHi), litLo);
      }
      if (!gl_FrontFacing) c *= 0.78;
    }
    if (seamWidth > 0.0){
      float ay = abs(vLocal.y);
      float fwY = max(fwidth(ay), 1e-4);
      float hw = max(seamWidth, fwY * 0.95);
      c = mix(c, ink, 1.0 - smoothstep(hw - fwY * 0.75, hw + fwY * 0.75, ay));
    }
    if (boxEdge.x > 0.0 && boxLineW > 0.0){
      float sd = sdRoundRect2D(vLocal.xy, boxEdge.xy, boxEdge.w);
      float fwB = max(fwidth(sd), 1e-5);
      c = mix(c, ink, 1.0 - smoothstep(boxLineW - 0.65, boxLineW + 0.65, abs(sd - boxEdge.z) / fwB));
    }
    if (cylRim.x > 0.0 && cylRim.z > 0.0){
      float ry = cylRim.y < 0.0 ? (abs(vLocal.y) - abs(cylRim.y)) : (vLocal.y - cylRim.y);
      float dRim = length(vec2(length(vLocal.xz) - cylRim.x, ry));
      float fwR = max(fwidth(dRim), 0.0025);
      c = mix(c, ink, 1.0 - smoothstep(cylRim.z - 0.70, cylRim.z + 0.70, dRim / fwR));
    }
    gColor = vec4(c, 1.0);
    gNormDepth = vec4(n, vLinZ);
    gMeta = vec4(partId, 0.0, strokeScale, 0.0);
  }
`;

let _pid = 1;
export const nextPid = () => _pid++;

export function toonMat({
  color = '#ffffff', shade = '#c4b7ec', deepShade = '#7e6db8', hiColor = '#ffffff', hiThresh = 2.0,
  directShade = false, partId = nextPid(), strokeScale = 1.0, seamWidth = 0.0, flatFill = false,
  holo = false, boxEdge = null, boxLineW = 0.0, cylRim = null, side = THREE.DoubleSide,
} = {}){
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      color: { value: new THREE.Color(color) },
      shade: { value: new THREE.Color(shade) },
      deepShade: { value: new THREE.Color(deepShade) },
      hiColor: { value: new THREE.Color(hiColor) },
      hiThresh: { value: hiThresh },
      directShade: { value: directShade ? 1.0 : 0.0 },
      light: { value: LIGHT },
      ink: { value: INK_COL },
      partId: { value: partId },
      strokeScale: { value: strokeScale },
      seamWidth: { value: seamWidth },
      flatFill: { value: flatFill ? 1.0 : 0.0 },
      holo: { value: holo ? 1.0 : 0.0 },
      uTime: holoTime,
      boxEdge: { value: boxEdge ? new THREE.Vector4(...boxEdge) : new THREE.Vector4(0,0,0,0) },
      boxLineW: { value: boxLineW },
      cylRim: { value: cylRim ? new THREE.Vector3(...cylRim) : new THREE.Vector3(0,0,0) },
    },
    vertexShader: TOON_VERT,
    fragmentShader: TOON_FRAG,
    side,
  });
}

const FULL_VERT = /* glsl */`
  out vec2 vUv;
  void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const EDGE_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D tNormDepth, tMeta;
  uniform vec2 uRes;
  uniform float uCreaseCos, uDepthThresh, uCreaseStep;
  in vec2 vUv; out vec4 fragColor;
  void main(){
    ivec2 iMax = ivec2(uRes) - 1;
    ivec2 ic = clamp(ivec2(gl_FragCoord.xy), ivec2(0), iMax);
    vec4 m0 = texelFetch(tMeta, ic, 0);
    float id0 = m0.r;
    if (id0 < 0.5){ fragColor = vec4(0.0); return; }
    vec4 nd0 = texelFetch(tNormDepth, ic, 0);
    vec3 n0 = normalize(nd0.rgb);
    float z0 = nd0.a;
    float facing = max(abs(n0.z), 0.24);
    float partEdge = 0.0;
    const ivec2 offs[8] = ivec2[8](
      ivec2(1,0), ivec2(-1,0), ivec2(0,1), ivec2(0,-1),
      ivec2(1,1), ivec2(-1,1), ivec2(1,-1), ivec2(-1,-1)
    );
    bool checkDepth = uDepthThresh < 50.0;
    float dLimit = uDepthThresh / facing;
    for (int i = 0; i < 8; i++){
      ivec2 q = clamp(ic + offs[i], ivec2(0), iMax);
      float idN = texelFetch(tMeta, q, 0).r;
      if (idN < 0.5) continue;
      if (abs(id0 - idN) > 0.5){
        float zN = texelFetch(tNormDepth, q, 0).a;
        if (z0 < zN - 1e-4 || (abs(z0 - zN) <= 1e-4 && id0 > idN)){
          partEdge = 1.0;
          break;
        }
      } else if (checkDepth && i < 4){
        // Opt-in self-occlusion depth jump (4-cardinal captures all continuous 3D occlusion edges at half the bandwidth)
        float zN = texelFetch(tNormDepth, q, 0).a;
        if ((zN - z0) > dLimit){
          partEdge = 1.0;
          break;
        }
      }
    }
    if (uCreaseCos > -1.0 && partEdge < 0.5 && facing > 0.28){
      // Opt-in 1-texel asymmetric surface-crease detector (strictly lights 1 side of any geometric fold/edge!)
      int stepI = max(1, int(floor(uCreaseStep + 0.5)));
      for (int k = 0; k < 4; k++){
        ivec2 qc = clamp(ic + offs[k] * stepI, ivec2(0), iMax);
        if (abs(texelFetch(tMeta, qc, 0).r - id0) < 0.5){
          vec4 ndC = texelFetch(tNormDepth, qc, 0);
          if (abs(ndC.a - z0) < 0.16){
            vec3 nC = normalize(ndC.rgb);
            if (dot(n0, nC) < uCreaseCos){
              bool win = (n0.z > nC.z + 0.015)
                || (abs(n0.z - nC.z) <= 0.015 && (n0.y > nC.y + 0.015
                || (abs(n0.y - nC.y) <= 0.015 && n0.x > nC.x)));
              if (win){ partEdge = 1.0; break; }
            }
          }
        }
      }
    }
    fragColor = vec4(1.0, partEdge, 0.0, m0.b);
  }
`;

const BLUR_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D tSrc;
  uniform vec2 uDir;
  uniform float uSilW[7];
  uniform float uPartW[6];
  uniform int uSilR;
  uniform float uSharpInner;
  in vec2 vUv; out vec4 fragColor;
  void main(){
    vec4 s0 = texture(tSrc, vUv);
    float covS = s0.r * uSilW[0];
    float partS = uSharpInner > 0.5 ? s0.g : (s0.g * uPartW[0]);
    float maxSc = s0.a;
    for (int k = 1; k <= 6; k++){
      if (k > uSilR) break;
      vec2 off = uDir * float(k);
      vec4 sP = texture(tSrc, vUv + off);
      vec4 sN = texture(tSrc, vUv - off);
      covS += (sP.r + sN.r) * uSilW[k];
      if (uSharpInner > 0.5){
        if (k <= 2){
          partS = max(partS, max(sP.g, sN.g));
          maxSc = max(maxSc, max(sP.a, sN.a));
        } else if (k <= 4){
          maxSc = max(maxSc, max(sP.a, sN.a));
        }
      } else if (k <= 5){
        partS += (sP.g + sN.g) * uPartW[k];
        maxSc = max(maxSc, max(sP.a, sN.a));
      }
    }
    fragColor = vec4(covS, partS, 0.0, maxSc);
  }
`;

const RESOLVE_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D tColor, tNormDepth, tSmooth, tEdge;
  uniform vec2 uRes;
  uniform float uSS, uSilSigma, uOuterOut, uOuterIn, uPartLevel, uNear, uFar, uOpacity, uSharpInner, uInnerW;
  uniform int uInnerTap;
  uniform vec3 uInk;
  in vec2 vUv; out vec4 fragColor;

  vec3 linearToSRGB(vec3 c){
    c = max(c, vec3(0.0));
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }
  float linToFragDepth(float z){
    float ndc = ((uFar + uNear) * z - 2.0 * uFar * uNear) / ((uFar - uNear) * z);
    return clamp(ndc * 0.5 + 0.5, 0.0, 1.0);
  }
  float erfinv(float x){
    x = clamp(x, -0.9994, 0.9994);
    float a = 0.147, ln = log(1.0 - x * x), t = 2.0 / (3.14159265 * a) + 0.5 * ln;
    return sign(x) * sqrt(max(0.0, sqrt(t * t - ln / a) - t));
  }
  vec3 sampleColor(vec2 uv){
    vec4 cs = texture(tColor, uv);
    return (cs.a > 0.02) ? (cs.rgb / cs.a) : uInk;
  }
  float evalInner(vec2 uv, vec4 sm, vec2 tx, float scale){
    if (sm.g <= 0.008) return 0.0;
    if (uSharpInner > 0.5){
      // Exact sub-pixel segment-bridged Euclidean distance stroke (zero corner bloat AND zero staircase beads!)
      vec2 pTex = uv * uRes - 0.5;
      ivec2 ic = ivec2(floor(pTex + 0.5));
      vec2 frac = pTex - vec2(ic);
      ivec2 iMax = ivec2(uRes) - 1;
      float d2_1 = 999.0, d2_2 = 999.0;
      vec2 p1 = vec2(99.0), p2 = vec2(99.0);
      if (uInnerTap <= 1){
        for (int dy = -1; dy <= 1; dy++){
          for (int dx = -1; dx <= 1; dx++){
            ivec2 q = clamp(ic + ivec2(dx, dy), ivec2(0), iMax);
            if (texelFetch(tEdge, q, 0).g > 0.5){
              vec2 d = vec2(float(dx), float(dy)) - frac;
              float d2 = dot(d, d);
              if (d2 < d2_1){ d2_2 = d2_1; p2 = p1; d2_1 = d2; p1 = d; }
              else if (d2 < d2_2){ d2_2 = d2; p2 = d; }
            }
          }
        }
      } else {
        for (int dy = -2; dy <= 2; dy++){
          for (int dx = -2; dx <= 2; dx++){
            ivec2 q = clamp(ic + ivec2(dx, dy), ivec2(0), iMax);
            if (texelFetch(tEdge, q, 0).g > 0.5){
              vec2 d = vec2(float(dx), float(dy)) - frac;
              float d2 = dot(d, d);
              if (d2 < d2_1){ d2_2 = d2_1; p2 = p1; d2_1 = d2; p1 = d; }
              else if (d2 < d2_2){ d2_2 = d2; p2 = d; }
            }
          }
        }
      }
      float d2Min = d2_1;
      if (d2_2 < 900.0){
        vec2 ab = p2 - p1;
        float ab2 = dot(ab, ab);
        if (ab2 > 0.01 && ab2 <= 2.25){
          float h = clamp(-dot(p1, ab) / ab2, 0.0, 1.0);
          vec2 cp = p1 + ab * h;
          d2Min = min(d2Min, dot(cp, cp));
        }
      }
      float rCss = (uInnerW * 0.5) * clamp(scale, 0.72, 1.08);
      float dCss = sqrt(d2Min) / uSS;
      float aaI = 0.56 / uSS;
      return 1.0 - smoothstep(rCss - aaI, rCss + aaI, dCss);
    }
    float pC = sm.g;
    float pL = texture(tSmooth, uv + vec2(-tx.x, 0)).g, pR = texture(tSmooth, uv + vec2(tx.x, 0)).g;
    float pD = texture(tSmooth, uv + vec2(0, -tx.y)).g, pU = texture(tSmooth, uv + vec2(0, tx.y)).g;
    float gP = max(length(vec2(pR - pL, pU - pD)) * 0.5, 0.025);
    float pLvl = mix(uPartLevel * 1.36, uPartLevel * 0.90, clamp((scale - 0.65) / 0.45, 0.0, 1.0));
    return smoothstep(-0.55, 0.55, (pC - pLvl) / gP);
  }
  void main(){
    vec4 sm = texture(tSmooth, vUv);
    float cov = sm.r;
    if (cov < 0.0006) discard;
    if (cov >= 0.985 && sm.g <= 0.008){
      float z0 = texture(tNormDepth, vUv).a;
      vec3 col = (z0 > 0.001) ? sampleColor(vUv) : uInk;
      gl_FragDepth = linToFragDepth(z0 > 0.001 ? z0 : uFar);
      fragColor = vec4(linearToSRGB(col), uOpacity);
      return;
    }
    vec2 tx = 1.0 / uRes;
    float scale = max(sm.a, 0.55);
    if (cov >= 0.985){
      float z0 = texture(tNormDepth, vUv).a;
      float covInt = evalInner(vUv, sm, tx, scale);
      vec3 baseCol = (z0 > 0.001) ? sampleColor(vUv) : uInk;
      gl_FragDepth = linToFragDepth(z0 > 0.001 ? z0 : uFar);
      fragColor = vec4(linearToSRGB(mix(baseCol, uInk, covInt)), uOpacity);
      return;
    }
    float sdTex = 1.41421356 * uSilSigma * erfinv(2.0 * cov - 1.0);
    float sdCss = sdTex / uSS;
    float aa = 0.50 / uSS;
    float rOut = uOuterOut * scale;
    float rIn = max(uOuterIn * scale, aa + 0.02);
    float alphaOut = smoothstep(-rOut - aa, -rOut + aa, sdCss);
    if (cov < 0.5){
      if (alphaOut < 0.004) discard;
      float outLinZ = uFar;
      vec2 g = vec2(texture(tSmooth, vUv + vec2(tx.x,0)).r - texture(tSmooth, vUv - vec2(tx.x,0)).r,
                    texture(tSmooth, vUv + vec2(0,tx.y)).r - texture(tSmooth, vUv - vec2(0,tx.y)).r);
      float gl = length(g);
      if (gl > 1e-5){
        float nz = texture(tNormDepth, vUv + (g / gl) * (-sdTex + 1.2) * tx).a;
        if (nz > 0.001) outLinZ = nz;
      }
      gl_FragDepth = linToFragDepth(outLinZ);
      fragColor = vec4(linearToSRGB(uInk), alphaOut * uOpacity);
      return;
    }
    float covOut = alphaOut * smoothstep(rIn + aa, rIn - aa, sdCss);
    float z0 = texture(tNormDepth, vUv).a;
    float covInt = evalInner(vUv, sm, tx, scale);
    vec3 baseCol = (z0 > 0.001) ? sampleColor(vUv) : uInk;
    gl_FragDepth = linToFragDepth(z0 > 0.001 ? z0 : uFar);
    fragColor = vec4(linearToSRGB(mix(baseCol, uInk, max(covOut, covInt))), uOpacity);
  }
`;

function buildGaussWeights(sigma, maxR, len){
  const w = new Float32Array(len);
  const inv = 0.5 / Math.max(1e-4, sigma * sigma);
  let sum = 1.0;
  w[0] = 1.0;
  for (let k = 1; k <= maxR; k++){
    const v = Math.exp(-k * k * inv);
    w[k] = v;
    sum += 2.0 * v;
  }
  for (let k = 0; k <= maxR; k++) w[k] /= sum;
  return w;
}

const _scPt = new THREE.Vector3();

/* ---------------- compact grid-embed mode (?grid=1) ---------------- */
export const isGridMode = typeof location !== 'undefined' && new URLSearchParams(location.search).get('grid') === '1';
if (isGridMode && typeof document !== 'undefined'){
  document.documentElement.classList.add('grid-mode');
  const st = document.createElement('style');
  st.textContent = `
    html.grid-mode .hint{ display:none !important; }
    html.grid-mode .dock, html.grid-mode .hud{ bottom:18px !important; gap:9px !important; }
    html.grid-mode .pill{ font-size:13px !important; padding:7px 16px !important; border-width:2.3px !important; box-shadow:0 3px 0 var(--ink) !important; gap:8px !important; }
    html.grid-mode .chip, html.grid-mode .btn{ font-size:12.5px !important; padding:6px 13px !important; border-width:2px !important; box-shadow:0 2.5px 0 var(--ink) !important; gap:6px !important; }
    html.grid-mode .controls{ gap:8px !important; flex-wrap:wrap !important; padding:0 16px !important; }
    html.grid-mode .controls .btn[data-slot]{ display:none !important; }
    html.grid-mode body.in-frame .trigger-wrap:not(.closed), html.grid-mode .trigger-wrap:not(.closed){ top:16px !important; }
    html.grid-mode .trigger-btn{ font-size:14.5px !important; padding:8px 16px !important; border-width:2.5px !important; box-shadow:0 4px 0 var(--ink), inset 0 -3px 0 #ede2d0 !important; gap:8px !important; }
    html.grid-mode .demo-shelf{ left:16px !important; top:43% !important; transform:translateY(-50%) !important; flex-direction:column !important; gap:10px !important; }
    html.grid-mode .shelf-label{ font-size:10px !important; padding:3px 9px !important; }
    html.grid-mode .file-slot{ width:96px !important; height:102px !important; }
    html.grid-mode .drag-file{ width:94px !important; height:100px !important; padding:6px 5px 5px !important; border-radius:15px !important; }
    html.grid-mode .df-icon{ width:46px !important; height:46px !important; }
    html.grid-mode .df-icon img{ width:40px !important; height:40px !important; }
    html.grid-mode .df-name{ font-size:9.5px !important; max-width:86px !important; }
    @media (max-width:560px){
      html.grid-mode .dock, html.grid-mode .hud{ bottom:12px !important; gap:6px !important; }
      html.grid-mode .pill{ font-size:11.5px !important; padding:5px 12px !important; }
      html.grid-mode .chip, html.grid-mode .btn{ font-size:11px !important; padding:4.5px 9.5px !important; gap:4px !important; }
      html.grid-mode .controls{ gap:5px !important; padding:0 10px !important; }
      html.grid-mode .demo-shelf{ left:10px !important; gap:7px !important; }
      html.grid-mode .file-slot{ width:82px !important; height:88px !important; }
      html.grid-mode .drag-file{ width:80px !important; height:86px !important; }
      html.grid-mode .df-icon{ width:40px !important; height:40px !important; }
      html.grid-mode .df-icon img{ width:34px !important; height:34px !important; }
      html.grid-mode .df-name{ font-size:8.5px !important; max-width:74px !important; }
    }
    @media (max-width:440px){
      html.grid-mode .demo-shelf{ left:8px !important; }
      html.grid-mode .shelf-label{ display:none !important; }
      html.grid-mode .file-slot{ width:72px !important; height:80px !important; }
      html.grid-mode .drag-file{ width:70px !important; height:78px !important; }
      html.grid-mode .df-icon{ width:36px !important; height:36px !important; }
      html.grid-mode .df-icon img{ width:30px !important; height:30px !important; }
    }
  `;
  document.head.appendChild(st);
}

export class InkPipeline {
  constructor(renderer, opts = {}){
    this.renderer = renderer;
    const rawSS = opts.ss || 1.6;
    const rawMax = opts.maxDimPx || 1680;
    const rawSil = opts.silSigma ?? 1.85;
    this.ss = isGridMode ? Math.min(rawSS, 1.35) : rawSS;
    this.maxDimPx = isGridMode ? Math.min(rawMax, 960) : rawMax;
    this.silSigma = isGridMode ? Math.min(rawSil, 1.55) : rawSil;
    this.partSigma = isGridMode ? Math.min(opts.partSigma ?? 1.25, 1.22) : (opts.partSigma ?? 1.25);
    this.sharpInner = !!opts.sharpInner;
    this.innerW = opts.innerW ?? 1.25;
    this.scissorEnabled = opts.scissor !== false;
    this.opacity = 1;
    this.cssW = 2; this.cssH = 2; this.w = 2; this.h = 2;
    this._prevSc = null;
    this._needsFullClear = true;

    this.mrt = new THREE.WebGLRenderTarget(2, 2, {
      count: 3, type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true
    });
    // Bilinear-filter color attachment only (with premultiplied unpremultiply in resolve -> silky smooth AA, zero black bleed!)
    this.mrt.textures[0].minFilter = THREE.LinearFilter;
    this.mrt.textures[0].magFilter = THREE.LinearFilter;
    this.edgeRT = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false
    });
    const smOpts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
    this.blurHRT = new THREE.WebGLRenderTarget(2, 2, smOpts);
    this.smoothRT = new THREE.WebGLRenderTarget(2, 2, smOpts);

    const qGeo = new THREE.BufferGeometry();
    qGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1,-1,0, 3,-1,0, -1,3,0]), 3));
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.edgeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tNormDepth: { value: this.mrt.textures[1] },
        tMeta: { value: this.mrt.textures[2] },
        uRes: { value: new THREE.Vector2(2,2) },
        uCreaseCos: { value: opts.creaseCos ?? -2.0 },
        uDepthThresh: { value: opts.depthThresh ?? 999.0 },
        uCreaseStep: { value: opts.creaseStep ?? 2.0 },
      },
      vertexShader: FULL_VERT, fragmentShader: EDGE_FRAG, depthTest: false, depthWrite: false,
    });
    this.edgeScene = new THREE.Scene(); this.edgeScene.add(new THREE.Mesh(qGeo, this.edgeMat));

    const silR = this.silSigma <= 1.85 ? 5 : 6;
    const silW = buildGaussWeights(this.silSigma, silR, 7);
    const partW = buildGaussWeights(this.partSigma, 5, 6);
    this.blurMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tSrc: { value: this.edgeRT.texture },
        uDir: { value: new THREE.Vector2(0.5, 0) },
        uSilW: { value: silW },
        uPartW: { value: partW },
        uSilR: { value: silR },
        uSharpInner: { value: this.sharpInner ? 1.0 : 0.0 },
      },
      vertexShader: FULL_VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false,
    });
    this.blurScene = new THREE.Scene(); this.blurScene.add(new THREE.Mesh(qGeo, this.blurMat));

    this.resolveMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tColor: { value: this.mrt.textures[0] }, tNormDepth: { value: this.mrt.textures[1] }, tSmooth: { value: this.smoothRT.texture },
        tEdge: { value: this.edgeRT.texture },
        uRes: { value: new THREE.Vector2(2,2) }, uSS: { value: this.ss }, uInk: { value: INK_COL },
        uSilSigma: { value: this.silSigma }, uOuterOut: { value: opts.outerOut ?? 2.35 }, uOuterIn: { value: opts.outerIn ?? 0.65 },
        uPartLevel: { value: opts.partLevel ?? 0.115 }, uNear: { value: 0.1 }, uFar: { value: 100 }, uOpacity: { value: 1 },
        uSharpInner: { value: this.sharpInner ? 1.0 : 0.0 },
        uInnerW: { value: this.innerW },
        uInnerTap: { value: 1 },
      },
      vertexShader: FULL_VERT, fragmentShader: RESOLVE_FRAG, transparent: true, depthTest: false, depthWrite: true,
    });
    this.resolveScene = new THREE.Scene(); this.resolveScene.add(new THREE.Mesh(qGeo, this.resolveMat));
  }
  resize(cssW, cssH){
    const w0 = Math.max(1, cssW), h0 = Math.max(1, cssH);
    this.cssW = w0; this.cssH = h0;
    const maxDim = Math.max(w0, h0);
    const ss = maxDim * this.ss > this.maxDimPx ? this.maxDimPx / maxDim : this.ss;
    this.w = Math.max(2, Math.round(w0 * ss));
    this.h = Math.max(2, Math.round(h0 * ss));
    this.mrt.setSize(this.w, this.h);
    this.edgeRT.setSize(this.w, this.h);
    this.blurHRT.setSize(this.w, this.h);
    this.smoothRT.setSize(this.w, this.h);
    this.edgeMat.uniforms.uRes.value.set(this.w, this.h);
    this.resolveMat.uniforms.uRes.value.set(this.w, this.h);
    this.resolveMat.uniforms.uSS.value = ss;
    this.resolveMat.uniforms.uInnerTap.value = (this.innerW * 0.5 * ss + 0.52 > 1.48) ? 2 : 1;
    this._prevSc = null;
    this._needsFullClear = true;
  }
  computeScissor(scene, camera){
    if (!this.scissorEnabled || !scene) return null;
    scene.updateMatrixWorld(false);
    camera.updateMatrixWorld(false);
    let u0 = 1, v0 = 1, u1 = 0, v1 = 0, hasMesh = false, fallback = false;
    const visit = (obj) => {
      if (!obj.visible || fallback) return;
      if (obj.isMesh){
        if (obj.isSkinnedMesh || obj.isInstancedMesh){ fallback = true; return; }
        const geo = obj.geometry;
        if (geo){
          if (!geo.boundingBox) geo.computeBoundingBox();
          const bb = geo.boundingBox;
          if (bb && !bb.isEmpty()){
            hasMesh = true;
            const mn = bb.min, mx = bb.max, mw = obj.matrixWorld;
            for (let i = 0; i < 8; i++){
              _scPt.set(i & 1 ? mx.x : mn.x, i & 2 ? mx.y : mn.y, i & 4 ? mx.z : mn.z)
                .applyMatrix4(mw).project(camera);
              if (_scPt.z > 1.0 || _scPt.z < -1.0){ fallback = true; return; }
              const u = _scPt.x * 0.5 + 0.5, v = _scPt.y * 0.5 + 0.5;
              if (u < u0) u0 = u; if (u > u1) u1 = u;
              if (v < v0) v0 = v; if (v > v1) v1 = v;
            }
          }
        }
      }
      const ch = obj.children;
      for (let i = 0; i < ch.length; i++) visit(ch[i]);
    };
    visit(scene);
    if (fallback) return null;
    if (!hasMesh) return { empty: true };
    const padU = 36 / this.cssW, padV = 36 / this.cssH;
    u0 = Math.max(0, u0 - padU); u1 = Math.min(1, u1 + padU);
    v0 = Math.max(0, v0 - padV); v1 = Math.min(1, v1 + padV);
    if (u1 <= u0 || v1 <= v0) return { empty: true };
    const fx = Math.max(0, Math.floor(u0 * this.w));
    const fy = Math.max(0, Math.floor(v0 * this.h));
    const fx1 = Math.min(this.w, Math.ceil(u1 * this.w));
    const fy1 = Math.min(this.h, Math.ceil(v1 * this.h));
    const cx = Math.max(0, Math.floor(u0 * this.cssW));
    const cy = Math.max(0, Math.floor(v0 * this.cssH));
    const cx1 = Math.min(this.cssW, Math.ceil(u1 * this.cssW));
    const cy1 = Math.min(this.cssH, Math.ceil(v1 * this.cssH));
    return {
      fx, fy, fw: Math.max(1, fx1 - fx), fh: Math.max(1, fy1 - fy),
      cx, cy, cw: Math.max(1, cx1 - cx), ch: Math.max(1, cy1 - cy),
    };
  }
  render(scene, camera){
    const r = this.renderer;
    const prevAuto = r.autoClear, prevRT = r.getRenderTarget();
    const sc = this.computeScissor(scene, camera);
    if (sc && sc.empty){
      this._prevSc = null;
      this._needsFullClear = true;
      return;
    }

    const invDpr = 1 / r.getPixelRatio();
    let clearBox = null;
    if (!sc || this._needsFullClear){
      clearBox = null;
      this._needsFullClear = !sc;
    } else if (this._prevSc){
      const p = this._prevSc;
      const x0 = Math.max(0, Math.min(p.fx, sc.fx) - 4);
      const y0 = Math.max(0, Math.min(p.fy, sc.fy) - 4);
      const x1 = Math.min(this.w, Math.max(p.fx + p.fw, sc.fx + sc.fw) + 4);
      const y1 = Math.min(this.h, Math.max(p.fy + p.fh, sc.fy + sc.fh) + 4);
      clearBox = { fx: x0, fy: y0, fw: Math.max(1, x1 - x0), fh: Math.max(1, y1 - y0) };
    } else {
      clearBox = null;
    }
    this._prevSc = sc;

    const setFboScissor = (box) => {
      if (box){
        r.setScissorTest(true);
        r.setScissor(box.fx * invDpr, box.fy * invDpr, box.fw * invDpr, box.fh * invDpr);
      } else {
        r.setScissorTest(false);
      }
    };

    r.autoClear = false;
    r.setClearColor(0x000000, 0);

    // Pass 1: 3-Attachment MRT G-Buffer (tight dirty-union clear, geometry render)
    r.setRenderTarget(this.mrt);
    setFboScissor(clearBox);
    r.clear(true, true, false);
    setFboScissor(sc);
    r.render(scene, camera);

    // Pass 2: Edge detection strictly inside tight scissor box
    r.setRenderTarget(this.edgeRT);
    setFboScissor(clearBox);
    r.clear(true, false, false);
    setFboScissor(sc);
    r.render(this.edgeScene, this.quadCam);

    // Pass 3a & 3b: Separable pre-weighted Gaussian blur strictly inside tight scissor box
    this.blurMat.uniforms.tSrc.value = this.edgeRT.texture;
    this.blurMat.uniforms.uDir.value.set(1 / this.w, 0);
    r.setRenderTarget(this.blurHRT);
    setFboScissor(clearBox);
    r.clear(true, false, false);
    setFboScissor(sc);
    r.render(this.blurScene, this.quadCam);

    this.blurMat.uniforms.tSrc.value = this.blurHRT.texture;
    this.blurMat.uniforms.uDir.value.set(0, 1 / this.h);
    r.setRenderTarget(this.smoothRT);
    setFboScissor(clearBox);
    r.clear(true, false, false);
    setFboScissor(sc);
    r.render(this.blurScene, this.quadCam);

    // Pass 4: Analytic single-pass resolve strictly inside tight CSS scissor box
    this.resolveMat.uniforms.uNear.value = camera.near;
    this.resolveMat.uniforms.uFar.value = camera.far;
    this.resolveMat.uniforms.uOpacity.value = this.opacity;
    r.setRenderTarget(prevRT);
    if (sc && prevRT === null){
      r.setScissorTest(true);
      r.setScissor(sc.cx, sc.cy, sc.cw, sc.ch);
    } else {
      r.setScissorTest(false);
    }
    r.render(this.resolveScene, this.quadCam);
    r.setScissorTest(false);
    r.autoClear = prevAuto;
  }
}

/* ---------------- offscreen / hidden-tab GPU pause + smart grid frame-pacing helper ---------------- */
export function watchCanvasActive(el, onResume){
  let visible = true;
  let active = !document.hidden;
  let hotUntil = performance.now() + 2600;
  let lastRender = 0;
  let coolTimer = 0;
  const markHot = (ms = 4500) => {
    hotUntil = Math.max(hotUntil, performance.now() + ms);
    if (coolTimer){ clearTimeout(coolTimer); coolTimer = 0; if (active) onResume?.(); }
  };
  const sync = () => {
    const next = visible && !document.hidden;
    if (next && !active){
      active = true;
      if (coolTimer){ clearTimeout(coolTimer); coolTimer = 0; }
      onResume?.();
    } else {
      active = next;
      if (!active && coolTimer){ clearTimeout(coolTimer); coolTimer = 0; }
    }
  };
  document.addEventListener('visibilitychange', sync);
  if (typeof IntersectionObserver !== 'undefined' && el){
    const io = new IntersectionObserver(entries => {
      visible = entries.some(e => e.isIntersecting);
      sync();
    }, { threshold: 0.01 });
    io.observe(el);
  }
  if (isGridMode){
    const bump = () => markHot(4500);
    window.addEventListener('pointerenter', () => markHot(2000), { passive: true });
    window.addEventListener('pointerdown', bump, { passive: true });
    window.addEventListener('pointermove', () => markHot(1200), { passive: true });
    window.addEventListener('dragover', bump, { passive: true });
    window.addEventListener('drop', () => markHot(7500), { passive: true });
    window.addEventListener('click', () => markHot(6000), { passive: true });
    window.addEventListener('keydown', bump, { passive: true });
    window.addEventListener('message', e => {
      if (e.data?.type === 'cc:hot') markHot(e.data.ms || 4500);
      if (e.data?.type === 'cc:cool') hotUntil = 0;
    });
  }
  return () => {
    if (!active) return false;
    if (!isGridMode) return true;
    const now = performance.now();
    if (now < hotUntil){ lastRender = now; return true; }
    // Ambient background tile in grid: smoothly pace at ~15fps (66ms) to save ~75% GPU while staying alive!
    if (now - lastRender < 66){
      if (!coolTimer){
        coolTimer = setTimeout(() => {
          coolTimer = 0;
          if (active) onResume?.();
        }, Math.max(16, 66 - (now - lastRender)));
      }
      return false;
    }
    lastRender = now;
    return true;
  };
}

/* ---------------- shared 3D toy geometry helpers ---------------- */
export function roundedBox(w, h, d, r, color, { strokeScale = 1.0, boxLine = 1.0, shade = '#c4b7ec', deepShade = '#7e6db8', directShade = true, holo = false } = {}){
  const sh = new THREE.Shape(), x = -w/2, y = -h/2;
  const rr = Math.min(r, w * 0.49, h * 0.49);
  sh.moveTo(x+rr, y); sh.lineTo(x+w-rr, y); sh.quadraticCurveTo(x+w, y, x+w, y+rr);
  sh.lineTo(x+w, y+h-rr); sh.quadraticCurveTo(x+w, y+h, x+w-rr, y+h);
  sh.lineTo(x+rr, y+h); sh.quadraticCurveTo(x, y+h, x, y+h-rr);
  sh.lineTo(x, y+rr); sh.quadraticCurveTo(x, y, x+rr, y);
  const bev = Math.min(rr * 0.40, d * 0.28);
  const g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(0.001, d - bev*2), bevelEnabled: true, bevelThickness: bev, bevelSize: bev*0.8, bevelSegments: 5, curveSegments: 22 });
  g.translate(0, 0, -(d - bev*2)/2);
  const boxEdge = boxLine > 0 ? [w*0.5, h*0.5, bev*0.26, rr] : null;
  return new THREE.Mesh(g, toonMat({ color, shade, deepShade, directShade, holo, strokeScale, boxEdge, boxLineW: boxLine }));
}

export function starShape(R = 0.24, r = 0.115, round = 0.28){
  const pts = [];
  for (let i = 0; i < 10; i++){
    const a = -Math.PI/2 + i * Math.PI/5, rad = i % 2 ? r : R;
    pts.push(new THREE.Vector2(Math.cos(a) * rad, -Math.sin(a) * rad));
  }
  const sh = new THREE.Shape(), n = pts.length;
  for (let i = 0; i < n; i++){
    const p0 = pts[(i+n-1)%n], p1 = pts[i], p2 = pts[(i+1)%n];
    const a = p1.clone().lerp(p0, round), b = p1.clone().lerp(p2, round);
    i ? sh.lineTo(a.x, a.y) : sh.moveTo(a.x, a.y);
    sh.quadraticCurveTo(p1.x, p1.y, b.x, b.y);
  }
  sh.closePath();
  return sh;
}

export function makeSplitCapsule(r = 0.72, strokeScale = 1.0){
  const pidTop = nextPid(), pidBot = nextPid();
  const topPivot = new THREE.Group(), botPivot = new THREE.Group();
  const topMat = toonMat({ color: '#ff5268', shade: '#bd243c', deepShade: '#8a182b', directShade: true, partId: pidTop, strokeScale, seamWidth: r * 0.06, side: THREE.DoubleSide });
  const botMat = toonMat({ color: '#fff8ee', shade: '#d4c9ee', deepShade: '#988ac4', directShade: true, partId: pidBot, strokeScale, seamWidth: r * 0.06, side: THREE.DoubleSide });
  const topMesh = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 24, 0, Math.PI*2, 0, Math.PI/2), topMat);
  const botMesh = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 24, 0, Math.PI*2, Math.PI/2, Math.PI/2), botMat);
  // Crisp inner white rim lip on bottom half so it looks like a hollow real plastic capsule when cracked open!
  const lipGeo = new THREE.RingGeometry(r * 0.85, r * 0.995, 48);
  lipGeo.rotateX(-Math.PI / 2);
  const lipMesh = new THREE.Mesh(lipGeo, toonMat({ color: '#ebe2ff', shade: '#cfc1ee', deepShade: '#9a89c4', directShade: true, partId: pidBot, strokeScale: strokeScale * 0.85, side: THREE.DoubleSide }));
  lipMesh.position.y = -0.005;
  topPivot.add(topMesh);
  botPivot.add(botMesh, lipMesh);
  const g = new THREE.Group(); g.add(topPivot, botPivot);
  return { g, topPivot, botPivot, topMesh, botMesh, topMat, botMat, pidTop, pidBot };
}

export function styleSplitCapsule(cap, tierIdx, { splitPids = false } = {}){
  const T = TIERS[tierIdx] || TIERS[1];
  const tu = cap.topMat.uniforms, bu = cap.botMat.uniforms;
  tu.partId.value = cap.pidTop;
  bu.partId.value = splitPids ? cap.pidBot : cap.pidTop;
  if (T.cap === 'holo'){
    tu.holo.value = 1.0; tu.color.value.set('#ffffff');
    bu.holo.value = 0.0; bu.color.value.set('#f1f5ff'); bu.shade.value.set('#a8b2d8'); bu.deepShade.value.set('#737da8');
  } else {
    tu.holo.value = 0.0; tu.color.value.set(T.cap); tu.shade.value.set(T.capShade); tu.deepShade.value.set(T.capShade).multiplyScalar(0.72);
    bu.holo.value = 0.0; bu.color.value.set('#fff8ee'); bu.shade.value.set('#d4c9ee'); bu.deepShade.value.set('#988ac4');
  }
}

export function makeHoverShadow(w = 4.2, h = 2.0, y = -1.75){
  const mat = new THREE.ShaderMaterial({
    uniforms: { uCol: { value: new THREE.Color('#3d2470') }, uOp: { value: 0.22 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform vec3 uCol; uniform float uOp; varying vec2 vUv;
      void main(){
        float a = pow(max(0.0, 1.0 - length(vUv)), 2.0) * uOp;
        if (a < 0.003) discard;
        gl_FragColor = vec4(uCol, a);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.set(0, y, 0);
  return m;
}

/* ---------------- Full 50-Character Capsule Club Holographic Die-Cut Sticker System ---------------- */
export const STICKER_CATALOG = [
  // 1★ COMMON (Blue)
  { id: 'sock',               tier: 1, name: 'Worn Sock',             line: 'You get what you give.' },
  { id: 'matcha-boba',        tier: 1, name: 'Leftover Matcha Boba',  line: 'Two straws. Half full. Still judging you.' },
  { id: 'squished-croissant', tier: 1, name: 'Squished Croissant',    line: 'Sat at the bottom of the delivery bag.' },
  { id: 'half-carrot',        tier: 1, name: 'Half-Eaten Carrot',     line: 'Pip took one bite and walked away.' },
  { id: 'rusty-can',          tier: 1, name: 'Dented Tin Can',        line: "Bogwart swears it's ancient armor." },
  { id: 'lonely-lilypad',     tier: 1, name: 'Lonely Lily Pad',       line: 'Missing one frog. Still damp.' },
  { id: 'dropped-cone',       tier: 1, name: 'Dropped Ice Cream',     line: 'Five-second rule expired yesterday.' },
  { id: 'single-flipflop',    tier: 1, name: 'Left Flip-Flop',        line: 'Right one lost somewhere in the pond.' },
  { id: 'crumpled-receipt',   tier: 1, name: 'Crumpled Receipt',      line: 'Order #0042. Strictly non-refundable.' },
  { id: 'soggy-box',          tier: 1, name: 'Soggy Shipping Box',    line: 'Five stars for a cat. One star for you.' },
  // 2★ UNCOMMON (Green)
  { id: 'duck',               tier: 2, name: 'Rubber Duck',           line: 'Squeaks once. Never again.' },
  { id: 'pool-frog',          tier: 2, name: 'Pool Frog',             line: 'Still refuses to take off the helmet.' },
  { id: 'sleeping-snail',     tier: 2, name: 'Off-Duty Snail',        line: 'Zero urgency. Maximum slime.' },
  { id: 'chunky-pigeon',      tier: 2, name: 'Bread-Necklace Pigeon', line: 'Unbothered. Moisturized. In his lane.' },
  { id: 'pips-shades',        tier: 2, name: "Pip's Backup Shades",   line: 'Too cool for prescription lenses.' },
  { id: 'honey-jar',          tier: 2, name: 'Emergency Honey Jar',   line: 'Do not touch unless you are Bruno.' },
  { id: 'frog-boots',         tier: 2, name: 'Tiny Rain Boots',       line: 'Squeak aggressively on dry pavement.' },
  { id: 'grumpy-toast',       tier: 2, name: 'Buttered Grump Toast',  line: 'Always lands butter-side down.' },
  { id: 'mini-capsule',       tier: 2, name: 'Nested Mini Capsule',   line: 'A capsule inside a capsule. Bold.' },
  { id: 'plush-dumbbell',     tier: 2, name: 'Plush Gym Dumbbell',    line: 'Weighs four ounces. Feels heroic.' },
  // 3★ RARE (Purple)
  { id: 'sir-quacks',         tier: 3, name: 'Sir Quacks',            line: "Borrowed Bogwart's sword. Won't give it back." },
  { id: 'bear-ears',          tier: 3, name: 'Bear (Bunny Ears)',     line: 'Lost a bet. Keeping his dignity.' },
  { id: 'bunny-bearskin',     tier: 3, name: 'Bunny (In Bear-Skin)',  line: 'Apex predator. Approximately four inches tall.' },
  { id: 'coffee-frog',        tier: 3, name: 'Iced Coffee Bogwart',   line: 'Armor on. Still not awake.' },
  { id: 'barista-bear',       tier: 3, name: 'Barista Bruno',         line: 'Oat milk only. Do not ask twice.' },
  { id: 'skate-pip',          tier: 3, name: 'Kickflip Pip',          line: 'Never actually lands it. Looks sick anyway.' },
  { id: 'bathrobe-bogwart',   tier: 3, name: 'Spa-Day Bogwart',       line: 'Do not disturb the cucumber regimen.' },
  { id: 'mushroom-toad',      tier: 3, name: 'Mushroom Cap Frog',     line: 'Free rent under a toadstool.' },
  { id: 'cardboard-bear',     tier: 3, name: 'Cardboard Knight Bruno',line: 'Budget armor. Maximum intimidation.' },
  { id: 'noodle-bunny',       tier: 3, name: 'Cup-Noodle Pip',        line: 'Three minutes to steep. Forever to judge.' },
  // 4★ SUPER RARE (Red)
  { id: 'offduty',            tier: 4, name: 'Bogwart, Off Duty',     line: "One more star and he'd have gotten dressed." },
  { id: 'bunny-bag',          tier: 4, name: 'Pip (With Bruno Bag)',  line: 'Bruno is strictly carry-on luggage.' },
  { id: 'wizard-bogwart',     tier: 4, name: 'Pond Wizard Bogwart',   line: 'Casts mild inconvenience at level nine.' },
  { id: 'dj-pip',             tier: 4, name: 'DJ Pip (Lo-Fi Set)',    line: 'Spins exclusively frog-pond remixes.' },
  { id: 'ramen-bruno',        tier: 4, name: 'Midnight Ramen Bruno',  line: 'Extra chashu. Zero small talk.' },
  { id: 'pirate-frog',        tier: 4, name: 'Captain Bogwart',       line: 'Plundered three ducks and a snack.' },
  { id: 'astro-bunny',        tier: 4, name: 'Astro-Bunny Pip',       line: 'In space, no one can hear you sigh.' },
  { id: 'sushi-bear',         tier: 4, name: 'Sushi Roll Bruno',      line: 'Wrapped tight. Mildly offended.' },
  { id: 'cyber-bogwart',      tier: 4, name: 'Cyber-Bogwart 2099',    line: 'High tech. Low motivation.' },
  { id: 'picnic-duo',         tier: 4, name: 'Picnic Pip & Bruno',    line: 'Bruno packed snacks. Pip packed attitude.' },
  // 5★ MYTHICAL (Holo Prism Chase)
  { id: 'bogwart',            tier: 5, name: 'Ser Bogwart',           line: 'Sworn to protect the pond. Mostly naps.' },
  { id: 'pip-bruno',          tier: 5, name: 'Pip & Bruno',           line: 'Bruno is a very good boy. Pip runs the block.' },
  { id: 'samurai-snail',      tier: 5, name: 'Samurai Frog & Snail',  line: 'Arrives precisely when he feels like it.' },
  { id: 'mecha-bogwart',      tier: 5, name: 'Mecha-Bogwart MK.IV',   line: 'Heavy pastel steel. Still refuses to jog.' },
  { id: 'king-bruno',         tier: 5, name: 'King Bruno & Herald Pip',line: 'Heavy is the tiny crooked crown.' },
  { id: 'dragon-pip',         tier: 5, name: 'Dragon-Rider Pip',      line: 'Sleepy cloud dragon. VIP seating only.' },
  { id: 'golden-bogwart',     tier: 5, name: 'Ser Bogwart (Gold Chase)',line: 'Limited metallic polish. Still naps.' },
  { id: 'cosmic-frog',        tier: 5, name: 'Starlight Archmage Frog',line: 'Drifting above the pond on pure vibes.' },
  { id: 'shogun-duo',         tier: 5, name: 'Shogun Bruno & Ninja Pip',line: 'Silent. Deadly. Slightly snackish.' },
  { id: 'trophy-trio',        tier: 5, name: 'Capsule Club Trophy Stack',line: 'Bruno, Bogwart & Pip. Peak collectible.' },
];

export const STICKER_BY_ID = Object.fromEntries(STICKER_CATALOG.map(s => [s.id, s]));
export function getStickersByTier(tier){ return STICKER_CATALOG.filter(s => s.tier === tier); }

const HOLO_STICKER_VERT = /* glsl */`
  out vec2 vUv;
  out vec3 vNormal;
  out vec3 vViewDir;
  void main(){
    vUv = uv;
    vNormal = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const HOLO_STICKER_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uTex;
  uniform float uTime, uTier;
  in vec2 vUv;
  in vec3 vNormal;
  in vec3 vViewDir;
  out vec4 fragColor;

  float hash21(vec2 p){
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }
  vec3 linearToSRGB(vec3 c){
    c = max(c, vec3(0.0));
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }
  vec3 prismSpectrum(float t){
    float k = fract(t) * 6.0;
    vec3 c0 = vec3(0.14, 0.74, 1.00); // electric cyan
    vec3 c1 = vec3(0.96, 0.24, 0.78); // hot magenta-pink
    vec3 c2 = vec3(1.00, 0.78, 0.16); // prism gold
    vec3 c3 = vec3(0.20, 0.94, 0.56); // holo mint
    vec3 c4 = vec3(0.46, 0.34, 1.00); // royal violet
    vec3 c5 = vec3(0.70, 0.86, 1.00); // icy platinum
    vec3 s = (k < 1.0) ? mix(c0, c1, k)
           : (k < 2.0) ? mix(c1, c2, k - 1.0)
           : (k < 3.0) ? mix(c2, c3, k - 2.0)
           : (k < 4.0) ? mix(c3, c4, k - 3.0)
           : (k < 5.0) ? mix(c4, c5, k - 4.0)
           :             mix(c5, c0, k - 5.0);
    return s * s; // rich linear-space foil chroma
  }

  void main(){
    vec4 base = texture(uTex, vUv);
    if (base.a < 0.015) discard;

    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewDir);
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fres = pow(1.0 - ndv, 1.85);
    vec2 tilt = N.xy * 1.95;

    // Separate crisp #3d2470 dark ink lines (stays opaque!) from glossy art fills & cream die-cut vinyl border!
    float cMax = max(base.r, max(base.g, base.b));
    float cMin = min(base.r, min(base.g, base.b));
    float sat = cMax > 1e-4 ? (cMax - cMin) / cMax : 0.0;
    float lum = dot(base.rgb, vec3(0.299, 0.587, 0.114));
    float inkKeep = smoothstep(0.055, 0.20, lum);
    float isBorder = smoothstep(0.76, 0.90, lum) * (1.0 - smoothstep(0.08, 0.22, sat));

    // View-angle holographic diffraction waves (shifts dramatically as sticker rocks & tilts in 3D!)
    float diag1 = dot(vUv - 0.5, vec2(0.76, 0.65));
    float diag2 = dot(vUv - 0.5, vec2(-0.54, 0.84));
    float phase1 = diag1 * 2.15 + tilt.x * 1.55 - tilt.y * 1.15 + uTime * 0.20;
    float phase2 = diag2 * 2.95 - tilt.x * 1.85 + tilt.y * 1.35 + uTime * 0.14 + 0.35;
    vec3 prism = mix(prismSpectrum(phase1), prismSpectrum(phase2), 0.38);

    // Fine diagonal holographic foil bands + prism crystal shimmer
    float holoBands = 0.5 + 0.5 * sin(diag1 * 17.0 + tilt.x * 11.5 - tilt.y * 8.5 + uTime * 1.35);
    float crystal   = 0.5 + 0.5 * sin(diag2 * 13.0 - tilt.x * 8.0 + sin(diag1 * 8.5) * 1.7);

    // Twinkling holographic star-glitter micro-sparkles (flashes dynamically with tilt angle!)
    float gridScale = uTier >= 4.5 ? 24.0 : (uTier >= 3.0 ? 20.0 : 16.0);
    vec2 gUv = vUv * gridScale;
    vec2 gId = floor(gUv);
    vec2 gF  = fract(gUv) - 0.5;
    float h1 = hash21(gId);
    float h2 = hash21(gId + 41.7);
    vec2 spP = gF - (vec2(h1, h2) - 0.5) * 0.44;
    float starD = max(abs(spP.x) + abs(spP.y) * 2.6, abs(spP.y) + abs(spP.x) * 2.6);
    float spMask = smoothstep(0.32, 0.04, starD) * step(0.58 - uTier * 0.045, h2);
    float spFlash = pow(max(0.0, sin(h1 * 6.283 + tilt.x * 6.8 + tilt.y * 5.4 + uTime * 1.9)), 5.0);
    float sparkle = spMask * spFlash;

    // Glossy diagonal vinyl laminate light reflection sweep!
    float gPos = diag1 + tilt.x * 0.52 - tilt.y * 0.38 + sin(uTime * 0.72) * 0.07;
    float gloss = smoothstep(0.17, 0.015, abs(gPos - 0.11)) * 0.34
                + smoothstep(0.07, 0.008, abs(gPos + 0.22)) * 0.19;

    // Escalate foil intensity by rarity tier while keeping ALL 5 tiers unmistakably holographic vinyl!
    float tierGain = mix(0.68, 1.16, clamp((uTier - 1.0) / 4.0, 0.0, 1.0));

    // Die-cut vinyl border becomes a luminous metallic rainbow-silver holo foil frame!
    vec3 borderFoil = mix(vec3(0.92, 0.90, 0.98), mix(vec3(1.0), prism, 0.62 + holoBands * 0.28), (0.62 + fres * 0.32) * tierGain);
    // Character art gets silky iridescent rainbow foil sheen (strongest on brights/highlights, zero muddiness on dark ink!)
    float artMix = (0.20 + holoBands * 0.16 + crystal * 0.08 + fres * 0.26) * tierGain * inkKeep;
    vec3 artFoil = mix(base.rgb, mix(base.rgb * 1.08, prism, 0.52), clamp(artMix, 0.0, 0.68));

    vec3 col = mix(artFoil, borderFoil, isBorder);
    // Add crisp laminate gloss sweep + sparkling rainbow holo flecks
    col += mix(vec3(1.0), prism, 0.32) * gloss * inkKeep * (0.65 + isBorder * 0.55);
    col += mix(vec3(1.0), prism, 0.42) * sparkle * (0.72 + uTier * 0.22) * inkKeep;
    // Physical 3D tilt shading
    col *= (0.91 + 0.09 * ndv);

    fragColor = vec4(linearToSRGB(col), base.a);
  }
`;

const HOLO_BACK_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uTex;
  uniform vec3 uInk;
  in vec2 vUv;
  in vec3 vNormal;
  in vec3 vViewDir;
  out vec4 fragColor;

  vec3 linearToSRGB(vec3 c){
    c = max(c, vec3(0.0));
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }
  void main(){
    // Mirror X so back-face silhouette aligns 100% with front die-cut sticker contour!
    vec2 bUv = vec2(1.0 - vUv.x, vUv.y);
    float a = texture(uTex, bUv).a;
    if (a < 0.015) discard;
    float e = 0.011;
    float minA = min(min(texture(uTex, bUv + vec2(e,0)).a, texture(uTex, bUv - vec2(e,0)).a),
                     min(texture(uTex, bUv + vec2(0,e)).a, texture(uTex, bUv - vec2(0,e)).a));
    float isOutline = 1.0 - smoothstep(0.25, 0.72, minA);

    // Cute pastel lavender-cream Capsule Club peel-back backing paper!
    vec3 paper = vec3(0.90, 0.86, 0.97);
    // Repeating diagonal mini 4-point star pattern
    vec2 pUv = fract(bUv * 9.0) - 0.5;
    float st = max(abs(pUv.x) + abs(pUv.y) * 2.2, abs(pUv.y) + abs(pUv.x) * 2.2);
    float starPat = smoothstep(0.22, 0.12, st);
    paper = mix(paper, vec3(0.76, 0.67, 0.94), starPat * 0.55);

    // Diagonal kiss-cut vinyl peel score line across sticker back!
    float dPeel = abs(dot(bUv - 0.5, vec2(0.707, 0.707)));
    float dash = step(0.35, fract(dot(bUv, vec2(-0.707, 0.707)) * 18.0));
    float peelLine = smoothstep(0.007, 0.002, dPeel) * dash;
    paper = mix(paper, uInk, peelLine * 0.42);

    float ndv = clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0);
    paper *= (0.88 + 0.12 * ndv);
    vec3 col = mix(paper, uInk, isOutline);
    fragColor = vec4(linearToSRGB(col), a);
  }
`;

const HOLO_CORE_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uTex;
  uniform vec3 uInk;
  in vec2 vUv;
  out vec4 fragColor;
  vec3 linearToSRGB(vec3 c){
    c = max(c, vec3(0.0));
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }
  void main(){
    float a = texture(uTex, vUv).a;
    if (a < 0.15) discard;
    fragColor = vec4(linearToSRGB(uInk * 0.95 + vec3(0.10, 0.08, 0.16)), a);
  }
`;

const texLoader = new THREE.TextureLoader();
const _stickerTexCache = new Map();
const _stickerTexInFlight = new Map();

function loadStickerTexture(slug, basePath = '../../stickers', renderer = null){
  const url = `${basePath}/${slug}.webp`;
  if (_stickerTexCache.has(url)) return Promise.resolve(_stickerTexCache.get(url));
  if (_stickerTexInFlight.has(url)) return _stickerTexInFlight.get(url);
  const p = new Promise((res, rej) => {
    texLoader.load(url, tex => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = true;
      tex.flipY = true;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      if (renderer) renderer.initTexture(tex);
      _stickerTexCache.set(url, tex);
      _stickerTexInFlight.delete(url);
      res(tex);
    }, undefined, err => {
      _stickerTexInFlight.delete(url);
      rej(err);
    });
  });
  _stickerTexInFlight.set(url, p);
  return p;
}

export async function loadHoloSticker(slug, { basePath = '../../stickers', size = 1.65, tier = null, renderer = null, freeSpin = false } = {}){
  const meta = STICKER_BY_ID[slug] || { id: slug, tier: 3, name: slug, line: '' };
  const resolvedTier = tier ?? meta.tier ?? 3;
  const tex = await loadStickerTexture(slug, basePath, renderer);

  const frontMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      uTex: { value: tex },
      uTime: holoTime,
      uTier: { value: resolvedTier },
    },
    vertexShader: HOLO_STICKER_VERT,
    fragmentShader: HOLO_STICKER_FRAG,
    transparent: true, depthWrite: false, depthTest: false, side: THREE.FrontSide,
  });
  const backMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uTex: { value: tex }, uInk: { value: INK_COL } },
    vertexShader: HOLO_STICKER_VERT,
    fragmentShader: HOLO_BACK_FRAG,
    transparent: true, depthWrite: false, depthTest: false, side: THREE.FrontSide,
  });
  const coreMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uTex: { value: tex }, uInk: { value: INK_COL } },
    vertexShader: HOLO_STICKER_VERT,
    fragmentShader: HOLO_CORE_FRAG,
    transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
  });

  const geo = new THREE.PlaneGeometry(size, size);
  const group = new THREE.Group();
  const thickness = Math.max(0.012, size * 0.011);
  const frontMesh = new THREE.Mesh(geo, frontMat); frontMesh.position.z = +thickness;
  const coreMesh  = new THREE.Mesh(geo, coreMat);  coreMesh.position.z = 0; coreMesh.scale.setScalar(1.006);
  const backMesh  = new THREE.Mesh(geo, backMat);  backMesh.position.z = -thickness; backMesh.rotation.y = Math.PI;
  group.add(backMesh, coreMesh, frontMesh);

  function setTilt(yaw, pitch = 0, roll = 0){
    group.rotation.set(pitch, yaw, roll);
    const front = Math.cos(yaw) >= 0;
    frontMesh.renderOrder = front ? 13 : 11;
    coreMesh.renderOrder  = 12;
    backMesh.renderOrder  = front ? 11 : 13;
  }
  function setAngle(rad){
    if (freeSpin){
      setTilt(rad, Math.sin(rad * 0.85) * 0.14, Math.sin(rad * 0.5) * 0.03);
    } else {
      // Showcase holographic foil rock (±32° yaw + gentle 3D pitch/roll) so rainbow prism dances continuously while art faces viewer!
      const yaw   = Math.sin(rad * 1.45) * 0.56;
      const pitch = Math.cos(rad * 1.05 + 0.6) * 0.18;
      const roll  = Math.sin(rad * 0.82) * 0.055;
      setTilt(yaw, pitch, roll);
    }
  }
  setAngle(0.45);
  return {
    slug,
    mesh: group,
    group,
    mat: frontMat,
    meta,
    setAngle,
    setTilt,
    setTier(t){ frontMat.uniforms.uTier.value = t; },
  };
}

// Backwards-compatible alias so any component calling loadToyTurntable gets holographic vinyl stickers!
export async function loadToyTurntable(slug, { basePath = '../../stickers', size = 1.65, tier = null, renderer = null } = {}){
  const stickerBase = basePath.includes('turntable') ? basePath.replace('turntable', 'stickers') : basePath;
  return loadHoloSticker(slug, { basePath: stickerBase, size, tier, renderer });
}

/* ---------------- standardized cross-iframe & Web Component event bridge ---------------- */
export function emitComponentEvent(component, event, detail = {}){
  try {
    if (window.parent && window.parent !== window){
      window.parent.postMessage({ type: 'cc:event', component, event, detail }, '*');
    }
    window.dispatchEvent(new CustomEvent(`capsule:${event}`, { detail: { component, ...detail } }));
  } catch {}
}

/* ---------------- shared Anime Sakuga VFX stage ---------------- */
const FX_VERT = `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`;
const BURST_FRAG = `
  uniform vec3 uCol, uCore, uInk; uniform float uHolo, uSpikes, uSeed, uOuterR, uInnerR, uOp; varying vec2 vP;
  vec3 holoC(float ang){
    float k = fract(ang / 6.2831853 * 3.0 + uSeed) * 5.0;
    if (k < 1.0) return mix(vec3(0.92,0.96,1.0), vec3(0.56,0.90,1.0), k);
    if (k < 2.0) return mix(vec3(0.56,0.90,1.0), vec3(1.0,0.66,0.94), k - 1.0);
    if (k < 3.0) return mix(vec3(1.0,0.66,0.94), vec3(1.0,0.94,0.60), k - 2.0);
    if (k < 4.0) return mix(vec3(1.0,0.94,0.60), vec3(0.64,1.0,0.84), k - 3.0);
    return mix(vec3(0.64,1.0,0.84), vec3(0.92,0.96,1.0), k - 4.0);
  }
  void main(){
    float r = length(vP), ang = atan(vP.y, vP.x);
    float t1 = 1.0 - abs(sin(ang * uSpikes * 0.5 + uSeed));
    float t2 = 1.0 - abs(sin(ang * (uSpikes * 0.5 - 3.0) - uSeed * 1.7));
    float spike = 0.25 + 0.55 * pow(t1, 2.8) + 0.22 * pow(t2, 2.2);
    float d = max(r - spike * uOuterR, (uInnerR > 0.001) ? (spike * uInnerR - r) : -99.0);
    float pxR = max(fwidth(r), 0.004), fw = min(max(fwidth(d), pxR), pxR * 3.0);
    float a = 1.0 - smoothstep(-fw, fw, d);
    if (a < 0.008) discard;
    float fill = (uInnerR < 0.01 && r < uOuterR * 0.22) ? 1.0 : (1.0 - smoothstep(-fw, fw, d + pxR * 3.0));
    vec3 outerC = uHolo > 0.5 ? holoC(ang) : uCol;
    float coreMix = 1.0 - smoothstep(0.54, 0.60, r / max(spike * uOuterR, 0.05));
    gl_FragColor = vec4(mix(uInk, mix(outerC, uCore, coreMix), fill), a * uOp);
    #include <colorspace_fragment>
  }`;

const WAVE_FRAG = `
  uniform vec3 uCol, uCore, uInk; uniform float uHolo, uSeed, uOp, uTh; varying vec2 vP;
  vec3 holoC(float ang){
    float k = fract(ang / 6.2831853 * 2.0 + uSeed) * 4.0;
    if (k < 1.0) return mix(vec3(0.58,0.92,1.0), vec3(1.0,0.68,0.94), k);
    if (k < 2.0) return mix(vec3(1.0,0.68,0.94), vec3(1.0,0.94,0.60), k - 1.0);
    if (k < 3.0) return mix(vec3(1.0,0.94,0.60), vec3(0.64,1.0,0.84), k - 2.0);
    return mix(vec3(0.64,1.0,0.84), vec3(0.58,0.92,1.0), k - 3.0);
  }
  void main(){
    float r = length(vP), ang = atan(vP.y, vP.x);
    float wave = 0.86 + 0.065 * sin(ang * 11.0 + uSeed) + 0.032 * sin(ang * 19.0 - uSeed * 1.9);
    float d = abs(r - wave) - uTh, fw = max(fwidth(r), 0.005);
    float aOut = 1.0 - smoothstep(-fw, fw, d);
    if (aOut < 0.006) discard;
    float aFill = 1.0 - smoothstep(-fw, fw, d + max(fw * 3.0, uTh * 0.34));
    float aCore = 1.0 - smoothstep(-fw, fw, abs(r - (wave + uTh * 0.2)) - uTh * 0.32);
    vec3 baseC = uHolo > 0.5 ? holoC(ang) : uCol;
    gl_FragColor = vec4(mix(uInk, mix(baseC, uCore, aCore * 0.85), aFill), aOut * uOp);
    #include <colorspace_fragment>
  }`;

const FISSURE_FRAG = `
  uniform float a, thick, holo, t; uniform vec3 col, ink; varying vec2 vP;
  float hash1(float x){ return fract(sin(x * 127.1 + 311.7) * 43758.5453); }
  vec3 holoC(float x){
    float k = fract(x * 0.22 - t * 1.8) * 4.0;
    if (k < 1.0) return mix(vec3(0.58,0.92,1.0), vec3(1.0,0.66,0.94), k);
    if (k < 2.0) return mix(vec3(1.0,0.66,0.94), vec3(1.0,0.94,0.58), k - 1.0);
    if (k < 3.0) return mix(vec3(1.0,0.94,0.58), vec3(0.62,1.0,0.84), k - 2.0);
    return mix(vec3(0.62,1.0,0.84), vec3(0.58,0.92,1.0), k - 3.0);
  }
  float zigzag(float x, float s){
    float f = floor(x), fr = fract(x);
    return mix(hash1(f + s * 17.3) * 2.0 - 1.0, hash1(f + 1.0 + s * 17.3) * 2.0 - 1.0, fr);
  }
  void main(){
    if (a < 0.01) discard;
    float p = clamp(thick, 0.02, 1.3), r = length(vP), stepT = floor(t * 20.0);
    float coreR = 0.14 + p * 0.44;
    float dCore = r - coreR;
    float hW = (0.024 + p * 0.16) * exp(-abs(vP.x) * 0.55);
    float vW = (0.020 + p * 0.14) * exp(-abs(vP.y) * 0.62);
    float dFlare = min(abs(vP.y) - hW, abs(vP.x) - vW);
    float dBolt = 99.0, reach = 1.4 + p * 4.6;
    for (int i = 0; i < 6; i++){
      float fi = float(i), ang = fi * 1.0471975 + (hash1(fi * 7.1 + stepT * 0.37) - 0.5) * 0.5;
      vec2 dir = vec2(cos(ang), sin(ang)), perp = vec2(-dir.y, dir.x);
      float along = dot(vP, dir);
      if (along > 0.08 && along < reach){
        float frac = along / reach;
        float off = (zigzag(along * 2.6 + stepT * 1.3, fi + stepT) * 0.72 + zigzag(along * 5.4 - stepT * 2.1, fi + 9.0 + stepT) * 0.28) * (0.14 + 0.30 * p) * sin(frac * 3.14159);
        dBolt = min(dBolt, abs(dot(vP, perp) - off) - (0.022 + 0.048 * p) * (1.0 - frac * 0.88));
      }
    }
    float d = min(min(dCore, dFlare), dBolt), fw = max(fwidth(vP.x), 0.014);
    float outA = 1.0 - smoothstep(-fw, fw, d - (0.045 + p * 0.02));
    if (outA < 0.01) discard;
    float colA = 1.0 - smoothstep(-fw, fw, d);
    float hot = 1.0 - smoothstep(-fw, fw, min(min(dCore + coreR * 0.42, dFlare + 0.028), dBolt + 0.02));
    vec3 beamC = holo > 0.5 ? holoC(r * 0.75 + atan(vP.y, vP.x)) : col;
    gl_FragColor = vec4(mix(ink, mix(beamC, vec3(1.0), hot), colA), outA * a);
    #include <colorspace_fragment>
  }`;

const easeOutQuart = t => 1 - (1 - t) ** 4;
const easeInCubic = t => t * t * t;
const easeOutCubic = t => 1 - (1 - t) ** 3;

export class FxStage {
  constructor(bgScene, fxScene){
    this.bgScene = bgScene;
    this.fxScene = fxScene;
    this.quadGeo = new THREE.PlaneGeometry(2.4, 2.4);
    this.active = new Set();
    this.tmpC = new THREE.Color(); this.tmpM = new THREE.Matrix4();
    this.tmpQ = new THREE.Quaternion(); this.tmpE = new THREE.Euler(); this.tmpS = new THREE.Vector3();

    this.fissure = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShaderMaterial({
      uniforms: { a: { value: 0 }, thick: { value: 0.2 }, col: { value: new THREE.Color('#ff5268') }, ink: { value: INK_COL }, holo: { value: 0 }, t: holoTime },
      vertexShader: FX_VERT, fragmentShader: FISSURE_FRAG, transparent: true, depthWrite: false, depthTest: false,
    }));
    this.fissure.position.z = 1.4;
    this.fissure.visible = false;
    fxScene.add(this.fissure);

    this.smoke   = this._makeSys(2, 0.72, 0.72, 70, bgScene);
    this.streaks = this._makeSys(3, 0.56, 0.13, 120, bgScene);
    this.kira    = this._makeSys(4, 0.40, 0.40, 90, fxScene);
    this.confetti = this._makeSys(0, 0.19, 0.12, 140, fxScene);
    this.systems = [this.smoke, this.streaks, this.kira, this.confetti];
  }
  _makeSys(kind, w, h, max, targetScene = this.fxScene){
    const geo = new THREE.PlaneGeometry(w, h);
    const prog = new Float32Array(max), progAttr = new THREE.InstancedBufferAttribute(prog, 1);
    geo.setAttribute('aProg', progAttr);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uInk: { value: INK_COL }, uKind: { value: kind } },
      vertexShader: `attribute float aProg; varying vec2 vUv; varying vec3 vCol; varying float vProg;
        void main(){ vUv = uv * 2.0 - 1.0; vProg = aProg;
          #ifdef USE_INSTANCING_COLOR
            vCol = instanceColor;
          #else
            vCol = vec3(1.0);
          #endif
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uInk; uniform float uKind; varying vec2 vUv; varying vec3 vCol; varying float vProg;
        float sdBox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
        float sdStar4(vec2 p){ vec2 q = abs(p); return max((q.x + q.y) - 0.88, -(length(q - vec2(0.84)) - 0.68)); }
        void main(){
          float d, border; vec3 fillCol = vCol;
          if (uKind < 0.5){ d = sdBox(vUv, vec2(0.84, 0.78), 0.14); border = 0.20; }
          else if (uKind < 2.5){
            float dOut = min(length(vUv - vec2(0,0.10)) - 0.56, min(length(vUv - vec2(-0.30,-0.14)) - 0.46, length(vUv - vec2(0.30,-0.12)) - 0.44));
            float holeR = smoothstep(0.46, 0.98, vProg) * 0.88;
            d = max(dOut, holeR > 0.01 ? (holeR - length(vUv - vec2(-0.06, 0.06))) : -99.0); border = 0.09;
            float sh = smoothstep(0.06, 0.11, dot(vUv, normalize(vec2(0.65, -0.75))) - 0.14);
            fillCol = mix(mix(vCol, vec3(1.0), 0.28), vCol * 0.78, sh);
          } else if (uKind < 3.5){
            vec2 q = abs(vUv); d = (q.x * 0.92 + q.y * 1.15) - 0.82; border = 0.16;
            fillCol = mix(vCol, vec3(1.0), (1.0 - smoothstep(0.32, 0.38, length(vUv))) * 0.85);
          } else {
            d = sdStar4(vUv); border = 0.11;
            float fwK = max(fwidth(d), 0.02);
            fillCol = mix(vCol, vec3(1.0), (1.0 - smoothstep(-fwK, fwK, d + 0.25)) * 0.88);
          }
          float fw = min(0.14, max(fwidth(d), 0.016));
          float a = 1.0 - smoothstep(-fw, fw, d); if (a < 0.01) discard;
          float fill = 1.0 - smoothstep(-fw, fw, d + max(border, fw * 2.2));
          gl_FragColor = vec4(mix(uInk, fillCol, fill), a);
          #include <colorspace_fragment>
        }`,
      side: THREE.DoubleSide, transparent: true, depthWrite: false, depthTest: false,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, max);
    mesh.count = 0; mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 10;
    targetScene.add(mesh);
    return { mesh, progAttr, max, ps: [], kind };
  }
  burst(sys, n, { origin = [0,0,0], speed = 4, colors = TIERS[5].fx, up = 0.4, life = 0.9, g = 0, size = 1, drag = 0.92, ringR = 0.15 } = {}){
    for (let i = 0; i < n && sys.ps.length < sys.max; i++){
      const a = ringR > 0 ? (i / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.5 : Math.random() * Math.PI * 2;
      const s = speed * (0.45 + Math.random() * 0.65);
      sys.ps.push({
        p: new THREE.Vector3(origin[0] + Math.cos(a) * ringR, origin[1] + Math.sin(a) * ringR, origin[2] || 0.6),
        v: new THREE.Vector3(Math.cos(a) * s, Math.sin(a) * s + up, 0),
        r: new THREE.Vector3(Math.random()*6, Math.random()*6, Math.random()*6),
        rv: new THREE.Vector3((Math.random()-.5)*10, (Math.random()-.5)*10, (Math.random()-.5)*8),
        c: colors[(Math.random() * colors.length) | 0],
        life: life * (0.75 + Math.random() * 0.45), age: 0, g, size: size * (0.72 + Math.random() * 0.52), drag,
      });
    }
  }
  spawnBurst({ x = 0, y = 0, z = -0.3, color = '#ff5268', core = '#ffffff', holo = false, spikes = 14, maxScale = 2.6, dur = 460 } = {}){
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uCol: { value: new THREE.Color(color) }, uCore: { value: new THREE.Color(core) }, uInk: { value: INK_COL },
        uHolo: { value: holo ? 1 : 0 }, uSpikes: { value: spikes }, uSeed: { value: Math.random() * 6.28 },
        uOuterR: { value: 0.2 }, uInnerR: { value: 0 }, uOp: { value: 1 },
      },
      vertexShader: FX_VERT, fragmentShader: BURST_FRAG, transparent: true, depthWrite: false, depthTest: false,
    });
    const m = new THREE.Mesh(this.quadGeo, mat);
    m.position.set(x, y, z); m.scale.setScalar(0.1);
    const parent = z >= 0 ? this.fxScene : this.bgScene;
    parent.add(m);
    const rec = { t: 0, dur: dur / 1000, parent, m, mat, kind: 'burst', maxScale, rot0: Math.random() * 6.28 };
    this.active.add(rec);
  }
  spawnWave({ x = 0, y = 0, z = -0.35, color = '#ff5268', core = '#ffffff', holo = false, maxScale = 3.4, dur = 540, thick = 0.11 } = {}){
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uCol: { value: new THREE.Color(color) }, uCore: { value: new THREE.Color(core) }, uInk: { value: INK_COL },
        uHolo: { value: holo ? 1 : 0 }, uSeed: { value: Math.random() * 6.28 }, uOp: { value: 1 }, uTh: { value: thick },
      },
      vertexShader: FX_VERT, fragmentShader: WAVE_FRAG, transparent: true, depthWrite: false, depthTest: false,
    });
    const m = new THREE.Mesh(this.quadGeo, mat);
    m.position.set(x, y, z); m.scale.setScalar(0.15);
    const parent = z >= 0 ? this.fxScene : this.bgScene;
    parent.add(m);
    const rec = { t: 0, dur: dur / 1000, parent, m, mat, kind: 'wave', maxScale, thick0: thick };
    this.active.add(rec);
  }
  triggerFissure({ x = 0, y = 0, color = '#ff5268', holo = false, dur = 260, peak = 0.85 } = {}){
    this.fissure.position.set(x, y, 1.4);
    this.fissure.visible = true;
    const u = this.fissure.material.uniforms;
    u.col.value.set(color); u.holo.value = holo ? 1 : 0; u.a.value = 1; u.thick.value = 0.1;
    this._fiss = { t: 0, dur: dur / 1000, peak };
  }
  step(dt){
    if (this._fiss){
      this._fiss.t += dt;
      const e = Math.min(1, this._fiss.t / this._fiss.dur);
      const u = this.fissure.material.uniforms;
      u.thick.value = 0.10 + easeOutCubic(e) * this._fiss.peak;
      u.a.value = e < 0.72 ? 1.0 : 1.0 - (e - 0.72) / 0.28;
      if (e >= 1){ u.a.value = 0; this.fissure.visible = false; this._fiss = null; }
    }
    for (const r of [...this.active]){
      r.t += dt;
      const e = Math.min(1, r.t / r.dur);
      const k = easeOutQuart(e);
      if (r.kind === 'burst'){
        r.m.scale.setScalar(0.32 + k * r.maxScale);
        r.m.rotation.z = r.rot0 + e * 0.4;
        r.mat.uniforms.uOuterR.value = 0.34 + k * 0.84;
        r.mat.uniforms.uInnerR.value = e > 0.22 ? easeInCubic((e - 0.22) / 0.78) * 1.18 : 0;
        r.mat.uniforms.uOp.value = e > 0.75 ? 1 - (e - 0.75) / 0.25 : 1;
      } else {
        r.m.scale.setScalar(0.28 + k * r.maxScale);
        r.m.rotation.z = e * 0.45;
        r.mat.uniforms.uTh.value = r.thick0 * (1 - e * 0.65);
        r.mat.uniforms.uOp.value = e > 0.55 ? 1 - (e - 0.55) / 0.45 : 1;
      }
      if (e >= 1){ r.parent.remove(r.m); r.mat.dispose(); this.active.delete(r); }
    }
    for (const sys of this.systems){
      const prevLen = sys.mesh.count;
      if (sys.ps.length === 0){
        if (prevLen !== 0){ sys.mesh.count = 0; sys.mesh.visible = false; }
        continue;
      }
      sys.ps = sys.ps.filter(q => (q.age += dt) < q.life);
      if (sys.ps.length === 0){
        sys.mesh.count = 0; sys.mesh.visible = false;
        continue;
      }
      sys.mesh.visible = true;
      const pa = sys.progAttr.array;
      sys.ps.forEach((q, i) => {
        q.v.y += q.g * dt; q.v.multiplyScalar(Math.pow(q.drag, dt * 60));
        q.p.addScaledVector(q.v, dt); q.r.addScaledVector(q.rv, dt);
        const prog = q.age / q.life; pa[i] = prog;
        if (sys.kind === 2){
          const k = q.size * (0.35 + 0.85 * easeOutCubic(Math.min(1, prog * 6.5))) * (1 - Math.max(0, prog - 0.86) / 0.14);
          this.tmpQ.setFromEuler(this.tmpE.set(0, 0, q.r.z * 0.15)); this.tmpS.set(k, k, k);
        } else if (sys.kind === 3){
          const sp = Math.hypot(q.v.x, q.v.y), fade = Math.min(1, (1 - prog) * 3.5);
          this.tmpQ.setFromEuler(this.tmpE.set(0, 0, Math.atan2(q.v.y, q.v.x)));
          this.tmpS.set(q.size * (0.65 + Math.min(2.0, sp * 0.18)) * fade, q.size * (0.6 + 0.4 * fade), 1);
        } else if (sys.kind === 4){
          const k = q.size * Math.min(1, prog * 7) * Math.min(1, (1 - prog) * 3.2);
          this.tmpQ.setFromEuler(this.tmpE.set(0, 0, q.r.z * 0.25)); this.tmpS.set(k, k, k);
        } else {
          const k = q.size * Math.min(1, (q.life - q.age) * 3);
          this.tmpQ.setFromEuler(this.tmpE.set(Math.sin(q.r.x) * 0.9, Math.sin(q.r.y) * 0.9, q.r.z)); this.tmpS.set(k, k, k);
        }
        this.tmpM.compose(q.p, this.tmpQ, this.tmpS);
        sys.mesh.setMatrixAt(i, this.tmpM);
        sys.mesh.setColorAt(i, this.tmpC.set(q.c));
      });
      sys.mesh.count = sys.ps.length;
      sys.mesh.instanceMatrix.needsUpdate = true;
      sys.progAttr.needsUpdate = true;
      if (sys.mesh.instanceColor) sys.mesh.instanceColor.needsUpdate = true;
    }
  }
}

/* ---------------- tactile Web Audio toy SFX (safe lazy unlock on user gesture) ---------------- */
let _ac = null;
function ac(){ if (!_ac && typeof AudioContext !== 'undefined'){ try { _ac = new AudioContext(); } catch {} } if (_ac?.state === 'suspended') _ac.resume().catch(() => {}); return _ac; }
export const sfx = {
  click(pitch = 420, gain = 0.08){
    const ctx = ac(); if (!ctx) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(pitch, t); o.frequency.exponentialRampToValueAtTime(pitch * 0.42, t + 0.045);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.055);
  },
  pop(tier = 3){
    const ctx = ac(); if (!ctx) return;
    const t = ctx.currentTime, base = 240 + tier * 65;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(base * 0.7, t); o.frequency.exponentialRampToValueAtTime(base * 1.9, t + 0.09);
    g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.15);
  },
  bonk(){
    const ctx = ac(); if (!ctx) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(340, t); o.frequency.exponentialRampToValueAtTime(115, t + 0.09);
    g.gain.setValueAtTime(0.11, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.12);
  },
  chime(notes = [523.25, 659.25, 783.99, 1046.5]){
    const ctx = ac(); if (!ctx) return;
    notes.forEach((f, i) => {
      const t = ctx.currentTime + i * 0.055, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.07, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.38);
    });
  },
};
