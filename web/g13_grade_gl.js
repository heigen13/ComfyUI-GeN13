// ComfyUI-GeN13 - Color Grade preview engine (WebGL2)
//   The same pipeline and the same tables (web/color_grade_lr.json) as nodes/color_grade.py,
//   run on the GPU so the preview follows the sliders while they move.
//   Two kinds of region:
//     proxy : the whole image at preview size (long side <= 1536). Local operators build their
//             edge-preserving base layer here on the same 512-px grid the back end uses, and keep
//             it for the 1:1 view.
//     crop  : a full-resolution window of the image (1:1 view). Pixel filters run on the crop
//             (with a margin); the base layer of the local operators comes from the proxy run,
//             so a crop looks the same as that part of the full image.
//   No module side effects: ComfyUI loads every .js in web/, this file only exports.

const GF_SIDE = 512;
export const MAX_ZOOM = 8;   // 800 %
const KN = 11;
const FINE = [0.6, 1.2, 2.4, 4.8];
const MASK_EDGE = 0.08;
const NR_MARGIN = 132;     // noise reduction support: sum of 2 * 2^l over 6 levels (126) + brightness box (4) + 2
const LOCAL_STAGES = [["highlights", 2], ["shadows", 3], ["texture", 6], ["clarity", 7], ["dehaze", 8]];

export const FIELDS = ["temperature", "tint", "exposure", "contrast", "highlights", "shadows", "whites", "blacks",
  "texture", "clarity", "dehaze", "vibrance", "saturation", "vignette"];
export const EXTRA = ["sharpen", "sharpen_radius", "sharpen_detail", "sharpen_masking",
  "nr_luminance", "nr_lum_detail", "nr_lum_contrast", "nr_color", "nr_color_detail", "nr_color_smoothness",
  "vignette_style", "vignette_midpoint", "vignette_roundness", "vignette_feather", "vignette_highlights", "grain", "grain_size", "grain_roughness"];
const DEFAULTS = { sharpen: 0, sharpen_radius: 1.0, sharpen_detail: 25, sharpen_masking: 0, vignette_midpoint: 50, vignette_roundness: 0,
  vignette_feather: 50, vignette_highlights: 0, grain: 0, grain_size: 25, grain_roughness: 50,
  nr_luminance: 0, nr_lum_detail: 50, nr_lum_contrast: 0, nr_color: 0, nr_color_detail: 50, nr_color_smoothness: 50 };
export const VIG_STYLES = ["Highlight Priority", "Color Priority", "Paint Overlay"];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
function pyRound(x) { const f = Math.floor(x), d = x - f; if (d > 0.5) return f + 1; if (d < 0.5) return f; return f % 2 === 0 ? f : f + 1; }

export function normalize(v) {
  const p = {};
  for (const k of FIELDS) { const x = +(v[k] || 0); p[k] = k === "exposure" ? clamp(x, -5, 5) : clamp(x / 100, -1, 1); }
  const g = (k) => (v[k] == null || !Number.isFinite(+v[k]) ? DEFAULTS[k] : +v[k]);
  p.sharpen = clamp(g("sharpen") / 100, 0, 1.5);
  p.sharpen_radius = clamp(g("sharpen_radius"), 0.5, 3.0);
  p.sharpen_detail = clamp(g("sharpen_detail") / 100, 0, 1);
  p.sharpen_masking = clamp(g("sharpen_masking") / 100, 0, 1);
  const st = v.vignette_style;
  p.vignette_style = typeof st === "number" && Number.isFinite(st) ? clamp(Math.round(st), 0, 2) : Math.max(0, VIG_STYLES.indexOf(String(st)));
  p.vignette_midpoint = clamp(g("vignette_midpoint"), 0, 100);
  p.vignette_roundness = clamp(g("vignette_roundness"), -100, 100);
  p.vignette_feather = clamp(g("vignette_feather"), 0, 100);
  p.vignette_highlights = clamp(g("vignette_highlights"), 0, 100);
  p.grain = clamp(g("grain") / 100, 0, 1);
  p.grain_size = clamp(g("grain_size") / 100, 0, 1);
  p.grain_roughness = clamp(g("grain_roughness") / 100, 0, 1);
  for (const k of NR_FIELDS) p[k] = clamp(g(k), 0, 100);   // noise reduction keeps the 0..100 values
  return p;
}
export const isIdentity = (p) => FIELDS.every((k) => p[k] === 0) && p.sharpen === 0 && p.grain === 0 && !(p.nr_luminance > 0) && !(p.nr_color > 0);

// ── matrices (same numbers as the Python file) ──
const mul = (A, B) => A.map((r) => B[0].map((_, j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const inv = (m) => {
  const d = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  return [[(m[1][1] * m[2][2] - m[1][2] * m[2][1]) / d, (m[0][2] * m[2][1] - m[0][1] * m[2][2]) / d, (m[0][1] * m[1][2] - m[0][2] * m[1][1]) / d],
    [(m[1][2] * m[2][0] - m[1][0] * m[2][2]) / d, (m[0][0] * m[2][2] - m[0][2] * m[2][0]) / d, (m[0][2] * m[1][0] - m[0][0] * m[1][2]) / d],
    [(m[1][0] * m[2][1] - m[1][1] * m[2][0]) / d, (m[0][1] * m[2][0] - m[0][0] * m[2][1]) / d, (m[0][0] * m[1][1] - m[0][1] * m[1][0]) / d]];
};
const S2X = [[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]];
const BRAD = [[1.0478112, 0.0228866, -0.0501270], [0.0295424, 0.9904844, -0.0170491], [-0.0092345, 0.0150436, 0.7521316]];
const PP2X = [[0.7976749, 0.1351917, 0.0313534], [0.2880402, 0.7118741, 0.0000857], [0.0, 0.0, 0.8252100]];
const S2P = mul(mul(inv(PP2X), BRAD), S2X), P2S = inv(S2P);
const BRADM = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
const LMS_A = mul(BRADM, PP2X), LMS_Ai = inv(LMS_A);
const m3 = (M) => new Float32Array([M[0][0], M[1][0], M[2][0], M[0][1], M[1][1], M[2][1], M[0][2], M[1][2], M[2][2]]); // row-major -> GLSL column-major

const qint = (a50, a100, u) => a50.map((v, i) => (4 * v - a100[i]) * u + (2 * a100[i] - 4 * v) * u * u);
const pickTab = (T, key, s) => { const sg = s > 0 ? "p" : "m"; return qint(T[key + "_" + sg + "050"], T[key + "_" + sg + "100"], Math.abs(s)); };

// ── Detail / Effects tables (same algorithms as nodes/color_grade.py) ──
function lerpGrid(xs, x) {
  x = clamp(+x, xs[0], xs[xs.length - 1]);
  let i = 0;
  while (i < xs.length - 2 && x > xs[i + 1]) i++;
  return [i, (x - xs[i]) / (xs[i + 1] - xs[i])];
}
const bil = (G, i, j, t, u) => G[i][j].map((v, n) => v * (1 - t) * (1 - u) + G[i + 1][j][n] * t * (1 - u) + G[i][j + 1][n] * (1 - t) * u + G[i + 1][j + 1][n] * t * u);
const bil1 = (G, i, j, t, u) => G[i][j] * (1 - t) * (1 - u) + G[i + 1][j] * t * (1 - u) + G[i][j + 1] * (1 - t) * u + G[i + 1][j + 1] * t * u;
function solve(A, b) {                       // small dense system, partial pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}
// detail 0-100, amount 0-150, radius 0.5-3 -> { w: 6 band weights, L: soft limit }
export function sharpParams(T, detail, amount, radius) {
  const S = T.sharp, F = S.F;
  const [i, t] = lerpGrid(S.D, detail), [j, u] = lerpGrid(S.A, amount);
  const H = bil(S.H, i, j, t, u), L = bil1(S.L, i, j, t, u);
  const [k, v] = lerpGrid(S.QD, detail), [m, s] = lerpGrid(S.QR.map(Math.log), Math.log(radius));
  const Q = bil(S.Q, k, m, v, s), QL = bil1(S.QL, k, m, v, s);
  const sc = S.scales, nb = sc.length - 1;
  const g = sc.map((c) => F.map((f) => (c === 0 ? 1 : Math.exp(-2 * (Math.PI * f * c * radius) ** 2))));
  const A = F.map((_, n) => Array.from({ length: nb }, (_, q) => g[q][n] - g[q + 1][n]));
  const y = F.map((_, n) => (H[n] - 1) * Q[n]);
  const AtA = Array.from({ length: nb }, (_, a) => Array.from({ length: nb }, (_, b) => A.reduce((z, r) => z + r[a] * r[b], 0) + (a === b ? S.ridge : 0)));
  const Aty = Array.from({ length: nb }, (_, a) => A.reduce((z, r, n) => z + r[a] * y[n], 0));
  return { w: solve(AtA, Aty), L: L * QL };
}
// midpoint / feather -> shape distance (0..1, n samples) -> equivalent default radius
export function vigReqLut(T, mid, feather, n = 1024) {
  const V = T.vig, G = V.mf_grid, lev = V.lev;
  const [i, a] = lerpGrid(G, mid), [j, b] = lerpGrid(G, feather);
  const dl = bil(V.mf, i, j, a, b);
  for (let q = 1; q < dl.length; q++) dl[q] = Math.max(dl[q], dl[q - 1]);
  const out = new Float32Array(n);
  for (let q = 0; q < n; q++) {
    const d = q / (n - 1);
    if (d < dl[0]) { out[q] = dl[0] > 1e-6 ? (lev[0] * d) / dl[0] : 0; continue; }
    if (d >= dl[dl.length - 1]) { out[q] = 1; continue; }
    let k = 0; while (k < dl.length - 2 && d >= dl[k + 1]) k++;
    const span = dl[k + 1] - dl[k];
    out[q] = span > 1e-12 ? lev[k] + ((lev[k + 1] - lev[k]) * (d - dl[k])) / span : lev[k + 1];
  }
  return out;
}
const cr = (p0, p1, p2, p3, t) => 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
// style 0/1/2, amount -100..100, highlights 0..100 -> { t0, th } (21 x 17 flat Float32Array, th null when unused)
export function vigTables(T, style, amount, hl) {
  const V = T.vig, a = Math.abs(amount), paint = style === 2;
  const key = (paint ? "s3" : "s1") + (amount < 0 ? "n" : "p");
  const tab = (idx, hv) => {
    if (key !== "s1n") return V[key][idx].flat();
    const [q, t] = lerpGrid(V.H, hv), A = V.s1n[idx][q].flat(), B = V.s1n[idx][q + 1].flat();
    return A.map((x, n) => x * (1 - t) + B[n] * t);
  };
  const at = (hv) => {
    const nodes = [new Array(21 * 17).fill(0), ...[0, 1, 2, 3].map((q) => tab(q, hv))];
    const get = (k) => (k < 0 ? nodes[1].map((x) => -x) : k > 4 ? nodes[4].map((x, n) => 2 * x - nodes[3][n]) : nodes[k]);
    const x = Math.min(a, 100) / 25, q = Math.min(Math.floor(x), 3), t = x - q;
    const p0 = get(q - 1), p1 = get(q), p2 = get(q + 1), p3 = get(q + 2);
    return Float32Array.from(p1, (_, n) => cr(p0[n], p1[n], p2[n], p3[n], t));
  };
  return { t0: at(0), th: !paint && amount < 0 && hl > 0 ? at(hl) : null };
}
export function grainKernel(T, size, rough) {
  const G = T.grain, [i, a] = lerpGrid(G.S, size), [j, b] = lerpGrid(G.R, rough);
  const K = G.k, out = new Float32Array(81);
  for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) {
    out[y * 9 + x] = K[i][j][y][x] * (1 - a) * (1 - b) + K[i + 1][j][y][x] * a * (1 - b) + K[i][j + 1][y][x] * (1 - a) * b + K[i + 1][j + 1][y][x] * a * b;
  }
  return out;
}
// how much the kernel is stretched at this resolution (1 at or below 1024 px: cells never finer than pixels), same as grain_keff()
export function grainKeff(T, size, W, H) {
  const G = T.grain, k = Math.max(Math.max(Math.min(W, H), 1) / G.res_ref, 1);
  const [i, t] = lerpGrid(G.S, size), c = G.keff_c[i] * (1 - t) + G.keff_c[i + 1] * t;
  return k ** Math.log2(1 + c);
}
// amplitude at this resolution: 1 at 1024 px, the measured gain_2k(size) at 2048 px, log2-interpolated between, same as grain_gain()
export function grainGain(T, size, W, H) {
  const G = T.grain, k = Math.max(Math.max(Math.min(W, H), 1) / G.res_ref, 1);
  const [i, t] = lerpGrid(G.S, size), g2 = G.gain_2k[i] * (1 - t) + G.gain_2k[i + 1] * t;
  return g2 ** Math.log2(k);
}
// the 9x9 kernel stretched by keff and sampled per pixel (bilinear), energy kept equal to the 9x9 kernel; same as grain_kernel_px()
export function grainKernelPx(T, size, rough, keff) {
  const K9 = grainKernel(T, size, rough);
  if (Math.abs(keff - 1) < 1e-6) return { ker: K9, r: 4 };
  const r = Math.ceil(4 * keff), n = 2 * r + 1, xs = new Float64Array(n);
  for (let i = 0; i < n; i++) xs[i] = (i - r) / keff;
  const at = (row, x) => {                       // linear interpolation of a 9-entry row at cell coordinate x (|x| <= 4)
    const u = x + 4, i0 = Math.min(Math.floor(u), 7), f = u - i0;
    return row[i0] * (1 - f) + row[i0 + 1] * f;
  };
  const Kx = new Float64Array(9 * n);           // rows of K9 resampled along x
  for (let i = 0; i < 9; i++) for (let j = 0; j < n; j++) Kx[i * n + j] = Math.abs(xs[j]) <= 4 ? at(K9.subarray(i * 9, i * 9 + 9), xs[j]) : 0;
  const ker = new Float32Array(n * n), col = new Float64Array(9);
  let e9 = 0, e = 0;
  for (let i = 0; i < 81; i++) e9 += K9[i] * K9[i];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < 9; i++) col[i] = Kx[i * n + j];
    for (let y = 0; y < n; y++) { const v = Math.abs(xs[y]) <= 4 ? at(col, xs[y]) : 0; ker[y * n + j] = v; e += v * v; }
  }
  const s = Math.sqrt(e9 / Math.max(e, 1e-12));
  for (let i = 0; i < n * n; i++) ker[i] *= s;
  return { ker, r };
}

// ── noise reduction parameters (same as nr_params() in color_grade.py) ──
export const NR_FIELDS = ["nr_luminance", "nr_lum_detail", "nr_lum_contrast", "nr_color", "nr_color_detail", "nr_color_smoothness"];
const interp = (xs, ys, v) => {
  if (v <= xs[0]) return ys[0];
  if (v >= xs[xs.length - 1]) return ys[ys.length - 1];
  let i = 0; while (v > xs[i + 1]) i++;
  return ys[i] + ((ys[i + 1] - ys[i]) * (v - xs[i])) / (xs[i + 1] - xs[i]);
};
export function nrParams(T, p) {
  const N = T.nr, out = {};
  for (const [key, strength, det, third] of [["lum", p.nr_luminance, p.nr_lum_detail, p.nr_lum_contrast], ["col", p.nr_color, p.nr_color_detail, p.nr_color_smoothness]]) {
    const t = N[key];
    if (!(strength > 0)) { out[key] = null; continue; }
    const s = Math.max(strength, t.S[0]);
    const lsr = interp(t.S, t.lsr, s) + interp(t.D, t.dlsr, det), qq = interp(t.S, t.qq, s) + interp(t.X, t.dqq, third);
    const ka = interp(t.S, t.ka, s) + interp(t.D, t.dka, det), kb = interp(t.S, t.kb, s) + interp(t.X, t.dkb, third);
    const fade = Math.min(1, strength / t.S[0]), sr0 = Math.exp(lsr), q = t.qmax / (1 + Math.exp(-qq));
    const sr = [], k = [];
    for (let l = 0; l < N.levels; l++) { sr.push(sr0 * q ** l); k.push(1 - (1 - 1 / (1 + Math.exp(-(ka + kb * l)))) * fade); }
    out[key] = { sr, k, pw: t.pw };
  }
  out.b = N.lum.b; out.levels = N.levels;
  return out.lum || out.col ? out : null;
}

// b after a, both curves on the same uniform grid (null = unchanged)
function composeCurves(a, b) {
  if (!a) return b;
  if (!b) return a;
  return [0, 1, 2].map((k) => {
    const B = b[k], n = B.length - 1;
    return Float64Array.from(a[k], (x) => { const t = clamp(x, 0, 1) * n, i = Math.min(Math.floor(t), n - 1), f = t - i; return B[i] + (B[i + 1] - B[i]) * f; });
  });
}

// ── shaders ──
const VS = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
out vec4 o;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float linX(float x){ return x <= 0.04045 ? x / 12.92 : pow((max(x, 0.0) + 0.055) / 1.055, 2.4); }
float encX(float x){ x = max(x, 0.0); return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055; }
vec3 lin3(vec3 c){ return vec3(linX(c.r), linX(c.g), linX(c.b)); }
vec3 enc3(vec3 c){ return vec3(encX(c.r), encX(c.g), encX(c.b)); }
ivec2 P(){ return ivec2(gl_FragCoord.xy); }
// Color Wheels: linear sRGB -> ProPhoto (encoded) -> three 1-D curves (rows of W, n + 1 samples) -> linear sRGB
vec3 wheelLin(vec3 c, sampler2D W, mat3 A, mat3 Ai, float n){
  vec3 e = enc3(clamp(A * c, 0.0, 1.0)), r;
  for (int ch = 0; ch < 3; ch++) {
    float t = clamp(e[ch], 0.0, 1.0) * n; int i = min(int(t), int(n) - 1); float f = t - float(i);
    r[ch] = mix(texelFetch(W, ivec2(i, ch), 0).r, texelFetch(W, ivec2(i + 1, ch), 0).r, f);
  }
  return clamp(Ai * lin3(clamp(r, 0.0, 1.0)), 0.0, 1.0);
}
vec3 applyLuma(vec3 c, float yo, float yn){
  vec3 r = yo > 1e-7 ? c * (yn / yo) : vec3(yn);
  float yl = clamp(yn, 0.0, 1.0), m = max(max(r.r, r.g), r.b);
  if (m > 1.0) r = yl + (r - yl) * (1.0 - yl) / max(m - yl, 1e-6);
  return r;
}
`;
const FS = {
  // source (8-bit sRGB) -> ProPhoto, sRGB-curve encoded
  init: `uniform sampler2D S, WL; uniform ivec2 off; uniform mat3 M, Mi; uniform int useW; uniform float wn;
void main(){ vec3 c = lin3(texelFetch(S, P() + off, 0).rgb); if (useW == 1) c = wheelLin(c, WL, M, Mi, wn);
  vec3 p = clamp(M * c, 0.0, 1.0); o = vec4(enc3(p), 1.0); }`,
  // ── noise reduction (LR Detail panel): 6-level a-trous edge-aware filter, same table and formula as color_grade.py ──
  // source -> (L, chroma) in sRGB-encoded values; wheels before this Color Grade are applied first
  nrsrc: `uniform sampler2D S, WL; uniform ivec2 off; uniform mat3 M, Mi; uniform int useW; uniform float wn;
void main(){ vec3 c = texelFetch(S, P() + off, 0).rgb; if (useW == 1) c = enc3(wheelLin(lin3(c), WL, M, Mi, wn));
  float L = dot(c, LUMA); o = vec4(L, c - L); }`,
  // 9-px mirrored box along dir; fin = 1: brightness (9x9 mean of L) -> luminance threshold scale (7-point table)
  nrbox: `uniform sampler2D X; uniform ivec2 dir, sz; uniform int fin; uniform float bt[7];
int mir(int i, int n){ int p = 2 * max(n - 1, 1); i = abs(i) % p; return i >= n ? p - i : i; }
void main(){ ivec2 q = P(); float a = 0.0;
  for (int i = -4; i <= 4; i++) { ivec2 s = q + dir * i; a += texelFetch(X, ivec2(mir(s.x, sz.x), mir(s.y, sz.y)), 0).r; }
  a /= 9.0;
  if (fin == 1) { float t = clamp(a, 0.002, 1.0) * 6.0; int j = min(int(t), 5); float f = t - float(j); a = exp(mix(bt[j], bt[j + 1], f)); }
  o = vec4(a, 0.0, 0.0, 1.0); }`,
  // one level: 5x5 B3 taps at spacing d, mirrored edges; luminance (x) and chroma (yzw) weighted separately
  nrlev: `uniform sampler2D C, Bs; uniform int d, doL, doC; uniform ivec2 sz; uniform float srL, srC, pwL, pwC;
int mir(int i, int n){ int p = 2 * max(n - 1, 1); i = abs(i) % p; return i >= n ? p - i : i; }
void main(){ ivec2 q = P(); vec4 c0 = texelFetch(C, q, 0);
  const float B3[5] = float[5](0.0625, 0.25, 0.375, 0.25, 0.0625);
  float sl = srL * texelFetch(Bs, q, 0).r, nL = 0.0, dL = 0.0, dC = 0.0; vec3 nC = vec3(0.0);
  for (int j = 0; j < 5; j++) for (int i = 0; i < 5; i++) {
    ivec2 s = q + ivec2(i - 2, j - 2) * d;
    vec4 v = texelFetch(C, ivec2(mir(s.x, sz.x), mir(s.y, sz.y)), 0);
    float h = B3[j] * B3[i];
    float wl = h * exp(-pow(abs(v.x - c0.x) / sl + 1e-6, pwL)); nL += wl * v.x; dL += wl;
    float wc = h * exp(-pow(sqrt(dot(v.yzw - c0.yzw, v.yzw - c0.yzw) + 1e-12) / srC + 1e-6, pwC)); nC += wc * v.yzw; dC += wc;
  }
  o = vec4(doL == 1 ? nL / dL : c0.x, doC == 1 ? nC / dC : c0.yzw); }`,
  // detail kept at this level: acc += k * (cur - next)
  nracc: `uniform sampler2D C, N, A; uniform float kL, kC; uniform int first;
void main(){ ivec2 q = P(); vec4 d = texelFetch(C, q, 0) - texelFetch(N, q, 0); vec4 a = first == 1 ? vec4(0.0) : texelFetch(A, q, 0);
  o = a + vec4(kL * d.x, kC * d.yzw); }`,
  // coarsest level + kept detail -> sRGB-encoded rgb (read by init in place of the source)
  nrfin: `uniform sampler2D C, A;
void main(){ ivec2 q = P(); vec4 v = texelFetch(C, q, 0) + texelFetch(A, q, 0); o = vec4(clamp(v.x + v.yzw, 0.0, 1.0), 1.0); }`,
  // Color Wheels only (no Color Grade in the chain): source -> curves -> linear sRGB
  srcw: `uniform sampler2D S, WL; uniform ivec2 off; uniform mat3 M, Mi; uniform float wn;
void main(){ o = vec4(wheelLin(lin3(texelFetch(S, P() + off, 0).rgb), WL, M, Mi, wn), 1.0); }`,
  // Color Wheels after Color Grade: linear sRGB -> curves -> linear sRGB
  wheel: `uniform sampler2D L, WL; uniform mat3 M, Mi; uniform float wn;
void main(){ o = vec4(wheelLin(texelFetch(L, P(), 0).rgb, WL, M, Mi, wn), 1.0); }`,
  // temperature / tint / exposure in LR's scene-linear space (table g: encoded -> stops)
  wbexp: `uniform sampler2D E, G; uniform mat3 M; uniform float e2;
float gi(float x){ float t = clamp(x, 0.0, 1.0) * 1024.0; int i = min(int(t), 1023); float f = t - float(i);
  return mix(texelFetch(G, ivec2(i, 0), 0).r, texelFetch(G, ivec2(i + 1, 0), 0).r, f); }
float ginv(float v){
  float g0 = texelFetch(G, ivec2(0, 0), 0).r, gn = texelFetch(G, ivec2(1024, 0), 0).r;
  v = clamp(v, g0, gn);
  int lo = 0, hi = 1024;
  while (hi - lo > 1) { int m = (lo + hi) / 2; if (texelFetch(G, ivec2(m, 0), 0).r < v) lo = m; else hi = m; }
  float a = texelFetch(G, ivec2(lo, 0), 0).r, b = texelFetch(G, ivec2(hi, 0), 0).r;
  return (float(lo) + clamp((v - a) / max(b - a, 1e-9), 0.0, 1.0)) / 1024.0;
}
void main(){ vec3 e = texelFetch(E, P(), 0).rgb;
  vec3 s = M * vec3(exp2(gi(e.r)), exp2(gi(e.g)), exp2(gi(e.b))) * e2;
  s = log2(max(s, vec3(1e-12)));
  o = vec4(ginv(s.r), ginv(s.g), ginv(s.b), 1.0); }`,
  // contrast / whites / blacks: 257-sample delta curve
  curve: `uniform sampler2D E, L;
float d(float x){ float t = clamp(x, 0.0, 1.0) * 256.0; int i = min(int(t), 255); float f = t - float(i);
  return mix(texelFetch(L, ivec2(i, 0), 0).r, texelFetch(L, ivec2(i + 1, 0), 0).r, f); }
void main(){ vec3 e = texelFetch(E, P(), 0).rgb; o = vec4(clamp(e + vec3(d(e.r), d(e.g), d(e.b)), 0.0, 1.0), 1.0); }`,
  luma: `uniform sampler2D E;
void main(){ float y = clamp(dot(texelFetch(E, P(), 0).rgb, LUMA), 0.0, 1.0); o = vec4(y, 0.0, 0.0, 1.0); }`,
  // area resize (adaptive average pool) -> (p, p*p)
  down: `uniform sampler2D Y; uniform ivec2 inS, outS;
void main(){ ivec2 q = P();
  int x0 = (q.x * inS.x) / outS.x, x1 = ((q.x + 1) * inS.x + outS.x - 1) / outS.x;
  int y0 = (q.y * inS.y) / outS.y, y1 = ((q.y + 1) * inS.y + outS.y - 1) / outS.y;
  float a = 0.0;
  for (int y = y0; y < y1; y++) for (int x = x0; x < x1; x++) a += texelFetch(Y, ivec2(x, y), 0).r;
  float p = a / float((x1 - x0) * (y1 - y0)); o = vec4(p, p * p, 0.0, 1.0); }`,
  // separable box average, replicate edges
  box: `uniform sampler2D X; uniform int r; uniform ivec2 dir, sz;
void main(){ ivec2 q = P(); vec4 a = vec4(0.0);
  for (int i = -r; i <= r; i++) a += texelFetch(X, clamp(q + dir * i, ivec2(0), sz - 1), 0);
  o = a / float(2 * r + 1); }`,
  ab: `uniform sampler2D X; uniform float eps;
void main(){ vec4 m = texelFetch(X, P(), 0); float v = max(m.g - m.r * m.r, 0.0); float a = v / (v + eps); o = vec4(a, m.r - a * m.r, 0.0, 1.0); }`,
  // separable Gaussian, truncated at 4 sigma, replicate edges
  gauss: `uniform sampler2D X; uniform float sigma; uniform int r; uniform ivec2 dir, sz;
void main(){ ivec2 q = P(); vec4 a = vec4(0.0); float ws = 0.0;
  for (int i = -r; i <= r; i++) { float t = float(i) / sigma, w = exp(-0.5 * t * t); a += w * texelFetch(X, clamp(q + dir * i, ivec2(0), sz - 1), 0); ws += w; }
  o = a / ws; }`,
  // local operator: base-layer tone + detail modulation + four fine bands (same coefficients on R, G, B)
  local: `uniform sampler2D E, Y, AB, G1, G2, G3, G4; uniform float c[26];
uniform vec2 k, off, fullS; uniform ivec2 smallS;
vec2 abAt(vec2 Xf){
  vec2 s = max(Xf * vec2(smallS) / fullS - 0.5, 0.0);
  ivec2 i0 = min(ivec2(floor(s)), smallS - 1), i1 = min(i0 + 1, smallS - 1); vec2 f = s - floor(s);
  vec2 a = mix(texelFetch(AB, i0, 0).rg, texelFetch(AB, ivec2(i1.x, i0.y), 0).rg, f.x);
  vec2 b = mix(texelFetch(AB, ivec2(i0.x, i1.y), 0).rg, texelFetch(AB, i1, 0).rg, f.x);
  return mix(a, b, f.y);
}
void main(){ ivec2 q = P();
  vec3 e = texelFetch(E, q, 0).rgb; float y = texelFetch(Y, q, 0).r;
  vec2 ab = abAt((vec2(q) + 0.5) * k + off);
  float B = clamp(ab.x * y + ab.y, 0.0, 1.0);
  float t = B * 10.0; int j = min(int(t), 9); float f = t - float(j);
  float tone = mix(c[j], c[j + 1], f), det = mix(c[11 + j], c[12 + j], f);
  vec3 g1 = texelFetch(G1, q, 0).rgb, g2 = texelFetch(G2, q, 0).rgb, g3 = texelFetch(G3, q, 0).rgb, g4 = texelFetch(G4, q, 0).rgb;
  vec3 fine = (e - g1) * c[22] + (g1 - g2) * c[23] + (g2 - g3) * c[24] + (g3 - g4) * c[25];
  o = vec4(clamp(e + tone + det * (e - B) + fine, 0.0, 1.0), 1.0); }`,
  // vibrance (encoded, around the channel mean) + saturation (ProPhoto linear) -> linear sRGB
  vibsat: `uniform sampler2D E; uniform float kvib, sat; uniform mat3 M;
void main(){ vec3 e = texelFetch(E, P(), 0).rgb;
  if (kvib != 1.0) { float m = (e.r + e.g + e.b) / 3.0; e = clamp(m + (e - m) * kvib, 0.0, 1.0); }
  vec3 p = lin3(e);
  if (sat != 0.0) { float y = dot(p, vec3(0.2880402, 0.7118741, 0.0000857)); p = max(y + (p - y) * (1.0 + sat), 0.0); }
  vec3 l = clamp(M * p, 0.0, 1.0);
  l = mix(l, vec3(1.0), vec3(greaterThan(l, vec3(0.9999))));
  l = mix(l, vec3(0.0), vec3(lessThan(l, vec3(1e-7))));
  o = vec4(l, 1.0); }`,
  lumaenc: `uniform sampler2D L;
void main(){ float y = dot(texelFetch(L, P(), 0).rgb, LUMA); o = vec4(encX(y), y, 0.0, 1.0); }`,
  // sharpening (Detail panel): band sum h (accumulated from six Gaussian blurs of the encoded luma), tanh soft limit, edge masking
  axpy: `uniform sampler2D A, B; uniform float a0, c;
void main(){ ivec2 q = P(); o = vec4(a0 * texelFetch(A, q, 0).r + c * texelFetch(B, q, 0).r, 0.0, 0.0, 1.0); }`,
  sharp: `uniform sampler2D L, Pt, Hs, Gm; uniform float lim, mask, rad; uniform ivec2 sz;
void main(){ ivec2 q = P(); vec3 c = texelFetch(L, q, 0).rgb; vec2 py = texelFetch(Pt, q, 0).rg; float h = texelFetch(Hs, q, 0).r;
  if (mask > 0.0) {
    float g = texelFetch(Gm, q, 0).r;
    float gy = q.y < sz.y - 1 ? texelFetch(Gm, q + ivec2(0, 1), 0).r - g : 0.0;
    float gx = q.x < sz.x - 1 ? texelFetch(Gm, q + ivec2(1, 0), 0).r - g : 0.0;
    float t = mask * ${MASK_EDGE.toFixed(2)}, lo = t * 0.5;
    float u = clamp((sqrt(gx * gx + gy * gy) * rad - lo) / max(t - lo, 1e-6), 0.0, 1.0);
    h *= u * u * (3.0 - 2.0 * u);
  }
  o = vec4(applyLuma(c, py.y, linX(max(py.x + lim * tanh(h / lim), 0.0))), 1.0); }`,
  // vignette (Post-Crop Vignetting): shape distance -> equivalent radius (RQ) -> radius x level tables
  //   Highlight / Color Priority: hue-preserving curve on ProPhoto encoded max / min, middle interpolated linearly
  //   Paint Overlay: each sRGB channel
  vig: `uniform sampler2D L, RQ, T0, TH; uniform int style, useH; uniform float rnd, asp; uniform vec2 hwhh, rxry, k, off, fullS; uniform mat3 M, Mi;
float look(sampler2D T, float r, float v){ float R = clamp(r, 0.0, 1.0) * 20.0; int r0 = min(int(R), 19); float fr = R - float(r0);
  float Lv = clamp(v, 0.0, 1.0) * 16.0; int l0 = min(int(Lv), 15); float fl = Lv - float(l0);
  float a = mix(texelFetch(T, ivec2(l0, r0), 0).r, texelFetch(T, ivec2(l0 + 1, r0), 0).r, fl);
  float b = mix(texelFetch(T, ivec2(l0, r0 + 1), 0).r, texelFetch(T, ivec2(l0 + 1, r0 + 1), 0).r, fl);
  return mix(a, b, fr); }
void main(){ ivec2 q = P(); vec3 c = clamp(texelFetch(L, q, 0).rgb, 0.0, 1.0);
  vec2 X = (vec2(q) + 0.5) * k + off - 0.5;
  vec2 f = vec2(fullS.x > 1.0 ? -1.0 + 2.0 * X.x / (fullS.x - 1.0) : 0.0, fullS.y > 1.0 ? -1.0 + 2.0 * X.y / (fullS.y - 1.0) : 0.0);
  float d;
  if (rnd >= 0.0) d = sqrt(f.x * asp * f.x * asp + f.y * f.y) / sqrt(asp * asp + 1.0);
  else d = length(max(abs(f) * hwhh - (hwhh - rxry), 0.0) / rxry) * 0.70710678;
  float t = clamp(d, 0.0, 1.0) * 1023.0; int i = min(int(t), 1022);
  float r = mix(texelFetch(RQ, ivec2(i, 0), 0).r, texelFetch(RQ, ivec2(i + 1, 0), 0).r, t - float(i));
  vec3 e = clamp(enc3(c), 0.0, 1.0), oe;
  if (style == 2) { for (int ch = 0; ch < 3; ch++) oe[ch] = clamp(e[ch] + look(T0, r, e[ch]), 0.0, 1.0); }
  else {
    vec3 pp = clamp(M * c, 0.0, 1.0), E = enc3(pp);
    float mx = max(E.r, max(E.g, E.b)), mn = min(E.r, min(E.g, E.b));
    float mx2 = clamp(mx + look(T0, r, mx), 0.0, 1.0), mn2 = clamp(mn + look(T0, r, mn), 0.0, 1.0);
    float lmx = linX(mx), lmn = linX(mn), lmx2 = linX(mx2), lmn2 = linX(mn2), sp = lmx - lmn;
    vec3 tt = sp > 1e-9 ? (pp - lmn) / sp : vec3(1.0);
    oe = clamp(enc3(clamp(Mi * (lmn2 + (lmx2 - lmn2) * tt), 0.0, 1.0)), 0.0, 1.0);
    if (useH == 1) { float d0 = look(T0, r, mx), dh = look(TH, r, mx); float fr = abs(d0) > 1e-6 ? clamp(1.0 - dh / d0, 0.0, 1.0) : 0.0; oe += fr * (e - oe); }
  }
  o = vec4(lin3(clamp(oe, 0.0, 1.0)), 1.0); }`,
  // unit Gaussian noise per pixel (global pixel index = c0 + pixel), fixed per frame
  noise: `uniform ivec2 c0; uniform uint seed;
uint pcg(uint v){ uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
void main(){ uvec2 g = uvec2(P() + c0 + ivec2(65536));
  uint h1 = pcg(g.x + pcg(g.y + pcg(seed))), h2 = pcg(h1 ^ 0x9e3779b9u);
  float u = (float(h1 >> 8) + 0.5) / 16777216.0, v = (float(h2 >> 8) + 0.5) / 16777216.0;
  o = vec4(sqrt(-2.0 * log(u)) * cos(6.28318530718 * v), 0.0, 0.0, 1.0); }`,
  // measured grain kernel (9x9 stretched by keff, (2r+1)^2 taps in texture K) over the pixel noise
  gconv: `uniform sampler2D N, K; uniform int r;
void main(){ ivec2 q = P() + ivec2(r); float a = 0.0; int n = 2 * r + 1;
  for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) a += texelFetch(K, ivec2(x, y), 0).r * texelFetch(N, q + ivec2(x - r, y - r), 0).r;
  o = vec4(a, 0.0, 0.0, 1.0); }`,
  // grain: the filtered noise added to the luminance (amp already holds the resolution gain)
  grain: `uniform sampler2D L, Fd; uniform float amp;
void main(){ ivec2 q = P(); vec3 c = max(texelFetch(L, q, 0).rgb, 0.0); float y = dot(c, LUMA), p = encX(y), pc = clamp(p, 0.0, 1.0);
  float n = texelFetch(Fd, q, 0).r;
  float w = 4.0 * pc * (1.0 - pc); w = w < 1e-3 ? 0.0 : pow(w, 0.2);
  o = vec4(applyLuma(c, y, linX(max(p + amp * n * w, 0.0))), 1.0); }`,
  // linear sRGB -> 8-bit sRGB
  final: `uniform sampler2D L;
void main(){ o = vec4(clamp(enc3(texelFetch(L, P(), 0).rgb), 0.0, 1.0), 1.0); }`,
  // draw a texture region into the canvas (dst rect in canvas px, y down)
  show: `uniform sampler2D S; uniform vec4 src, dst; uniform vec2 tsz; uniform float ch;
void main(){ vec2 fp = vec2(gl_FragCoord.x, ch - gl_FragCoord.y);
  vec2 uv = (src.xy + (fp - dst.xy) / dst.zw * src.zw) / tsz;
  o = vec4(texture(S, uv).rgb, 1.0); }`,
};

export class GradeGL {
  constructor(canvas, T) {
    this.T = T;
    this.cv = canvas;
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 unavailable");
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("float render targets unavailable");
    this.gl = gl;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.vao = gl.createVertexArray();
    this.prog = {};
    this.pool = new Map();
    this.ab = {};           // local key -> small (a, b) texture from the last proxy run
    this.src = { proxy: null, full: null };
    this.lost = false;
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.lost = true; });
    const vs = this.sh(gl.VERTEX_SHADER, VS);
    for (const [k, s] of Object.entries(FS)) {
      const p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, this.sh(gl.FRAGMENT_SHADER, HEAD + s));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("link " + k + ": " + gl.getProgramInfoLog(p));
      this.prog[k] = { p, u: {} };
    }
    // lookup tables that never change
    this.gTex = this.dataTex(new Float32Array(T.g), T.g.length, 1);
    this.lutTex = { contrast: null, whites: null, blacks: null };
    this.vigKey = null; this.rqTex = null; this.vt0 = null; this.vth = null; this.gkTex = null;
  }

  sh(type, src) {
    const gl = this.gl, s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + "\n" + src);
    return s;
  }

  dataTex(data, w, h, old) {
    const gl = this.gl, t = old || gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, data);
    this.nearest();
    return t;
  }

  nearest(lin) {
    const gl = this.gl, f = lin ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, lin === "mip" ? gl.LINEAR_MIPMAP_LINEAR : f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, lin ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // pooled render target; name + size + format
  rt(name, w, h, fmt = "f") {
    const key = name;
    let r = this.pool.get(key);
    if (r && r.w === w && r.h === h && r.fmt === fmt) return r;
    const gl = this.gl;
    if (r) { gl.deleteTexture(r.t); gl.deleteFramebuffer(r.fb); }
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (fmt === "f") gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
    else gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(Math.max(w, h))), gl.RGBA8, w, h);
    this.nearest();
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    r = { t, fb, w, h, fmt };
    this.pool.set(key, r);
    return r;
  }

  // one full-screen pass into target `out`; u = uniforms {name: value}, textures listed as {name: texture}
  pass(name, out, u = {}, tex = {}) {
    const gl = this.gl, P = this.prog[name];
    gl.useProgram(P.p);
    let unit = 0;
    for (const [k, t] of Object.entries(tex)) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t.t || t);
      gl.uniform1i(this.loc(P, k), unit++);
    }
    for (const [k, v] of Object.entries(u)) {
      const l = this.loc(P, k);
      if (l == null) continue;
      if (v.m3) gl.uniformMatrix3fv(l, false, v.m3);
      else if (v.i) (v.i.length === 2 ? gl.uniform2i(l, v.i[0], v.i[1]) : gl.uniform1i(l, v.i[0]));
      else if (v.u != null) gl.uniform1ui(l, v.u);
      else if (v.fa) gl.uniform1fv(l, v.fa);
      else if (Array.isArray(v)) (v.length === 2 ? gl.uniform2f(l, v[0], v[1]) : gl.uniform4f(l, v[0], v[1], v[2], v[3]));
      else gl.uniform1f(l, v);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fb : null);
    if (out) gl.viewport(0, 0, out.w, out.h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  loc(P, k) {
    if (!(k in P.u)) P.u[k] = this.gl.getUniformLocation(P.p, k);
    return P.u[k];
  }

  // source images: proxy (whole image, preview size) and optionally full resolution
  setSource(which, img, W, H) {
    const gl = this.gl;
    let s = this.src[which];
    if (!s) s = this.src[which] = { t: gl.createTexture() };
    gl.bindTexture(gl.TEXTURE_2D, s.t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.nearest("mip");
    s.w = img.naturalWidth || img.width; s.h = img.naturalHeight || img.height;
    if (which === "proxy") { this.W = W; this.H = H; }
    if (which === "full") s.ok = s.w === this.W && s.h === this.H;
  }

  hasFull() { return !!this.src.full?.ok; }

  // ---- pipeline over one region ----
  // R: { src, off:[x,y], w, h, k (region px -> full px), o:[x,y] (full-px offset), proxy }
  run(R, p, frame, stopAfterLocal, WL = {}) {
    const T = this.T, W = this.W, H = this.H, w = R.w, h = R.h, sz = { i: [w, h] };
    const scaleFull = Math.max(1, Math.min(W, H) / 1024);
    const ks = [R.k, R.k], off = R.o;
    let cur = this.rt("E0", w, h), alt = this.rt("E1", w, h);
    const swap = () => { const t = cur; cur = alt; alt = t; };
    const wu = (t) => ({ M: { m3: m3(S2P) }, Mi: { m3: m3(P2S) }, wn: t.n });
    if (!p) {                                   // Color Wheels only
      this.pass("srcw", cur, { off: { i: R.off }, ...wu(WL.pre) }, { S: R.src, WL: WL.pre.t });
      const out0 = this.rt("out", w, h, "8");
      this.pass("final", out0, {}, { L: cur });
      const gl0 = this.gl;
      gl0.bindTexture(gl0.TEXTURE_2D, out0.t);
      gl0.generateMipmap(gl0.TEXTURE_2D);
      return out0;
    }
    // 0 noise reduction (first, like Lightroom): result replaces the source for init
    const NP = nrParams(T, p);
    let src0 = R.src, off0 = R.off, pre = WL.pre;
    if (NP) { src0 = this.nr(R, NP, WL.pre, wu); off0 = [0, 0]; pre = null; }
    if (pre) this.pass("init", cur, { off: { i: off0 }, useW: { i: [1] }, ...wu(pre) }, { S: src0, WL: pre.t });
    else this.pass("init", cur, { off: { i: off0 }, M: { m3: m3(S2P) }, useW: { i: [0] } }, { S: src0, WL: this.dummyW() });

    // 1-2 temperature / tint / exposure
    if (p.temperature || p.tint || p.exposure) {
      let M = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      if (p.temperature || p.tint) {
        const k = [0, 0, 0];
        for (const [key, v] of [["temperature", p.temperature], ["tint", p.tint]]) if (v) {
          const sg = v > 0 ? "p" : "m", d = qint(T.wb[key + "_" + sg + "050"], T.wb[key + "_" + sg + "100"], Math.abs(v));
          for (let c = 0; c < 3; c++) k[c] += d[c];
        }
        M = mul(mul(LMS_Ai, [[2 ** k[0], 0, 0], [0, 2 ** k[1], 0], [0, 0, 2 ** k[2]]]), LMS_A);
      }
      this.pass("wbexp", alt, { M: { m3: m3(M) }, e2: 2 ** p.exposure }, { E: cur, G: this.gTex }); swap();
    }
    const curve = (key) => {
      if (!p[key]) return;
      this.lutTex[key] = this.dataTex(new Float32Array(pickTab(T, key, p[key])), 257, 1, this.lutTex[key]);
      this.pass("curve", alt, {}, { E: cur, L: this.lutTex[key] }); swap();
    };
    const local = (key) => {
      const v = p[key];
      if (!v) return;
      const lf = T.local[key], sg = v > 0 ? "p" : "m", c = qint(lf["c_" + sg + "050"], lf["c_" + sg + "100"], Math.abs(v));
      const Y = this.rt("Y", w, h);
      this.pass("luma", Y, {}, { E: cur });
      const s = Math.min(1, GF_SIDE / Math.max(1, Math.min(H, W)));
      const sw = Math.max(1, pyRound(W * s)), shh = Math.max(1, pyRound(H * s));
      if (R.proxy) {
        const r = Math.max(1, Math.trunc(pyRound(Math.min(sw, shh) * lf.r)));
        const a = this.rt("s0", sw, shh), b = this.rt("s1", sw, shh), ssz = { i: [sw, shh] };
        const box = (from, to) => {
          this.pass("box", b, { r: { i: [r] }, dir: { i: [1, 0] }, sz: ssz }, { X: from });
          this.pass("box", to, { r: { i: [r] }, dir: { i: [0, 1] }, sz: ssz }, { X: b });
        };
        this.pass("down", a, { inS: sz, outS: ssz }, { Y });
        const m = this.rt("s2", sw, shh);
        box(a, m);
        this.pass("ab", a, { eps: lf.eps }, { X: m });
        box(a, this.rt("ab_" + key, sw, shh));
        this.ab[key] = this.rt("ab_" + key, sw, shh);
      }
      const AB = this.ab[key];
      if (!AB) return;
      const tmp = this.rt("tmp", w, h), gs = [];
      FINE.forEach((s0, q) => {
        const sigma = (s0 * scaleFull) / R.k, r = Math.max(1, Math.trunc(4 * sigma + 0.5)), g = this.rt("g" + q, w, h);
        this.pass("gauss", tmp, { sigma, r: { i: [r] }, dir: { i: [1, 0] }, sz }, { X: cur });
        this.pass("gauss", g, { sigma, r: { i: [r] }, dir: { i: [0, 1] }, sz }, { X: tmp });
        gs.push(g);
      });
      this.pass("local", alt, { c: { fa: new Float32Array(c) }, k: ks, off, fullS: [W, H], smallS: { i: [sw, shh] } },
        { E: cur, Y, AB, G1: gs[0], G2: gs[1], G3: gs[2], G4: gs[3] });
      swap();
    };

    curve("contrast");
    local("highlights"); local("shadows");
    curve("whites"); curve("blacks");
    local("texture"); local("clarity"); local("dehaze");
    if (stopAfterLocal) return null;

    // 7 vibrance / saturation -> linear sRGB
    let kvib = 1;
    if (p.vibrance) {
      const kv = T.vib, xs = [-1, -0.5, 0, 0.5, 1], ys = [kv.m100 - 1, kv.m050 - 1, 0, kv.p050 - 1, kv.p100 - 1];
      let j = 0; while (j < 3 && p.vibrance > xs[j + 1]) j++;
      kvib = 1 + ys[j] + ((ys[j + 1] - ys[j]) * (p.vibrance - xs[j])) / (xs[j + 1] - xs[j]);
    }
    this.pass("vibsat", alt, { kvib, sat: p.saturation, M: { m3: m3(P2S) } }, { E: cur }); swap();

    // 8 sharpen (h = sum of c_k * blur_k of the encoded luma; bands rebuilt from the measured response)
    if (p.sharpen > 0) {
      const sp = sharpParams(T, p.sharpen_detail * 100, p.sharpen * 100, p.sharpen_radius), wv = sp.w, sc = T.sharp.scales;
      const cs = [wv[0], ...wv.slice(1).map((x, i) => x - wv[i]), -wv[wv.length - 1]];
      const Pt = this.rt("Y", w, h), tmp = this.rt("tmp", w, h), gk = this.rt("g0", w, h), gm = this.rt("g1", w, h);
      let acc = this.rt("g2", w, h), acc2 = this.rt("g3", w, h);
      this.pass("lumaenc", Pt, {}, { L: cur });
      this.pass("axpy", acc, { a0: cs[0], c: 0 }, { A: Pt, B: Pt });
      for (let q = 1; q < sc.length; q++) {
        const sigma = Math.max(0.2, (sc[q] * p.sharpen_radius) / R.k), r = Math.max(1, Math.trunc(4 * sigma + 0.5));
        const dst = sc[q] === 1.0 ? gm : gk;
        this.pass("gauss", tmp, { sigma, r: { i: [r] }, dir: { i: [1, 0] }, sz }, { X: Pt });
        this.pass("gauss", dst, { sigma, r: { i: [r] }, dir: { i: [0, 1] }, sz }, { X: tmp });
        this.pass("axpy", acc2, { a0: 1, c: cs[q] }, { A: acc, B: dst });
        const t2 = acc; acc = acc2; acc2 = t2;
      }
      this.pass("sharp", alt, { lim: sp.L, mask: p.sharpen_masking, rad: p.sharpen_radius / R.k, sz }, { L: cur, Pt, Hs: acc, Gm: gm }); swap();
    }
    // 9 vignette
    if (p.vignette) {
      const key = p.vignette_midpoint + ":" + p.vignette_feather;
      if (this.vigKey !== key) { this.vigKey = key; this.rqTex = this.dataTex(vigReqLut(T, p.vignette_midpoint, p.vignette_feather), 1024, 1, this.rqTex); }
      const tb = vigTables(T, p.vignette_style, p.vignette * 100, p.vignette_highlights);
      this.vt0 = this.dataTex(tb.t0, 17, 21, this.vt0);
      this.vth = this.dataTex(tb.th || tb.t0, 17, 21, this.vth);
      const rnd = p.vignette_roundness, hw = Math.max(W - 1, 1) / 2, hh = Math.max(H - 1, 1) / 2;
      const rho = (1 + T.vig.round_k * rnd) * Math.max(hw, hh);
      this.pass("vig", alt, {
        k: ks, off, fullS: [W, H], style: { i: [p.vignette_style] }, useH: { i: [tb.th ? 1 : 0] }, rnd,
        asp: rnd >= 0 ? (W / H) ** (rnd / 100) : 1, hwhh: [hw, hh], rxry: [Math.min(rho, hw), Math.min(rho, hh)],
        M: { m3: m3(S2P) }, Mi: { m3: m3(P2S) },
      }, { L: cur, RQ: this.rqTex, T0: this.vt0, TH: this.vth }); swap();
    }
    // 10 grain: per-pixel noise filtered by the measured kernel stretched by keff, amplitude by the measured gain (same as _grain())
    if (p.grain > 0) {
      const size = p.grain_size * 100, kt = grainKeff(T, size, W, H), gt = grainGain(T, size, W, H);
      // proxy (R.k > 1): the kernel in proxy px is kt / k (never below 1); grain finer than a proxy px averages out by about kt / k
      const kp = R.proxy ? Math.max(kt / R.k, 1) : kt, gp = R.proxy ? Math.min(1, kt / R.k) : 1;
      const { ker, r } = grainKernelPx(T, size, p.grain_roughness * 100, kp), n = 2 * r + 1;
      this.gkTex = this.dataTex(ker, n, n, this.gkTex);
      const c0 = R.proxy ? [-r, -r] : [Math.round(off[0]) - r, Math.round(off[1]) - r];   // 1:1 crops hash the noise on absolute pixels
      const N = this.rt("gN", w + 2 * r, h + 2 * r), Fd = this.rt("gF", w, h);
      this.pass("noise", N, { c0: { i: c0 }, seed: { u: 1300 + (frame | 0) } });
      this.pass("gconv", Fd, { r: { i: [r] } }, { N, K: this.gkTex });
      this.pass("grain", alt, { amp: ((p.grain * 100) / T.grain.amount_ref) * gt * gp }, { L: cur, Fd }); swap();
    }
    // 11 Color Wheels after this Color Grade
    if (WL.post) { this.pass("wheel", alt, wu(WL.post), { L: cur, WL: WL.post.t }); swap(); }
    const out = this.rt("out", w, h, "8");
    this.pass("final", out, {}, { L: cur });
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, out.t);
    gl.generateMipmap(gl.TEXTURE_2D);
    return out;
  }

  // noise reduction passes over region R -> float texture of sRGB-encoded rgb (same size as R)
  // On the proxy (R.k > 1) each level's spacing is 2^l / k proxy px (rounded); levels finer than half a proxy px are skipped.
  nr(R, NP, pre, wu) {
    const w = R.w, h = R.h, sz = { i: [w, h] };
    let a = this.rt("N0", w, h), b = this.rt("N1", w, h), A0 = this.rt("NA0", w, h), A1 = this.rt("NA1", w, h);
    const Bs = this.rt("NB", w, h), tmp = this.rt("tmp", w, h);
    if (pre) this.pass("nrsrc", a, { off: { i: R.off }, useW: { i: [1] }, ...wu(pre) }, { S: R.src, WL: pre.t });
    else this.pass("nrsrc", a, { off: { i: R.off }, useW: { i: [0] } }, { S: R.src, WL: this.dummyW() });
    if (NP.lum) {
      this.pass("nrbox", tmp, { dir: { i: [1, 0] }, sz, fin: { i: [0] } }, { X: a });
      this.pass("nrbox", Bs, { dir: { i: [0, 1] }, sz, fin: { i: [1] }, bt: { fa: new Float32Array(NP.b) } }, { X: tmp });
    }
    let first = true;
    for (let l = 0; l < NP.levels; l++) {
      const dl = 2 ** l / R.k;
      if (dl < 0.5) continue;
      const d = Math.max(1, Math.round(dl)), L = NP.lum, C = NP.col;
      this.pass("nrlev", b, { d: { i: [d] }, doL: { i: [L ? 1 : 0] }, doC: { i: [C ? 1 : 0] }, sz,
        srL: L ? L.sr[l] : 1, srC: C ? C.sr[l] : 1, pwL: L ? L.pw : 2, pwC: C ? C.pw : 2 }, { C: a, Bs: L ? Bs : a });
      this.pass("nracc", A1, { kL: L ? L.k[l] : 1, kC: C ? C.k[l] : 1, first: { i: [first ? 1 : 0] } }, { C: a, N: b, A: A0 });
      first = false;
      [a, b] = [b, a]; [A0, A1] = [A1, A0];
    }
    const out = this.rt("NF", w, h);
    if (first) this.pass("nracc", A0, { kL: 1, kC: 1, first: { i: [1] } }, { C: a, N: a, A: a });   // no level ran: zero detail
    this.pass("nrfin", out, {}, { C: a, A: A0 });
    return out;
  }

  // draw a texture region into the canvas
  show(tex, src, dst, smooth) {
    const gl = this.gl, cw = this.cv.width, ch = this.cv.height;
    gl.bindTexture(gl.TEXTURE_2D, tex.t);
    this.nearest(smooth ? "mip" : false);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const x0 = Math.max(0, Math.floor(dst[0])), y0 = Math.max(0, Math.floor(dst[1]));
    const x1 = Math.min(cw, Math.ceil(dst[0] + dst[2])), y1 = Math.min(ch, Math.ceil(dst[1] + dst[3]));
    if (x1 <= x0 || y1 <= y0) return;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x0, ch - y1, x1 - x0, y1 - y0);
    this.pass("show", null, { src, dst, tsz: [tex.w, tex.h], ch }, { S: tex.t });
    gl.disable(gl.SCISSOR_TEST);
  }

  // view: { mode: "fit" | "1:1" | "zoom", zoom (device px per image px), cx, cy (view centre in full px), before }
  // returns { ms, scale, fit, mode, cx, cy, vis } (scale = displayed device px per full-image px)
  // Below the proxy's own resolution the proxy is graded and scaled; above it the full-size frame is graded
  // for the visible part only (with a filter margin), so zooming in shows real pixels, never a stretched proxy.
  render(values, view, frame = 0, wheels = null) {
    if (this.lost || !this.src.proxy) return null;
    const t0 = performance.now(), gl = this.gl, W = this.W, H = this.H, cw = this.cv.width, ch = this.cv.height;
    // values null = no Color Grade in the chain; wheels = { pre, post } curves ([R, G, B] or null)
    let p = values ? normalize(values) : null;
    if (p && isIdentity(p)) p = null;
    let pre = wheels?.pre ?? null, post = wheels?.post ?? null;
    if (!p && post) { pre = composeCurves(pre, post); post = null; }
    const WT = { pre: pre ? this.curveTex("pre", pre) : null, post: post ? this.curveTex("post", post) : null };
    const plain = view.before || (!p && !WT.pre);
    const prx = this.src.proxy, pr = prx.w / W;
    const fit = Math.min(cw / W, ch / H);
    let z = view.mode === "fit" ? fit : view.mode === "1:1" ? 1 : (view.zoom ?? fit);
    z = clamp(z, fit, Math.max(fit, MAX_ZOOM));
    const isFit = Math.abs(z - fit) < 1e-9;
    const vw = cw / z, vh = ch / z;                                    // visible size in full px
    let cx = view.cx ?? W / 2, cy = view.cy ?? H / 2;
    cx = vw >= W ? W / 2 : clamp(cx, vw / 2, W - vw / 2);
    cy = vh >= H ? H / 2 : clamp(cy, vh / 2, H - vh / 2);
    let vx0 = cx - vw / 2, vy0 = cy - vh / 2;
    if (z >= 1) { vx0 = Math.round(vx0 * z) / z; vy0 = Math.round(vy0 * z) / z; }   // pixel blocks on device pixels
    const ix0 = Math.max(0, vx0), iy0 = Math.max(0, vy0), ix1 = Math.min(W, vx0 + vw), iy1 = Math.min(H, vy0 + vh);
    const dst = [(ix0 - vx0) * z, (iy0 - vy0) * z, (ix1 - ix0) * z, (iy1 - iy0) * z];
    const useFull = this.hasFull() && z > pr * 1.0001;
    if (!useFull) {
      const src = [ix0 * pr, iy0 * pr, (ix1 - ix0) * pr, (iy1 - iy0) * pr];
      if (plain) this.show(prx, src, dst, true);
      else {
        const out = this.run({ src: prx, off: [0, 0], w: prx.w, h: prx.h, k: W / prx.w, o: [0, 0], proxy: true }, p, frame, false, WT);
        this.lastRegion = [0, 0];
        this.show(out, src, dst, true);
      }
    } else {
      const full = this.src.full, smooth = z < 1;
      if (plain) this.show(full, [ix0, iy0, ix1 - ix0, iy1 - iy0], dst, smooth);
      else {
        if (p && LOCAL_STAGES.some(([k]) => p[k])) this.run({ src: prx, off: [0, 0], w: prx.w, h: prx.h, k: W / prx.w, o: [0, 0], proxy: true }, p, frame, true, WT);
        const scaleFull = Math.max(1, Math.min(W, H) / 1024);
        const M = Math.min(400, Math.ceil(4 * 4.8 * scaleFull + 4 * 3 * 3 + 6) + 2 + (p && nrParams(this.T, p) ? NR_MARGIN : 0));   // local bands, sharpening blur (3 x radius 3), noise reduction
        const rx0 = Math.max(0, Math.floor(ix0) - M), ry0 = Math.max(0, Math.floor(iy0) - M);
        const rx1 = Math.min(W, Math.ceil(ix1) + M), ry1 = Math.min(H, Math.ceil(iy1) + M);
        const out = this.run({ src: full, off: [rx0, ry0], w: rx1 - rx0, h: ry1 - ry0, k: 1, o: [rx0, ry0], proxy: false }, p, frame, false, WT);
        this.lastRegion = [rx0, ry0];
        this.show(out, [ix0 - rx0, iy0 - ry0, ix1 - ix0, iy1 - iy0], dst, smooth);
      }
    }
    gl.finish();
    const mode = isFit ? "fit" : Math.abs(z - 1) < 1e-9 ? "1:1" : "zoom";
    return { ms: performance.now() - t0, scale: z, fit, mode, cx, cy, full: useFull, vis: [ix0, iy0, ix1, iy1] };
  }

  // curves [R, G, B] (n + 1 samples each on 0..1) -> R32F texture, one row per channel; cached per array
  curveTex(slot, c) {
    this.cvt = this.cvt || {};
    const old = this.cvt[slot];
    if (old && old.src === c) return old;
    const n = c[0].length, data = new Float32Array(n * 3);
    for (let k = 0; k < 3; k++) data.set(c[k], k * n);
    const t = this.dataTex(data, n, 3, old?.t);
    return (this.cvt[slot] = { t, n: n - 1, src: c });
  }

  dummyW() {
    if (!this.dw) this.dw = this.dataTex(new Float32Array([0, 1, 0, 1, 0, 1]), 2, 3);
    return this.dw;
  }

  dispose() {
    const gl = this.gl;
    for (const r of this.pool.values()) { gl.deleteTexture(r.t); gl.deleteFramebuffer(r.fb); }
    this.pool.clear();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
