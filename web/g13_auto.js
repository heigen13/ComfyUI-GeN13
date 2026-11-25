// ComfyUI-GeN13 - auto next row (OFF | RANDOM | NEXT) for Switch Any and Load Latest Image Private
//   Same look as the auto next row of Text Switch / Remote Text Switch (11px Inter, 70px per button).
//   The setting lives in node.properties[key] (front end only, never in the prompt or the API template),
//   so workflows and API templates saved before it load unchanged (no property: OFF).
//   addAutoRow(node, { key, tips, step, dim, after }):
//     tips  { OFF, RANDOM, NEXT }: [English, Traditional Chinese] hover text (other languages via g13_i18n MORE)
//     step  (mode) moves the value once per queue: after the run, or before it following
//           Comfy.WidgetControlMode ("before" skips the first queue, as the core control_after_generate does)
//     dim   () -> true while the value comes from a link: the row is dimmed and nothing steps
//     after name of the widget the row goes below
//   Bypassed / muted (the node or its subgraph): nothing steps.
//   keepWidth / guardLabel (also used by Text Switch and Remote Text Switch): a new node opens wide enough for
//   the three buttons and cannot be resized narrower; a narrower node saved before hides the label instead of
//   showing it cut off.

import { app } from "../../scripts/app.js";
import { isOff, forwardWheel, addCanvasWidget } from "./g13_mode.js";
import { T, setTip } from "./g13_i18n.js";

export const MODES = ["OFF", "RANDOM", "NEXT"]; // none > random > next, as on every GeN13 switch
const SLOT = 28; // DOM margin 1 + pad 2 / 2 + 22px row (as Text Switch)
const MIN_W = 320; // side insets 15 + 15, label "auto next" + 8, three 70px buttons, row padding

const CSS = `
.dom-widget:has(>.g13au-wrap){pointer-events:none!important}
.g13au-wrap{box-sizing:border-box;width:100%;height:100%;padding:2px 14px;pointer-events:none}
.g13au-wrap>*{pointer-events:auto}
.g13au{box-sizing:border-box;height:22px;display:flex;align-items:center;background:#222;border:1px solid #1a1a1a;border-radius:11px;padding:0 3px 0 12px;font:12px/1 Inter,Helvetica,Arial,sans-serif;color:#999;user-select:none}
.g13au .g13au-lb{flex:1;min-width:0;margin-right:8px;overflow:hidden;white-space:nowrap;display:flex;align-items:center;height:22px}
.g13au .g13au-seg{flex:none;box-sizing:border-box;height:16px;display:flex;border:1px solid #444;border-radius:8px;overflow:hidden}
.g13au .g13au-seg button{all:unset;box-sizing:border-box;width:70px;height:14px;display:flex;align-items:center;justify-content:center;font:11px/1 Inter,Helvetica,Arial,sans-serif;letter-spacing:.5px;color:#888;cursor:pointer}
.g13au .g13au-seg button:hover{color:#ddd}
.g13au .g13au-seg button.on{background:#35d0ff;color:#0b2a33}
.g13au.g13au-dim .g13au-seg{opacity:.45;pointer-events:none}
:root:not(.g13-dark) .g13au{background:#d4d4d4;border-color:#bdbdbd;color:#555}
:root:not(.g13-dark) .g13au .g13au-seg{border-color:#aaa}
:root:not(.g13-dark) .g13au .g13au-seg button{color:#555}
:root:not(.g13-dark) .g13au .g13au-seg button:hover{color:#000}
:root:not(.g13-dark) .g13au .g13au-seg button.on{background:#35d0ff;color:#0b2a33}
`;

function injectCss() {
  if (document.getElementById("g13au-css")) return;
  const s = document.createElement("style");
  s.id = "g13au-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

function controlBefore() {
  try {
    return app.extensionManager?.setting?.get?.("Comfy.WidgetControlMode") === "before";
  } catch {
    return false;
  }
}

// the label is hidden while the row is too narrow for it, never shown cut off
export function guardLabel(lb) {
  const fit = () => {
    lb.style.visibility = lb.scrollWidth > lb.clientWidth + 1 ? "hidden" : "";
  };
  try {
    new ResizeObserver(fit).observe(lb);
  } catch {}
  requestAnimationFrame(fit);
}

// a new node opens at least minW wide; resizing stops there (a loaded workflow keeps its saved size)
export function keepWidth(node, minW) {
  const cs = node.computeSize;
  node.computeSize = function () {
    const r = cs.apply(this, arguments);
    if (r) r[0] = Math.max(r[0], minW);
    return r;
  };
  if (!app.configuringGraph) {
    requestAnimationFrame(() => {
      if (node.size[0] < minW) node.setSize?.([minW, node.size[1]]);
    });
  }
}

export function autoMode(node, key) {
  const v = node?.properties?.[key];
  return MODES.includes(v) ? v : "OFF";
}

export function refreshAutoRow(node) {
  const a = node?._g13au;
  if (!a) return;
  const mode = autoMode(node, a.key);
  for (const b of a.seg.querySelectorAll("button")) b.classList.toggle("on", b.dataset.mode === mode);
  let dim = false;
  try {
    dim = isOff(node) || !!a.dim?.();
  } catch {}
  a.row.classList.toggle("g13au-dim", dim);
}

export function addAutoRow(node, { key, tips, step, dim, after }) {
  injectCss();
  const row = document.createElement("div");
  row.className = "g13au";
  const lb = document.createElement("span");
  lb.className = "g13au-lb";
  lb.textContent = "auto next";
  const seg = document.createElement("div");
  seg.className = "g13au-seg";
  for (const mode of MODES) {
    const b = document.createElement("button");
    b.textContent = mode;
    b.dataset.mode = mode;
    setTip(b, T(...tips[mode]));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      node.properties = node.properties || {};
      node.properties[key] = mode;
      refreshAutoRow(node);
      node.setDirtyCanvas?.(true, true);
    });
    seg.append(b);
  }
  row.addEventListener("pointerdown", (e) => e.stopPropagation());
  row.append(lb, seg);
  guardLabel(lb);

  const wrap = document.createElement("div");
  wrap.className = "g13au-wrap";
  wrap.appendChild(row);
  forwardWheel(wrap);
  const wd = addCanvasWidget(node, "g13_auto", "g13au", wrap, {
    serialize: false,
    hideOnZoom: true,
    margin: 1,
    getMinHeight: () => SLOT,
    getMaxHeight: () => SLOT,
  });
  wd.serialize = false;
  wd.options = wd.options || {};
  wd.options.serialize = false;
  node._g13au = { row, seg, key, dim };

  const run = () => {
    if (autoMode(node, key) === "OFF" || isOff(node)) return;
    try {
      if (dim?.()) return;
    } catch {}
    step(autoMode(node, key));
    refreshAutoRow(node);
  };
  let first = true; // "before" mode skips the very first queue
  wd.beforeQueued = () => {
    if (controlBefore()) {
      if (!first) run();
      first = false;
    }
  };
  wd.afterQueued = () => {
    if (!controlBefore()) run();
  };

  // place the row right below `after`
  const ws = node.widgets ?? [];
  const at = ws.findIndex((x) => x.name === after);
  if (at >= 0 && ws[ws.length - 1] === wd) {
    ws.pop();
    ws.splice(at + 1, 0, wd);
  }
  keepWidth(node, MIN_W);
  refreshAutoRow(node);
  return wd;
}
