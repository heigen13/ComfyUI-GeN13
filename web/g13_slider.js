// ComfyUI-GeN13 - Lightroom-style slider rows on the canvas (Color Grade, Color Wheels)
//   One drawing / pointer function for every slider, so all GeN13 sliders look and behave the same:
//     label on the left, value on the right, a 2 px track between them, a 3 x 12 thumb.
//     Two-sided controls (min < 0) fill from the 0 tick, one-sided ones from the left end.
//     Temp / Tint draw Lightroom's blue-yellow / green-magenta tracks.
//   The native widget stays the same object (name, value, input slot, saving, undo); only its drawing
//   and pointer handling are replaced, on that widget instance:
//     drag on the track : sets the value under the pointer;  drag on the label / value : scrubs
//     Shift while dragging : fine (x 0.1);  click on the value : type a number;  double-click : default
//     Alt + click (color_grade.js, document capture) : default
//   A control that does not apply yet (e.g. Radius while Amount is 0) is drawn dimmed and ignores the
//   pointer; a linked control shows the upstream value and does not drag.
//   Colors come from the widget's own palette colors, so light and dark palettes both work.
//   No module side effects: ComfyUI loads every .js in web/, this file only exports.

import { liveValue, inLinked, isOff } from "./g13_mode.js";

const DIM = 0.35;
const GAP = 12;          // label / value column to the track

const linkedOf = (node, name) => {
  const i = node.inputs?.findIndex((s) => s.name === name) ?? -1;
  return i >= 0 && inLinked(node, i);
};

function hexToRgb(c) {
  const m = String(c || "").trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((x) => x + x).join("");
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// widget palette color with alpha (falls back to grey when the palette uses a non-hex form)
function rgba(c, a) {
  const v = hexToRgb(c) || [160, 160, 160];
  return `rgba(${v[0]},${v[1]},${v[2]},${a})`;
}

// cap height of the current font, cached per font string (for ink-centred text)
const CAP = new Map();
function capHeight(ctx) {
  const k = ctx.font;
  if (!CAP.has(k)) {
    const m = ctx.measureText("H");
    CAP.set(k, m.actualBoundingBoxAscent || parseFloat(k) * 0.72 || 8.6);
  }
  return CAP.get(k);
}
export function textAtMid(ctx, s, x, cy, align) {
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(s, x, cy + capHeight(ctx) / 2);
}

// widest label of the sliders on one node, so every track starts and ends on the same columns
function columns(node, ctx, width) {
  const st = node._g13sl || (node._g13sl = {});
  if (!ctx) return st.lw != null ? st : { lw: 60, vw: 40 };   // pointer: the columns of the last draw
  const key = ctx.font + "|" + width;
  if (st.key !== key) {
    let lw = 0, vw = 0;
    for (const w of node.widgets ?? []) {
      if (!w._g13slider) continue;
      lw = Math.max(lw, ctx.measureText(w._g13slider.label).width);
      vw = Math.max(vw, ctx.measureText(w._g13slider.sample).width);
    }
    st.key = key; st.lw = lw; st.vw = vw;
  }
  return st;
}

function fmt(spec, v) {
  if (v == null || !Number.isFinite(+v)) return "—";
  let s = (+v).toFixed(spec.dec);
  if (spec.bi && +v > 0) s = "+" + s;
  return s;
}

function geom(node, w, ctx, width) {
  const m = 15, x0 = m, x1 = width - m;
  const c = columns(node, ctx, width);
  const tx0 = x0 + 10 + c.lw + GAP, tx1 = x1 - 10 - c.vw - GAP;
  return { x0, x1, tx0, tx1: Math.max(tx0 + 20, tx1) };
}

const stepOf = (w) => +(w.options?.step2 ?? w.options?.round ?? w.options?.step ?? 1) || 1;
function snap(w, v) {
  const o = w.options || {}, st = stepOf(w);
  let x = Math.round(v / st) * st;
  if (o.min != null) x = Math.max(o.min, x);
  if (o.max != null) x = Math.min(o.max, x);
  return +x.toFixed(6);
}

function drawRow(w, ctx, node, width, showText) {
  const spec = w._g13slider, y = w.y, h = w.height ?? globalThis.LiteGraph?.NODE_WIDGET_HEIGHT ?? 20;
  const g = geom(node, w, ctx, width), cy = y + h / 2;
  const L = liveValue(node, w.name), linked = linkedOf(node, w.name);
  const value = L.known ? L.value : null;
  const active = spec.active(node) && !linked;
  const off = spec.off?.(node);
  const o = w.options || {}, lo = +o.min, hi = +o.max;
  const save = { fs: ctx.fillStyle, ss: ctx.strokeStyle, ta: ctx.textAlign, tb: ctx.textBaseline, ga: ctx.globalAlpha, lw: ctx.lineWidth };
  ctx.globalAlpha = save.ga * (active && !off ? 1 : DIM);
  ctx.fillStyle = w.background_color;
  ctx.fillRect(g.x0, y, g.x1 - g.x0, h);
  if (showText) {
    ctx.strokeStyle = w.getOutlineColor?.() ?? w.outline_color ?? "#666";
    ctx.lineWidth = 1;
    ctx.strokeRect(g.x0 + 0.5, y + 0.5, g.x1 - g.x0 - 1, h - 1);
    ctx.fillStyle = w.secondary_text_color ?? "#aaa";
    textAtMid(ctx, spec.label, g.x0 + 10, cy, "left");
    ctx.fillStyle = w.text_color ?? "#ddd";
    textAtMid(ctx, linked && !L.known ? "LINK" : fmt(spec, value), g.x1 - 10, cy, "right");
  }
  // track
  const ty = Math.round(cy), span = hi - lo || 1;
  const pos = (v) => g.tx0 + ((Math.min(hi, Math.max(lo, v)) - lo) / span) * (g.tx1 - g.tx0);
  if (spec.grad) {
    const gr = ctx.createLinearGradient(g.tx0, 0, g.tx1, 0);
    gr.addColorStop(0, spec.grad[0]); gr.addColorStop(0.5, rgba(w.secondary_text_color, 0.55)); gr.addColorStop(1, spec.grad[1]);
    ctx.fillStyle = gr;
    ctx.fillRect(g.tx0, ty - 2, g.tx1 - g.tx0, 4);
  } else {
    ctx.fillStyle = rgba(w.secondary_text_color, 0.35);
    ctx.fillRect(g.tx0, ty - 1, g.tx1 - g.tx0, 2);
    if (value != null) {
      const a = spec.bi ? pos(0) : g.tx0, b = pos(+value);
      ctx.fillStyle = rgba(w.text_color, 0.7);
      ctx.fillRect(Math.min(a, b), ty - 1, Math.abs(b - a), 2);
    }
  }
  if (spec.bi) { ctx.fillStyle = rgba(w.secondary_text_color, 0.7); ctx.fillRect(Math.round(pos(0)), ty - 4, 1, 8); }
  if (value != null) {
    ctx.fillStyle = linked ? rgba(w.secondary_text_color, 0.8) : (w.text_color ?? "#ddd");
    ctx.fillRect(Math.round(pos(+value) - 1.5), ty - 6, 3, 12);
  }
  Object.assign(ctx, { fillStyle: save.fs, strokeStyle: save.ss, textAlign: save.ta, textBaseline: save.tb, globalAlpha: save.ga, lineWidth: save.lw });
}

function pointerDown(w, pointer, node, canvas) {
  const spec = w._g13slider, e = pointer.eDown;
  if (!e || linkedOf(node, w.name) || !spec.active(node)) return true;    // dimmed / linked: nothing to drag
  const width = w.width || node.size[0];
  const g = geom(node, w, null, width);       // same columns as drawn (the canvas font may differ now)
  const o = w.options || {}, lo = +o.min, hi = +o.max, span = hi - lo || 1, tw = g.tx1 - g.tx0;
  const ev = (x) => ({ e: x, node, canvas });
  const set = (v, x) => { const s = snap(w, v); if (s !== w.value) { w.setValue ? w.setValue(s, ev(x)) : (w.value = s, w.callback?.(s, canvas, node)); } node.setDirtyCanvas?.(true, true); };
  const lx = (x) => x.canvasX - node.pos[0];
  const onTrack = lx(e) >= g.tx0 - 6 && lx(e) <= g.tx1 + 6;
  const onValue = lx(e) > g.tx1 + 6;
  let ref = { x: lx(e), v: +w.value, fine: !!e.shiftKey };
  if (onTrack && !e.shiftKey) set(lo + ((lx(e) - g.tx0) / tw) * span, e);
  pointer.onDrag = (x) => {
    if (!!x.shiftKey !== ref.fine) ref = { x: lx(x), v: +w.value, fine: !!x.shiftKey };
    if (onTrack && !x.shiftKey) set(lo + ((lx(x) - g.tx0) / tw) * span, x);
    else set(ref.v + ((lx(x) - ref.x) / tw) * span * (x.shiftKey ? 0.1 : 1), x);
  };
  pointer.onClick = () => {
    if (!onValue || !canvas.prompt) return;
    canvas.prompt("Value", w.value, (s) => { const v = parseFloat(s); if (Number.isFinite(v)) set(v, e); }, e);
  };
  pointer.onDoubleClick = () => { if (spec.def != null) set(spec.def, e); };
  pointer.finally = () => node.graph?.change?.();
  return true;
}

// spec: { label, def, bi?, dec?, grad?: [c0, c1], active?(node), off?(node) }
export function lrSlider(node, w, spec) {
  if (!w || w._g13slider) return;
  const o = w.options || {};
  const bi = spec.bi ?? (+o.min < 0);
  const dec = spec.dec ?? 0;
  const sample = [o.min, o.max].map((v) => fmt({ bi, dec }, v)).reduce((a, b) => (a.length >= b.length ? a : b), "");
  const req = node.constructor?.nodeData?.input, inp = req?.required?.[w.name] ?? req?.optional?.[w.name];
  w._g13slider = { label: spec.label, def: spec.def ?? o.default ?? inp?.[1]?.default, bi, dec, grad: spec.grad, sample: sample + "0",
    active: spec.active || (() => true), off: spec.off };
  w.label = spec.label;                      // shown name only; the widget name (saved, linked) does not change
  w.drawWidget = function (ctx, opt) { drawRow(this, ctx, node, opt?.width ?? node.size[0], opt?.showText !== false); };
  w.onPointerDown = function (pointer, n, canvas) { return pointerDown(this, pointer, n || node, canvas); };
}

// square widget shape (toggle, text, combo rows next to the sliders); the widget draws its text as before
export function squareShape(w) {
  if (!w || w._g13square) return;
  w._g13square = true;
  w.drawWidgetShape = function (ctx, { width, showText }) {
    const m = 15, y = this.y, h = this.height ?? 20;
    ctx.textAlign = "left";
    ctx.fillStyle = this.background_color;
    ctx.fillRect(m, y, width - m * 2, h);
    if (showText && !this.computedDisabled) {
      ctx.strokeStyle = this.getOutlineColor?.() ?? this.outline_color ?? "#666";
      ctx.lineWidth = 1;
      ctx.strokeRect(m + 0.5, y + 0.5, width - m * 2 - 1, h - 1);
    }
  };
}

// combo row drawn like the slider rows: label left, value right, a small triangle; the native menu opens on click
export function lrCombo(node, w, spec) {
  if (!w || w._g13combo) return;
  w._g13combo = spec;
  w.label = spec.label;
  squareShape(w);
  w.drawWidget = function (ctx, opt) {
    const width = opt?.width ?? node.size[0], show = opt?.showText !== false, y = this.y, h = this.height ?? 20, cy = y + h / 2;
    const ga = ctx.globalAlpha, ta = ctx.textAlign, fs = ctx.fillStyle;
    ctx.globalAlpha = ga * (spec.active(node) && !spec.off?.(node) ? 1 : DIM);
    this.drawWidgetShape(ctx, { width, showText: show });
    if (show) {
      ctx.fillStyle = this.secondary_text_color ?? "#aaa";
      textAtMid(ctx, spec.label, 25, cy, "left");
      ctx.fillStyle = this.text_color ?? "#ddd";
      textAtMid(ctx, String(this.value), width - 15 - 22, cy, "right");
      const c = capHeight(ctx), tw = (c * Math.sqrt(3)) / 2, xr = width - 15 - 10;
      ctx.fillStyle = this.secondary_text_color ?? "#aaa";
      ctx.beginPath(); ctx.moveTo(xr, cy - c / 2); ctx.lineTo(xr - c, cy - c / 2); ctx.lineTo(xr - c / 2, cy - c / 2 + tw); ctx.closePath(); ctx.fill();
    }
    Object.assign(ctx, { globalAlpha: ga, textAlign: ta, fillStyle: fs });
  };
  const nativeDown = w.onPointerDown, nativeClick = w.onClick;
  w.onPointerDown = function (pointer, n, canvas) {
    if (!spec.active(node)) return true;
    return nativeDown ? nativeDown.call(this, pointer, n, canvas) : false;
  };
  // anywhere on the row opens the list (the native combo steps the value on its 40 px ends)
  w.onClick = function (opt) {
    const e = opt?.e, n = opt?.node || node;
    if (!e || !nativeClick) return nativeClick?.call(this, opt);
    const saved = e.canvasX;
    try {
      e.canvasX = n.pos[0] + (this.width || n.size[0]) / 2;
      return nativeClick.call(this, opt);
    } finally {
      e.canvasX = saved;
    }
  };
}

export { isOff };
