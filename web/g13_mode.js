import { app } from "../../scripts/app.js";

// ComfyUI-GeN13 - is a node really switched off?
//   A node counts as off when it is muted (2) or bypassed (4) itself, or when it sits inside a
//   subgraph whose every instance is muted / bypassed (directly or further up). Used by the nodes
//   that step on queue (Counter, Remote Int, Text Switch auto next) so a bypassed subgraph freezes
//   them the same way bypassing the node itself does. Older frontends without subgraphs: only the
//   node's own mode is checked.

const OFF = (m) => m === 2 || m === 4;

// DOM widgets sit over the graph canvas and swallow the wheel, so the canvas never zooms while
// the pointer is on them. forwardWheel(el): hand the wheel to the graph canvas; a scrollable
// element under the pointer (a text box with more lines than it shows) keeps the wheel while it
// can still scroll that way, and passes it on once it reaches the end.
export function forwardWheel(el) {
  el.addEventListener("wheel", (e) => {
    const target = app.canvas?.canvas;
    if (!target || target === e.target) return;
    for (let t = e.target; t && t !== el; t = t.parentElement) {
      if (t.scrollHeight > t.clientHeight + 1 && getComputedStyle(t).overflowY !== "hidden") {
        const up = e.deltaY < 0;
        const atEnd = up ? t.scrollTop <= 0 : t.scrollTop + t.clientHeight >= t.scrollHeight - 1;
        if (!atEnd) return; // keep scrolling the text
        break;
      }
    }
    e.preventDefault();
    e.stopPropagation();
    target.dispatchEvent(new WheelEvent("wheel", e));
  }, { passive: false });
}

function holdersOf(graph) {
  const root = graph?.rootGraph;
  if (!root) return [];
  const graphs = [root, ...(root._subgraphs?.values?.() ?? [])];
  const out = [];
  for (const g of graphs) {
    for (const n of g?._nodes ?? g?.nodes ?? []) if (n?.subgraph === graph) out.push(n);
  }
  return out;
}

function graphOff(graph, seen) {
  if (!graph || graph.isRootGraph !== false || seen.has(graph)) return false;
  seen.add(graph);
  const holders = holdersOf(graph);
  if (!holders.length) return false;
  return holders.every((h) => OFF(h.mode) || graphOff(h.graph, new Set(seen)));
}

export function isOff(node) {
  if (!node) return true;
  if (OFF(node.mode)) return true;
  try {
    return graphOff(node.graph, new Set());
  } catch {
    return false;
  }
}

// Mode changes raise no event on the node, and on Nodes 2.0 (Vue nodes) onDrawForeground is never
// called, so hooks that compare the mode on draw would never fire there. watchMode wraps the `mode`
// setter once on LGraphNode.prototype and calls every listener with (node, oldMode) after a change.
const modeListeners = new Set();
let modePatched = false;
function patchModeSetter() {
  if (modePatched) return;
  const LGN = globalThis.LGraphNode ?? globalThis.LiteGraph?.LGraphNode;
  const d = LGN && Object.getOwnPropertyDescriptor(LGN.prototype, "mode");
  if (!d?.set || !d?.get) return;
  modePatched = true;
  Object.defineProperty(LGN.prototype, "mode", {
    configurable: true,
    enumerable: d.enumerable,
    get: d.get,
    set(v) {
      const old = d.get.call(this);
      d.set.call(this, v);
      if (old === v) return;
      for (const f of modeListeners) {
        try {
          f(this, old);
        } catch (e) {
          console.warn("[GeN13] mode listener", e);
        }
      }
    },
  });
}
export function onModeChange(fn) {
  patchModeSetter();
  modeListeners.add(fn);
  return () => modeListeners.delete(fn);
}

// every node of the workflow, subgraphs included (root: app.rootGraph ?? app.graph)
export function allNodes(root) {
  const out = [];
  const seen = new Set();
  const walk = (g) => {
    if (!g || seen.has(g)) return;
    seen.add(g);
    for (const n of g._nodes ?? g.nodes ?? []) {
      if (!n) continue;
      out.push(n);
      if (n.subgraph) walk(n.subgraph);
    }
  };
  walk(root);
  return out;
}

// dark color palette in use. Frontend 1.57 and older put .dark-theme on <html>; 1.58 dropped it and
// sets style="color-scheme: dark | light" on <html> instead (paletteColorScheme). GeN13 keeps its own
// class .g13-dark on <html> in step with either one; all GeN13 CSS writes its light overrides as
// :root:not(.g13-dark), so a frontend change only needs this one place.
function paletteDark() {
  const de = document.documentElement;
  if (de.classList.contains("dark-theme")) return true;
  const cs = String(de.style.colorScheme || "").trim();
  if (cs) return cs !== "light";
  // neither: judge by the palette's menu background (dark palettes have a dark menu)
  const bg = (de.style.getPropertyValue("--comfy-menu-bg") || "").trim();
  const m = bg.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    const h = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    return 0.299 * r + 0.587 * g + 0.114 * b < 128;
  }
  return true; // nothing set yet: dark is the default palette
}
function syncDarkClass() {
  const de = document.documentElement;
  const d = paletteDark();
  if (de.classList.contains("g13-dark") !== d) de.classList.toggle("g13-dark", d);
}
if (typeof document !== "undefined" && document.documentElement) {
  syncDarkClass();
  new MutationObserver(syncDarkClass).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
}

// light color palette in use
export function isLight() {
  return !paletteDark();
}

// ---- links without the deprecated slot getters --------------------------------------------------
// Frontend 1.55 warns on input.link / output.links and may drop them; these read the same facts
// through node.getInputLink / isInputConnected and the graph's link map, and fall back to the old
// fields on frontends that predate the new methods.
const slotIndex = (list, s) => (typeof s === "number" ? s : list?.indexOf(s) ?? -1);

// the link object feeding input `s` (index or slot), or null
export function inLink(node, s) {
  const i = slotIndex(node?.inputs, s);
  if (i < 0 || !node.graph) return null; // not in a graph yet (onNodeCreated): no links, and the new getters throw
  if (typeof node.getInputLink === "function") return node.getInputLink(i) ?? null;
  const id = node.inputs[i]?.link;
  if (id == null) return null;
  const g = node.graph;
  return g?.links?.get?.(id) ?? g?.links?.[id] ?? null;
}

// is input `s` (index or slot) connected
export function inLinked(node, s) {
  const i = slotIndex(node?.inputs, s);
  if (i < 0 || !node.graph) return false;
  if (typeof node.isInputConnected === "function") return !!node.isInputConnected(i);
  return node.inputs[i]?.link != null;
}

// the link objects leaving output `s` (index or slot)
export function outLinks(node, s) {
  const i = slotIndex(node?.outputs, s);
  const g = node?.graph;
  if (i < 0 || !g) return [];
  if (typeof node.isOutputConnected !== "function") {
    const ids = node.outputs[i]?.links ?? [];
    return ids.map((id) => g?.links?.get?.(id) ?? g?.links?.[id]).filter(Boolean);
  }
  if (!node.isOutputConnected(i) || !g?.links) return [];
  const all = typeof g.links.values === "function" ? g.links.values() : Object.values(g.links);
  const out = [];
  for (const l of all) {
    if (l && String(l.origin_id) === String(node.id) && l.origin_slot === i) out.push(l);
  }
  return out;
}

// is output `s` (index or slot) connected
export function outLinked(node, s) {
  const i = slotIndex(node?.outputs, s);
  if (i < 0 || !node.graph) return false;
  if (typeof node.isOutputConnected === "function") return !!node.isOutputConnected(i);
  return (node.outputs[i]?.links?.length ?? 0) > 0;
}

// ---- the value a linked widget will get, read from the canvas -----------------------------------
// A widget fed by a link shows its own (stale) value until a run. When the source is a node whose
// value sits in a field on the canvas (core Int / Float / String / Boolean, the Primitive nodes,
// Remote Int / Float / String / Boolean), that field is the value the run will use: read it.
// Follows legacy Reroute nodes. Returns { known: true, value } or { known: false } (computed at run
// time, e.g. Counter, math nodes). Not linked: the widget's own value. A muted / bypassed source
// drops out of the prompt and the widget's own value is sent, so that is returned too.
export function liveValue(node, name) {
  const own = () => ({ known: true, value: node.widgets?.find((x) => x.name === name)?.value });
  const i = node.inputs?.findIndex((s) => s.name === name) ?? -1;
  if (i < 0 || !inLinked(node, i)) return own();
  let n = node;
  let s = i;
  for (let k = 0; k < 16; k++) {
    const l = inLink(n, s);
    if (!l) return own();
    const o = n.graph?.getNodeById?.(l.origin_id);
    if (!o) return { known: false };
    if (isOff(o)) return own();
    if (o.type === "Reroute") {
      n = o;
      s = 0;
      continue;
    }
    if (o.type === "PrimitiveNode") return { known: true, value: o.widgets?.[0]?.value };
    const v = o.widgets?.find((x) => x.name === "value");
    if (v && (o.outputs?.length ?? 0) === 1) return { known: true, value: v.value };
    return { known: false };
  }
  return { known: false };
}

// Every GeN13 DOM widget is made through addCanvasWidget(node, name, type, el, opts), so the options
// all of them need live in this one place and a frontend change is fixed here once. surfaces: draw on
// the canvas (and on Vue nodes) only, never in the right-side panel; the panel reuses the same
// element and leaves it at the panel's width after the node is deselected (ComfyUI frontend,
// 2026-10). Everything else in opts stays the node's own.
export function addCanvasWidget(node, name, type, el, opts = {}) {
  return node.addDOMWidget(name, type, el, {
    ...opts,
    surfaces: { canvas: "shown", vueNode: "shown", panel: "never" },
  });
}
