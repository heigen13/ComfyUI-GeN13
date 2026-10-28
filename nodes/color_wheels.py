# -*- coding: utf-8 -*-
"""
Color Wheels
============
色調分離(Lightroom Classic 的 Color Grading 面板):暗部、中間調、亮部、整體四區各有色相、彩度、明度,
加上 Blending、Balance。2026-10-24 以 1054 張 LR 實測圖反推,表格在 web/color_wheels_lr.json(網頁預覽共用)。

LR 的做法(實測得出,本檔照做):
  * 只有逐通道 1D 曲線:ProPhoto RGB(sRGB 曲線編碼)的 R、G、B 各套一條曲線,不跨通道
  * 色相、彩度 -> 每通道量 k = Sat/100 × 六角錐(HSL 色相環的線性斜坡)
  * 暗部、亮部先扣 ProPhoto 亮度(T = k − Y·k),超出範圍三通道一起平移夾回;中間調、整體 T = k
  * 每區一組曲線族 F(v, T):T 相同,哪個通道都是同一條曲線(實測 T 每 0.1 一條,量程外依端點斜率延伸)
  * Lum:中間調、整體與暗部 Lum−、亮部 Lum+ 在同一組曲線族加 T;暗部 Lum+(抬黑)、亮部 Lum−(壓白)另有實測表
  * Blending、Balance:T 空間乘上遮罩比例 r(v)(Blending 5 × Balance 11 網格 × 4 檔 T,中間內插);整體區不受影響
  * 組合:先套暗部、亮部的 Lum 曲線,再把暗部、中間調、亮部的色調換算成整體區的 T 相加,最後套整體區
誤差(0–255):單區灰階多在 0.05–0.3;16 張隨機多區驗證照片區 sRGB 平均 RMS 約 1.3。
"""

import json
import os

import numpy as np
import torch

try:
    from . import color_match_temporal as cm
    from .color_grade import S2P, P2S, _preview_src, CHUNK
except ImportError:        # 單獨測試時
    import color_match_temporal as cm
    from color_grade import S2P, P2S, _preview_src, CHUNK

try:
    import comfy.model_management as mm
except Exception:          # 單獨測試時
    mm = None

_TAB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web", "color_wheels_lr.json")
ZONES = ("shadow", "midtone", "highlight", "global")
_ZK = {"shadow": "sh", "midtone": "mid", "highlight": "hl", "global": "gl"}
FIELDS = [z + "_" + p for z in ZONES for p in ("hue", "sat", "lum")] + ["blending", "balance"]
DEFAULTS = {k: 0.0 for k in FIELDS}
DEFAULTS["blending"] = 50.0

_T = None


def tables():
    """表格 -> numpy(整數表還原成浮點)"""
    global _T
    if _T is not None:
        return _T
    with open(_TAB_PATH, "r", encoding="utf-8") as f:
        J = json.load(f)
    n, nm = J["n"], J["nm"]
    T = {"n": n, "nm": nm, "v": np.linspace(0.0, 1.0, n), "vm": np.linspace(0.0, 1.0, nm),
         "yw": np.array(J["yw"]), "lim": J["lim"], "lumc": J["lumc"],
         "blend": np.array(J["blend"], float), "bal": np.array(J["bal"], float), "z": {}}
    for z, d in J["zones"].items():
        e = {"T": np.array(d["T"]), "F": np.array(d["F"], float) / 65535.0,
             "slo": np.array(d["slo"], float) / 1e4, "shi": np.array(d["shi"], float) / 1e4}
        if "r" in d:
            e["rT"] = np.array(d["rT"])
            e["r"] = np.array(d["r"], float) / 1e3                       # [blend, bal, 4, nm]
        if "sl" in d:
            s = d["sl"]
            e["sl"] = {"L": np.array(s["L"], float), "D": np.array(s["D"], float) / 65535.0,
                       "q50": np.array(s["q50"], float) / 1e3, "q100": np.array(s["q100"], float) / 1e3}
        T["z"][z] = e
    # 整體區曲線族的反查表(T 每 0.005 一格,-3..3)
    tg = np.linspace(-3.0, 3.0, 1201)
    T["tg"] = tg
    T["fg"] = np.stack([_fam(T, "gl", np.full(n, t)) for t in tg])     # [1201, n]
    _T = T
    return T


def _fam(T, z, t):
    """F_z(v, t):t 為每個 v 的 T 值(長度 n);量程內內插曲線族,量程外依端點斜率線性延伸"""
    e = T["z"][z]
    Ts, F = e["T"], e["F"]
    lo, hi = Ts[0], Ts[-1]
    tin = np.clip(t, lo, hi)
    i = np.clip(np.searchsorted(Ts, tin) - 1, 0, len(Ts) - 2)
    w = (tin - Ts[i]) / (Ts[i + 1] - Ts[i])
    j = np.arange(len(t))
    out = F[i, j] * (1 - w) + F[i + 1, j] * w
    return out + np.where(t > hi, (t - hi) * e["shi"], 0.0) + np.where(t < lo, (t - lo) * e["slo"], 0.0)


def _hexk(h):
    """色相 -> 三通道量(HSL 六角錐,R 0°、G 120°、B 240°;±60° 內滿值、±90° 為 0)"""
    out = np.zeros(3)
    for c, c0 in enumerate((0.0, 120.0, 240.0)):
        d = abs(((h - c0 + 180.0) % 360.0) - 180.0)
        out[c] = min(1.0, max(-1.0, (90.0 - d) / 30.0))
    return out


def _zone_t(T, z, hue, sat):
    k = _hexk(hue) * sat / 100.0
    if z in ("sh", "hl"):
        t = k - float(T["yw"] @ k)
        lo, hi = T["lim"][z]
        if t.max() > hi:
            t = t - (t.max() - hi)
        if t.min() < lo:
            t = t + (lo - t.min())
        return t
    return k


def _grid(G, T, b, ba):
    """Blending × Balance 網格雙線性內插"""
    bi = np.interp(b, T["blend"], np.arange(len(T["blend"])))
    ai = np.interp(ba, T["bal"], np.arange(len(T["bal"])))
    b0 = int(min(np.floor(bi), len(T["blend"]) - 2))
    a0 = int(min(np.floor(ai), len(T["bal"]) - 2))
    tb, ta = bi - b0, ai - a0
    return (G[b0, a0] * (1 - tb) * (1 - ta) + G[b0 + 1, a0] * tb * (1 - ta)
            + G[b0, a0 + 1] * (1 - tb) * ta + G[b0 + 1, a0 + 1] * tb * ta)


def _up(T, a):
    """遮罩格(nm 點)-> 曲線格(n 點)"""
    return np.interp(T["v"], T["vm"], a)


def _zone_curves(T, z, t, b, ba):
    """一區的三條曲線 [3, n](編碼值 -> 編碼值)"""
    n = T["n"]
    if z == "gl":
        return np.stack([_fam(T, z, np.full(n, t[c])) for c in range(3)])
    e = T["z"][z]
    G = _grid(e["r"], T, b, ba)                                         # [4, nm]
    rT = e["rT"]
    out = []
    for c in range(3):
        tc = float(np.clip(t[c], rT[0], rT[-1]))
        i = min(max(int(np.searchsorted(rT, tc)) - 1, 0), len(rT) - 2)
        w = (tc - rT[i]) / (rT[i + 1] - rT[i])
        r = _up(T, G[i] * (1 - w) + G[i + 1] * w)
        out.append(_fam(T, z, t[c] * r))
    return np.stack(out)


def _special(T, z, L, b, ba):
    """暗部 Lum+(抬黑)、亮部 Lum−(壓白)的差值曲線"""
    s = T["z"][z]["sl"]
    a = abs(L)
    Ls, D = s["L"], s["D"]
    i = min(max(int(np.searchsorted(Ls, a)) - 1, 0), len(Ls) - 2)
    w = (a - Ls[i]) / (Ls[i + 1] - Ls[i])
    d = D[i] * (1 - w) + D[i + 1] * w
    u = min(1.0, max(0.0, (a - 50.0) / 50.0))
    q = _grid(s["q50"], T, b, ba) * (1 - u) + _grid(s["q100"], T, b, ba) * u
    return d * _up(T, q)


def _compose(a, b, v):
    """b(a(v)),逐通道"""
    return np.stack([np.interp(a[c], v, b[c]) for c in range(3)])


def _inv_gl(T, c):
    """整體區曲線族的反查:每個 v 找 T 使 F_gl(v, T) = c"""
    fg, tg = T["fg"], T["tg"]
    out = np.zeros(len(c))
    for j in range(len(c)):
        col = fg[:, j]
        if col[450] - col[350] < 3e-4:        # 這個亮度曲線族幾乎不動(兩端 0、1 附近):不算
            continue
        out[j] = np.interp(c[j], col, tg)
    return out


def normalize(values):
    """欄位 -> 數值;某區的眼睛關閉(<區>_on 為 False)時,該區彩度與明度當 0(數值本身不動)"""
    p = {}
    for k in FIELDS:
        v = values.get(k, DEFAULTS[k])
        v = DEFAULTS[k] if v is None else float(v)
        if k.endswith("_hue"):
            v = v % 360.0
        elif k.endswith("_sat"):
            v = max(0.0, min(100.0, v))
        elif k == "blending":
            v = max(0.0, min(100.0, v))
        else:
            v = max(-100.0, min(100.0, v))
        p[k] = v
    for z in ZONES:
        if values.get(z + "_on", True) is False:
            p[z + "_sat"] = 0.0
            p[z + "_lum"] = 0.0
    return p


def is_identity(p):
    return all(p[z + "_sat"] == 0.0 and p[z + "_lum"] == 0.0 for z in ZONES)


def curves(values):
    """欄位 -> 三條 n 點曲線 [3, n](ProPhoto 編碼值 0..1 -> 0..1)"""
    T = tables()
    p = normalize(values)
    v = T["v"]
    ident = np.stack([v, v, v])
    if is_identity(p):
        return ident
    b, ba = p["blending"], p["balance"]
    pre, fam = [], []
    for zn in ("shadow", "midtone", "highlight"):
        z = _ZK[zn]
        h, s, L = p[zn + "_hue"], p[zn + "_sat"], p[zn + "_lum"]
        t = _zone_t(T, z, h, s)
        if z in ("sh", "hl") and L:
            fam.append(_zone_curves(T, z, t, b, ba))
            if (z == "sh" and L > 0) or (z == "hl" and L < 0):
                pre.append(ident + _special(T, z, L, b, ba)[None, :])
            else:
                pre.append(_zone_curves(T, z, np.full(3, T["lumc"][z] * L / 100.0), b, ba))
        else:
            if L:
                t = t + T["lumc"][z] * L / 100.0
            fam.append(_zone_curves(T, z, t, b, ba))
    out = ident
    for c in pre:
        out = _compose(out, c, v)
    tot = np.zeros((3, T["n"]))
    for C in fam:
        for c in range(3):
            tot[c] += _inv_gl(T, C[c])
    out = _compose(out, np.stack([_fam(T, "gl", tot[c]) for c in range(3)]), v)
    zg = _zone_t(T, "gl", p["global_hue"], p["global_sat"]) + T["lumc"]["gl"] * p["global_lum"] / 100.0
    out = _compose(out, _zone_curves(T, "gl", zg, b, ba), v)
    return np.clip(out, 0.0, 1.0)


def apply_rgb(x, lut):
    """x [...,3] sRGB 編碼 0..1(張量)-> 同形狀;lut [3, n] numpy"""
    L = torch.as_tensor(lut, dtype=x.dtype, device=x.device)
    n = L.shape[1] - 1
    p = (cm._lin(x.clamp(0, 1)) @ S2P.to(x.device, x.dtype).T).clamp(0, 1)
    e = cm._enc(p)
    t = e.clamp(0, 1) * n
    i = t.floor().clamp(max=n - 1).long()
    f = t - i
    ch = []
    for c in range(3):
        lc = L[c]
        ch.append(lc[i[..., c]] * (1 - f[..., c]) + lc[i[..., c] + 1] * f[..., c])
    q = cm._lin(torch.stack(ch, dim=-1).clamp(0, 1))
    return cm._enc((q @ P2S.to(x.device, x.dtype).T).clamp(0, 1)).clamp(0, 1)


def wheels(images, values, cube_name="", device=None):
    """images [B,H,W,3 或 4] -> (結果, cube 路徑)"""
    if device is None:
        device = mm.get_torch_device() if mm else torch.device("cpu")
    p = normalize(values)
    lut = curves(p)
    if is_identity(p):
        out = images
    else:
        img = images[..., :3]
        out = torch.empty(img.shape, dtype=torch.float32, device="cpu")
        for i in range(0, img.shape[0], CHUNK):
            out[i:i + CHUNK] = apply_rgb(img[i:i + CHUNK].to(device, torch.float32), lut).cpu()
            if mm is not None:
                mm.throw_exception_if_processing_interrupted()
        if images.shape[-1] == 4:
            out = torch.cat([out, images[..., 3:].cpu().float()], dim=-1)
    cube_path = ""
    name = cm._cube_name(cube_name)
    if name:
        cube_path = os.path.join(cm.lut_dir(), name + ".cube")
        cm._write_cube_fn(cube_path, name, lambda grid: apply_rgb(grid, lut), device)
        print("[Color Wheels] LUT saved: %s" % cube_path)
    return out, cube_path


def _f(default, lo, hi, step, tip):
    return ("FLOAT", {"default": default, "min": lo, "max": hi, "step": step, "tooltip": tip})


_ZTXT = {"shadow": "shadows", "midtone": "midtones", "highlight": "highlights", "global": "the whole image"}


class ColorWheels:
    @classmethod
    def INPUT_TYPES(cls):
        req = {
            "images": ("IMAGE", {
                "tooltip": "Images: a still image or video frames; every frame gets the same adjustment."}),
            "enabled": ("BOOLEAN", {                           # 開關固定放最上面,之後新增欄位一律加在最下面
                "default": True, "label_on": "ACTIVE", "label_off": "BYPASS",
                "tooltip": "Enabled: BYPASS outputs the images unchanged."}),
        }
        for z in ZONES:
            w = _ZTXT[z]
            req[z + "_hue"] = _f(0.0, 0.0, 360.0, 1.0,
                                 "%s hue: tint color for %s in degrees; 0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta." % (z.capitalize(), w))
            req[z + "_sat"] = _f(0.0, 0.0, 100.0, 1.0,
                                 "%s saturation: strength of the tint on %s; higher values tint more. 0 is off." % (z.capitalize(), w))
            req[z + "_lum"] = _f(0.0, -100.0, 100.0, 1.0,
                                 "%s luminance: brightness of %s; positive values lighten, negative values darken; 0 is unchanged." % (z.capitalize(), w))
        req["blending"] = _f(50.0, 0.0, 100.0, 1.0,
                             "Blending: overlap between shadows, midtones and highlights; higher values give softer, wider zones.")
        req["balance"] = _f(0.0, -100.0, 100.0, 1.0,
                            "Balance: negative values widen the shadow zone, positive values widen the highlight zone; 0 is even.")
        req["cube_name"] = ("STRING", {
            "default": "",
            "tooltip": "LUT name: leave empty to skip. Saves a .cube of this grade, the same as Color Match."})
        opt = {}                                               # 2026-10-25 新增:每區的眼睛(色輪下方),放最後、選填,舊工作流不用重匯
        for z in ZONES:
            opt[z + "_on"] = ("BOOLEAN", {
                "default": True,
                "tooltip": "%s on: the eye under the wheel; off skips this zone in the output, its values are kept." % z.capitalize()})
        return {"required": req, "optional": opt, "hidden": {"unique_id": "UNIQUE_ID", "extra_pnginfo": "EXTRA_PNGINFO"}}

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("images",)
    FUNCTION = "run"
    CATEGORY = "GeN13/color"
    DESCRIPTION = "Color grading wheels calibrated against Lightroom Classic (Color Grading panel): shadows, midtones, highlights and global, each with hue, saturation and luminance, plus blending and balance. Fixed values are applied to every frame, so video does not flicker. Drag on a wheel to pick the color (the outer dot turns the hue only), the slider below sets luminance, the eye turns a zone off. Alt + click or double-click a wheel to reset it; right-click > Reset all resets every control. PREVIEW opens a live preview window after the node has run once; chained with Color Grade it shares one window (a node whose output also feeds something else counts as the end of its chain)."

    def run(self, images, enabled, cube_name="", unique_id=None, extra_pnginfo=None, **values):
        ui = {}
        src = _preview_src(images, unique_id, extra_pnginfo)   # 預覽視窗用的原圖(BYPASS 也送)
        if src:
            ui["g13_grade_src"] = [src]
        if not enabled:
            return {"ui": ui, "result": (images,)}
        out, _ = wheels(images, values, cube_name)
        return {"ui": ui, "result": (out,)}


NODE_CLASS_MAPPINGS = {"ColorWheelsGeN13": ColorWheels}
NODE_DISPLAY_NAME_MAPPINGS = {"ColorWheelsGeN13": "Color Wheels (GeN13)"}
