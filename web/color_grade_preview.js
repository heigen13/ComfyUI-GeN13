// Color Grade / Color Wheels (GeN13) - live preview windows
//   - PREVIEW (button at the bottom of either node) opens a window pinned to the canvas: it sits in
//     graph space next to the node, so panning and zooming the canvas move and scale it like a node
//     (the wheel over its header or footer zooms the canvas; over the image it zooms the image). It shows
//     the first input frame with the current control values, redrawn on the GPU while you drag
//     (web/g13_grade_gl.js and web/g13_wheels.js: the same formulas and tables as the back end), no
//     run needed. The image comes from the last run (the back end sends a preview copy, long side
//     <= 1536, and the full-size frame for 1:1). Before the first run the window says so.
//   - One window per chain: Color Grade and Color Wheels nodes wired straight into each other (output
//     images -> input images, one consumer) share one window. Its header gets one switch per node
//     (GRADE, WHEELS): both lit show the chained result, one lit shows that node alone, none shows
//     the input. The switches only change the preview, never the workflow; a node set to BYPASS (or
//     its enabled switch off) has its switch dark until it is back on. Nodes that are not chained
//     each open their own window, so several windows can be open at once.
//   - A window belongs to its workflow tab: switching to another workflow hides it, switching back
//     shows it again. Inside a subgraph the windows of the main graph are hidden too.
//   - A window stays with the node that opened it (the chain is re-read every frame, so wiring or
//     unwiring a node joins or splits it); clicking other nodes does not change it. PREVIEW on a node
//     whose window is already open brings that window to the front; × closes it.
//   - FIT shows the whole frame, 1:1 one image pixel per screen pixel at 100 % canvas zoom (the image
//     scales with the window, like everything on the canvas); the wheel over the image zooms
//     FIT..800 % around the pointer (above the preview copy's own size the full-size frame is graded,
//     so pixels are real). Drag to pan when zoomed; double-click the image switches FIT / 1:1 at that
//     point. Hold BEFORE to see the input. BYPASS on a node shows its input, as the node outputs it;
//     the footer names the nodes skipped that way.
//   - Windows, their place and size (graph units), zoom and switches are remembered (localStorage g13cg_win) and come
//     back after a reload. Front end only: nothing is saved in the workflow or sent in the prompt.

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { forwardWheel, isOff, inLink, outLinks, liveValue, allNodes } from "./g13_mode.js";
import { pick, lang, cjkFont, setWidgetLabel, setWidgetTip, setTip } from "./g13_i18n.js";
import { GradeGL, FIELDS, EXTRA, MAX_ZOOM } from "./g13_grade_gl.js";
import { prepare, wheelCurves, WFIELDS, WON } from "./g13_wheels.js";

const GRADE_ID = "ColorGradeGeN13";
const WHEELS_ID = "ColorWheelsGeN13";
const KINDS = new Set([GRADE_ID, WHEELS_ID]);
const STORE = "g13cg_win";
const MIN_W = 300;
const MIN_W_CHAIN = 470;
const MIN_H = 240;
const TABLE_URL = new URL("./color_grade_lr.json", import.meta.url).href;
const WHEELS_URL = new URL("./color_wheels_lr.json", import.meta.url).href;

const CSS = `
.g13cg-layer{position:absolute;inset:0;z-index:1;pointer-events:none;overflow:hidden}
.g13cg-win{--w:#202020;--wh:#262626;--l1:#404040;--l2:#606060;--ink:#F0F0F0;--ink2:#A0A0A0;--ink3:#707070;--bg:#0e0e0e;--hold:#FFA000;
  position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:auto;z-index:999;display:flex;flex-direction:column;box-sizing:border-box;background:var(--w);border:1px solid var(--l2);
  box-shadow:0 8px 24px rgba(0,0,0,.5);font-family:Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;color:var(--ink);user-select:none}
.g13cg-win[hidden]{display:none!important}
.g13cg-h{flex:0 0 32px;height:32px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 6px 0 12px;background:var(--wh);
  border-bottom:1px solid var(--l1);cursor:move;touch-action:none}
.g13cg-t{font:600 10px/1 Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;letter-spacing:.24em;color:var(--ink)}
.g13cg-id{font:400 11px/1 Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;color:var(--ink3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.g13cg-seg{display:flex;margin-left:auto;flex:none}
.g13cg-chain{display:flex;margin-left:auto;flex:none}
.g13cg-chain[hidden]{display:none}
.g13cg-chain:not([hidden])+.g13cg-seg{margin-left:0}
.g13cg-b{box-sizing:border-box;height:22px;min-width:40px;margin:0;padding:0 8px 0 calc(8px + .2em);display:flex;align-items:center;justify-content:center;
  font:500 10px/1 Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;letter-spacing:.2em;color:var(--ink2);background:transparent;border:1px solid var(--l2);
  border-radius:0;cursor:pointer;touch-action:none;flex:none}
.g13cg-b:hover{color:var(--ink)}
.g13cg-seg .g13cg-b+.g13cg-b,.g13cg-chain .g13cg-b+.g13cg-b{border-left:0}
.g13cg-seg .g13cg-b.on,.g13cg-chain .g13cg-b.on{background:var(--ink);color:#000;border-color:var(--ink)}
.g13cg-b.hold.on{background:var(--hold);border-color:var(--hold);color:#000}
.g13cg-b:disabled{opacity:.4;cursor:default}
.g13cg-x{width:22px;height:22px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:var(--ink2);flex:none}
.g13cg-x:hover{color:var(--ink)}
.g13cg-x svg,.g13cg-g svg{display:block}
.g13cg-body{position:relative;flex:1;min-height:0;background:var(--bg);overflow:hidden;touch-action:none}
.g13cg-body.pan{cursor:grab}
.g13cg-body.pan.drag{cursor:grabbing}
.g13cg-body canvas{position:absolute;left:0;top:0;width:100%;height:100%;display:block}
.g13cg-msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0 24px;text-align:center;
  font:400 12px/1.5 Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;color:var(--ink3);pointer-events:none}
.g13cg-f{flex:0 0 22px;height:22px;box-sizing:border-box;display:flex;align-items:center;gap:12px;padding:0 24px 0 12px;border-top:1px solid var(--l1);
  font:400 10px/1 Inter,"Helvetica Neue",Helvetica,Arial,sans-serif;font-variant-numeric:tabular-nums;color:var(--ink3);letter-spacing:.04em;white-space:nowrap;overflow:hidden}
.g13cg-f .r{margin-left:auto}
.g13cg-g{position:absolute;right:0;bottom:0;width:18px;height:18px;cursor:nwse-resize;color:var(--ink3);display:flex;align-items:flex-end;justify-content:flex-end;touch-action:none}
/* light theme (Comfy.ColorPalette light): the dark look above stays as is */
:root:not(.dark-theme) .g13cg-win{--w:#f2f2f2;--wh:#e6e6e6;--l1:#c8c8c8;--l2:#a8a8a8;--ink:#222;--ink2:#555;--ink3:#888;--bg:#cfcfcf;box-shadow:0 8px 24px rgba(0,0,0,.18)}
:root:not(.dark-theme) .g13cg-seg .g13cg-b.on,:root:not(.dark-theme) .g13cg-chain .g13cg-b.on{color:#fff}
`;

const SVG_X = '<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 2L10 10M10 2L2 10" stroke="currentColor" stroke-width="1.6"/></svg>';
const SVG_GRIP = '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M9 3L3 9M9 6L6 9" stroke="currentColor" stroke-width="1.2"/></svg>';

const TXT = {
  run: () => pick("Run the node once to load its image", "先執行一次節點,載入它的圖片", "先运行一次节点,载入它的图片", "ノードを一度実行すると画像が読み込まれます"),
  gone: () => pick("The node was removed", "這顆節點已刪除", "这颗节点已删除", "ノードが削除されました"),
  load: () => pick("Loading the image…", "圖片載入中…", "图片载入中…", "画像を読み込み中…"),
  nogl: () => pick("This browser cannot run the preview (WebGL 2 with float textures is needed).", "這個瀏覽器無法執行預覽(需要支援浮點紋理的 WebGL 2)。",
    "这个浏览器无法运行预览(需要支持浮点纹理的 WebGL 2)。", "このブラウザではプレビューを表示できません(浮動小数点テクスチャ対応の WebGL 2 が必要です)。"),
  fail: () => pick("The image could not be loaded; run the node again.", "圖片無法載入,請再執行一次節點。", "图片无法载入,请再运行一次节点。", "画像を読み込めませんでした。ノードをもう一度実行してください。"),
  bypass: () => pick("showing the input", "顯示原圖", "显示原图", "入力を表示"),
  skipped: () => pick("not applied", "未套用", "未应用", "未適用"),
  frame: (n) => pick(`frame 1 of ${n}`, `第 1 格 / 共 ${n} 格`, `第 1 帧 / 共 ${n} 帧`, `${n} フレーム中 1`),
  loadFull: () => pick("loading full size…", "原尺寸載入中…", "原尺寸载入中…", "原寸を読み込み中…"),
  tipBtn: () => pick("Preview: opens a live preview window that follows the controls without running; Color Grade and Color Wheels chained together share one window.",
    "預覽:打開即時預覽視窗,調整欄位不用執行就能看到結果;Color Grade 與 Color Wheels 串接時共用一個視窗。",
    "预览:打开实时预览窗口,调整栏位不用运行就能看到结果;Color Grade 与 Color Wheels 串接时共用一个窗口。",
    "プレビュー:実行せずに調整結果を確認できるウィンドウを開きます。Color Grade と Color Wheels を直結すると 1 つのウィンドウを共有します。"),
  tipFit: () => pick("FIT: the whole frame", "FIT:顯示整張", "FIT:显示整张", "FIT:全体を表示"),
  tip11: () => pick("1:1: one image pixel per screen pixel at 100 % canvas zoom; drag to pan", "1:1:畫布 100% 時一個像素對一個螢幕像素,拖曳可移動",
    "1:1:画布 100% 时一个像素对一个屏幕像素,拖动可移动", "1:1:キャンバス 100% のとき画像の 1 ピクセルを画面の 1 ピクセルで表示。ドラッグで移動"),
  tipBefore: () => pick("Before: hold to see the input", "原圖:按住顯示調整前", "原图:按住显示调整前", "補正前:押している間、入力を表示"),
  tipClose: () => pick("Close", "關閉", "关闭", "閉じる"),
  tipSw: (name) => pick(`${name}: shown in the preview when lit; preview only, the workflow is unchanged`,
    `${name}:亮起時預覽套用這顆;只影響預覽,不改工作流`, `${name}:亮起时预览套用这颗;只影响预览,不改工作流`,
    `${name}:点灯中はプレビューに適用。プレビューのみで、ワークフローは変わりません`),
  tipSwOff: (name) => pick(`${name}: the node is set to BYPASS, so the preview skips it; switch the node back to ACTIVE to use it`,
    `${name}:節點為 BYPASS,預覽不套用;節點切回 ACTIVE 才能開啟`, `${name}:节点为 BYPASS,预览不套用;节点切回 ACTIVE 才能开启`,
    `${name}:ノードが BYPASS のためプレビューに適用されません。ノードを ACTIVE に戻すと使えます`),
};

const WINS = [];           // every window ever built (closed ones are hidden and reused)
const SRC = new Map();     // workflow id + node id -> last preview source (survives the frontend re-creating the node objects)
let PENDING = [];          // saved windows not back yet (their workflow tab is not the active one, or still loading)
let TG = null, TW = null, tabErr = null, raf = 0;

// each window belongs to the workflow it was opened in: other workflow tabs hide it, coming back shows it again
const curGid = () => String((app.rootGraph ?? app.graph)?.id ?? "");
const gidOf = (node) => String((node?.graph?.rootGraph ?? node?.graph)?.id ?? curGid());
const here = (W) => !W.root.hidden && W.gid === curGid();

// windows live in graph space: one layer over the canvas (above node widgets, below the app's menus)
const viewScale = () => app.canvas?.ds?.scale || 1;
const inSub = () => { const v = app.canvas?.graph, r = app.rootGraph ?? app.graph; return !!v && !!r && v !== r; };
const BACK_MAX = 4096;     // longest side of a preview canvas in device px (high canvas zoom stays light)
function layer() {
  const host = app.canvas?.canvas?.parentElement;
  let L = document.querySelector(".g13cg-layer");
  if (!L) L = el("div", "g13cg-layer");
  if (host && L.parentElement !== host) host.appendChild(L);
  return L.parentElement ? L : document.body;
}
// graph box -> screen: translate to the canvas position, scale like the nodes
function apply(W) {
  const ds = app.canvas?.ds;
  if (!ds || !W.cb) return;
  const L = layer();
  if (W.root.parentElement !== L) L.appendChild(W.root);
  const s = ds.scale, x = (W.cb.x + ds.offset[0]) * s, y = (W.cb.y + ds.offset[1]) * s;
  const k = `${x.toFixed(2)},${y.toFixed(2)},${s},${W.cb.w},${W.cb.h}`;
  if (k === W.posKey) return;
  W.posKey = k;
  Object.assign(W.root.style, { width: W.cb.w + "px", height: W.cb.h + "px", transform: `translate(${x}px,${y}px) scale(${s})` });
  if (s !== W.s) { W.s = s; fitCanvas(W); }
}

const store = {
  get() { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } },
  set(v) { try { localStorage.setItem(STORE, JSON.stringify(v)); } catch { /* private mode */ } },
};

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

const isKind = (n) => KINDS.has(n?.comfyClass);
// the node by id on the current layer, else anywhere in the workflow (a window opened inside a subgraph is not "deleted" when the main graph is shown)
const byId = (id) => {
  let n = app.graph?.getNodeById?.(id);
  if (!n) { const root = app.rootGraph ?? app.graph; n = root ? allNodes(root).find((x) => String(x.id) === String(id)) : null; }
  return isKind(n) ? n : null;
};
const inSubgraph = (node) => { const r = app.rootGraph ?? app.graph; return !!node?.graph && !!r && node.graph !== r; };
const srcOf = (node) => node?._g13cgSrc ?? SRC.get(gidOf(node) + ":" + node?.id) ?? null;

function vals(node, names) {
  const v = {};
  for (const w of node.widgets ?? []) {
    if (!names.includes(w.name)) continue;
    const L = liveValue(node, w.name);             // a control fed by a link shows the upstream value
    const x = L.known ? L.value : w.value;
    v[w.name] = typeof x === "string" && !Number.isFinite(+x) ? x : +x;   // combo (vignette style) stays a name
  }
  return v;
}
const enabledOf = (node) => node.widgets?.find((w) => w.name === "enabled")?.value !== false && !isOff(node);
// a chain switch is lit when the preview uses that node: not switched off here, and the node itself is not off / BYPASS
const litOf = (W, n) => !W.off.has(String(n.id)) && enabledOf(n);

// ---- chains: Color Grade / Color Wheels wired output images -> input images ----
function imagesIn(node) { return node.inputs?.findIndex((s) => s.name === "images") ?? -1; }
function upstream(node) {
  const i = imagesIn(node);
  if (i < 0) return null;
  const l = inLink(node, i);
  if (!l || l.origin_slot !== 0) return null;
  const o = node.graph?.getNodeById?.(l.origin_id);
  return isKind(o) ? o : null;
}
function consumers(node) {
  const out = [];
  for (const l of outLinks(node, 0)) {
    const t = node.graph?.getNodeById?.(l.target_id);
    if (isKind(t) && t.inputs?.[l.target_slot]?.name === "images") out.push(t);
  }
  return out;
}
// the chain through `anchor`, in processing order; at most one Color Grade (the GPU engine runs one)
function chainOf(anchor) {
  const ch = [anchor], seen = new Set([anchor.id]);
  let grades = anchor.comfyClass === GRADE_ID ? 1 : 0;
  for (let n = anchor; ;) {
    const u = upstream(n);
    if (!u || seen.has(u.id) || consumers(u).length !== 1) break;
    if (u.comfyClass === GRADE_ID && grades) break;
    grades += u.comfyClass === GRADE_ID ? 1 : 0;
    ch.unshift(u); seen.add(u.id); n = u;
  }
  for (let n = anchor; ;) {
    const c = consumers(n);
    if (c.length !== 1 || seen.has(c[0].id)) break;
    if (c[0].comfyClass === GRADE_ID && grades) break;
    grades += c[0].comfyClass === GRADE_ID ? 1 : 0;
    ch.push(c[0]); seen.add(c[0].id); n = c[0];
  }
  return ch;
}

function viewURL(ref) {
  const q = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder ?? "", type: ref.type ?? "temp" });
  return api.apiURL("/view?" + q.toString());
}

function loadImage(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error("load " + url));
    im.src = url;
  });
}

async function loadTables() {
  if ((TG && TW) || tabErr) return;
  try {
    const [g, w] = await Promise.all([fetch(TABLE_URL).then((r) => r.json()), fetch(WHEELS_URL).then((r) => r.json())]);
    TG = g; TW = prepare(w);
  } catch (e) {
    console.warn("[Color Grade] preview tables unavailable:", e);
    tabErr = e;
  }
}

function build() {
  if (!document.getElementById("g13cg-style")) {
    const st = el("style");
    st.id = "g13cg-style";
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const root = el("div", "g13cg-win");
  root.hidden = true;
  const head = el("div", "g13cg-h");
  const title = el("span", "g13cg-t", "PREVIEW");
  const id = el("span", "g13cg-id");
  const chain = el("div", "g13cg-chain");
  chain.hidden = true;
  const seg = el("div", "g13cg-seg");
  const bFit = el("button", "g13cg-b on", "FIT");
  const b11 = el("button", "g13cg-b", "1:1");
  const bBefore = el("button", "g13cg-b hold", "BEFORE");
  const bClose = el("span", "g13cg-x", SVG_X);
  for (const b of [bFit, b11, bBefore]) b.type = "button";
  bClose.setAttribute("role", "button");
  seg.append(bFit, b11);
  head.append(title, id, chain, seg, bBefore, bClose);
  const body = el("div", "g13cg-body");
  const cv = el("canvas");
  const msg = el("div", "g13cg-msg");
  body.append(cv, msg);
  const foot = el("div", "g13cg-f");
  const fl = el("span");
  const fr = el("span", "r");
  foot.append(fl, fr);
  const grip = el("span", "g13cg-g", SVG_GRIP);
  root.append(head, body, foot, grip);
  layer().appendChild(root);
  setTip(bFit, { toString: TXT.tipFit });
  setTip(b11, { toString: TXT.tip11 });
  setTip(bBefore, { toString: TXT.tipBefore });
  setTip(bClose, { toString: TXT.tipClose });

  const W = {
    root, head, id, chain, bFit, b11, bBefore, bClose, body, cv, msg, fl, fr, grip,
    anchor: null, nodes: [], off: new Set(), chainKey: "", zoom: null, before: false, cx: null, cy: null,
    eng: null, engErr: null, key: "", srcKey: "", srcNode: null, loading: false, err: false, fullReady: false, fullLoading: false,
    wk: "", wc: null, last: null, cb: null, posKey: "", s: 0, rs: 1, footKey: "",
  };
  WINS.push(W);

  root.addEventListener("pointerdown", (e) => { e.stopPropagation(); raise(W); });
  forwardWheel(root);

  const drag = (handle, fn) => {
    let s = null;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (handle === head && e.target.closest("button,.g13cg-x"))) return;
      handle.setPointerCapture(e.pointerId);
      s = { x: e.clientX, y: e.clientY, b: { ...W.cb }, z: viewScale() };
      e.preventDefault();
    });
    // screen px -> graph units
    handle.addEventListener("pointermove", (e) => { if (s) fn(s, (e.clientX - s.x) / s.z, (e.clientY - s.y) / s.z); });
    const end = () => { if (s) { s = null; remember(); } };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  drag(head, (s, dx, dy) => place(W, s.b.x + dx, s.b.y + dy, s.b.w, s.b.h));
  drag(grip, (s, dx, dy) => place(W, s.b.x, s.b.y, s.b.w + dx, s.b.h + dy));

  bFit.addEventListener("click", () => setZoom(W, null));
  b11.addEventListener("click", () => setZoom(W, 1));
  bClose.addEventListener("click", () => close(W));
  const hold = (on) => (e) => {
    if (on) { if (e.button !== 0) return; bBefore.setPointerCapture(e.pointerId); }
    W.before = on;
    bBefore.classList.toggle("on", on);
  };
  bBefore.addEventListener("pointerdown", hold(true));
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) bBefore.addEventListener(ev, hold(false));

  // client px -> preview canvas px (the window is scaled with the canvas, so measure it)
  const ratio = () => { const r = body.getBoundingClientRect(); return [r, W.cv.width / Math.max(1, r.width), W.cv.height / Math.max(1, r.height)]; };
  const pt = (e) => { const [r, fx, fy] = ratio(); return [(e.clientX - r.left) * fx, (e.clientY - r.top) * fy]; };
  const toImage = (L, q) => [L.cx + (q[0] - W.cv.width / 2) / L.scale, L.cy + (q[1] - W.cv.height / 2) / L.scale];
  let pan = null;
  body.addEventListener("pointerdown", (e) => {
    const L = W.last;
    if (e.button !== 0 || !L || L.mode === "fit") return;
    body.setPointerCapture(e.pointerId);
    body.classList.add("drag");
    const [, fx, fy] = ratio();
    pan = { x: e.clientX, y: e.clientY, cx: L.cx, cy: L.cy, z: L.scale, fx, fy };
  });
  body.addEventListener("pointermove", (e) => {
    if (!pan) return;
    W.cx = pan.cx - ((e.clientX - pan.x) * pan.fx) / pan.z;
    W.cy = pan.cy - ((e.clientY - pan.y) * pan.fy) / pan.z;
  });
  const endPan = () => { pan = null; body.classList.remove("drag"); };
  body.addEventListener("pointerup", endPan);
  body.addEventListener("pointercancel", endPan);
  body.addEventListener("dblclick", (e) => {
    const L = W.last;
    if (!L) return;
    if (L.mode === "fit") { [W.cx, W.cy] = toImage(L, pt(e)); setZoom(W, 1); }
    else setZoom(W, null);
  });
  body.addEventListener("wheel", (e) => {
    e.preventDefault();
    e.stopPropagation();                 // the image zooms itself; header and footer still hand the wheel to the graph
    const L = W.last;
    if (!L) return;
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const rs = W.rs || 1;                // zoom is kept relative to the window (as at 100 % canvas zoom)
    let z = (L.scale / rs) * Math.pow(2, -dy / 300);
    if (z <= (L.fit / rs) * 1.0001) { setZoom(W, null); return; }
    z = Math.min(MAX_ZOOM, MAX_ZOOM / rs, z);
    if (Math.abs(z - 1) < 0.04) z = 1;   // a soft stop at 100 %
    const q = pt(e), P = toImage(L, q);  // the image point under the pointer stays put
    W.cx = P[0] - (q[0] - W.cv.width / 2) / (z * rs);
    W.cy = P[1] - (q[1] - W.cv.height / 2) / (z * rs);
    setZoom(W, z, true);
  }, { passive: false });

  new ResizeObserver(() => fitCanvas(W)).observe(body);
  return W;
}

function raise(W) {
  let z = 999;
  for (const o of WINS) if (o !== W && here(o)) o.root.style.zIndex = String(z);
  W.root.style.zIndex = String(z + 1);
}

// x, y, w, h in graph units (the window is pinned to the canvas)
function place(W, x, y, w, h) {
  const mw = W.nodes.length > 1 ? MIN_W_CHAIN : MIN_W;
  W.cb = { x: Math.round(x), y: Math.round(y), w: Math.round(Math.max(mw, w)), h: Math.round(Math.max(MIN_H, h)) };
  W.posKey = "";
  apply(W);
}

const boxOf = (W) => ({ ...W.cb });

// saved: { box: size of the last window, open: [{ g: workflow id, a: anchor id, x, y, w, h (graph units), zoom, off: [ids] }] }
function remember(closedBox) {
  const old = store.get() || {};
  const open = WINS.filter((W) => !W.root.hidden && W.anchor != null && W.cb)
    .map((W) => ({ g: W.gid, a: W.anchor, ...boxOf(W), zoom: W.zoom, off: [...W.off] }));
  const last = closedBox ?? (open.length ? open[open.length - 1] : old.box);
  // the last closed window also keeps its place, for reopening it on the same node
  const box = last ? (closedBox ? { ...closedBox } : { ...old.box, w: last.w, h: last.h }) : undefined;
  store.set({ box, open: [...open, ...PENDING.slice(-12)] });
}

// the preview canvas has as many pixels as it covers on screen (window size x canvas zoom x device ratio)
function fitCanvas(W) {
  const d = devicePixelRatio || 1, b = W.body, cw = b.clientWidth, ch = b.clientHeight;
  const k = Math.min(d * viewScale(), BACK_MAX / Math.max(1, cw, ch));
  W.rs = k / d;                            // preview px per device px at 100 % canvas zoom
  const w = Math.max(1, Math.round(cw * k)), h = Math.max(1, Math.round(ch * k));
  if (W.cv.width !== w || W.cv.height !== h) { W.cv.width = w; W.cv.height = h; W.key = ""; }
}

// zoom: null = FIT, otherwise device px per image px (1 = 1:1)
function setZoom(W, z, keepCentre) {
  const was = W.zoom;
  W.zoom = z;
  if (!keepCentre && z !== null && was === null) { W.cx = null; W.cy = null; }
  syncButtons(W);
  W.key = "";
  if (z !== null) ensureFull(W);
  clearTimeout(W.saveT);
  W.saveT = setTimeout(() => remember(), 300);
}

function syncButtons(W) {
  const fit = W.zoom === null, one = W.zoom === 1;
  W.bFit.classList.toggle("on", fit);
  W.b11.classList.toggle("on", one);
  W.body.classList.toggle("pan", !fit);
}

async function ensureEngine(W) {
  if (W.eng || W.engErr) return W.eng;
  await loadTables();
  if (tabErr) { W.engErr = tabErr; return null; }
  try {
    W.eng = new GradeGL(W.cv, TG);
  } catch (e) {
    console.warn("[Color Grade] preview unavailable:", e);
    W.engErr = e;
  }
  return W.eng;
}

// image of the chain's first node: proxy first, full size when 1:1 needs it
async function loadSource(W, node) {
  const src = srcOf(node);
  const key = src ? node.id + "|" + src.proxy.filename + "|" + src.full.filename : "";
  if (key === W.srcKey) return;
  W.srcKey = key;
  W.srcNode = node;
  W.err = false;
  W.fullReady = false;
  W.key = "";
  if (!src) return;
  const eng = await ensureEngine(W);
  if (!eng) return;
  W.loading = true;
  try {
    const im = await loadImage(viewURL(src.proxy));
    if (W.srcKey !== key) return;
    eng.setSource("proxy", im, src.w, src.h);
    if (src.full.filename === src.proxy.filename) { eng.setSource("full", im, src.w, src.h); W.fullReady = true; }
  } catch (e) {
    if (W.srcKey === key) W.err = true;
  } finally {
    if (W.srcKey === key) { W.loading = false; W.key = ""; }
  }
  if (W.zoom !== null) ensureFull(W);
}

async function ensureFull(W) {
  const src = srcOf(W.srcNode), eng = W.eng;
  if (!src || !eng || W.fullReady || W.fullLoading || W.loading) return;
  if (W.zoom === null) return;
  if (Math.max(src.w, src.h) > eng.maxTex) return;
  const key = W.srcKey;
  W.fullLoading = true;
  try {
    const im = await loadImage(viewURL(src.full));
    if (W.srcKey !== key) return;
    eng.setSource("full", im, src.w, src.h);
    W.fullReady = true;
  } catch { /* stays on the proxy */ } finally {
    W.fullLoading = false;
    W.key = "";
  }
}

function message(W, t) {
  W.msg.textContent = t ? String(t) : "";
  W.msg.hidden = !t;
  W.cv.style.visibility = t ? "hidden" : "visible";
}

const labelOf = (n, all) => {
  const base = n.comfyClass === GRADE_ID ? "GRADE" : "WHEELS";
  const same = all.filter((x) => x.comfyClass === n.comfyClass);
  return same.length > 1 ? base + " " + (same.indexOf(n) + 1) : base;
};

// rebuild the chain switches when the chain changes
function syncChain(W) {
  const key = W.nodes.map((n) => n.id + ":" + n.comfyClass).join(",");
  if (key === W.chainKey) {
    for (const b of W.chain.children) {
      const n = W.nodes.find((x) => String(x.id) === b.dataset.id);
      const ok = !!n && enabledOf(n);
      b.classList.toggle("on", !!n && litOf(W, n));
      if (b._ok !== ok) { b._ok = ok; setTip(b, { toString: () => (ok ? TXT.tipSw : TXT.tipSwOff)(b.textContent) }); }
    }
    return;
  }
  const grew = W.nodes.length > 1 && W.chainKey.split(",").length < 2;
  W.chainKey = key;
  W.chain.replaceChildren();
  W.chain.hidden = W.nodes.length < 2;
  for (const id of [...W.off]) if (!W.nodes.some((n) => String(n.id) === id)) W.off.delete(id);
  if (W.nodes.length > 1) {
    for (const n of W.nodes) {
      const lab = labelOf(n, W.nodes), b = el("button", "g13cg-b", lab);
      b.type = "button";
      b.dataset.id = String(n.id);
      const sid = String(n.id);              // node ids are strings or numbers depending on the frontend: keep strings
      b.classList.toggle("on", litOf(W, n));
      b._ok = enabledOf(n);
      setTip(b, { toString: () => (b._ok ? TXT.tipSw : TXT.tipSwOff)(lab) });
      b.addEventListener("click", () => {
        const cur = W.nodes.find((x) => String(x.id) === sid);
        if (!cur || !enabledOf(cur)) return;  // the node is off / BYPASS: the switch follows the node
        if (W.off.has(sid)) W.off.delete(sid); else W.off.add(sid);
        b.classList.toggle("on", litOf(W, cur));
        W.key = "";
        remember();
      });
      W.chain.append(b);
    }
  }
  if (grew && !W.root.hidden && W.cb) place(W, W.cb.x, W.cb.y, W.cb.w, W.cb.h);
}

// footer: Latin parts as plain text, translated words ({ w }) in their own span with the CJK face
function setFoot(W, parts) {
  const key = lang() + JSON.stringify(parts);
  if (key === W.footKey) return;
  W.footKey = key;
  const f = lang() !== "en" ? cjkFont() : "";
  const out = [];
  parts.forEach((p, i) => {
    if (i) out.push(document.createTextNode(" · "));
    if (typeof p === "object") { const e = el("span"); e.textContent = String(p.w); if (f) e.style.fontFamily = f; out.push(e); }
    else out.push(document.createTextNode(String(p)));
  });
  W.fl.replaceChildren(...out);
}

function headerText(W) {
  if (W.nodes.length > 1) return W.nodes.map((n) => "#" + n.id).join(" → ");
  const n = W.nodes[0];
  return n ? `#${n.id} ${n.title ?? ""}` : "";
}

function tickWin(W) {
  let anchor = byId(W.anchor);
  if (!anchor) {                           // removed, or the frontend is rebuilding the graph (language switch)
    W.nodes = [];
    syncChain(W);
    W.id.textContent = W.anchor != null ? "#" + W.anchor : "";
    message(W, TXT.gone());
    setFoot(W, ["—"]); W.fr.textContent = "";
    return;
  }
  const chain = chainOf(anchor);
  W.nodes = chain;
  syncChain(W);
  W.id.textContent = headerText(W);
  const first = chain[0];
  loadSource(W, first);                    // no-op unless the first node has a newer run
  if (W.engErr) { message(W, TXT.nogl()); return; }
  const src = srcOf(first);
  if (!src) { message(W, TXT.run()); setFoot(W, ["—"]); W.fr.textContent = ""; return; }
  if (W.err) { message(W, TXT.fail()); return; }
  if (W.loading || !W.eng?.src.proxy || !TW) { message(W, TXT.load()); return; }
  message(W, "");

  // stages in order; a node switched off in the header, set to BYPASS or bypassed passes its input on
  const stages = [], bypassed = [];
  for (const n of chain) {
    const on = enabledOf(n);
    if (!on) bypassed.push(n);
    if (!on || W.off.has(String(n.id))) continue;
    stages.push({ n, grade: n.comfyClass === GRADE_ID, v: vals(n, n.comfyClass === GRADE_ID ? [...FIELDS, ...EXTRA] : [...WFIELDS, ...WON]) });
  }
  const gi = stages.findIndex((s) => s.grade);
  const curvesOf = (list) => {
    let c = null;
    for (const s of list) {
      const w = wheelCurves(TW, s.v);
      if (!w) continue;
      c = c ? c.map((a, k) => Float64Array.from(a, (x) => { const B = w[k], n = B.length - 1, t = Math.min(Math.max(x, 0), 1) * n, i = Math.min(Math.floor(t), n - 1); return B[i] + (B[i + 1] - B[i]) * (t - i); })) : w;
    }
    return c;
  };
  const wk = JSON.stringify(stages.filter((s) => !s.grade).map((s) => [s.n.id, s.v]).concat([gi]));
  if (wk !== W.wk) {
    W.wk = wk;
    W.wc = gi < 0 ? { pre: curvesOf(stages), post: null } : { pre: curvesOf(stages.slice(0, gi)), post: curvesOf(stages.slice(gi + 1)) };
  }
  const gv = gi < 0 ? null : stages[gi].v;
  const rs = W.rs || 1;                    // W.zoom is relative to the window; the engine counts preview px
  const view = { mode: W.zoom === null ? "fit" : "zoom", zoom: W.zoom === null ? undefined : W.zoom * rs, cx: W.cx ?? undefined, cy: W.cy ?? undefined, before: W.before };
  const sig = (v) => JSON.stringify([gv, W.wk, v, W.cv.width, W.cv.height, W.srcKey, W.fullReady, lang()]);
  if (sig(view) === W.key) return;
  const r = W.eng.render(gv, view, 0, W.wc);
  if (!r) return;
  W.last = r;
  if (r.mode !== "fit") { W.cx = r.cx; W.cy = r.cy; view.cx = r.cx; view.cy = r.cy; }   // keep the clamped centre
  W.key = sig(view);
  const size = `${src.w} × ${src.h}`;
  const pct = Math.round((r.scale / rs) * 100) + "%";
  const parts = r.mode === "fit" ? ["FIT", size, pct] : W.zoom === 1 ? ["1:1", size, pct] : [size, pct];
  if (W.zoom !== null && !r.full && r.scale > (W.eng.src.proxy.w / src.w) * 1.0001) parts.push({ w: TXT.loadFull() });
  if (src.frames > 1) parts.push({ w: TXT.frame(src.frames) });
  // BYPASS: all skipped -> the input is shown; some skipped -> name them (the rest still applies)
  if (bypassed.length && !stages.length) parts.push("BYPASS", { w: TXT.bypass() });
  else if (bypassed.length) parts.push(bypassed.map((n) => labelOf(n, chain)).join(" ") + " BYPASS", { w: TXT.skipped() });
  setFoot(W, parts);
  W.fr.textContent = Math.max(1, Math.round(r.ms)) + " ms";
}

function tick() {
  const live = WINS.filter((W) => !W.root.hidden);
  if (!live.length) { raf = 0; return; }
  raf = requestAnimationFrame(tick);
  const g = curGid(), sub = inSub();
  for (const W of live) {
    const away = W.gid !== g || sub || inSubgraph(byId(W.anchor));   // another workflow tab, looking inside a subgraph, or a node that lives in one
    if (W.away !== away) { W.away = away; W.root.style.display = away ? "none" : ""; if (!away) { W.key = ""; W.posKey = ""; fitCanvas(W); } }
  }
  const open = live.filter((W) => !W.away);
  for (const W of open) apply(W);          // follow the canvas pan / zoom
  // two windows ending up on the same chain (nodes wired together): the older one keeps it
  for (let i = 1; i < open.length; i++) {
    const W = open[i];
    if (open.slice(0, i).some((o) => o.nodes.some((n) => String(n.id) === String(W.anchor)))) { close(W); return; }
  }
  for (const W of open) tickWin(W);
}

const winOf = (node) => WINS.find((W) => here(W) && (String(W.anchor) === String(node.id) || W.nodes.some((n) => String(n.id) === String(node.id))));

function open(node, saved) {
  const W = WINS.find((x) => x.root.hidden) || build();
  W.anchor = node.id;
  W.gid = gidOf(node);
  W.away = false;
  W.root.style.display = "";
  W.nodes = chainOf(node);
  W.off = new Set((saved?.off ?? []).map(String));
  W.chainKey = "";
  W.srcKey = ""; W.srcNode = null; W.key = ""; W.wk = ""; W.wc = null; W.err = false; W.last = null;
  syncChain(W);
  W.root.hidden = false;
  const s = store.get();
  const sz = saved && Number.isFinite(saved.w) ? saved : s?.box;
  const w = Number.isFinite(sz?.w) ? sz.w : 640, h = Number.isFinite(sz?.h) ? sz.h : 560;
  let x, y;
  const back = s?.box && String(s.box.a) === String(node.id) && s.box.g === W.gid && Number.isFinite(s.box.x) && Number.isFinite(s.box.y);
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) ({ x, y } = saved);
  else if (!saved && back) ({ x, y } = s.box);    // closed and opened again on the same node: same place
  else {                                   // right of the chain, top aligned with its title bar
    x = Math.max(...W.nodes.map((n) => n.pos[0] + n.size[0])) + 40;
    y = Math.min(...W.nodes.map((n) => n.pos[1])) - (globalThis.LiteGraph?.NODE_TITLE_HEIGHT ?? 30);
    const ds = app.canvas?.ds, cv = app.canvas?.canvas, cr = cv?.getBoundingClientRect();
    if (ds && cr) {
      // a spot is free when it is on screen and nothing of the app (top bar, Run bar, side panels) covers it
      const sc = ds.scale, bw = w * sc, bh = h * sc;
      const freeAt = (px, py) => { const e = document.elementFromPoint(px, py); return !!e && (e === cv || !!e.closest?.(".g13cg-layer,.isolate")); };
      const free = (L, T) => {
        if (L < 0 || T < 0 || L + bw > cr.width || T + bh > cr.height) return false;
        for (const fx of [0.02, 0.5, 0.98]) for (const fy of [0.02, 0.5, 0.98]) if (!freeAt(cr.left + L + bw * fx, cr.top + T + bh * fy)) return false;
        return true;
      };
      const spots = [[(x + ds.offset[0]) * sc, (y + ds.offset[1]) * sc]];   // right of the chain first
      for (let T = 60; T + bh <= cr.height; T += 40) spots.push([cr.width - 40 - bw, T], [40, T]);
      const th = globalThis.LiteGraph?.NODE_TITLE_HEIGHT ?? 30, nodes = app.graph?._nodes ?? app.graph?.nodes ?? [];
      const clear = (L, T) => {              // covers no node (graph units, title bar included)
        const gx = L / sc - ds.offset[0], gy = T / sc - ds.offset[1];
        return !nodes.some((n) => gx < n.pos[0] + n.size[0] && gx + w > n.pos[0] && gy < n.pos[1] + n.size[1] && gy + h > n.pos[1] - th);
      };
      const hit = spots.find(([L, T]) => free(L, T) && clear(L, T)) ?? spots.find(([L, T]) => free(L, T)) ?? [Math.max(20, cr.width - 40 - bw), 140];
      x = hit[0] / sc - ds.offset[0];
      y = hit[1] / sc - ds.offset[1];
    }
    for (let k = 0; k < 12 && WINS.some((o) => o !== W && here(o) && o.cb && Math.abs(o.cb.x - x) < 4 && Math.abs(o.cb.y - y) < 4); k++) { x += 32; y += 32; }
  }
  place(W, x, y, w, h);
  W.zoom = saved ? (Number.isFinite(saved.zoom) ? saved.zoom : null) : (Number.isFinite(s?.zoom) && !s.open ? s.zoom : null);
  W.cx = W.cy = null;
  syncButtons(W);
  fitCanvas(W);
  raise(W);
  remember();
  if (!raf) raf = requestAnimationFrame(tick);
  return W;
}

function close(W) {
  if (!W || W.root.hidden) return;
  const box = { ...boxOf(W), a: W.anchor, g: W.gid };
  W.root.hidden = true;
  W.before = false;
  W.bBefore.classList.remove("on");
  remember(box);
  W.anchor = null;
  W.nodes = [];
  W.away = false;
  W.root.style.display = "";
}

// bring back saved windows whose workflow is the active tab (checked every second: tabs can change at any time)
function restorePending() {
  if (!PENDING.length) return;
  const g = curGid();
  let changed = false;
  for (const e of [...PENDING]) {
    if (e.g !== g) continue;
    const n = byId(e.a);
    const drop = () => { PENDING.splice(PENDING.indexOf(e), 1); changed = true; };
    if (WINS.some((W) => !W.root.hidden && W.gid === g && String(W.anchor) === String(e.a))) { drop(); continue; }
    if (n) { drop(); if (!winOf(n)) open(n, e); }
    else if ((e.tries = (e.tries ?? 0) + 1) > 10) drop();      // the node is gone from that workflow
  }
  if (changed) remember();
}

app.registerExtension({
  name: "GeN13.ColorGradePreview",

  // windows left open last time come back once the graph has loaded
  setup() {
    const s = store.get();
    const list = Array.isArray(s?.open) ? s.open : [];
    setTimeout(() => {
      const g = curGid();
      PENDING = list.filter((e) => e && e.a != null).map((e) => ({ ...e, g: e.g != null ? String(e.g) : g }));   // saved before tabs were told apart: the tab now open
      restorePending();
      setInterval(restorePending, 1000);
    }, 1500);
  },

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!KINDS.has(nodeData?.name)) return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated?.apply(this, arguments);
      const node = this;
      const b = node.addWidget("button", "g13_preview", null, () => {
        const W = winOf(node);
        if (W) raise(W);                     // already open (alone or in its chain): bring it to the front
        else open(node);
      }, { serialize: false });
      b.serialize = false;
      b.options = b.options || {};
      b.options.serialize = false;
      setWidgetLabel(b, "PREVIEW");
      setWidgetTip(b, { toString: TXT.tipBtn });
      const sz = node.computeSize?.();
      if (sz) node.setSize?.([Math.max(node.size[0], sz[0]), Math.max(node.size[1], sz[1])]);
      return r;
    };

    // a workflow saved before this button existed keeps its old height: grow so the button fits
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments);
      const sz = this.computeSize?.();
      if (sz && this.size[1] < sz[1]) this.setSize?.([this.size[0], sz[1]]);
      return r;
    };

    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output) {
      onExecuted?.apply(this, arguments);
      const s = output?.g13_grade_src?.[0];
      if (!s || !s.proxy || !s.full) return;
      this._g13cgSrc = s;
      SRC.set(gidOf(this) + ":" + this.id, s);
    };
  },
});
