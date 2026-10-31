// Color Wheels (GeN13) - the wheels on the node, laid out like Lightroom Classic's Color Grading panel
//   - View buttons: 3-way (midtones on top, shadows and highlights below, all three the same size),
//     or one zone large (shadows / midtones / highlights / global). Kept per node (properties.g13_cw_view).
//   - On a wheel: drag inside to pick the color (angle = hue, distance from the centre = saturation);
//     the outer dot turns the hue only; Shift while dragging also turns the hue only. Alt + click or
//     double-click a wheel puts it back to the centre (hue 0, saturation 0).
//   - Slider under a wheel: luminance -100..100 (tick at 0); Alt + click or double-click sets 0.
//   - Eye next to the slider: switches that zone off. Off is real: the output skips the zone
//     (widget <zone>_on, saved with the workflow); its values are kept for when it is switched back on.
//   - The read-out line shows H / S / L of the wheel under the pointer (or the one last touched).
//   - The 16 number widgets (hue / sat / lum / on of each zone) are hidden but still saved, sent and
//     linkable; a zone fed by a link shows the upstream value and does not drag.
//   Dark look first; the light theme only overrides colors (:root:not(.dark-theme)).

import { app } from "../../scripts/app.js";
import { forwardWheel, isOff, inLinked, liveValue, addCanvasWidget } from "./g13_mode.js";
import { pick, setTip } from "./g13_i18n.js";

const NODE_ID = "ColorWheelsGeN13";
const ZONES = ["shadow", "midtone", "highlight", "global"];
const NAME = { shadow: "SHADOWS", midtone: "MIDTONES", highlight: "HIGHLIGHTS", global: "GLOBAL" };
const VIEWS = ["3way", "shadow", "midtone", "highlight", "global"];
const HIDE = ZONES.flatMap((z) => [z + "_hue", z + "_sat", z + "_lum", z + "_on"]);
const RING = 11;          // room around a wheel for the outer hue dot
const GAP = 16;           // between the two lower wheels
const ROWGAP = 12;        // between the top wheel block and the lower row

const CSS = `
.g13cw{--ink:#F0F0F0;--ink2:#C8C8C8;--ink3:#A0A0A0;--ln:#606060;--tr:#4c4c4c;--tk:#808080;--fl:#B4B4B4;--th:#DCDCDC;--onbg:#4a4a4a;--onln:#F0F0F0;
  box-sizing:border-box;width:100%;height:100%;padding:0 4px;color:var(--ink);font-family:Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;user-select:none;position:relative}
.g13cw.dis{opacity:.45}
.g13cw-seg{display:flex;justify-content:center;gap:6px;height:22px;margin-top:6px}
.g13cw-seg b{box-sizing:border-box;width:30px;height:22px;display:flex;align-items:center;justify-content:center;border:1px solid var(--ln);cursor:pointer;color:var(--ink2)}
.g13cw-seg b.on{border-color:var(--onln);background:var(--onbg)}
.g13cw-seg svg{display:block}
.g13cw-ro{height:12px;margin-top:8px;display:flex;justify-content:center;gap:12px;white-space:nowrap;font:400 11px/1 Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;color:var(--ink2);font-variant-numeric:tabular-nums}
.g13cw-ro .n{color:var(--ink3);letter-spacing:.12em;font-weight:500;font-size:10px}
.g13cw-area{position:relative;margin-top:14px}
.g13cw-wb{position:absolute;display:flex;flex-direction:column;align-items:center}
.g13cw-wl{height:10px;margin-bottom:4px;font:500 10px/1 Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;letter-spacing:.16em;color:var(--ink3);white-space:nowrap}
.g13cw-wb canvas{display:block;touch-action:none;cursor:crosshair}
.g13cw-wb.lk canvas{cursor:not-allowed}
.g13cw-wb.off canvas{opacity:.35}
.g13cw-sr{display:flex;align-items:center;gap:6px;height:16px;margin-top:4px}
.g13cw-sl{position:relative;height:16px;flex:none;cursor:ew-resize;touch-action:none}
.g13cw-sl::before{content:"";position:absolute;left:0;right:0;top:7px;height:2px;background:var(--tr)}
.g13cw-sl::after{content:"";position:absolute;left:50%;top:4px;width:1px;height:8px;background:var(--tk)}
.g13cw-sl u{position:absolute;top:7px;height:2px;background:var(--fl)}
.g13cw-sl i{position:absolute;top:2px;width:3px;height:12px;margin-left:-1.5px;background:var(--th)}
.g13cw-sl.lk{cursor:not-allowed}
.g13cw-eye{width:18px;height:16px;display:flex;align-items:center;justify-content:center;cursor:pointer;flex:none;color:var(--ink2)}
.g13cw-eye.off{color:var(--tr)}
.g13cw-eye svg{display:block}
:root:not(.dark-theme) .g13cw{--ink:#222;--ink2:#444;--ink3:#666;--ln:#a8a8a8;--tr:#c4c4c4;--tk:#909090;--fl:#707070;--th:#404040;--onbg:#d6d6d6;--onln:#444}
`;

const ICON = {
  "3way": '<svg width="16" height="14" viewBox="0 0 16 14"><circle cx="8" cy="4" r="3" fill="currentColor"/><circle cx="4" cy="10.5" r="3" fill="currentColor"/><circle cx="12" cy="10.5" r="3" fill="currentColor"/></svg>',
  shadow: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.5" fill="#1a1a1a" stroke="currentColor" stroke-width="1.2"/></svg>',
  midtone: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.5" fill="#808080" stroke="currentColor" stroke-width="1.2"/></svg>',
  highlight: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.5" fill="#E0E0E0" stroke="currentColor" stroke-width="1.2"/></svg>',
  global: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M7 1.5A5.5 5.5 0 0 1 7 12.5Z" fill="currentColor"/></svg>',
};
const EYE_ON = '<svg width="16" height="12" viewBox="0 0 16 12"><path d="M1 6C3 2.5 5.3 1 8 1s5 1.5 7 5c-2 3.5-4.3 5-7 5S3 9.5 1 6Z" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="8" cy="6" r="2.2" fill="currentColor"/></svg>';
const EYE_OFF = '<svg width="16" height="12" viewBox="0 0 16 12"><path d="M1 6C3 2.5 5.3 1 8 1s5 1.5 7 5c-2 3.5-4.3 5-7 5S3 9.5 1 6Z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2 11L14 1" stroke="currentColor" stroke-width="1.2"/></svg>';

const TIP = {
  view: {
    "3way": () => pick("3-way: midtones, shadows and highlights", "三向:中間調、暗部、亮部", "三向:中间调、暗部、亮部", "3 ウェイ:中間調・シャドウ・ハイライト"),
    shadow: () => pick("Shadows", "暗部", "暗部", "シャドウ"),
    midtone: () => pick("Midtones", "中間調", "中间调", "中間調"),
    highlight: () => pick("Highlights", "亮部", "亮部", "ハイライト"),
    global: () => pick("Global", "整體", "整体", "全体"),
  },
  wheel: () => pick("Wheel: drag to pick hue and saturation; the outer dot or Shift turns the hue only. Alt + click or double-click: reset.",
    "色輪:拖曳選色相與彩度;外圈圓點或按住 Shift 只轉色相。Alt + 點或雙擊:重設。",
    "色轮:拖动选色相与饱和度;外圈圆点或按住 Shift 只转色相。Alt + 点或双击:重置。",
    "ホイール:ドラッグで色相と彩度を選択。外周の点または Shift で色相のみ。Alt + クリックまたはダブルクリックでリセット。"),
  lum: () => pick("Luminance: -100 to 100. Alt + click or double-click: 0.", "明度:-100～100。Alt + 點或雙擊:歸 0。",
    "明度:-100～100。Alt + 点或双击:归 0。", "輝度:-100～100。Alt + クリックまたはダブルクリックで 0。"),
  eye: () => pick("Show / hide this zone: off skips it in the output; the values are kept.", "顯示／隱藏此區:關閉時輸出不套用,數值保留。",
    "显示／隐藏此区:关闭时输出不应用,数值保留。", "この範囲の表示／非表示:オフで出力に適用しない。値は保持。"),
  linked: () => pick("Linked: the upstream node sets this value.", "已接線:數值由上游節點決定。", "已接线:数值由上游节点决定。", "接続中:値は上流ノードが決めます。"),
};

const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const W = (node, name) => node.widgets?.find((w) => w.name === name);
const linked = (node, name) => { const i = node.inputs?.findIndex((s) => s.name === name) ?? -1; return i >= 0 && inLinked(node, i); };
function val(node, name, def) {
  const L = liveValue(node, name);
  const v = L?.known ? L.value : W(node, name)?.value;
  return v ?? def;
}
function setW(node, name, v) {
  const w = W(node, name);
  if (!w || w.value === v) return;
  w.value = v;
  w.callback?.(v, app.canvas, node);
  node.setDirtyCanvas?.(true, true);
  sync(node);
}
const zoneOf = (node, z) => ({
  h: +val(node, z + "_hue", 0) || 0, s: +val(node, z + "_sat", 0) || 0, l: +val(node, z + "_lum", 0) || 0,
  on: val(node, z + "_on", true) !== false,
  lkW: linked(node, z + "_hue") || linked(node, z + "_sat"), lkL: linked(node, z + "_lum"),
});

// ---- wheel image (cached per pixel size)
const BG = new Map();
function hsv(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}
function wheelImage(n, R) {
  const key = n + ":" + R;
  if (BG.has(key)) return BG.get(key);
  const im = new ImageData(n, n), C = n / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const dx = i + 0.5 - C, dy = C - (j + 0.5), r = Math.hypot(dx, dy) / R;
    if (r > 1) continue;
    let h = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (h < 0) h += 360;
    const [a, b, c] = hsv(h, Math.pow(r, 0.9), 0.62 + 0.2 * r), k = (j * n + i) * 4;
    im.data[k] = a * 255; im.data[k + 1] = b * 255; im.data[k + 2] = c * 255;
    im.data[k + 3] = 255 * Math.min(1, (1 - r) * R * 1.2);     // soft 1 px edge
  }
  BG.set(key, im);
  return im;
}
function drawWheel(cv, D, z) {
  const d = devicePixelRatio || 1, n = Math.round((D + RING * 2) * d), R = (D / 2) * d, C = n / 2;
  if (cv.width !== n) { cv.width = cv.height = n; cv.style.width = cv.style.height = D + RING * 2 + "px"; }
  const x = cv.getContext("2d");
  x.clearRect(0, 0, n, n);
  x.putImageData(wheelImage(n, R), 0, 0);
  const a = (z.h * Math.PI) / 180, r = (Math.min(100, Math.max(0, z.s)) / 100) * R;
  const px = C + Math.cos(a) * r, py = C - Math.sin(a) * r;
  x.lineWidth = 1.4 * d; x.strokeStyle = "#202020";
  x.beginPath(); x.arc(px, py, 4.5 * d, 0, 7); x.stroke();
  x.beginPath(); x.arc(px, py, 1.3 * d, 0, 7); x.fillStyle = "#202020"; x.fill();
  const kr = R + 7 * d;
  x.beginPath(); x.arc(C + Math.cos(a) * kr, C - Math.sin(a) * kr, 4 * d, 0, 7); x.fillStyle = "#808080"; x.fill();
}

// ---- layout: sizes from the panel width
function layout(view, width) {
  const w = Math.max(200, width - 8);
  if (view === "3way") {
    const D = Math.max(64, Math.min(150, Math.floor((w - GAP) / 2 - RING * 2)));
    const cell = D + RING * 2, blk = 14 + cell + 20, cx = w / 2 + 4, dx = (cell + GAP) / 2;
    return { D, h: blk * 2 + ROWGAP, at: { midtone: [cx, 0], shadow: [cx - dx, blk + ROWGAP], highlight: [cx + dx, blk + ROWGAP] } };
  }
  const D = Math.max(100, Math.min(230, w - 40 - RING * 2));
  return { D, h: 14 + D + RING * 2 + 20, at: { [view]: [w / 2 + 4, 0] } };
}
const viewOf = (node) => (VIEWS.includes(node.properties?.g13_cw_view) ? node.properties.g13_cw_view : "3way");
const TOP = 6 + 22 + 8 + 12 + 14;   // view buttons + read-out + gap to the wheels
const panelH = (node) => TOP + layout(viewOf(node), node._g13cw?.root.clientWidth || node.size[0] - 20).h + 16;

function build(node) {
  if (!document.getElementById("g13cw-style")) { const s = el("style"); s.id = "g13cw-style"; s.textContent = CSS; document.head.appendChild(s); }
  const root = el("div", "g13cw"), seg = el("div", "g13cw-seg"), ro = el("div", "g13cw-ro"), area = el("div", "g13cw-area");
  const btn = {};
  for (const v of VIEWS) {
    const b = el("b", "", ICON[v]);
    setTip(b, { toString: TIP.view[v] });
    b.addEventListener("click", () => {
      node.properties = node.properties || {};
      if (viewOf(node) === v) return;
      node.properties.g13_cw_view = v;
      if (v !== "3way") st.act = v;
      rebuild(node);
      fit(node, true);
      node.graph?.change?.();
    });
    btn[v] = b;
    seg.append(b);
  }
  root.append(seg, ro, area);
  root.addEventListener("pointerdown", (e) => e.stopPropagation());   // never start a node drag from here
  const st = { root, seg, ro, area, btn, blocks: {}, act: "midtone", key: "", lay: null };
  node._g13cw = st;
  forwardWheel(root);
  new ResizeObserver(() => { rebuild(node); fit(node); }).observe(root);
  return root;
}

function zoneBlock(node, z, D) {
  const st = node._g13cw;
  const wb = el("div", "g13cw-wb"), lb = el("div", "g13cw-wl"), cv = el("canvas"), sr = el("div", "g13cw-sr");
  const sl = el("div", "g13cw-sl"), fl = el("u"), th = el("i"), eye = el("span", "g13cw-eye");
  lb.textContent = NAME[z];
  sl.style.width = Math.max(40, D - 24) + "px";
  sl.append(fl, th);
  sr.append(sl, eye);
  wb.append(lb, cv, sr);
  setTip(cv, { toString: () => String(zoneOf(node, z).lkW ? TIP.linked() : TIP.wheel()) });
  setTip(sl, { toString: () => String(zoneOf(node, z).lkL ? TIP.linked() : TIP.lum()) });
  setTip(eye, { toString: TIP.eye });
  const touch = () => { st.act = z; readout(node); };
  cv.addEventListener("pointerenter", touch);
  sl.addEventListener("pointerenter", touch);

  // wheel
  let mode = null;
  const pos = (e) => {
    const r = cv.getBoundingClientRect(), k = r.width / (D + RING * 2), C = r.width / 2;
    const dx = (e.clientX - r.left - C) / k, dy = (C - (e.clientY - r.top)) / k;
    let h = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (h < 0) h += 360;
    return { h, dist: Math.hypot(dx, dy) };
  };
  const reset = () => { setW(node, z + "_hue", 0); setW(node, z + "_sat", 0); node.graph?.change?.(); };
  const apply = (e) => {
    const p = pos(e);
    setW(node, z + "_hue", Math.round(p.h) % 360);
    if (mode === "in" && !e.shiftKey) setW(node, z + "_sat", Math.min(100, Math.round((p.dist / (D / 2)) * 100)));
    touch();
  };
  cv.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.button !== 0 || zoneOf(node, z).lkW) return;
    e.preventDefault();
    if (e.altKey) { reset(); touch(); return; }
    mode = pos(e).dist > D / 2 + 2 ? "ring" : "in";
    cv.setPointerCapture(e.pointerId);
    apply(e);
  });
  cv.addEventListener("pointermove", (e) => { if (mode) apply(e); });
  const end = () => { if (mode) { mode = null; node.graph?.change?.(); } };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
  cv.addEventListener("dblclick", (e) => { e.stopPropagation(); if (!zoneOf(node, z).lkW) { reset(); touch(); } });

  // luminance slider
  let drag = false;
  const lumAt = (e) => {
    const r = sl.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)));
    let v = Math.round(t * 200 - 100);
    if (Math.abs(v) <= 2) v = 0;          // a soft stop at 0
    setW(node, z + "_lum", v);
    touch();
  };
  sl.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.button !== 0 || zoneOf(node, z).lkL) return;
    e.preventDefault();
    if (e.altKey) { setW(node, z + "_lum", 0); node.graph?.change?.(); touch(); return; }
    drag = true;
    sl.setPointerCapture(e.pointerId);
    lumAt(e);
  });
  sl.addEventListener("pointermove", (e) => { if (drag) lumAt(e); });
  const endL = () => { if (drag) { drag = false; node.graph?.change?.(); } };
  sl.addEventListener("pointerup", endL);
  sl.addEventListener("pointercancel", endL);
  sl.addEventListener("dblclick", (e) => { e.stopPropagation(); if (!zoneOf(node, z).lkL) { setW(node, z + "_lum", 0); node.graph?.change?.(); } });

  // eye
  eye.addEventListener("click", (e) => {
    e.stopPropagation();
    if (linked(node, z + "_on")) return;
    setW(node, z + "_on", !zoneOf(node, z).on);
    node.graph?.change?.();
    touch();
  });

  return { wb, cv, sl, fl, th, eye, D, z };
}

function rebuild(node) {
  const st = node._g13cw;
  if (!st) return;
  const view = viewOf(node), width = st.root.clientWidth || node.size[0] - 20;
  const lay = layout(view, width);
  const key = view + ":" + lay.D;
  for (const v of VIEWS) st.btn[v].classList.toggle("on", v === view);
  if (key !== st.lay) {
    st.lay = key;
    st.area.replaceChildren();
    st.blocks = {};
    for (const [z, [cx, top]] of Object.entries(lay.at)) {
      const b = zoneBlock(node, z, lay.D);
      const cell = lay.D + RING * 2;
      Object.assign(b.wb.style, { left: cx - cell / 2 + "px", top: top + "px", width: cell + "px" });
      st.area.append(b.wb);
      st.blocks[z] = b;
    }
    st.area.style.height = lay.h + "px";
    if (view !== "3way") st.act = view;
    else if (!(st.act in lay.at)) st.act = "midtone";
  }
  st.key = "";
  sync(node);
}

function readout(node) {
  const st = node._g13cw, z = zoneOf(node, st.act);
  const tag = !z.on ? "  OFF" : z.lkW || z.lkL ? "  LINK" : "";
  const parts = [["n", NAME[st.act] + tag], ["", "H: " + Math.round(z.h)], ["", "S: " + Math.round(z.s)], ["", "L: " + Math.round(z.l)]];
  const k = parts.map((p) => p[1]).join("|");
  if (k === st.roKey) return;
  st.roKey = k;
  st.ro.replaceChildren(...parts.map(([c, t]) => { const s = el("span", c); s.textContent = t; return s; }));
}

// redraw what changed (values typed, linked, reset, undo, Remote, BYPASS)
function sync(node) {
  const st = node._g13cw;
  if (!st) return;
  const dis = isOff(node) || W(node, "enabled")?.value === false;
  const zs = Object.fromEntries(Object.keys(st.blocks).map((z) => [z, zoneOf(node, z)]));
  const key = JSON.stringify([dis, zs, devicePixelRatio]);
  if (key === st.key) return;
  st.key = key;
  st.root.classList.toggle("dis", dis);
  for (const [z, b] of Object.entries(st.blocks)) {
    const v = zs[z];
    drawWheel(b.cv, b.D, v);
    b.wb.classList.toggle("off", !v.on);
    b.wb.classList.toggle("lk", v.lkW);
    b.sl.classList.toggle("lk", v.lkL);
    const pct = (Math.max(-100, Math.min(100, v.l)) + 100) / 2;
    b.th.style.left = pct + "%";
    b.fl.style.left = Math.min(50, pct) + "%";            // fill from the 0 tick, like the canvas sliders
    b.fl.style.width = Math.abs(pct - 50) + "%";
    b.eye.innerHTML = v.on ? EYE_ON : EYE_OFF;
    b.eye.classList.toggle("off", !v.on);
  }
  readout(node);
}

// node height follows the panel (view and width decide it)
function fit(node, force) {
  const need = node.computeSize?.()[1];
  if (need && (force || Math.abs(node.size[1] - need) > 1)) node.setSize([node.size[0], need]);
  if (force) node.setDirtyCanvas?.(true, true);
}

function hideNumbers(node) {
  for (const n of HIDE) {
    const w = W(node, n);
    if (!w) continue;
    w.hidden = true;                      // drawn by the wheels; still saved, sent and linkable
  }
}

// changes from outside (undo, Reset all, links, Remote, typing in the hidden widgets by API): check the
// wheels on screen a few times a second; sync() only redraws when a value really changed
const LIVE = new Set();
setInterval(() => {
  for (const n of LIVE) {
    if (!n._g13cw?.root.isConnected) { if (!n.graph) LIVE.delete(n); continue; }
    sync(n);
  }
}, 300);

app.registerExtension({
  name: "GeN13.ColorWheels",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_ID) return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated?.apply(this, arguments);
      const node = this;
      node.properties = node.properties || {};
      hideNumbers(node);
      LIVE.add(node);
      if (typeof node.addDOMWidget === "function") {
        const wd = addCanvasWidget(node, "g13_wheels", "g13cw", build(node), {
          serialize: false,
          hideOnZoom: false,
          getMinHeight: () => panelH(node),
          getMaxHeight: () => panelH(node),
        });
        wd.serialize = false;
        wd.options = wd.options || {};
        wd.options.serialize = false;
        // right under "enabled", like Lightroom's panel: wheels first, blending / balance after
        const i = node.widgets.indexOf(wd), e = node.widgets.findIndex((w) => w.name === "enabled");
        if (i > -1 && e > -1) { node.widgets.splice(i, 1); node.widgets.splice(e + 1, 0, wd); }
        const sz = node.computeSize?.();
        if (sz) node.setSize([Math.max(node.size[0], 340), sz[1]]);
        requestAnimationFrame(() => { rebuild(node); fit(node, true); });
      }
      return r;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments);
      hideNumbers(this);
      requestAnimationFrame(() => { rebuild(this); fit(this, true); });
      return r;
    };

    const onDraw = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function () {
      const r = onDraw?.apply(this, arguments);
      sync(this);
      return r;
    };
  },
});
