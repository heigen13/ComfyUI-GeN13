// ComfyUI-GeN13 - Color Wheels curve engine (the same steps as nodes/color_wheels.py)
//   Turns the node's controls into three 1-D curves (ProPhoto R, G, B, sRGB-curve encoded, n points
//   on 0..1). The preview window uploads them as a small texture; the GPU only looks them up.
//   Tables: web/color_wheels_lr.json (measured in Lightroom Classic, shared with the back end).
//   No module side effects: ComfyUI loads every .js in web/, this file only exports.

export const ZONES = ["shadow", "midtone", "highlight", "global"];
export const WFIELDS = [...ZONES.flatMap((z) => [z + "_hue", z + "_sat", z + "_lum"]), "blending", "balance"];
export const WON = ZONES.map((z) => z + "_on");      // the eye of each zone: off counts as saturation 0, luminance 0
const ZK = { shadow: "sh", midtone: "mid", highlight: "hl", global: "gl" };
const DEF = Object.fromEntries(WFIELDS.map((k) => [k, k === "blending" ? 50 : 0]));

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, w) => a + (b - a) * w;

// first index i with A[i] >= x (numpy searchsorted, side "left")
function ss(A, x) { let lo = 0, hi = A.length; while (lo < hi) { const m = (lo + hi) >> 1; if (A[m] < x) lo = m + 1; else hi = m; } return lo; }

// numpy.interp: xp increasing; outside -> end values
function interp(x, xp, fp) {
  const n = xp.length;
  if (x <= xp[0]) return fp[0];
  if (x >= xp[n - 1]) return fp[n - 1];
  let i = ss(xp, x) - 1; if (i < 0) i = 0;
  const d = xp[i + 1] - xp[i];
  return d > 0 ? fp[i] + (fp[i + 1] - fp[i]) * (x - xp[i]) / d : fp[i];
}

export function prepare(J) {
  const n = J.n, nm = J.nm;
  const v = Float64Array.from({ length: n }, (_, i) => i / (n - 1));
  const vm = Float64Array.from({ length: nm }, (_, i) => i / (nm - 1));
  const T = { n, nm, v, vm, yw: J.yw, lim: J.lim, lumc: J.lumc, blend: J.blend, bal: J.bal, z: {} };
  for (const [z, d] of Object.entries(J.zones)) {
    const e = { T: d.T, F: d.F.map((r) => Float64Array.from(r, (x) => x / 65535)),
      slo: Float64Array.from(d.slo, (x) => x / 1e4), shi: Float64Array.from(d.shi, (x) => x / 1e4) };
    if (d.r) { e.rT = d.rT; e.r = d.r.map((a) => a.map((b) => b.map((c) => Float64Array.from(c, (x) => x / 1e3)))); }
    if (d.sl) {
      const s = d.sl;
      e.sl = { L: s.L, D: s.D.map((r) => Float64Array.from(r, (x) => x / 65535)),
        q50: s.q50.map((a) => a.map((c) => Float64Array.from(c, (x) => x / 1e3))),
        q100: s.q100.map((a) => a.map((c) => Float64Array.from(c, (x) => x / 1e3))) };
    }
    T.z[z] = e;
  }
  // inverse of the global family: tg -3..3 every 0.005
  T.tg = Float64Array.from({ length: 1201 }, (_, i) => -3 + i * 0.005);
  T.fgc = [];                                       // per v: the column F_gl(v, tg)
  const rows = Array.from(T.tg, (t) => fam(T, "gl", new Float64Array(n).fill(t)));
  for (let j = 0; j < n; j++) T.fgc.push(Float64Array.from(rows, (r) => r[j]));
  return T;
}

function fam(T, z, t) {
  const e = T.z[z], Ts = e.T, F = e.F, lo = Ts[0], hi = Ts[Ts.length - 1], n = t.length, out = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const tj = t[j], tin = clamp(tj, lo, hi);
    let i = ss(Ts, tin) - 1; i = clamp(i, 0, Ts.length - 2);
    const w = (tin - Ts[i]) / (Ts[i + 1] - Ts[i]);
    let y = F[i][j] * (1 - w) + F[i + 1][j] * w;
    if (tj > hi) y += (tj - hi) * e.shi[j];
    if (tj < lo) y += (tj - lo) * e.slo[j];
    out[j] = y;
  }
  return out;
}

function hexk(h) {
  return [0, 120, 240].map((c0) => { const d = Math.abs((((h - c0 + 180) % 360) + 360) % 360 - 180); return clamp((90 - d) / 30, -1, 1); });
}

function zoneT(T, z, hue, sat) {
  const k = hexk(hue).map((x) => (x * sat) / 100);
  if (z !== "sh" && z !== "hl") return k;
  const y = T.yw[0] * k[0] + T.yw[1] * k[1] + T.yw[2] * k[2];
  let t = k.map((x) => x - y);
  const [lo, hi] = T.lim[z], mx = Math.max(...t);
  if (mx > hi) t = t.map((x) => x - (mx - hi));
  const mn = Math.min(...t);
  if (mn < lo) t = t.map((x) => x + (lo - mn));
  return t;
}

function grid(G, T, b, ba) {
  const idx = (A, x) => interp(x, A, A.map((_, i) => i));
  const bi = idx(T.blend, b), ai = idx(T.bal, ba);
  const b0 = Math.min(Math.floor(bi), T.blend.length - 2), a0 = Math.min(Math.floor(ai), T.bal.length - 2);
  const tb = bi - b0, ta = ai - a0;
  const A = G[b0][a0], B = G[b0 + 1][a0], C = G[b0][a0 + 1], D = G[b0 + 1][a0 + 1];
  const map = (f) => (Array.isArray(A) ? A.map((_, k) => f(A[k], B[k], C[k], D[k])) : f(A, B, C, D));
  return map((a, bb, c, d) => Float64Array.from(a, (x, j) => x * (1 - tb) * (1 - ta) + bb[j] * tb * (1 - ta) + c[j] * (1 - tb) * ta + d[j] * tb * ta));
}

const up = (T, a) => Float64Array.from(T.v, (x) => interp(x, T.vm, a));

function zoneCurves(T, z, t, b, ba) {
  const n = T.n;
  if (z === "gl") return [0, 1, 2].map((c) => fam(T, z, new Float64Array(n).fill(t[c])));
  const e = T.z[z], G = grid(e.r, T, b, ba), rT = e.rT;
  return [0, 1, 2].map((c) => {
    const tc = clamp(t[c], rT[0], rT[rT.length - 1]);
    let i = ss(rT, tc) - 1; i = clamp(i, 0, rT.length - 2);
    const w = (tc - rT[i]) / (rT[i + 1] - rT[i]);
    const r = up(T, Float64Array.from(G[i], (x, j) => x * (1 - w) + G[i + 1][j] * w));
    return fam(T, z, Float64Array.from(r, (x) => t[c] * x));
  });
}

function special(T, z, L, b, ba) {
  const s = T.z[z].sl, a = Math.abs(L), Ls = s.L;
  let i = ss(Ls, a) - 1; i = clamp(i, 0, Ls.length - 2);
  const w = (a - Ls[i]) / (Ls[i + 1] - Ls[i]);
  const u = clamp((a - 50) / 50, 0, 1);
  const q50 = grid(s.q50, T, b, ba), q100 = grid(s.q100, T, b, ba);
  const q = up(T, Float64Array.from(q50, (x, j) => x * (1 - u) + q100[j] * u));
  return Float64Array.from(s.D[i], (x, j) => (x * (1 - w) + s.D[i + 1][j] * w) * q[j]);
}

const compose = (T, a, b) => [0, 1, 2].map((c) => Float64Array.from(a[c], (x) => interp(x, T.v, b[c])));

function invGl(T, c) {
  const out = new Float64Array(c.length);
  for (let j = 0; j < c.length; j++) {
    const col = T.fgc[j];
    if (col[450] - col[350] < 3e-4) continue;    // the family hardly moves at this level (near 0 and 1)
    out[j] = interp(c[j], col, T.tg);
  }
  return out;
}

export function normalizeW(values) {
  const p = {};
  for (const k of WFIELDS) {
    let x = values?.[k];
    x = x == null || !Number.isFinite(+x) ? DEF[k] : +x;
    if (k.endsWith("_hue")) x = ((x % 360) + 360) % 360;
    else if (k.endsWith("_sat") || k === "blending") x = clamp(x, 0, 100);
    else x = clamp(x, -100, 100);
    p[k] = x;
  }
  for (const z of ZONES) {
    const on = values?.[z + "_on"];
    if (on === false || on === 0) { p[z + "_sat"] = 0; p[z + "_lum"] = 0; }
  }
  return p;
}

export const isIdentityW = (p) => ZONES.every((z) => p[z + "_sat"] === 0 && p[z + "_lum"] === 0);

// controls -> [R, G, B] curves (Float64Array, n points each), or null when nothing changes
export function wheelCurves(T, values) {
  const p = normalizeW(values);
  if (isIdentityW(p)) return null;
  const v = T.v, b = p.blending, ba = p.balance, ident = [v, v, v];
  const pre = [], famC = [];
  for (const zn of ["shadow", "midtone", "highlight"]) {
    const z = ZK[zn], h = p[zn + "_hue"], s = p[zn + "_sat"], L = p[zn + "_lum"];
    let t = zoneT(T, z, h, s);
    if ((z === "sh" || z === "hl") && L) {
      famC.push(zoneCurves(T, z, t, b, ba));
      if ((z === "sh" && L > 0) || (z === "hl" && L < 0)) {
        const d = special(T, z, L, b, ba);
        pre.push(ident.map((c) => Float64Array.from(c, (x, j) => x + d[j])));
      } else {
        const k = (T.lumc[z] * L) / 100;
        pre.push(zoneCurves(T, z, [k, k, k], b, ba));
      }
    } else {
      if (L) t = t.map((x) => x + (T.lumc[z] * L) / 100);
      famC.push(zoneCurves(T, z, t, b, ba));
    }
  }
  let out = ident;
  for (const c of pre) out = compose(T, out, c);
  const tot = [0, 1, 2].map(() => new Float64Array(T.n));
  for (const C of famC) for (let c = 0; c < 3; c++) { const a = invGl(T, C[c]); for (let j = 0; j < T.n; j++) tot[c][j] += a[j]; }
  out = compose(T, out, tot.map((t) => fam(T, "gl", t)));
  const g = zoneT(T, "gl", p.global_hue, p.global_sat).map((x) => x + (T.lumc.gl * p.global_lum) / 100);
  out = compose(T, out, zoneCurves(T, "gl", g, b, ba));
  return out.map((c) => Float64Array.from(c, (x) => clamp(x, 0, 1)));
}

// apply curves b after curves a (both [R, G, B] or null) -> one set (null = unchanged)
export function chainCurves(T, a, b) {
  if (!a) return b;
  if (!b) return a;
  return compose(T, a, b);
}
