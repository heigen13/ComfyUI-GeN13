// Color Grade (GeN13) and Color Wheels (GeN13)
//   - Alt + click a control: that control goes back to its default (Lightroom uses Alt as its reset
//     modifier). A control fed by a link is left alone: the upstream value decides it. On enabled,
//     cube_name and the AUTO switches Alt + click does nothing (no surprise toggle / text editor).
//   - right-click "Reset all" (confirm in a submenu): every control back to its default; enabled,
//     cube_name, the two AUTO switches and the links stay as they are.
//   - AUTO WB / AUTO TONE: the back end measures the images on the next run and sends the numbers
//     back (ui g13_grade_auto). They are written into the sliders and that switch turns off, like
//     Lightroom's Auto filling its sliders; the run itself already used the same numbers.
//   - Lightroom-style rows (web/g13_slider.js): every number control is a slider with Lightroom's label,
//     grouped under WHITE BALANCE / TONE / PRESENCE / SHARPENING / VIGNETTE / GRAIN headers like the
//     Basic, Detail and Effects panels. The AUTO switches are drawn as AUTO buttons in the WB / TONE
//     headers (the hidden auto_wb / auto_tone widgets still hold the value). Controls that do nothing
//     yet are dimmed: Radius / Detail / Masking while sharpening Amount is 0, the vignette controls while
//     its Amount is 0 (Highlights only for a darkening Highlight / Color Priority vignette), Size /
//     Roughness while grain Amount is 0, and every control while the node is set to BYPASS.
//     Color Wheels: Blending / Balance use the same slider rows.
//   No DOM elements: the node keeps the theme of the ComfyUI canvas.

import { app } from "../../scripts/app.js";
import { inLinked, liveValue } from "./g13_mode.js";
import { pick, setWidgetTip } from "./g13_i18n.js";
import { lrSlider, lrCombo, squareShape, textAtMid } from "./g13_slider.js";

const NODE_ID = "ColorGradeGeN13";
const KINDS = new Set([NODE_ID, "ColorWheelsGeN13"]);
const KEEP = new Set(["enabled", "cube_name", "auto_wb", "auto_tone"]); // never touched by a reset
const WB = new Set(["temperature", "tint"]);

const DEFS = {}; // node type -> { control name -> default }, read from the node definition

const linked = (node, name) => {
  const i = node.inputs?.findIndex((s) => s.name === name) ?? -1;
  return i >= 0 && inLinked(node, i);
};

function setValue(node, w, v) {
  if (w.value === v) return false;
  w.value = v;
  w.callback?.(v, app.canvas, node);
  return true;
}

function resetOne(node, w) {
  const DEF = DEFS[node.comfyClass] ?? {};
  if (!w || KEEP.has(w.name) || !(w.name in DEF) || linked(node, w.name)) return false;
  const ch = setValue(node, w, DEF[w.name]);
  node.setDirtyCanvas?.(true, true);
  return ch;
}

function resetAll(node) {
  let n = 0;
  for (const w of node.widgets ?? []) if (resetOne(node, w)) n++;
  node.graph?.change?.();
  return n;
}

// the widget under graph position (x, y) on this node, or null
function widgetAt(node, x, y) {
  if (node.flags?.collapsed) return null;
  if (typeof node.getWidgetOnPos === "function") {
    try {
      const w = node.getWidgetOnPos(x, y, true);
      if (w !== undefined) return w ?? null;
    } catch { /* fall through to the manual test */ }
  }
  const lx = x - node.pos[0];
  const ly = y - node.pos[1];
  if (lx < 0 || lx > node.size[0]) return null;
  const H = globalThis.LiteGraph?.NODE_WIDGET_HEIGHT ?? 20;
  for (const w of node.widgets ?? []) {
    const wy = w.last_y ?? w.y;
    if (wy == null || w.hidden) continue;
    const h = w.computeSize?.(node.size[0])?.[1] ?? H;
    if (ly >= wy && ly < wy + h) return w;
  }
  return null;
}

// Alt + click on a control of a Color Grade node: reset it. Runs in the capture phase on the
// document, ahead of the canvas, so the click never starts LiteGraph's Alt-drag node clone.
function onPointerDown(e) {
  if (!e.altKey || e.button !== 0) return;
  const c = app.canvas;
  if (!c?.canvas || e.target !== c.canvas) return;
  const p = c.convertEventToCanvasOffset?.(e);
  if (!p) return;
  const node = c.graph?.getNodeOnPos?.(p[0], p[1]);
  if (!node || !KINDS.has(node.comfyClass)) return;
  const w = widgetAt(node, p[0], p[1]);
  if (!w) return; // title bar / empty area: LiteGraph's own Alt + drag (clone) still works there
  // on any control Alt + click means "reset": swallow it even where nothing resets (enabled,
  // cube_name, AUTO), so it never toggles a switch or opens the text editor by surprise
  e.preventDefault();
  e.stopImmediatePropagation();
  resetOne(node, w);
  node.graph?.change?.();
}

// ---- Lightroom-style layout ----------------------------------------------------------------------
const num = (node, name, def = 0) => { const L = liveValue(node, name); const v = L.known ? +L.value : NaN; return Number.isFinite(v) ? v : def; };
const isOn = (node) => node.widgets?.find((w) => w.name === "enabled")?.value !== false;
const on = (node) => isOn(node);
const sharpOn = (node) => on(node) && num(node, "sharpen") > 0;
const nrLumOn = (node) => on(node) && num(node, "nr_luminance") > 0;
const nrColOn = (node) => on(node) && num(node, "nr_color") > 0;
const vigOn = (node) => on(node) && num(node, "vignette") !== 0;
const vigHl = (node) => vigOn(node) && num(node, "vignette") < 0 && String(node.widgets?.find((w) => w.name === "vignette_style")?.value) !== "Paint Overlay";
const grainOn = (node) => on(node) && num(node, "grain") > 0;
const GRADE_ROWS = {
  temperature: { label: "Temp", grad: ["#3d7fd9", "#d9c23d"] },
  tint: { label: "Tint", grad: ["#45b04f", "#c63dbe"] },
  exposure: { label: "Exposure", dec: 2 },
  contrast: { label: "Contrast" }, highlights: { label: "Highlights" }, shadows: { label: "Shadows" },
  whites: { label: "Whites" }, blacks: { label: "Blacks" },
  texture: { label: "Texture" }, clarity: { label: "Clarity" }, dehaze: { label: "Dehaze" },
  vibrance: { label: "Vibrance" }, saturation: { label: "Saturation" },
  sharpen: { label: "Amount" },
  sharpen_radius: { label: "Radius", dec: 1, active: sharpOn },
  sharpen_detail: { label: "Detail", active: sharpOn },
  sharpen_masking: { label: "Masking", active: sharpOn },
  nr_luminance: { label: "Luminance" },
  nr_lum_detail: { label: "Detail", active: nrLumOn },
  nr_lum_contrast: { label: "Contrast", active: nrLumOn },
  nr_color: { label: "Color" },
  nr_color_detail: { label: "Detail", active: nrColOn },
  nr_color_smoothness: { label: "Smoothness", active: nrColOn },
  vignette: { label: "Amount" },
  vignette_midpoint: { label: "Midpoint", active: vigOn },
  vignette_roundness: { label: "Roundness", active: vigOn },
  vignette_feather: { label: "Feather", active: vigOn },
  vignette_highlights: { label: "Highlights", active: vigHl },
  grain: { label: "Amount" },
  grain_size: { label: "Size", active: grainOn },
  grain_roughness: { label: "Roughness", active: grainOn },
};
const GROUPS = [
  { name: "g13h_wb", text: "WHITE BALANCE", before: "temperature", auto: "auto_wb" },
  { name: "g13h_tone", text: "TONE", before: "exposure", auto: "auto_tone" },
  { name: "g13h_presence", text: "PRESENCE", before: "texture" },
  { name: "g13h_sharp", text: "SHARPENING", before: "sharpen" },
  { name: "g13h_nr", text: "NOISE REDUCTION", before: "nr_luminance" },
  { name: "g13h_vig", text: "VIGNETTE", before: "vignette_style" },
  { name: "g13h_grain", text: "GRAIN", before: "grain" },
  { name: "g13h_end", text: "", before: "cube_name", h: 8 },
];
const HEAD_H = 22;
const AUTO_TIP = {
  auto_wb: () => pick("AUTO: the next run measures the images and fills Temp and Tint.", "AUTO:下次執行時量測畫面並填入色溫與色調。",
    "AUTO:下次执行时测量画面并填入色温与色调。", "AUTO:次回の実行で画像を測定し、色温度と色かぶり補正を入力。"),
  auto_tone: () => pick("AUTO: the next run fills Exposure to Blacks, Vibrance and Saturation.", "AUTO:下次執行時填入曝光到黑色、細節飽和度與飽和度。",
    "AUTO:下次执行时填入曝光到黑色、自然饱和度与饱和度。", "AUTO:次回の実行で露光量〜黒レベル、自然な彩度、彩度を入力。"),
};

function headWidget(node, g) {
  const box = (width) => ({ x1: width - 15, x0: width - 15 - 46, y0: HEAD_H - 18, y1: HEAD_H });
  const w = {
    type: "g13_head", name: g.name, value: null, serialize: false, options: { serialize: false },
    computeSize: (width) => [width, g.h ?? HEAD_H],
    draw(ctx, n, width, y) {
      if (!g.text) return;
      const ta = ctx.textAlign, fs = ctx.fillStyle, ss = ctx.strokeStyle, ft = ctx.font, ga = ctx.globalAlpha, lw = ctx.lineWidth;
      const size = Math.max(8, Math.round((parseFloat(ft) || 12) * 0.8));
      ctx.font = `500 ${size}px ${ft.replace(/^.*?\d+(\.\d+)?px\s*/, "") || "sans-serif"}`;
      ctx.globalAlpha = ga * (on(node) ? 1 : 0.35);
      const cy = y + HEAD_H - 9;
      ctx.fillStyle = globalThis.LiteGraph?.WIDGET_SECONDARY_TEXT_COLOR ?? "#999";
      let x = 25;
      for (const ch of g.text) { ctx.textAlign = "left"; textAtMid(ctx, ch, x, cy, "left"); x += ctx.measureText(ch).width + size * 0.2; }
      if (g.auto) {
        const b = box(width), armed = !!node.widgets?.find((v) => v.name === g.auto)?.value;
        ctx.lineWidth = 1;
        ctx.strokeStyle = armed ? "#00E0C0" : (globalThis.LiteGraph?.WIDGET_OUTLINE_COLOR ?? "#666");
        ctx.strokeRect(b.x0 + 0.5, y + b.y0 + 0.5, b.x1 - b.x0 - 1, b.y1 - b.y0 - 1);
        ctx.fillStyle = armed ? "#00E0C0" : (globalThis.LiteGraph?.WIDGET_TEXT_COLOR ?? "#ddd");
        const label = "AUTO", sp = size * 0.2;
        let tw = 0; for (const ch of label) tw += ctx.measureText(ch).width; tw += sp * (label.length - 1);
        let xx = (b.x0 + b.x1) / 2 - tw / 2;
        for (const ch of label) { textAtMid(ctx, ch, xx, y + (b.y0 + b.y1) / 2, "left"); xx += ctx.measureText(ch).width + sp; }
      }
      Object.assign(ctx, { textAlign: ta, fillStyle: fs, strokeStyle: ss, font: ft, globalAlpha: ga, lineWidth: lw });
    },
    mouse(e, pos, n) {
      if (!g.auto || e.type !== "pointerdown" || !on(node)) return false;
      const b = box(n.size[0]), wy = pos[1] - (this.y ?? 0);
      if (pos[0] < b.x0 || pos[0] > b.x1 || wy < b.y0 || wy > b.y1) return false;
      const a = node.widgets?.find((v) => v.name === g.auto);
      if (!a || linked(node, g.auto)) return true;
      setValue(node, a, !a.value);
      node.setDirtyCanvas?.(true, true);
      node.graph?.change?.();
      return true;
    },
  };
  const made = node.addCustomWidget(w);
  made.serialize = false;
  if (g.auto) setWidgetTip(made, { toString: AUTO_TIP[g.auto] });
  return made;
}

function layoutGrade(node) {
  for (const [name, spec] of Object.entries(GRADE_ROWS)) {
    const w = node.widgets?.find((x) => x.name === name);
    if (w) lrSlider(node, w, { ...spec, active: spec.active || on });
  }
  const st = node.widgets?.find((x) => x.name === "vignette_style");
  if (st) lrCombo(node, st, { label: "Style", active: vigOn });
  for (const name of ["enabled", "cube_name"]) squareShape(node.widgets?.find((x) => x.name === name));
  for (const name of ["auto_wb", "auto_tone"]) {
    const w = node.widgets?.find((x) => x.name === name);
    if (!w) continue;
    w.hidden = true;                            // drawn as the AUTO button of its header; still saved and sent
    w.computeSize = () => [0, -4];
  }
  for (const g of GROUPS) {
    if (node.widgets?.some((x) => x.name === g.name)) continue;
    const h = headWidget(node, g);
    const list = node.widgets;
    list.splice(list.indexOf(h), 1);
    const i = list.findIndex((x) => x.name === g.before);
    list.splice(i < 0 ? list.length : i, 0, h);
  }
}

function layoutWheels(node) {
  lrSlider(node, node.widgets?.find((x) => x.name === "blending"), { label: "Blending", active: on });
  lrSlider(node, node.widgets?.find((x) => x.name === "balance"), { label: "Balance", active: on });
  for (const name of ["enabled", "cube_name"]) squareShape(node.widgets?.find((x) => x.name === name));
}

app.registerExtension({
  name: "GeN13.ColorGrade",

  setup() {
    document.addEventListener("pointerdown", onPointerDown, true);
  },

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!KINDS.has(nodeData?.name)) return;
    const DEF = (DEFS[nodeData.name] = {});
    // numbers, the vignette style (combo) and the Color Wheels zone switches (optional booleans) all count as controls
    for (const [k, spec] of Object.entries({ ...(nodeData.input?.required ?? {}), ...(nodeData.input?.optional ?? {}) })) {
      if (KEEP.has(k)) continue;
      const d = spec?.[1]?.default;
      if (typeof d === "number" || typeof d === "boolean" || (typeof d === "string" && Array.isArray(spec?.[0]))) DEF[k] = d;
    }

    const onCreatedL = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreatedL?.apply(this, arguments);
      if (nodeData.name === NODE_ID) layoutGrade(this); else layoutWheels(this);
      const sz = this.computeSize?.();
      if (sz) this.setSize?.([Math.max(this.size[0], sz[0]), sz[1]]);
      return r;
    };

    const getMenu = nodeType.prototype.getExtraMenuOptions;
    nodeType.prototype.getExtraMenuOptions = function (canvas, options) {
      const r = getMenu?.apply(this, arguments);
      const node = this;
      options.push({
        content: pick("Reset all", "全部重設", "全部重置", "すべてリセット"),
        has_submenu: true,
        submenu: { options: [{
          content: pick("Confirm: reset every control of this node", "確認:這顆的所有欄位回到預設值",
            "确认:这颗的所有栏位回到默认值", "確認:このノードの全項目を既定値に戻す"),
          callback: () => resetAll(node),
        }] },
      });
      return r;
    };

    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output) {
      onExecuted?.apply(this, arguments);
      const a = output?.g13_grade_auto?.[0];
      if (!a || typeof a !== "object") return;
      let wb = false;
      let tone = false;
      for (const [k, v] of Object.entries(a)) {
        if (WB.has(k)) wb = true;
        else tone = true;
        const w = this.widgets?.find((x) => x.name === k);
        if (w && typeof v === "number" && !linked(this, k)) setValue(this, w, v);   // AUTO fills numbers only
      }
      if (wb) { const w = this.widgets?.find((x) => x.name === "auto_wb"); if (w && !linked(this, "auto_wb")) setValue(this, w, false); }
      if (tone) { const w = this.widgets?.find((x) => x.name === "auto_tone"); if (w && !linked(this, "auto_tone")) setValue(this, w, false); }
      this.setDirtyCanvas?.(true, true);
      this.graph?.change?.();
    };
  },
});
