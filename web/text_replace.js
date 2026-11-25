// Text Replace (GeN13)
//   - rule rows: eye (on / off), find -> replace, Aa (match case), W (whole word), .* (regex), hits.
//     Typing in the last row grows a new empty row under it; an emptied row (not the last) is removed
//     when it loses focus. All rules match in one pass (see nodes/text_replace.py, same rules here).
//   - preview box: OUT shows the result with the replaced parts marked, ORIG the upstream text with the
//     matches marked. Selecting text in the box fills the find box of the last row.
//   - the text is read live from the canvas when the upstream node holds it in a field (Remote String,
//     core String, Primitive ...: liveValue); otherwise the text of the last run is shown.
//   - the rules travel as the "rules" DOM widget (JSON, serialized into the prompt); the backend's
//     forceInput "rules" slot is removed. Kept in node.properties.g13_rules as well, since the front end
//     strips a forceInput widget's slot from widgets_values on load.

import { app } from "../../scripts/app.js";
import { pick, setTip } from "./g13_i18n.js";
import { forwardWheel, addCanvasWidget, liveValue, inLinked } from "./g13_mode.js";

const NODE_ID = "TextReplaceGeN13";
const DEF_W = 340;
const PV_H = 92; // preview box at its smallest
const ROW_H = 26;
const GAP_IN = 4; // inside a group
const GAP_OUT = 10; // between groups
const PAD = 6;
const TIP_MAX = 2000;

// a hover text in four languages, resolved when shown
const L = (en, tw, zh, ja) => ({ toString: () => pick(en, tw, zh, ja) });
const TIP = {
  view: L("View: ORIG shows the upstream text with matches marked; OUT shows the result.",
    "檢視:ORIG 顯示上游原文並標出命中處,OUT 顯示取代後的結果。",
    "查看:ORIG 显示上游原文并标出命中处,OUT 显示替换后的结果。",
    "表示:ORIG は上流の原文で一致箇所を強調、OUT は置換後の結果。"),
  pv: L("Preview: select text here to fill the find box of the last row.",
    "預覽:在此選取文字,會填入最後一列的 find。",
    "预览:在此选取文字,会填入最后一行的 find。",
    "プレビュー:ここで文字を選択すると最後の行の find に入ります。"),
  eye: L("Rule on / off: an off rule is kept but not applied.",
    "規則開關:關閉時保留規則但不套用。",
    "规则开关:关闭时保留规则但不套用。",
    "ルールのオン / オフ:オフのルールは残りますが適用されません。"),
  aa: L("Match case: on, upper and lower case must match.",
    "大小寫:開啟時大小寫須完全相同。",
    "大小写:开启时大小写须完全相同。",
    "大文字小文字:オンで大文字と小文字を区別します。"),
  w: L("Whole word: on, matches only a complete word (cat does not hit catgirl).",
    "完整單字:開啟時只比對完整單字(cat 不會命中 catgirl)。",
    "完整单词:开启时只匹配完整单词(cat 不会命中 catgirl)。",
    "単語単位:オンで単語全体のみ一致(cat は catgirl に一致しません)。"),
  re: L("Regex: on, find is a regular expression; use $1-$9 or $& in replace.",
    "正規表示式:開啟時 find 以 regex 解讀,取代字可用 $1-$9、$&。",
    "正则表达式:开启时 find 按 regex 解读,替换字可用 $1-$9、$&。",
    "正規表現:オンで find を regex として扱い、置換に $1-$9、$& を使えます。"),
  ct: L("Hits: replacements made by this rule; ERR means the regex is invalid and the rule is skipped.",
    "命中:此規則的取代次數;ERR 表示 regex 有誤,略過不套用。",
    "命中:此规则的替换次数;ERR 表示 regex 有误,跳过不套用。",
    "一致:このルールの置換回数。ERR は regex が無効でスキップされたことを示します。"),
  tidy: L("Tidy: removes leftover commas and spaces after a deletion.",
    "整理:刪詞後收掉多餘的逗號與空白。",
    "整理:删词后收掉多余的逗号与空格。",
    "整理:削除後に残った余分なカンマと空白を取り除きます。"),
};
const waitText = () => pick("Run once, or link a text field, to preview.", "跑一次或接上文字欄位即可預覽。",
  "运行一次或接上文字字段即可预览。", "一度実行するか、テキスト欄を接続するとプレビューできます。");

const SVG = {
  eye: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><path d="M3 3l18 18"/></svg>',
  arrow: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
};

const CSS = `
.dom-widget:has(>.g13rp-wrap){pointer-events:none!important}
.g13rp-wrap{box-sizing:border-box;width:100%;height:100%;padding:${PAD}px 10px;display:flex;flex-direction:column;gap:${GAP_OUT}px;pointer-events:none;font-family:Inter,"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#d8d8d8}
.g13rp-grp{display:flex;flex-direction:column;gap:${GAP_IN}px;pointer-events:auto}
.g13rp-grp.g13rp-top{flex:1;min-height:0}
.g13rp-hud{height:22px;flex:none;display:flex;align-items:center;justify-content:space-between}
.g13rp-seg{display:flex;height:22px;box-sizing:border-box;border:1px solid #3a3a3a;border-radius:4px;overflow:hidden}
.g13rp-seg b{width:44px;display:flex;align-items:center;justify-content:center;font-weight:500;font-size:11px;line-height:1;color:#888;cursor:pointer;letter-spacing:.04em}
.g13rp-seg b.on{background:#ff3d8b;color:#1a1a1a}
.g13rp-stat{font-size:11px;line-height:1;color:#888;letter-spacing:.04em;white-space:nowrap}
.g13rp-stat em{font-style:normal;color:#ff7fb0}
.g13rp-pv{flex:1;min-height:${PV_H}px;box-sizing:border-box;overflow:auto;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:4px;padding:6px 8px;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word;color:#d8d8d8;user-select:text;cursor:text}
.g13rp-pv.g13rp-em{color:#555}
.g13rp-pv mark{background:rgba(255,61,139,.28);color:#f0f0f0;border-bottom:1px solid #ff3d8b;border-radius:2px}
.g13rp-pv mark.del{background:none;border:none;color:#ff7fb0;text-decoration:line-through}
.g13rp-rw{height:${ROW_H}px;display:flex;align-items:center;gap:4px}
.g13rp-eye{width:22px;height:22px;flex:0 0 22px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:#c8c8c8}
.g13rp-eye.off{color:#555}
.g13rp-eye svg,.g13rp-ar svg{display:block}
.g13rp-rw input{all:unset;box-sizing:border-box;flex:1 1 0;min-width:0;height:22px;padding:0 6px;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:4px;font:12px/20px ui-monospace,Menlo,Consolas,monospace;color:#f0f0f0;caret-color:#ff3d8b}
.g13rp-rw input:focus{border-color:#ff3d8b}
.g13rp-rw input::placeholder{color:#555}
.g13rp-rw.dim input{color:#666}
.g13rp-rw.err input.g13rp-f{border-color:#e24b4a}
.g13rp-ar{width:14px;flex:0 0 14px;display:flex;align-items:center;justify-content:center;color:#666}
.g13rp-tg{width:22px;height:22px;flex:0 0 22px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;border:1px solid #2a2a2a;border-radius:4px;font-size:10px;font-weight:500;line-height:1;color:#666;cursor:pointer}
.g13rp-tg.on{border-color:#ff3d8b;color:#ff7fb0}
.g13rp-ct{width:26px;flex:0 0 26px;height:22px;display:flex;align-items:center;justify-content:flex-end;font-size:11px;line-height:1;color:#888}
.g13rp-ct.hit{color:#ff7fb0}
.g13rp-ct.e{color:#e24b4a}
.g13rp-ft{height:22px;flex:none;display:flex;align-items:center;gap:8px;font-size:12px;line-height:1;color:#c8c8c8;pointer-events:auto}
.g13rp-sw{width:30px;height:16px;flex:0 0 30px;border-radius:8px;background:#3a3a3a;position:relative;cursor:pointer}
.g13rp-sw::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#c8c8c8;transition:left .12s}
.g13rp-sw.on{background:#ff3d8b}
.g13rp-sw.on::after{left:16px;background:#1a1a1a}
:root:not(.g13-dark) .g13rp-wrap{color:#222}
:root:not(.g13-dark) .g13rp-seg{border-color:#c4c4c4}
:root:not(.g13-dark) .g13rp-seg b{color:#666}
:root:not(.g13-dark) .g13rp-seg b.on{color:#fff}
:root:not(.g13-dark) .g13rp-stat{color:#666}
:root:not(.g13-dark) .g13rp-stat em{color:#c8186a}
:root:not(.g13-dark) .g13rp-pv,:root:not(.g13-dark) .g13rp-rw input{background:#ececec;border-color:#cfcfcf;color:#222}
:root:not(.g13-dark) .g13rp-pv.g13rp-em{color:#999}
:root:not(.g13-dark) .g13rp-pv mark{background:rgba(255,61,139,.22);color:#111}
:root:not(.g13-dark) .g13rp-pv mark.del{color:#c8186a}
:root:not(.g13-dark) .g13rp-rw input::placeholder{color:#999}
:root:not(.g13-dark) .g13rp-rw.dim input{color:#999}
:root:not(.g13-dark) .g13rp-eye,:root:not(.g13-dark) .g13rp-ft{color:#444}
:root:not(.g13-dark) .g13rp-eye.off,:root:not(.g13-dark) .g13rp-ar{color:#aaa}
:root:not(.g13-dark) .g13rp-tg{border-color:#cfcfcf;color:#888}
:root:not(.g13-dark) .g13rp-tg.on{border-color:#ff3d8b;color:#c8186a}
:root:not(.g13-dark) .g13rp-ct{color:#666}
:root:not(.g13-dark) .g13rp-ct.hit{color:#c8186a}
:root:not(.g13-dark) .g13rp-sw{background:#cfcfcf}
:root:not(.g13-dark) .g13rp-sw::after{background:#fff}
`;

function injectCss() {
  if (document.getElementById("g13rp-css")) return;
  const s = document.createElement("style");
  s.id = "g13rp-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

// ---- engine: the same rules as nodes/text_replace.py ---------------------------------------------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const html = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const emptyRule = () => ({ on: 1, f: "", r: "", aa: 0, w: 0, re: 0 });

function compile(r) {
  let s = r.re ? r.f : esc(r.f);
  if (r.w) s = "(?<![\\p{L}\\p{N}_])(?:" + s + ")(?![\\p{L}\\p{N}_])";
  try {
    return new RegExp(s, "gu" + (r.aa ? "" : "i"));
  } catch {
    try {
      return r.re ? new RegExp(s.replace(/\\p\{[LN]\}/g, "\\w"), "g" + (r.aa ? "" : "i")) : null;
    } catch {
      return null;
    }
  }
}
function expand(r, m) {
  if (!r.re) return r.r;
  return r.r.replace(/\$(\d|&)/g, (x, g) => (g === "&" ? m[0] : m[+g] ?? ""));
}
function tidyText(s) {
  return s.replace(/\s*,(?:\s*,)+\s*/g, ", ").replace(/^[\s,]+|[\s,]+$/g, "").replace(/[ \t]{2,}/g, " ").replace(/ ,/g, ",");
}
// -> { out (html), orig (html), hits[], err[], total }
function runRules(text, rules, tidy) {
  const hits = rules.map(() => 0);
  const err = rules.map(() => false);
  const c = [];
  rules.forEach((r, i) => {
    if (!r.on || !r.f) return;
    const rx = compile(r);
    if (!rx) {
      err[i] = true;
      return;
    }
    for (const m of text.matchAll(rx)) {  // matchAll, not a regex loop: Registry's scan reads that call as shell use
      if (m[0]) c.push({ s: m.index, e: m.index + m[0].length, i, m });
    }
  });
  c.sort((a, b) => a.s - b.s || b.e - b.s - (a.e - a.s) || a.i - b.i);
  let o = "", org = "", last = 0, total = 0;
  for (const x of c) {
    if (x.s < last) continue;
    const t = expand(rules[x.i], x.m);
    o += text.slice(last, x.s) + (t ? "" + t + "" : "");
    org += html(text.slice(last, x.s)) + "<mark" + (t ? "" : ' class="del"') + ">" + html(text.slice(x.s, x.e)) + "</mark>";
    last = x.e;
    hits[x.i]++;
    total++;
  }
  o += text.slice(last);
  org += html(text.slice(last));
  if (tidy && total) o = tidyText(o);
  const out = html(o).replace(//g, "<mark>").replace(//g, "</mark>");
  return { out, orig: org, hits, err, total };
}

// ---- state --------------------------------------------------------------------------------------
function state(node) {
  if (!node._g13tr) node._g13tr = { tidy: true, rules: [emptyRule()] };
  const st = node._g13tr;
  if (!st.rules.length || st.rules[st.rules.length - 1].f || st.rules[st.rules.length - 1].r) st.rules.push(emptyRule());
  return st;
}
function serialize(node) {
  const st = state(node);
  return JSON.stringify({ v: 1, tidy: !!st.tidy, rules: st.rules.filter((r) => r.f || r.r) });
}
function load(node, raw) {
  let d = raw;
  if (typeof raw === "string") {
    try {
      d = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      d = {};
    }
  }
  if (!d || typeof d !== "object") d = {};
  const rules = (Array.isArray(d.rules) ? d.rules : []).map((r) => ({
    on: r?.on === 0 || r?.on === false ? 0 : 1, f: String(r?.f ?? ""), r: String(r?.r ?? ""),
    aa: r?.aa ? 1 : 0, w: r?.w ? 1 : 0, re: r?.re ? 1 : 0,
  }));
  node._g13tr = { tidy: d.tidy !== false, rules };
  state(node);
}
function keep(node) {
  node.properties = node.properties || {};
  node.properties.g13_rules = JSON.parse(serialize(node));
  node.graph?.change?.();
}

// the upstream text: live from a canvas field when possible, else the last run
function source(node) {
  if (inLinked(node, node.inputs?.findIndex((s) => s.name === "text") ?? -1)) {
    const lv = liveValue(node, "text");
    if (lv.known && lv.value != null) return { text: String(lv.value), n: 1 };
  }
  const o = node.properties?.g13_orig;
  if (Array.isArray(o) && o.length) return { text: String(o[0] ?? ""), n: o.length };
  return null;
}

// ---- view ---------------------------------------------------------------------------------------
function render(node) {
  const ui = node._g13ui;
  if (!ui) return;
  const st = state(node);
  const src = source(node);
  const res = src ? runRules(src.text, st.rules, st.tidy) : null;
  ui.seg.forEach((b) => b.classList.toggle("on", b.dataset.v === ui.view));
  ui.sw.classList.toggle("on", !!st.tidy);
  if (res) {
    ui.pv.classList.remove("g13rp-em");
    const h = ui.view === "orig" ? res.orig : res.out;
    if (ui.pv._h !== h) {
      ui.pv.innerHTML = h;
      ui.pv._h = h;
    }
    const full = src.text;
    ui.pv.title = full.length > TIP_MAX ? full.slice(0, TIP_MAX) + "…" : "";
  } else {
    ui.pv.classList.add("g13rp-em");
    ui.pv.textContent = waitText();
    ui.pv._h = null;
  }
  const n = st.rules.filter((r) => r.on && r.f).length;
  const batch = src && src.n > 1 ? `  ·  1/${src.n}` : "";
  ui.stat.innerHTML = `REPLACE <em>${n}</em>  ·  <em>${res ? res.total : "-"}</em> HITS${batch}`;
  st.rules.forEach((r, i) => {
    const row = ui.rows[i];
    if (!row) return;
    const e = res ? res.err[i] : !!(r.on && r.f && !compile(r));
    row.el.classList.toggle("err", e);
    row.el.classList.toggle("dim", !r.on);
    row.ct.className = "g13rp-ct" + (e ? " e" : res && res.hits[i] ? " hit" : "");
    row.ct.textContent = e ? "ERR" : r.f && res ? String(res.hits[i]) : "";
  });
  node._g13seen = src ? src.text : null;
}

function makeRow(node, r) {
  const el = document.createElement("div");
  el.className = "g13rp-rw";
  const eye = document.createElement("span");
  eye.className = "g13rp-eye";
  setTip(eye, TIP.eye);
  const f = document.createElement("input");
  f.className = "g13rp-f";
  f.placeholder = "find";
  f.spellcheck = false;
  f.value = r.f;
  const ar = document.createElement("span");
  ar.className = "g13rp-ar";
  ar.innerHTML = SVG.arrow;
  const rp = document.createElement("input");
  rp.placeholder = "replace";
  rp.spellcheck = false;
  rp.value = r.r;
  const tg = ["aa", "w", "re"].map((k) => {
    const b = document.createElement("span");
    b.className = "g13rp-tg" + (r[k] ? " on" : "");
    b.textContent = k === "aa" ? "Aa" : k === "w" ? "W" : ".*";
    setTip(b, TIP[k]);
    b.addEventListener("click", () => {
      r[k] = r[k] ? 0 : 1;
      b.classList.toggle("on", !!r[k]);
      keep(node);
      render(node);
    });
    return b;
  });
  const ct = document.createElement("span");
  ct.className = "g13rp-ct";
  setTip(ct, TIP.ct);
  const paintEye = () => {
    eye.classList.toggle("off", !r.on);
    eye.innerHTML = r.on ? SVG.eye : SVG.eyeOff;
  };
  paintEye();
  eye.addEventListener("click", () => {
    r.on = r.on ? 0 : 1;
    paintEye();
    keep(node);
    render(node);
  });
  const edit = () => {
    r.f = f.value;
    r.r = rp.value;
    grow(node);
    keep(node);
    render(node);
  };
  f.addEventListener("input", edit);
  rp.addEventListener("input", edit);
  const blur = () => setTimeout(() => {
    if (el.contains(document.activeElement)) return;
    const st = state(node);
    const i = st.rules.indexOf(r);
    if (!r.f && !r.r && i >= 0 && i < st.rules.length - 1) {
      st.rules.splice(i, 1);
      keep(node);
      buildRows(node);
    }
  }, 0);
  f.addEventListener("blur", blur);
  rp.addEventListener("blur", blur);
  for (const inp of [f, rp]) inp.addEventListener("keydown", (e) => e.stopPropagation());
  el.append(eye, f, ar, rp, ...tg, ct);
  return { el, ct, f, rule: r };
}

// a new empty row under the last one once it is filled in
function grow(node) {
  const n = node._g13tr ? node._g13tr.rules.length : 0; // before state(), which adds the new row
  const st = state(node);
  if (st.rules.length !== n) {
    const row = makeRow(node, st.rules[st.rules.length - 1]);
    node._g13ui.rows.push(row);
    node._g13ui.list.appendChild(row.el);
    fit(node);
  }
}

function buildRows(node) {
  const ui = node._g13ui;
  const st = state(node);
  ui.list.textContent = "";
  ui.rows = st.rules.map((r) => makeRow(node, r));
  for (const row of ui.rows) ui.list.appendChild(row.el);
  fit(node);
  render(node);
}

function minHeight(node) {
  const n = Math.max(1, state(node).rules.length);
  return PAD * 2 + 22 + GAP_IN + PV_H + GAP_OUT + n * ROW_H + (n - 1) * GAP_IN + GAP_OUT + 22 + 2;
}
// keep the node tall enough for every row (never shrinks a node the user made taller)
function fit(node) {
  requestAnimationFrame(() => {
    const need = node.computeSize?.();
    if (need && node.size && node.size[1] < need[1]) node.setSize([Math.max(node.size[0], need[0]), need[1]]);
    node.setDirtyCanvas?.(true, true);
  });
}

app.registerExtension({
  name: "gen13.text_replace",

  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_ID) return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated?.apply(this, arguments);
      const node = this;
      injectCss();
      node.properties = node.properties || {};
      state(node);

      const wrap = document.createElement("div");
      wrap.className = "g13rp-wrap";
      const top = document.createElement("div");
      top.className = "g13rp-grp g13rp-top";
      const hud = document.createElement("div");
      hud.className = "g13rp-hud";
      const seg = document.createElement("div");
      seg.className = "g13rp-seg";
      setTip(seg, TIP.view);
      const segB = ["orig", "out"].map((v) => {
        const b = document.createElement("b");
        b.dataset.v = v;
        b.textContent = v.toUpperCase();
        b.addEventListener("click", () => {
          node._g13ui.view = v;
          render(node);
        });
        return b;
      });
      seg.append(...segB);
      const stat = document.createElement("span");
      stat.className = "g13rp-stat";
      hud.append(seg, stat);
      const pv = document.createElement("div");
      pv.className = "g13rp-pv";
      setTip(pv, TIP.pv);
      top.append(hud, pv);
      const list = document.createElement("div");
      list.className = "g13rp-grp";
      const ft = document.createElement("div");
      ft.className = "g13rp-ft";
      const sw = document.createElement("span");
      sw.className = "g13rp-sw";
      const swl = document.createElement("span");
      swl.textContent = "tidy commas / spaces";
      setTip(ft, TIP.tidy);
      ft.append(sw, swl);
      sw.addEventListener("click", () => {
        const st = state(node);
        st.tidy = !st.tidy;
        keep(node);
        render(node);
      });
      wrap.append(top, list, ft);
      for (const el of [top, list, ft]) el.addEventListener("pointerdown", (e) => e.stopPropagation());
      forwardWheel(wrap);

      // selecting text in the preview fills the find box of the last row
      const pickSel = () => setTimeout(() => {
        const s = String(window.getSelection?.() ?? "").trim();
        if (!s || s.length > 200 || pv.classList.contains("g13rp-em")) return;
        const st = state(node);
        const last = st.rules[st.rules.length - 1];
        last.f = s;
        const row = node._g13ui.rows[node._g13ui.rows.length - 1];
        if (row) row.f.value = s;
        grow(node);
        keep(node);
        render(node);
      }, 10);
      pv.addEventListener("mouseup", pickSel);

      // the backend's "rules" is forceInput (no auto widget): drop its slot, the rows send it
      const ri = node.inputs?.findIndex((s) => s.name === "rules") ?? -1;
      if (ri >= 0) node.removeInput(ri);
      const wd = addCanvasWidget(node, "rules", "g13tr", wrap, {
        hideOnZoom: true,
        margin: 1,
        getValue: () => serialize(node),
        setValue: (v) => {
          load(node, v);
          if (node._g13ui) buildRows(node);
        },
        getMinHeight: () => minHeight(node),
      });
      node._g13ui = { wd, seg: segB, stat, pv, list, sw, rows: [], view: "out" };
      buildRows(node);

      requestAnimationFrame(() => {
        if (!node._g13loaded) {
          const min = node.computeSize();
          node.setSize?.([Math.max(DEF_W, min[0]), min[1]]);
          node.setDirtyCanvas?.(true, true);
        }
        render(node);
      });
      return r;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments);
      this._g13loaded = true;
      const saved = this.properties?.g13_rules;
      if (saved && typeof saved === "object") load(this, saved);
      if (this._g13ui) buildRows(this);
      return r;
    };

    const onConn = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
      const r = onConn?.apply(this, arguments);
      render(this);
      return r;
    };

    // upstream fields edited on the canvas: refresh when the text the preview is built from changes
    const onDraw = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function () {
      const r = onDraw?.apply(this, arguments);
      const s = source(this);
      if ((s ? s.text : null) !== this._g13seen) render(this);
      return r;
    };

    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output) {
      onExecuted?.apply(this, arguments);
      const v = output?.g13_orig;
      if (!Array.isArray(v)) return;
      this.properties = this.properties || {};
      this.properties.g13_orig = v.map((x) => String(x ?? ""));
      render(this);
    };
  },
});
