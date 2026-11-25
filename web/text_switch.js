// Text Switch (GeN13)
//   - count shows that many boxes; the rest are hidden
//   - the select dropdown only lists the visible boxes; select above count drops to the last box
//   - every box has a header row (DOM widget, Nodes 1.0 and 2.0): [arrow] [#NN] [title]
//       arrow  : collapse / expand this box (text box hidden, node shrinks)
//       #NN    : click = select this box (highlighted when selected); also expands it.
//                Clicking the box that is already selected folds / unfolds it, like the arrow.
//       title  : free text, kept in node.properties.g13 (saved with the workflow, not in the API prompt)
//       linked : shown at the right end when the box is fed by a link
//   - a 6px spacer row above count keeps the slot block (chain / select_num) off the widgets
//   - pick row under select (every node of a chain shows the chain's pick): [prev] #07 title [next],
//     same look as the Remote Text Switch row. prev / next jump between boxes with text or a link (empty boxes skipped, wrapping) and pick
//     the box like a #NN click (a Remote feeding select_num gets the number). Untitled boxes show the
//     start of their text, dimmed. Locked while select_num comes from a value only known at run time.
//     Front end only (serialize: false): saved workflows and widget values are not touched.
//   - EXPAND ALL / COLLAPSE ALL bar under select: acts on the whole chain, like a pick does
//   - no dimming: every box stays editable; the selected one is marked by its header number
//   - STRING output: live only on the last node of a chain (no chain output linked). On every other
//     node its dot is dimmed, the canvas's LinkConnector.dragNewFromOutput is wrapped so no link can
//     be dragged out of it, the node-level slot lookups answer "nothing" for drop targets, and a
//     connection attempt is refused (it would carry "" whenever the pick is downstream). Linking a
//     chain input cuts the upstream node's existing STRING links at that moment (user action only,
//     never on load).
//   - a collapsed box opens when it gets selected (#NN click or the dropdown). That open is
//     "automatic": picking another box closes it again. A box the user opened himself (arrow,
//     EXPAND ALL) stays open. node._g13auto = local index of the box this node auto-opened.
//   - rule for linked boxes: a box fed by a link has nothing to type, so it is always exactly one
//     header row ("#02 title  linked"), whatever EXPAND / COLLAPSE says; its input dot sits on that
//     header row. EXPAND / COLLAPSE only open and close the text areas of unlinked boxes.
//   - a grey line at the bottom previews the output: #NN title · text ([#NN] when linked)
//   - box sizing, linked-box frame (canvas, Nodes 1.0 only) and count >= highest linked box
//     follow Text Concatenate (GeN13)
//   - outputs: chain, STRING, then one STRING output per box (#01..). Only the first `count` box
//     outputs are kept (trailing ones removed/re-added as count changes, so slot indices never
//     move); an output with a link keeps count from dropping below it. Output labels show the
//     box title ("#03 Studio").
//   - select_num (optional INT input, head only): when linked to a live node, the pick comes from
//     upstream at run time (Counter, Trigger, Int...). A bypassed or muted upstream drops out of the
//     prompt, so the backend falls back to select; the front end treats that link as absent too,
//     following virtual nodes (KJNodes Get / Set) back to the real source. The head's select and auto next are dimmed and left alone,
//     no box is marked (the value is unknown here) and the preview says so.
//   - select_num fed by a value known on the canvas (Remote Int / Text Switch Remote (GeN13), core
//     Int): the box is marked and previewed as usual, clicking #NN writes that number back into the
//     source node (a remote then syncs its mirrors). Fed by anything computed at run time (Counter,
//     math...): no box is marked and the preview says select <- select_num.
//   - fed by a Text Switch Remote (GeN13), the Text Switch is one more mirror of that remote: select,
//     #NN clicks and auto next stay live and write into the remote (which passes them on to its
//     mirrors); count changes keep the same box and renumber the remote. Fed by any other live INT,
//     select and auto next are dimmed.
//   - right-click "Clear all boxes" (confirm in a submenu): empties every typed box, title and
//     collapsed flag of this node only, count drops to 1 (or the highest linked box), the head's
//     select goes back to #01. Links stay; the chain renumbers as usual. Reset widget values can't
//     do this because titles and box texts are not plain widget values.
//   - globalThis.G13TextSwitch: isHead / describe / stepBox / randomBox / refresh, used by Text Switch Remote.
//   - chain: nodes linked chain(out) -> chain(in) form one switch. The head (no chain input) owns
//     select and lists every visible box of the whole chain; a chained node shows the same pick in its
//     own select and pick row, and changing either one there sets the head (same list, same locks). Box numbers run on from the previous node's last visible box (head
//     count 5 -> next node starts at #06), any number of nodes; the backend accepts any "#N", so the
//     dropdown is filled here, not from the node def. When a count changes (or a node joins / leaves
//     the chain) the head keeps the same BOX selected (node + local index), so the number shown may
//     change but the picked text does not. Clicking #NN on any node sets the head. Connecting a
//     chain input snaps the node to the right of its upstream, same width, same top, so a row of
//     switches lines up.
//   - auto next (row under select, front-end only, kept in node.properties.g13.adv, not in the API
//     prompt): OFF = select stays; RANDOM = after each queued run the head jumps to a random box that has
//     text or a link, never the one it is on; NEXT = after each queued run the head steps to the next box that
//     has text or a link (empty boxes skipped, wraps to the first). Saves from before RANDOM stored true / false
//     (true reads as NEXT). The run that was sent is always
//     the box marked before it stepped. Follows Comfy.WidgetControlMode (after / before) like the
//     core control_after_generate. Chained nodes show the same setting and can change it (stored on the head).

import { app } from "../../scripts/app.js";
import { isOff, isLight, onModeChange, inLink, inLinked, outLinks, outLinked, forwardWheel, addCanvasWidget } from "./g13_mode.js";
import { T, pick, setTip, emptyText } from "./g13_i18n.js";
import { guardLabel, keepWidth } from "./g13_auto.js";

const NODE_ID = "TextSwitchGeN13";
const MAX = 25;
const BOX_MIN = 36; // one empty line
const BOX_MAX = 1000;
const HEAD_H = 28; // widget slot; DOM margin 1 + 2px pad top/bottom = 22px header
const PICK_H = 34; // pick row slot: DOM margin 1 + 2px pad top/bottom = 28px row (as Remote Text Switch)
const GAP_H = 6; // spacer between the input slots and count
const SEL_MAX = 9999; // select is "#N"; two digits minimum, grows past #99 naturally
const CSS = `
.g13sw-h{box-sizing:border-box;height:22px;display:flex;align-items:center;background:#2b2b2b;border:1px solid #1e1e1e;border-radius:4px;overflow:hidden;font:12px/1 Inter,Helvetica,Arial,sans-serif;color:#c8c8c8;user-select:none}
.g13sw-h button{all:unset;box-sizing:border-box;height:22px;display:flex;align-items:center;justify-content:center;cursor:pointer;border-right:1px solid #1e1e1e;color:#888}
.g13sw-h .g13sw-ar{width:22px}
.g13sw-h .g13sw-ar svg{display:block;transition:transform .12s ease-out}
.g13sw-h.g13sw-col .g13sw-ar svg{transform:rotate(-90deg)}
.g13sw-h .g13sw-no{width:34px}
.g13sw-h .g13sw-no:hover{color:#ddd}
.g13sw-h.g13sw-sel .g13sw-no{background:#35d0ff;color:#0b2a33}
.g13sw-h.g13sw-off .g13sw-no{color:#555;pointer-events:none}
.g13sw-h input{all:unset;box-sizing:border-box;flex:1;min-width:0;height:22px;padding:0 8px;color:#c8c8c8;font:12px/1 Inter,Helvetica,Arial,sans-serif;cursor:text}
.g13sw-h input::placeholder{color:#666}
.g13sw-h .g13sw-lk{display:none;height:22px;align-items:center;padding:0 8px;color:#777;border-left:1px solid #1e1e1e}
.g13sw-h.g13sw-linked .g13sw-lk{display:flex}
.g13sw-h.g13sw-linked .g13sw-ar{visibility:hidden;pointer-events:none}
.dom-widget:has(>.g13sw-wrap){pointer-events:none!important}
.g13sw-wrap{box-sizing:border-box;width:100%;height:100%;padding:2px 9px;pointer-events:none}
.g13sw-wrap>*{pointer-events:auto}
.g13sw-wrap.g13sw-row{padding:2px 20px}
.g13sw-bar{box-sizing:border-box;height:22px;display:flex;gap:6px;font:11px/1 Inter,Helvetica,Arial,sans-serif;letter-spacing:.5px}
.g13sw-bar button{all:unset;box-sizing:border-box;flex:1;height:22px;display:flex;align-items:center;justify-content:center;background:#222;border:1px solid #1a1a1a;border-radius:11px;color:#bbb;cursor:pointer}
.g13sw-bar button:hover{color:#eee;border-color:#555}
.g13sw-adv{box-sizing:border-box;height:22px;display:flex;align-items:center;background:#222;border:1px solid #1a1a1a;border-radius:11px;padding:0 3px 0 12px;font:12px/1 Inter,Helvetica,Arial,sans-serif;color:#999;user-select:none}
.g13sw-adv .g13sw-lb{flex:1;min-width:0;margin-right:8px;overflow:hidden;white-space:nowrap;display:flex;align-items:center;height:22px}
.g13sw-adv .g13sw-seg{box-sizing:border-box;height:16px;display:flex;border:1px solid #444;border-radius:8px;overflow:hidden}
.g13sw-adv .g13sw-seg button{all:unset;box-sizing:border-box;width:70px;height:14px;display:flex;align-items:center;justify-content:center;font:11px/1 Inter,Helvetica,Arial,sans-serif;letter-spacing:.5px;color:#888;cursor:pointer}
.g13sw-adv .g13sw-seg button:hover{color:#ddd}
.g13sw-adv .g13sw-seg button.on{background:#35d0ff;color:#0b2a33}
.g13sw-adv.g13sw-dim .g13sw-seg{opacity:.45;pointer-events:none}
.g13sw-pk{box-sizing:border-box;height:28px;display:flex;align-items:center;background:#2b2b2b;border:1px solid #1e1e1e;border-radius:6px;overflow:hidden;user-select:none}
.g13sw-pk button{all:unset;box-sizing:border-box;flex:none;width:30px;height:28px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:#999}
.g13sw-pk button:hover{color:#eee;background:#333}
.g13sw-pk button:active{background:#3a3a3a}
.g13sw-pk button svg{display:block}
.g13sw-pk .g13sw-pv{border-right:1px solid #1e1e1e}
.g13sw-pk .g13sw-nx{border-left:1px solid #1e1e1e}
.g13sw-pk .g13sw-pm{flex:1;min-width:0;height:28px;display:flex;align-items:center;justify-content:center;gap:8px;padding:0 8px}
.g13sw-pk .g13sw-pn{flex:none;height:18px;padding:0 6px;display:flex;align-items:center;border-radius:4px;background:#35d0ff;color:#0b2a33;font:12px/1 Inter,Helvetica,Arial,sans-serif}
.g13sw-pk.g13sw-pkoff .g13sw-pn{background:#444;color:#aaa}
.g13sw-pk .g13sw-pt{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#d0d0d0;font:12px/1 Inter,Helvetica,Arial,"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif}
.g13sw-pk .g13sw-pt.g13sw-ptdim{color:#777}
.g13sw-pk.g13sw-pklock button{opacity:.45;pointer-events:none}
/* light theme (Comfy.ColorPalette light): the dark look above stays as is */
:root:not(.g13-dark) .g13sw-pk{background:#d4d4d4;border-color:#bdbdbd}
:root:not(.g13-dark) .g13sw-pk button{color:#555}
:root:not(.g13-dark) .g13sw-pk button:hover{color:#000;background:#c8c8c8}
:root:not(.g13-dark) .g13sw-pk button:active{background:#bdbdbd}
:root:not(.g13-dark) .g13sw-pk .g13sw-pv{border-right-color:#bdbdbd}
:root:not(.g13-dark) .g13sw-pk .g13sw-nx{border-left-color:#bdbdbd}
:root:not(.g13-dark) .g13sw-pk.g13sw-pkoff .g13sw-pn{background:#bbb;color:#555}
:root:not(.g13-dark) .g13sw-pk .g13sw-pt{color:#222}
:root:not(.g13-dark) .g13sw-pk .g13sw-pt.g13sw-ptdim{color:#777}
:root:not(.g13-dark) .g13sw-h{background:#d4d4d4;border-color:#bdbdbd;color:#222}
:root:not(.g13-dark) .g13sw-h button{border-right-color:#bdbdbd;color:#555}
:root:not(.g13-dark) .g13sw-h svg path{stroke:#555}
:root:not(.g13-dark) .g13sw-h .g13sw-no:hover{color:#000}
:root:not(.g13-dark) .g13sw-h.g13sw-sel .g13sw-no{background:#35d0ff;color:#0b2a33}
:root:not(.g13-dark) .g13sw-h.g13sw-off .g13sw-no{color:#aaa}
:root:not(.g13-dark) .g13sw-h input{color:#222}
:root:not(.g13-dark) .g13sw-h input::placeholder{color:#888}
:root:not(.g13-dark) .g13sw-h .g13sw-lk{color:#666;border-left-color:#bdbdbd}
:root:not(.g13-dark) .g13sw-bar button{background:#d4d4d4;border-color:#bdbdbd;color:#444}
:root:not(.g13-dark) .g13sw-bar button:hover{color:#000;border-color:#888}
:root:not(.g13-dark) .g13sw-adv{background:#d4d4d4;border-color:#bdbdbd;color:#555}
:root:not(.g13-dark) .g13sw-adv .g13sw-seg{border-color:#aaa}
:root:not(.g13-dark) .g13sw-adv .g13sw-seg button{color:#555}
:root:not(.g13-dark) .g13sw-adv .g13sw-seg button:hover{color:#000}
:root:not(.g13-dark) .g13sw-adv .g13sw-seg button.on{background:#35d0ff;color:#0b2a33}
`;

function injectCss() {
  if (document.getElementById("g13sw-css")) return;
  const s = document.createElement("style");
  s.id = "g13sw-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

function textHeight(e) {
  if (!e || !e.isConnected || !e.clientWidth) return BOX_MIN;
  const h = e.style.height;
  const mh = e.style.minHeight;
  e.style.minHeight = "0px";
  e.style.height = "0px";
  const sh = e.scrollHeight;
  e.style.height = h;
  e.style.minHeight = mh;
  return Math.min(BOX_MAX, Math.max(BOX_MIN, Math.ceil(sh) + 6));
}

function fit(node, allowShrink) {
  node._g13shrink = node._g13shrink || !!allowShrink;
  if (node._g13fitting) return;
  node._g13fitting = true;
  requestAnimationFrame(() => {
    node._g13fitting = false;
    const shrink = node._g13shrink && !node._g13loading;
    node._g13shrink = false;
    const min = node.computeSize();
    if (node.size[1] < min[1] - 1 || (shrink && node.size[1] > min[1] + 1)) {
      node.setSize?.([node.size[0], min[1]]);
    }
    node.setDirtyCanvas?.(true, true);
  });
}

// preview text is clipped by measured pixel width, not by character count (CJK is twice as wide)
let _measureCtx = null;
function clipToWidth(text, maxPx) {
  if (!_measureCtx) _measureCtx = document.createElement("canvas").getContext("2d");
  const ctx = _measureCtx;
  if (!ctx) return text.length > 48 ? text.slice(0, 47) + "…" : text;
  ctx.font = `${globalThis.LiteGraph?.NODE_SUBTEXT_SIZE ?? 12}px Inter, Arial, sans-serif`;
  if (ctx.measureText(text).width <= maxPx) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + "…").width <= maxPx) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + "…";
}

function previewWidth(node) {
  // button widget: 15px node margin each side, arrows / padding inside the pill
  return Math.max(40, (node.size?.[0] ?? 300) - 2 * 15 - 2 * 20);
}

function w(node, name) {
  return node.widgets?.find((x) => x.name === name);
}

function linked(node, name) {
  return inLinked(node, node.inputs?.findIndex((i) => i.name === name) ?? -1);
}

function el(widget) {
  return widget?.element ?? widget?.inputEl ?? null;
}

function setText(b, text) {
  if (!b || b.label === text) return;
  b.label = text;
  b.name = text;
}

function nn(i) {
  return String(i).padStart(2, "0");
}

function lbl(g) {
  return `#${nn(g)}`;
}

function maxLinked(node) {
  let m = 0;
  for (let i = 1; i <= MAX; i++) if (linked(node, `text_${nn(i)}`)) m = i;
  return m;
}

function graphOf(node) {
  return node.graph ?? app.graph;
}

function nodeById(node, id) {
  return graphOf(node)?.getNodeById?.(id) ?? null;
}

function upstream(node) {
  const l = inLink(node, node.inputs?.findIndex((i) => i.name === "chain") ?? -1);
  const up = l ? nodeById(node, l.origin_id) : null;
  // a muted (2) node is removed from the prompt together with its chain output: the next node
  // runs as a head of its own, so the chain is cut there on the canvas too
  return up && up.type === NODE_ID && up.mode !== 2 ? up : null;
}

// select_num has a usable link: linked, and the real source node is neither muted (2) nor bypassed (4).
// Virtual nodes in between (KJNodes Get / Set, reroutes) are walked through to the node that
// actually ends up in the prompt; a muted / bypassed virtual node in the path counts too.
// the real node feeding select_num, or null when unlinked / muted / bypassed anywhere on the path
function sourceOf(node) {
  let g = graphOf(node);
  let l = inLink(node, node.inputs?.findIndex((i) => i.name === "select_num") ?? -1);
  for (let hop = 0; l && hop < 16; hop++) {
    const up = g?.getNodeById?.(l.origin_id);
    if (!up) return null;
    if (isOff(up)) return null;
    if (!up.isVirtualNode) return up;
    // Get node: its setter's input link; Set node / reroute: its own first input link
    const next = typeof up.getInputLink === "function" ? up.getInputLink(l.origin_slot ?? 0) : null;
    if (next) {
      const setter = up.findSetter?.(up.graph);
      if (setter && isOff(setter)) return null;
      g = setter?.graph ?? up.graph ?? g;
      l = next;
    } else {
      l = up.inputs?.length ? inLink(up, 0) : null;
    }
  }
  return null;
}
function extLinked(node) {
  return !!sourceOf(node);
}

// sources whose number is known on the canvas (a plain "value" widget, no run-time math)
const STATIC_SRC = new Set(["RemoteIntGeN13", "RemoteTextSwitchGeN13", "PrimitiveInt"]);
function staticSource(node) {
  const s = sourceOf(node);
  return s && STATIC_SRC.has(s.type) && w(s, "value") ? s : null;
}
function remoteSource(node) {
  const s = staticSource(node);
  return s?.type === "RemoteTextSwitchGeN13" ? s : null;
}
function writeRemote(src, name, v) {
  const x = w(src, name);
  if (!x || x.value === v) return;
  x.value = v;
  x.callback?.(v); // the remote syncs its mirrors and refreshes this switch
  src.setDirtyCanvas?.(true, true);
}
function staticNum(node) {
  const s = staticSource(node);
  if (!s) return null;
  const v = Math.round(Number(w(s, "value").value));
  return Number.isFinite(v) ? Math.max(1, v) : null;
}

function downstream(node) {
  const res = [];
  for (const l of outLinks(node, node.outputs?.findIndex((o) => o.name === "chain") ?? -1)) {
    const t = nodeById(node, l.target_id);
    if (t && t.type === NODE_ID && t.mode !== 2) res.push(t);
  }
  return res;
}

// head first, then each node down the chain (first chain link only when a chain output fans out)
function chainNodes(node) {
  const seen = new Set();
  let head = node;
  while (seen.size < 256) {
    seen.add(head);
    const up = upstream(head);
    if (!up || seen.has(up)) break;
    head = up;
  }
  const list = [];
  let cur = head;
  const seen2 = new Set();
  while (cur && !seen2.has(cur) && list.length < 256) {
    seen2.add(cur);
    list.push(cur);
    cur = downstream(cur)[0] ?? null;
  }
  return list;
}

const OUT_BASE = 2; // outputs: 0 chain, 1 STRING, 2.. boxes

function maxLinkedOut(node) {
  let m = 0;
  (node.outputs ?? []).forEach((o, k) => {
    if (k >= OUT_BASE && outLinked(node, k)) m = k - OUT_BASE + 1;
  });
  return m;
}

// keep exactly `count` box outputs; only trailing outputs are added or removed
const BASE_OUT = [["chain", "G13_SWITCH"], ["STRING", "STRING"]];

function syncOutputs(node, count, offset, titles, off) {
  // a node restored from an older save may come with fewer (or renamed) outputs: the first two are
  // always chain / STRING, every later one is a box output named #NN
  if (!node.outputs) node.outputs = [];
  for (let k = 0; k < OUT_BASE; k++) {
    const [name, type] = BASE_OUT[k];
    const o = node.outputs[k];
    if (!o) node.addOutput(name, type);
    else if (o.name !== name || o.type !== type) {
      o.name = name;
      o.type = type;
      o.label = name;
    }
  }
  while (node.outputs.length > OUT_BASE + count) node.removeOutput(node.outputs.length - 1);
  while (node.outputs.length < OUT_BASE + count) {
    node.addOutput(`#${nn(node.outputs.length - OUT_BASE + 1)}`, "STRING");
  }
  for (let k = OUT_BASE; k < node.outputs.length; k++) {
    const o = node.outputs[k];
    const name = `#${nn(k - OUT_BASE + 1)}`;
    if (o.name !== name) o.name = name;
    if (o.type !== "STRING") o.type = "STRING";
  }
  for (let i = 1; i <= count; i++) {
    const o = node.outputs[OUT_BASE + i - 1];
    if (!o) continue;
    const t = String(titles[i - 1] || "").trim();
    const label = vueMode() ? `${off ? "\u2014" : "#" + nn(offset + i)}${t ? " " + t : ""}` : "\u200B";
    if (o.label !== label) o.label = label;
  }
}

// visible boxes of a node: its count, never below a linked box (in or out) so numbering is the same
// on every node of the chain even before update() has lifted that node's count widget
function countOf(node) {
  const c = Number(w(node, "count")?.value) || 1;
  return Math.max(1, Math.min(MAX, Math.max(c, maxLinked(node), maxLinkedOut(node))));
}

function numOf(v) {
  const n = Number(String(v ?? "#01").replace("#", "")) || 1;
  return Math.max(1, Math.min(SEL_MAX, n));
}

// a bypassed node: at run time ComfyUI hands its chain input straight to the next node (a bypassed
// head hands on nothing, so the next node runs as the head from #01 with its mirrored select), so its
// boxes drop out of the numbering, the same as unplugging it; they come back when the bypass is lifted
function skipped(chain, k) {
  const m = chain[k]?.mode;
  return m === 4 || m === 2;
}
function boxesOf(chain, k) {
  return skipped(chain, k) ? 0 : countOf(chain[k]);
}

// offs[k] = global number before node k's first box; offs[chain.length] = total visible boxes
function offsetsOf(chain) {
  const offs = [0];
  chain.forEach((n, k) => offs.push(offs[k] + boxesOf(chain, k)));
  return offs;
}

// which node of the chain owns global number g: { k: chain index, i: local box } (k = -1 when past the end)
function ownerOf(chain, g) {
  const offs = offsetsOf(chain);
  for (let k = 0; k < chain.length; k++) if (g <= offs[k + 1]) return { k, i: g - offs[k] };
  return { k: -1, i: 0 };
}

function updateChain(node, allowShrink) {
  for (const n of chainNodes(node)) update(n, allowShrink, true);
}

// every Text Switch in the workflow: a mute cuts a chain in two, so the nodes on both sides of the
// muted one belong to other chains now and must be renumbered as well
function updateAllSwitches() {
  const root = app.graph?.rootGraph ?? app.graph;
  const graphs = [root, ...(root?._subgraphs?.values?.() ?? [])];
  for (const g of graphs) for (const n of g?._nodes ?? []) if (n.type === NODE_ID && n._g13prev) update(n, false, true);
}

// titles + collapsed flags live in node.properties.g13 so they are saved with the workflow
function props(node) {
  node.properties = node.properties || {};
  let p = node.properties.g13;
  if (!p || !Array.isArray(p.t) || !Array.isArray(p.c)) {
    p = node.properties.g13 = { t: Array(MAX).fill(""), c: Array(MAX).fill(false) };
  }
  while (p.t.length < MAX) p.t.push("");
  while (p.c.length < MAX) p.c.push(false);
  // auto next: "OFF" | "RANDOM" | "NEXT"; saves before RANDOM hold true (NEXT) / false, older ones nothing (OFF)
  if (p.adv === true) p.adv = "NEXT";
  else if (p.adv !== "NEXT" && p.adv !== "RANDOM") p.adv = "OFF";
  return p;
}

function controlBefore() {
  try {
    return app.extensionManager?.setting?.get?.("Comfy.WidgetControlMode") === "before";
  } catch {
    return false;
  }
}

// global numbers of the chain's visible boxes that have text or a link
function filledBoxes(head) {
  const chain = chainNodes(head);
  const offs = offsetsOf(chain);
  const list = [];
  chain.forEach((n, k) => {
    for (let i = 1; i <= boxesOf(chain, k); i++) {
      const name = `text_${nn(i)}`;
      if (linked(n, name) || String(w(n, name)?.value ?? "").trim() !== "") list.push(offs[k] + i);
    }
  });
  return list;
}

// a random box with content other than g (g itself when it is the only one, or none has content)
function randomBox(head, g) {
  const list = filledBoxes(head).filter((x) => x !== g);
  return list.length ? list[Math.floor(Math.random() * list.length)] : g;
}

// head moves on by its auto next: NEXT to the next box with content (empty boxes skipped, wrapping),
// RANDOM to a random box with content
function advanceNext(head, mode) {
  const sw = w(head, "select");
  if (!sw) return;
  const cur = numOf(sw.value);
  const g = mode === "RANDOM" ? randomBox(head, cur) : globalThis.G13TextSwitch.stepBox(head, cur, 1);
  if (g >= 1 && sw.value !== lbl(g)) sw.value = lbl(g);
  updateChain(head, false);
}

// selecting a box shows it; a box opened this way closes again when another box gets selected,
// a box the user opened himself is left alone
function openSelected(chain, owner, i) {
  for (const n of chain) {
    if (n._g13auto && !(n === owner && n._g13auto === i)) {
      props(n).c[n._g13auto - 1] = true;
      n._g13auto = 0;
    }
  }
  if (!owner) return;
  const p = props(owner);
  if (p.c[i - 1]) {
    p.c[i - 1] = false;
    owner._g13auto = i;
  }
}

function selectBox(node, i) {
  const chain = chainNodes(node);
  const head = chain[0];
  const pos = Math.max(0, chain.indexOf(node));
  if (skipped(chain, pos)) return; // bypassed: its boxes have no number right now
  const g = offsetsOf(chain)[pos] + i;
  const src = extLinked(head) ? staticSource(head) : null;
  if (src) {
    // the pick lives in the source node: write it there (a remote passes it on to its mirrors)
    const vw = w(src, "value");
    vw.value = g;
    vw.callback?.(g);
    src.setDirtyCanvas?.(true, true);
  } else {
    const sw = w(head, "select");
    if (sw) sw.value = lbl(g);
  }
  openSelected(chain, node, i);
  updateChain(node, true);
}

// right-click "Clear all boxes": this node only; linked boxes keep their link (nothing typed there)
function clearAll(node) {
  const p = props(node);
  for (let i = 1; i <= MAX; i++) {
    const tx = w(node, `text_${nn(i)}`);
    if (tx && !linked(node, `text_${nn(i)}`)) {
      tx.value = "";
      const e = el(tx);
      if (e && "value" in e) e.value = "";
    }
    p.t[i - 1] = "";
    p.c[i - 1] = false;
  }
  node._g13auto = 0;
  const cw = w(node, "count");
  if (cw) {
    cw.value = Math.max(1, maxLinked(node), maxLinkedOut(node));
    cw.callback?.(cw.value);
  }
  const chain = chainNodes(node);
  if (chain[0] === node && !extLinked(node)) {
    const sw = w(node, "select");
    if (sw) sw.value = lbl(1);
  }
  updateChain(node, true);
  node.graph?.setDirtyCanvas?.(true, true);
}

// the head's pick row: #NN + title (or the start of the text, dimmed) of the box picked now
function renderPick(head, target = head) {
  const pr = target?._g13pkEls;
  if (!pr) return;
  const ext = extLinked(head);
  const known = ext ? staticNum(head) : null;
  const gsel = known ?? numOf(w(head, "select")?.value);
  {
    const lock = ext && known == null; // a run-time value owns the pick
    const g = gsel;
    let numText = lock ? "#\u2014" : `#${nn(g)}`;
    let ttlText;
    let dim = false;
    let nobox = false;
    if (lock) {
      ttlText = "select \u2190 select_num";
      dim = true;
    } else {
      const d = globalThis.G13TextSwitch.describe(head, g);
      if (!d.ok) {
        ttlText = pick("no box", "無此框", "无此框", "枠なし");
        dim = nobox = true;
      } else if (d.title) ttlText = d.title;
      else {
        ttlText = d.body || emptyText();
        dim = true;
      }
    }
    if (pr.num.textContent !== numText) pr.num.textContent = numText;
    if (pr.ttl.textContent !== ttlText) pr.ttl.textContent = ttlText;
    pr.ttl.classList.toggle("g13sw-ptdim", dim);
    pr.row.classList.toggle("g13sw-pkoff", lock || nobox);
    pr.row.classList.toggle("g13sw-pklock", lock);
  }
}

function update(node, allowShrink, inChain) {
  const p = props(node);
  const cw = w(node, "count");
  const ml = Math.max(maxLinked(node), maxLinkedOut(node));
  if (cw && Number(cw.value) < ml) cw.value = ml; // a linked box (in or out) can't be hidden
  const count = countOf(node);

  const chain = chainNodes(node);
  const head = chain[0];
  const pos = Math.max(0, chain.indexOf(node));
  const offs = offsetsOf(chain);
  const offset = offs[pos];
  const total = offs[chain.length];
  const isHead = head === node;

  // the head's dropdown lists every visible box of the chain (numbers run on from node to node);
  // chained nodes mirror the head, dimmed
  const hw0 = w(head, "select");
  const visible = [];
  for (let g = 1; g <= total; g++) visible.push(lbl(g));
  if (hw0) {
    hw0.options = hw0.options || {};
    hw0.options.values = visible;
    const rsrc = remoteSource(head); // a Text Switch Remote owns the pick: this switch mirrors it
    let g = rsrc ? numOf(w(rsrc, "value").value) : numOf(hw0.value);
    // counts or chain membership changed: keep the same box (node + local index), renumbered
    const key = chain.map((n, k) => `${n.id}:${boxesOf(chain, k)}`).join(",");
    const pick = head._g13pick;
    const moved = head._g13key !== undefined && head._g13key !== key && pick;
    if (moved) {
      const k = chain.findIndex((n) => n.id === pick.id);
      if (k >= 0) g = boxesOf(chain, k) ? offs[k] + Math.min(pick.i, boxesOf(chain, k)) : Math.max(1, offs[k]);
    }
    // renumber / clamp only for a real edit, never while a workflow is still loading or a pasted
    // chain is still being linked up (the chain is incomplete then and the pick would be cut down)
    // (a clone made for the clipboard has no graph and no links yet: never clamp it either)
    const loading = head._g13loading || app.configuringGraph || !head.graph;
    if (rsrc) {
      if (moved && !loading && g !== numOf(w(rsrc, "value").value)) writeRemote(rsrc, "value", g);
      if (g >= 1 && g <= total && hw0.value !== lbl(g)) hw0.value = lbl(g);
    } else if (!loading) {
      g = Math.max(1, Math.min(g, total));
      if (hw0.value !== lbl(g)) hw0.value = lbl(g);
    }
    const o = ownerOf(chain, g);
    head._g13key = key;
    if (o.k >= 0) head._g13pick = { id: chain[o.k].id, i: o.i };
  }
  const ext = extLinked(head); // pick driven by an INT link at run time
  const known = ext ? staticNum(head) : null; // ... whose number is known right now
  // the head's dimmed dropdown shows that number too (not while loading / pasting: chain incomplete)
  if (hw0 && known != null && known <= total && !(head._g13loading || app.configuringGraph || !head.graph)) {
    if (hw0.value !== lbl(known)) hw0.value = lbl(known);
  }
  node._g13ext = isHead ? ext : undefined; // only the head watches its own select_num on redraw
  node._g13known = isHead ? known : undefined;
  const gsel = known ?? numOf(hw0?.value);
  const sw = w(node, "select");
  if (sw && !isHead) {
    // chained: same list and same pick as the head; a change here is passed to the head (select callback)
    sw.options = sw.options || {};
    sw.options.values = hw0?.options?.values ?? [lbl(gsel)];
    sw.value = lbl(gsel);
  }
  if (sw) sw.disabled = ext && !remoteSource(head);
  // bypassed or muted: its boxes are out of the numbering (a muted node is not even in its own
  // chain list, the chain is cut at it)
  const off = node.mode === 2 || node.mode === 4 || skipped(chain, pos);
  const sel = off || (ext && known == null) ? -1 : gsel - offset; // local box number, or out of range
  const ah = el(node._g13adv)?.firstElementChild;
  if (ah) {
    // fed by a Text Switch Remote: its auto_next is the one that acts, so show that (dimmed)
    const rs = ext ? remoteSource(head) : null;
    const mode = rs ? w(rs, "auto_next")?.value ?? "OFF" : props(head).adv;
    ah.classList.toggle("g13sw-dim", ext && !rs);
    for (const b of ah.querySelectorAll(".g13sw-seg button")) b.classList.toggle("on", b.dataset.mode === mode);
  }
  syncOutputs(node, count, offset, p.t, off);
  const so = node.outputs?.[1];
  if (so) {
    const live = downstream(node).length === 0;
    node._g13strDead = !live;
    const c = live ? undefined : isLight() ? "#bbb" : "#444"; // dimmed: fainter than a live slot in either theme
    if (so.color_on !== c) so.color_on = c;
    if (so.color_off !== c) so.color_off = c;
  }

  let hid = !!allowShrink;
  const pw = node._g13pk;
  if (pw && pw.hidden) {
    pw.hidden = false; // every node of the chain shows (and can change) the chain's pick
    hid = true;
  }
  renderPick(head, node); // the head's pick, on this node's row
  for (let i = 1; i <= MAX; i++) {
    const tx = w(node, `text_${nn(i)}`);
    const hw = node._g13head?.[i - 1];
    const hide = i > count;
    const isLinked = linked(node, `text_${nn(i)}`);
    const col = hide || !!p.c[i - 1] || isLinked;
    if (hw && !!hw.hidden !== hide) {
      hw.hidden = hide;
      if (hide) hid = true;
    }
    if (tx && !!tx.hidden !== col) {
      tx.hidden = col;
      if (col) hid = true;
    }
    if (hide) continue;
    const h = el(hw)?.firstElementChild;
    if (h) {
      h.classList.toggle("g13sw-sel", i === sel);
      h.classList.toggle("g13sw-col", !!p.c[i - 1]);
      h.classList.toggle("g13sw-linked", isLinked);
      h.classList.toggle("g13sw-off", off);
      const no = h.querySelector(".g13sw-no");
      const label = off ? "\u2014" : `#${nn(offset + i)}`;
      if (no && no.textContent !== label) no.textContent = label;
      const ta = el(tx);
      if (ta && ta.placeholder !== label) ta.placeholder = label;
      // Nodes 2.0 shows the input slot and the text area with their raw names (text_01); label them
      const t2 = String(p.t[i - 1] || "").trim();
      const full = `${label}${t2 ? " " + t2 : ""}`;
      const slot = node.inputs?.find((x) => x.name === `text_${nn(i)}`);
      if (slot && slot.label !== full) slot.label = full;
      if (tx && tx.label !== label) tx.label = label;
      const inp = h.querySelector("input");
      if (inp && document.activeElement !== inp && inp.value !== p.t[i - 1]) inp.value = p.t[i - 1];
    }
    const e = el(tx);
    if (e) e.style.opacity = "1";
  }

  // preview: the chain's pick, same line on every node of the chain
  const { k, i: li } = ownerOf(chain, gsel);
  const owner = chain[k] ?? null;
  let out;
  if (ext && known == null) out = "select \u2190 select_num (INT)";
  else if (!owner) out = `#${nn(gsel)} \u00B7 (no node)`;
  else {
    const op = props(owner);
    const otx = w(owner, `text_${nn(li)}`);
    const title = String(op.t[li - 1] || "").trim();
    const body = linked(owner, `text_${nn(li)}`)
      ? `[#${nn(gsel)}]`
      : String(otx?.value ?? "").trim().replace(/\s*\n\s*/g, " ");
    out = `#${nn(gsel)}${title ? " " + title : ""} \u00B7 ${body || emptyText()}`;
  }
  out = clipToWidth(out, previewWidth(node));
  setText(node._g13prev, out);

  fit(node, hid);
  if (!inChain && chain.length > 1) for (const n of chain) if (n !== node) update(n, false, true);
}

function svgArrow() {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("width", "8");
  s.setAttribute("height", "8");
  s.setAttribute("viewBox", "0 0 8 8");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M1 2.5l3 3 3-3");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "#bbb");
  path.setAttribute("stroke-width", "1.4");
  s.appendChild(path);
  return s;
}

function makeHeader(node, i) {
  const h = document.createElement("div");
  h.className = "g13sw-h";
  const ar = document.createElement("button");
  ar.className = "g13sw-ar";
  setTip(ar, T("Collapse / expand", "收合 / 展開"));
  ar.appendChild(svgArrow());
  ar.addEventListener("click", (e) => {
    e.stopPropagation();
    const p = props(node);
    p.c[i - 1] = !p.c[i - 1];
    if (node._g13auto === i) node._g13auto = 0; // opened / closed by hand: no longer automatic
    update(node, true);
  });
  const no = document.createElement("button");
  no.className = "g13sw-no";
  no.textContent = `#${nn(i)}`;
  setTip(no, T("Output this box; click again when selected to collapse / expand.", "選擇此框輸出;已選中時再按一次收合 / 展開。"));
  no.addEventListener("click", (e) => {
    e.stopPropagation();
    if (h.classList.contains("g13sw-sel") && !h.classList.contains("g13sw-linked")) {
      // already the picked box: a second click folds / unfolds it, same as the arrow
      const p = props(node);
      p.c[i - 1] = !p.c[i - 1];
      if (node._g13auto === i) node._g13auto = 0;
      update(node, true);
      return;
    }
    selectBox(node, i);
  });
  const inp = document.createElement("input");
  inp.type = "text";
  inp.placeholder = "title";
  inp.spellcheck = false;
  inp.addEventListener("input", () => {
    props(node).t[i - 1] = inp.value;
    update(node);
    node.graph?.setDirtyCanvas?.(true, true);
  });
  for (const x of [h, inp]) x.addEventListener("pointerdown", (e) => e.stopPropagation());
  const lk = document.createElement("span");
  lk.className = "g13sw-lk";
  lk.textContent = "linked";
  h.append(ar, no, inp, lk);
  return h;
}

function svgChevron(dir) {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("width", "10");
  s.setAttribute("height", "10");
  s.setAttribute("viewBox", "0 0 10 10");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", dir < 0 ? "M6.5 1.5L3 5l3.5 3.5" : "M3.5 1.5L7 5 3.5 8.5");
  p.setAttribute("fill", "none");
  p.setAttribute("stroke", "currentColor");
  p.setAttribute("stroke-width", "1.5");
  p.setAttribute("stroke-linecap", "round");
  p.setAttribute("stroke-linejoin", "round");
  s.appendChild(p);
  return s;
}

// prev / next on the pick row: the next box with content, picked as if its #NN was clicked
function stepPick(node, dir) {
  const chain = chainNodes(node);
  const head = chain[0]; // any node of the chain steps the head's pick
  if (extLinked(head) && staticNum(head) == null) return; // run-time value owns the pick
  const g = staticNum(head) ?? numOf(w(head, "select")?.value);
  const t = globalThis.G13TextSwitch.stepBox(head, g, dir);
  if (t === g) return;
  const o = ownerOf(chain, t);
  if (o.k >= 0) selectBox(chain[o.k], o.i);
}

function makePick(node) {
  const row = document.createElement("div");
  row.className = "g13sw-pk";
  const mk = (dir, cls, tip) => {
    const b = document.createElement("button");
    b.className = cls;
    setTip(b, tip);
    b.appendChild(svgChevron(dir));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      stepPick(node, dir);
    });
    return b;
  };
  const mid = document.createElement("div");
  mid.className = "g13sw-pm";
  const num = document.createElement("span");
  num.className = "g13sw-pn";
  const ttl = document.createElement("span");
  ttl.className = "g13sw-pt";
  mid.append(num, ttl);
  row.append(
    mk(-1, "g13sw-pv", T("Previous: goes to the previous box with content.", "上一框:跳到前一個有內容的框。")),
    mid,
    mk(1, "g13sw-nx", T("Next: goes to the next box with content.", "下一框:跳到下一個有內容的框。"))
  );
  row.addEventListener("pointerdown", (e) => e.stopPropagation());
  node._g13pkEls = { row, num, ttl };
  return row;
}

function makeAdvance(node) {
  const row = document.createElement("div");
  row.className = "g13sw-adv";
  const lb = document.createElement("span");
  lb.className = "g13sw-lb";
  lb.textContent = "auto next";
  const seg = document.createElement("div");
  seg.className = "g13sw-seg";
  const mk = (label, tip) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.dataset.mode = label;
    setTip(b, tip);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const head = chainNodes(node)[0];
      const rsrc = extLinked(head) ? remoteSource(head) : null;
      if (rsrc) writeRemote(rsrc, "auto_next", label); // the remote's setting is the one that acts
      else props(head).adv = label;
      updateChain(node, false);
      head.graph?.setDirtyCanvas?.(true, true);
    });
    return b;
  };
  seg.append(
    mk("OFF", T("Auto next: off; select stays as set.", "自動換框:關閉,select 維持不變。")),
    mk("RANDOM", T("Auto next: jumps to a random box with content after each queue, never the same box twice in a row.", "自動換框:每次送出後隨機跳到一個有內容的框,不會連續選到同一框。")),
    mk("NEXT", T("Auto next: moves to the next box with content after each queue, skipping empty boxes and wrapping to the first.", "自動換框:每次送出後跳到下一個有內容的框,空白框略過,到底回第一框。"))
  );
  row.addEventListener("pointerdown", (e) => e.stopPropagation());
  row.append(lb, seg);
  guardLabel(lb);
  return row;
}

function makeBar(node) {
  const bar = document.createElement("div");
  bar.className = "g13sw-bar";
  const mk = (label, collapsed) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      // whole chain, so it matches a pick (a pick can open a box on any node of the chain)
      for (const n of chainNodes(node)) {
        const p = props(n);
        for (let i = 0; i < MAX; i++) p.c[i] = collapsed;
        n._g13auto = 0;
      }
      updateChain(node, true);
    });
    return b;
  };
  bar.addEventListener("pointerdown", (e) => e.stopPropagation());
  bar.append(mk("EXPAND ALL", false), mk("COLLAPSE ALL", true));
  return bar;
}

// While a link is dragged onto the node (Nodes 1.0): the text_NN input of the box row under the
// mouse, as findInputByType returns it ({ index, slot }), or null to keep the stock choice.
// rowsOf(node) lists the visible boxes: { name, top, end } in node coordinates
function boxUnderLink(node, type, rowsOf) {
  const lc = app.canvas?.linkConnector;
  if (vueMode() || !lc?.isConnecting || lc.state?.connectingTo !== "input") return null;
  if (!globalThis.LiteGraph?.isValidConnection?.(type, "STRING")) return null;
  const y = (app.canvas.graph_mouse?.[1] ?? NaN) - node.pos[1];
  const rows = rowsOf(node);
  for (let k = 0; k < rows.length; k++) {
    const next = rows[k + 1]?.top ?? rows[k].end;
    if (y >= rows[k].top && y < next) {
      const index = node.inputs?.findIndex((s) => s.name === rows[k].name) ?? -1;
      if (index >= 0) return { index, slot: node.inputs[index] };
    }
  }
  return null;
}

function vueMode() {
  return !!globalThis.LiteGraph?.vueNodesMode;
}

function addDom(node, name, element, height, cls) {
  // DOM widgets get (computedHeight - 2*margin) px of element height; the default margin is 10,
  // which forced a 22px header to overflow its 24px slot. margin 1 + inner padding keeps the
  // 10px side inset of the text boxes while the slot height stays honest.
  const wrap = document.createElement("div");
  wrap.className = "g13sw-wrap" + (cls ? " " + cls : "");
  wrap.appendChild(element);
  forwardWheel(wrap);
  const wd = addCanvasWidget(node, name, "g13sw", wrap, {
    serialize: false,
    hideOnZoom: true,
    margin: 1,
    getMinHeight: () => (wd.hidden ? 0 : height),
    getMaxHeight: () => (wd.hidden ? 0 : height),
  });
  wd.serialize = false;
  wd.options = wd.options || {};
  wd.options.serialize = false;
  return wd;
}

// helpers for Text Switch Remote (GeN13): numbers are the chain's global box numbers (1..)
globalThis.G13TextSwitch = {
  isHead(n) {
    return n?.type === NODE_ID && chainNodes(n)[0] === n;
  },
  // { num, ok, title, body } for box `g` of the chain headed by `head`
  describe(head, g) {
    const chain = chainNodes(head);
    const o = ownerOf(chain, g);
    if (o.k < 0) return { num: g, ok: false, title: "", body: "" };
    const owner = chain[o.k];
    const name = `text_${nn(o.i)}`;
    const title = String(props(owner).t[o.i - 1] || "").trim();
    const body = linked(owner, name) ? "[linked]" : String(w(owner, name)?.value ?? "").trim().replace(/\s*\n\s*/g, " ");
    return { num: g, ok: true, title, body };
  },
  // next (dir 1) / previous (dir -1) box that has text or a link, wrapping; g itself when none
  stepBox(head, g, dir) {
    const list = filledBoxes(head);
    if (!list.length) return g;
    if (dir > 0) return list.find((x) => x > g) ?? list[0];
    return [...list].reverse().find((x) => x < g) ?? list[list.length - 1];
  },
  // a random box with content other than g; g itself when there is no other
  randomBox(head, g) {
    return randomBox(head, g);
  },
  refresh(head) {
    if (head?.type === NODE_ID) updateChain(head, false);
  },
  // number of visible boxes in the whole chain (the highest valid number)
  total(head) {
    const chain = chainNodes(head);
    return offsetsOf(chain)[chain.length];
  },
};

// canvas level: no link may start from a dead STRING output (a chained node's STRING is unused: the
// head's STRING carries the chain's pick). Patched on the canvas's LinkConnector.
let _canvasPatched = false;
function patchCanvas() {
  if (_canvasPatched) return;
  const lc = app.canvas?.linkConnector;
  if (!lc || typeof lc.dragNewFromOutput !== "function") return;
  _canvasPatched = true;
  const orig = lc.dragNewFromOutput;
  lc.dragNewFromOutput = function (network, node, output, ...rest) {
    if (node?.type === NODE_ID && node._g13strDead && output === node.outputs?.[1]) return;
    return orig.call(this, network, node, output, ...rest);
  };
}

app.registerExtension({
  name: "gen13.text_switch",

  // right-click items via the frontend's context menu API (patching getExtraMenuOptions is deprecated)
  // right-click menu: clear every box of this node (second click in the submenu confirms)
  getNodeMenuItems(node) {
    if (node?.comfyClass !== NODE_ID) return [];
    return [{
      content: pick("Clear all boxes", "清空所有框", "清空所有框", "全ボックスを消去"),
      has_submenu: true,
      submenu: { options: [{
        content: pick("Confirm: clear all boxes of this node", "確認:清空這顆的所有框", "确认:清空这颗的所有框", "確認:このノードの全ボックスを消去"),
        callback: () => clearAll(node),
      }] },
    }];
  },

  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_ID) return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated?.apply(this, arguments);
      const node = this;
      injectCss();
      patchCanvas();
      props(node);
      for (const x of node.widgets ?? []) {
        const cb = x.callback;
        x.callback = function () {
          const out = cb?.apply(this, arguments);
          if (x.name === "select") {
            const chain = chainNodes(node);
            const hs = chain[0] !== node ? w(chain[0], "select") : null;
            if (hs) {
              // picked on a chained node: the head owns the pick
              hs.value = x.value;
              hs.callback?.(hs.value);
              return out;
            }
            const rsrc = chain[0] === node ? remoteSource(node) : null;
            if (rsrc) writeRemote(rsrc, "value", numOf(x.value)); // picked here: the remote follows
            const o = ownerOf(chain, numOf(x.value));
            openSelected(chain, chain[o.k] ?? null, o.i); // picking a collapsed box opens it
          }
          update(node, true);
          return out;
        };
        const m = String(x.name ?? "").match(/^text_(\d\d)$/);
        const e = el(x);
        if (e && e.tagName === "TEXTAREA") {
          if (m) e.placeholder = `#${m[1]}`;
          e.style.overflowY = "hidden";
          x.options = x.options || {};
          const gone = () => x.hidden || linked(node, x.name);
          x.options.getMinHeight = () => (gone() ? 0 : textHeight(e));
          x.options.getMaxHeight = () => (gone() ? 0 : BOX_MAX);
          e.addEventListener("input", () => update(node));
          e.addEventListener("paste", () => setTimeout(() => update(node), 0));
        }
      }
      // extra widgets: bar after select, one header before each text box, preview at the end
      const gap = addDom(node, "g13_gap", document.createElement("div"), GAP_H);
      const pk = addDom(node, "g13_pick", makePick(node), PICK_H);
      node._g13pk = pk;
      const adv = addDom(node, "g13_adv", makeAdvance(node), HEAD_H);
      node._g13adv = adv;
      keepWidth(node, 310); // the three auto next buttons and their label fit
      // same timing as the core control_after_generate; only the head of a chain steps
      let first = true; // "before" mode skips the very first queue
      const step = () => {
        if (chainNodes(node)[0] !== node || props(node).adv === "OFF") return;
        if (extLinked(node)) return; // an INT link owns the pick
        // every node of the chain muted / bypassed (itself or its subgraph): no box was used. A bypassed
        // head alone still steps: the next node runs in its place with the mirrored select
        if (chainNodes(node).every((n) => isOff(n))) return;
        advanceNext(node, props(node).adv);
      };
      adv.beforeQueued = () => {
        if (controlBefore()) {
          if (!first) step();
          first = false;
        }
      };
      adv.afterQueued = () => {
        if (!controlBefore()) step();
      };
      const bar = addDom(node, "g13_bar", makeBar(node), HEAD_H);
      node._g13head = [];
      for (let i = 1; i <= MAX; i++) node._g13head.push(addDom(node, `g13_head_${nn(i)}`, makeHeader(node, i), HEAD_H, "g13sw-row"));
      const b = node.addWidget("button", "preview", null, () => {}, { serialize: false });
      b.serialize = false;
      node._g13prev = b;

      const order = [gap, w(node, "count"), w(node, "select"), pk, adv, bar];
      for (let i = 1; i <= MAX; i++) order.push(node._g13head[i - 1], w(node, `text_${nn(i)}`));
      order.push(b);
      const rest = (node.widgets ?? []).filter((x) => !order.includes(x));
      node.widgets.splice(0, node.widgets.length, ...order.filter(Boolean), ...rest);

      requestAnimationFrame(() => update(node));
      return r;
    };

    // configure() applies the saved size before onConfigure runs, and the size change triggers a
    // synchronous update() (onResize) while the node's links are not restored yet (a paste adds the
    // node first, links last): mark the node as loading before anything inside configure can run
    const configure = nodeType.prototype.configure;
    nodeType.prototype.configure = function () {
      this._g13loading = true;
      return configure.apply(this, arguments);
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments);
      this._g13loading = true;
      props(this);
      requestAnimationFrame(() => update(this));
      setTimeout(() => {
        this._g13loading = false;
        update(this, true); // height follows content after load / paste (linked boxes are 0 high)
      }, 300);
      return r;
    };

    // bypassing / muting the node feeding select_num raises no event here: notice it on redraw
    const onDrawFg = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function () {
      const r = onDrawFg?.apply(this, arguments);
      if (this._g13prev && this._g13ext !== undefined) {
        const ext = extLinked(this);
        const known = ext ? staticNum(this) : null;
        if (ext !== this._g13ext || known !== this._g13known) updateChain(this, false);
      }
      // bypass toggled on this node raises no event either: renumber the chain when the mode changes
      if (this._g13prev && this._g13mode !== this.mode) {
        const first = this._g13mode === undefined;
        this._g13mode = this.mode;
        if (!first) updateAllSwitches();
      }
      return r;
    };
    // Nodes 2.0 never draws through onDrawForeground: renumber on the mode setter instead
    onModeChange((n) => {
      if (n.type !== NODE_ID || !n._g13prev || n._g13mode === n.mode) return;
      n._g13mode = n.mode;
      updateAllSwitches();
    });

    const onResize = nodeType.prototype.onResize;
    nodeType.prototype.onResize = function (size) {
      const r = onResize?.apply(this, arguments);
      if (this._g13w !== size?.[0]) {
        this._g13w = size?.[0];
        update(this);
      }
      return r;
    };

    // Nodes 1.0: a box output sits beside its header row instead of the top-right stack.
    // Slots with a fixed `pos` are left out of the default vertical stack, but their position
    // still feeds the slot bounds that decide where widgets start, so before the stock arrange()
    // they are parked inside the chain row, and after it moved to the header rows.
    const arrange = nodeType.prototype.arrange;
    nodeType.prototype.arrange = function () {
      if (vueMode() || !this.outputs) return arrange?.apply(this, arguments);
      const wd = this.size[0];
      const x = wd + 1 - 10; // same column as chain / STRING
      for (let k = OUT_BASE; k < this.outputs.length; k++) this.outputs[k].pos = [x, 14];
      const r = arrange?.apply(this, arguments);
      for (let k = OUT_BASE; k < this.outputs.length; k++) {
        const o = this.outputs[k];
        const hw = this._g13head?.[k - OUT_BASE];
        if (!hw || hw.hidden || typeof hw.y !== "number") continue;
        const y = hw.y + 1 + 2 + 11; // DOM margin 1 + pad 2 + half of the 22px header
        o.pos = [x, y];
        if (o.boundingRect) {
          o.boundingRect[0] = this.pos[0] + x - 10;
          o.boundingRect[1] = this.pos[1] + y - 10;
          o.boundingRect[2] = 20;
          o.boundingRect[3] = 20;
        }
        // the box's input dot (widget-backed slot) moves from the text area to the same header row
        const inp = this.inputs?.find((s) => s.name === `text_${nn(k - OUT_BASE + 1)}`);
        if (inp) {
          inp.pos = [10, y];
          if (inp.boundingRect) {
            inp.boundingRect[0] = this.pos[0];
            inp.boundingRect[1] = this.pos[1] + y - 10;
            inp.boundingRect[3] = 20;
          }
        }
      }
      return r;
    };

    // Nodes 1.0: a link dropped on a box's rows (its #NN header, or the text area) goes to that
    // box's text_NN. Over the header there is no slot, so the frontend asks findInputByType, which gave
    // the first empty box, and a linked box further down could not be replaced
    // (asked first by the findInputByType wrapper in g13_convert.js, before its first-empty-box rule)
    nodeType.prototype.g13BoxUnderLink = function (type) {
      return boxUnderLink(this, type, (node) => {
        const rows = [];
        for (let i = 1; i <= MAX; i++) {
          const hw = node._g13head?.[i - 1];
          if (!hw || hw.hidden || typeof hw.y !== "number") continue;
          const tx = node.widgets?.find((x) => x.name === `text_${nn(i)}`);
          const end = tx && !tx.hidden && typeof tx.y === "number" ? tx.y + (tx.computedHeight ?? 0) : hw.y + (hw.computedHeight ?? HEAD_H);
          rows.push({ name: `text_${nn(i)}`, top: hw.y, end });
        }
        return rows;
      });
    };

    // the stock computeSize counts every output as a top row; box outputs are not rows
    const computeSize = nodeType.prototype.computeSize;
    nodeType.prototype.computeSize = function (out) {
      const size = computeSize.apply(this, arguments);
      if (!vueMode() && this.outputs && this.outputs.length > OUT_BASE) {
        const rows = Math.max(1, OUT_BASE) - Math.max(1, this.outputs.length);
        size[1] += rows * (globalThis.LiteGraph?.NODE_SLOT_HEIGHT ?? 20);
      }
      return size;
    };

    // a dimmed STRING (not the last node of the chain) is not found under the pointer
    const notDead = (node, r) => {
      if (!r || !node._g13strDead) return r;
      const so = node.outputs?.[1];
      return r === so || r.output === so ? undefined : r;
    };
    for (const fn of ["getOutputOnPos", "getSlotOnPos", "getSlotInPosition"]) {
      const orig = nodeType.prototype[fn];
      if (typeof orig !== "function") continue;
      nodeType.prototype[fn] = function () {
        return notDead(this, orig.apply(this, arguments));
      };
    }

    // a dimmed STRING (not the last node of the chain) refuses new links
    const onConnectOutput = nodeType.prototype.onConnectOutput;
    nodeType.prototype.onConnectOutput = function (outputIndex) {
      if (outputIndex === 1 && this._g13strDead) return false;
      return onConnectOutput ? onConnectOutput.apply(this, arguments) : true;
    };

    const onConn = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (type, index, connected, linkInfo, slot) {
      const r = onConn?.apply(this, arguments);
      if (!this._g13prev) return r;
      // configure() replays every linked input as "connected": no snapping, no cutting on load / paste / undo
      if (app.configuringGraph || this._g13loading) return r;
      const isChainIn = slot?.name === "chain" && type === 1; // LiteGraph.INPUT
      if (isChainIn && connected) {
        // snap next to the upstream node: same width, same top, 30px gap
        const up = upstream(this);
        if (up && up !== this) {
          this.setSize?.([up.size[0], this.size[1]]);
          this.pos = [up.pos[0] + up.size[0] + 30, up.pos[1]];
          if (outLinked(up, 1)) up.disconnectOutput(1); // its STRING is dead from now on
        }
        this._g13prevChain = chainNodes(this);
      } else if (isChainIn && !connected) {
        // the old head must redraw its dropdown without this node (the link is already gone here,
        // so a chain restored by load has to be rebuilt from the upstream side)
        const old = this._g13prevChain ?? (linkInfo ? chainNodes(nodeById(this, linkInfo.origin_id) ?? this) : []);
        for (const n of old) if (n !== this) update(n, false, true);
        this._g13prevChain = null;
      }
      updateChain(this, true);
      return r;
    };
  },
});
