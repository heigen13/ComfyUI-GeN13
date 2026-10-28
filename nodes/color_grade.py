# -*- coding: utf-8 -*-
"""
Color Grade
===========
手動後製調色:欄位與力道對齊 Lightroom Classic(2026-10-24 以 71 張校準圖實測 LR 15.4 處理版本反推)。
三顆分工:Color Match Temporal 跟參考圖一樣(自動量測)、Degrease 皮膚專用、Color Grade 人手動調的後製。

LR 的做法(實測得出,本檔照做):
  * 所有色調運算都在 ProPhoto RGB(D50)、以 sRGB 曲線編碼的空間裡,R/G/B 各自套曲線(不是 sRGB、也不是只動亮度)
  * temperature / tint / exposure 在 LR 的「場景線性」空間:先用實測的換算表 g(把編碼值換成曝光級數)展開,
    白平衡為 Bradford LMS 三個增益、exposure 為整體加減級數,再換回編碼值——所以 exposure 高光會平滑壓縮、不會硬切
  * contrast / whites / blacks:實測的曲線(±50、±100 四條,中間值以二次插值)
  * highlights / shadows / texture / clarity / dehaze:局部運算,LR 的濾波器不公開,
    以實測資料擬合的局部模型(大區塊亮度 B 的色調 + 細節調制 + 四個細頻帶)
  * saturation:ProPhoto 線性空間對亮度軸等比例縮放彩度(倍數 = 1 + 數值,實測吻合)
  * vibrance:編碼值對三通道平均等比例縮放(實測倍數表)
  * vignette(2026-10-26 LR 15.6 實測 cg7–cg9):
      - 形狀:roundness ≥ 0 為隨畫面比例的橢圓 → 正圓(比例指數 = roundness/100);roundness < 0 為圓角矩形,
        圓角半徑 = 長邊一半 ×(1 + 0.009 × roundness),超過短邊一半時夾在短邊(實測誤差 < 0.001)
      - midpoint / feather:7×7 實測網格,把距離換成「預設設定下的等效半徑」再查色調表
      - 色調表:樣式 × 強度 25/50/75/100 × 亮部保護 0–100(半徑 × 輸入亮度),強度之間 Catmull-Rom 插值
      - 亮部優先 / 色彩優先:ProPhoto 編碼值上的保色相曲線(最大、最小通道查表,中間通道線性內插,同 ACR);
        LR 15.6 兩種樣式實測結果完全相同。繪畫疊加:sRGB 各通道各自查表
  * sharpen:Detail 為 LR 的 0–100;實測每組 detail × amount 的頻率響應(半徑另以比值修正),
    以 6 個高斯頻帶組出,再以 tanh 軟上限壓大幅度細節(LR 的光暈抑制);只動亮度
  * grain:size × roughness 5×5 實測網格,每格一個 9×9 核(由實測自相關做頻譜分解,二階統計與 LR 一致);
    1024 px 基準,解析度不同時 size 越大顆粒跟著放大越多(實測 2048 px)
  * noise reduction:LR 不公開,以實測擬合的 6 層邊緣感知多尺度濾波(明亮度、顏色各一組),處理順序最先
表格在 web/color_grade_lr.json(網頁預覽與本檔共用同一份)。
欄位順序 = Lightroom 面板由上而下(Basic → Detail → Effects),欄位一律以 0 為不動。
"""

import glob
import json
import math
import os
import re
import uuid

import numpy as np
import torch
import torch.nn.functional as F

try:
    from . import color_match_temporal as cm
except ImportError:        # 單獨測試時
    import color_match_temporal as cm

try:
    import comfy.model_management as mm
except Exception:          # 單獨測試時
    mm = None

CHUNK = 8                  # 每批送進 GPU 的影格數
EV_RANGE = 5.0             # exposure 欄位範圍 ±5 EV(同 Lightroom)

# sharpen / vignette / grain(LR Detail、Effects 面板實測)
MASK_EDGE = 0.08           # sharpen masking 100:邊緣強度到這個值以上才銳利化
VIG_STYLES = ("Highlight Priority", "Color Priority", "Paint Overlay")   # LR 暈影樣式(名稱照 LR)
GF_SIDE = 512              # 局部運算求大區塊亮度的縮圖短邊

_TAB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web", "color_grade_lr.json")
_T = None


def tables():
    global _T
    if _T is None:
        with open(_TAB_PATH, "r", encoding="utf-8") as f:
            _T = json.load(f)
    return _T


# ─────────────────────────────────────────────────────────────
# 色彩空間
# ─────────────────────────────────────────────────────────────
_M_S2X = torch.tensor([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]], dtype=torch.float64)
_BRAD = torch.tensor([[1.0478112, 0.0228866, -0.0501270], [0.0295424, 0.9904844, -0.0170491], [-0.0092345, 0.0150436, 0.7521316]], dtype=torch.float64)
_PP2X = torch.tensor([[0.7976749, 0.1351917, 0.0313534], [0.2880402, 0.7118741, 0.0000857], [0.0, 0.0, 0.8252100]], dtype=torch.float64)
S2P = torch.linalg.inv(_PP2X) @ _BRAD @ _M_S2X          # 線性 sRGB(D65) → 線性 ProPhoto(D50)
P2S = torch.linalg.inv(S2P)
_BRADM = torch.tensor([[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]], dtype=torch.float64)
LMS_A = _BRADM @ _PP2X                                   # ProPhoto → Bradford LMS(白平衡增益在這裡乘)
LMS_Ai = torch.linalg.inv(LMS_A)
YW_PP = (0.2880402, 0.7118741, 0.0000857)                # ProPhoto 的 Y
LUMA = (0.2126, 0.7152, 0.0722)

_lin = cm._lin
_enc = cm._enc


def _mat(x, M):
    return x @ M.to(x.device, x.dtype).T


def _luma(x):
    return x[..., 0] * LUMA[0] + x[..., 1] * LUMA[1] + x[..., 2] * LUMA[2]


def _interp1(x, table):
    """x 張量 0..1,table 一維等距表"""
    n = table.shape[0] - 1
    t = x.clamp(0, 1) * n
    i = t.floor().clamp(max=n - 1).long()
    f = t - i
    return table[i] * (1 - f) + table[i + 1] * f


def _ginv(gt, v):
    """單調表 gt 的反函數(0..1)"""
    n = gt.shape[0] - 1
    idx = torch.searchsorted(gt.contiguous(), v.contiguous().clamp(float(gt[0]), float(gt[-1]))).clamp(1, n)
    g0, g1 = gt[idx - 1], gt[idx]
    f = ((v - g0) / (g1 - g0).clamp(min=1e-9)).clamp(0, 1)
    return ((idx - 1).to(v.dtype) + f) / n


def _qinterp(a50, a100, s):
    """二次插值通過 (0,0)、(±0.5, a50)、(±1, a100);s 已取絕對值"""
    a50 = np.asarray(a50, dtype=np.float64)
    a100 = np.asarray(a100, dtype=np.float64)
    return (4 * a50 - a100) * s + (2 * a100 - 4 * a50) * s * s


def _pick(key, s):
    T = tables()
    sg = "p" if s > 0 else "m"
    return _qinterp(T["%s_%s050" % (key, sg)], T["%s_%s100" % (key, sg)], abs(s))


# ─────────────────────────────────────────────────────────────
# 局部運算
# ─────────────────────────────────────────────────────────────
KN = 11
FINE = (0.6, 1.2, 2.4, 4.8)


def _guided(p, r_frac, eps, side=GF_SIDE):
    """p [B,H,W] -> 邊緣保留的大區塊(fast guided filter,自導向)"""
    b, h, w = p.shape
    s = min(1.0, side / max(1, min(h, w)))
    t = p.unsqueeze(1)
    size = (max(1, round(h * s)), max(1, round(w * s)))
    ps = F.interpolate(t, size=size, mode="area") if s < 1.0 else t
    r = max(1, int(round(min(size) * r_frac)))

    def box(v):                                         # 可分離方框平均(大半徑也快)
        v = F.avg_pool2d(F.pad(v, (r, r, 0, 0), mode="replicate"), (1, 2 * r + 1), stride=1)
        return F.avg_pool2d(F.pad(v, (0, 0, r, r), mode="replicate"), (2 * r + 1, 1), stride=1)

    mp = box(ps)
    var = (box(ps * ps) - mp * mp).clamp(min=0.0)
    a = var / (var + eps)
    bb = mp - a * mp
    a, bb = box(a), box(bb)
    if s < 1.0:
        a = F.interpolate(a, size=(h, w), mode="bilinear", align_corners=False)
        bb = F.interpolate(bb, size=(h, w), mode="bilinear", align_corners=False)
    return (a * t + bb).squeeze(1)


def _gauss(p, sigma):
    """p [B,H,W] -> 高斯模糊(可分離,邊緣複製,截斷 4σ)"""
    r = max(1, int(4.0 * sigma + 0.5))
    k = torch.exp(-0.5 * (torch.arange(-r, r + 1, dtype=p.dtype, device=p.device) / sigma) ** 2)
    k = k / k.sum()
    t = F.pad(p.unsqueeze(1), (r, r, r, r), mode="replicate")
    t = F.conv2d(t, k.view(1, 1, 1, -1))
    t = F.conv2d(t, k.view(1, 1, -1, 1))
    return t.squeeze(1)


def _local(E, key, v, scale):
    """E [B,H,W,3] ProPhoto 編碼值;以實測擬合的係數做局部運算(三通道同一組係數)"""
    lf = tables()["local"][key]
    sg = "p" if v > 0 else "m"
    c = torch.tensor(_qinterp(lf["c_" + sg + "050"], lf["c_" + sg + "100"], abs(v)), dtype=E.dtype, device=E.device)
    Y = _luma(E)
    B = _guided(Y.clamp(0, 1), lf["r"], lf["eps"]).clamp(0, 1)
    kn = torch.linspace(0, 1, KN, device=E.device, dtype=E.dtype)
    H = (1 - (B[..., None] - kn).abs() * (KN - 1)).clamp(min=0)
    tone = H @ c[:KN]
    det = H @ c[KN:2 * KN]
    out = []
    for ch in range(3):
        e = E[..., ch]
        gs = [e] + [_gauss(e, s * scale) for s in FINE]
        fine = torch.stack([gs[i] - gs[i + 1] for i in range(len(FINE))], -1) @ c[2 * KN:]
        out.append(e + tone + det * (e - B) + fine)
    return torch.stack(out, -1).clamp(0, 1)


# ─────────────────────────────────────────────────────────────
# noise reduction(LR Detail 面板 Noise Reduction,2026-10-26 以 238 張校準圖擬合)
#   LR 的降噪不公開;實測行為是「邊緣保護的多尺度濾波」:雜訊低於門檻幾乎全清、高於門檻保留,
#   細條紋與邊緣不被抹掉。本檔以 6 層 à trous 邊緣感知濾波(5×5 B3 樣條、間距 1~32 px、
#   超高斯範圍權重)重現,每層再依強度保留一部分細節。明亮度在 sRGB 編碼亮度上做(暗部門檻較大,
#   依實測亮度表),顏色在色度向量(各通道 − 亮度)上做。參數表在 color_grade_lr.json 的 "nr",
#   前端 g13_grade_gl.js 用同一份表、同一套公式。
# ─────────────────────────────────────────────────────────────
NR_FIELDS = ("nr_luminance", "nr_lum_detail", "nr_lum_contrast", "nr_color", "nr_color_detail", "nr_color_smoothness")
NR_DEFAULT = {"nr_luminance": 0.0, "nr_lum_detail": 50.0, "nr_lum_contrast": 0.0,
              "nr_color": 0.0, "nr_color_detail": 50.0, "nr_color_smoothness": 50.0}
_B3 = (1.0 / 16, 4.0 / 16, 6.0 / 16, 4.0 / 16, 1.0 / 16)


def _tab(xs, ys, v):
    return float(np.interp(v, xs, ys))


def nr_params(prm):
    """欄位(0..100)-> 每層的範圍門檻 sr 與保留比例 k;強度 0 回傳 None。前端 nrParams() 同一套"""
    T = tables()["nr"]
    out = {}
    for key, strength, det, third in (("lum", prm["nr_luminance"], prm["nr_lum_detail"], prm["nr_lum_contrast"]),
                                      ("col", prm["nr_color"], prm["nr_color_detail"], prm["nr_color_smoothness"])):
        t = T[key]
        if strength <= 0.0:
            out[key] = None
            continue
        s = max(strength, t["S"][0])
        lsr = _tab(t["S"], t["lsr"], s) + _tab(t["D"], t["dlsr"], det)
        qq = _tab(t["S"], t["qq"], s) + _tab(t["X"], t["dqq"], third)
        ka = _tab(t["S"], t["ka"], s) + _tab(t["D"], t["dka"], det)
        kb = _tab(t["S"], t["kb"], s) + _tab(t["X"], t["dkb"], third)
        fade = min(1.0, strength / t["S"][0])                 # 低於第一個實測點:往「不動」線性收
        sr0, q = math.exp(lsr), t["qmax"] / (1.0 + math.exp(-qq))
        ks = [1.0 - (1.0 - 1.0 / (1.0 + math.exp(-(ka + kb * l)))) * fade for l in range(T["levels"])]
        out[key] = {"sr": [sr0 * q ** l for l in range(T["levels"])], "k": ks, "pw": t["pw"]}
    out["b"] = T["lum"]["b"]
    return out


def _mirror(n, d, device):
    """鏡射索引(-d..n-1+d),同前端 shader 的 mirror()"""
    i = torch.arange(-d, n + d, device=device)
    period = 2 * max(n - 1, 1)
    i = torch.remainder(i, period)
    return torch.where(i >= n, period - i, i)


def _eaw(c, d, sr, pw, bs=None):
    """c [B,C,H,W];5×5 間距 d 的邊緣感知平均;範圍距離 = 通道向量長度;bs 為逐像素門檻倍率"""
    b, ch, h, w = c.shape
    iy, ix = _mirror(h, 2 * d, c.device), _mirror(w, 2 * d, c.device)
    cp = c.index_select(2, iy).index_select(3, ix)
    srm = sr if bs is None else sr * bs
    num = torch.zeros_like(c)
    den = torch.zeros_like(c[:, :1])
    for j in range(5):
        for i in range(5):
            s = cp[:, :, j * d:j * d + h, i * d:i * d + w]
            dist = ((s - c) ** 2).sum(1, keepdim=True).add(1e-12).sqrt()
            wt = _B3[j] * _B3[i] * torch.exp(-(dist / srm + 1e-6) ** pw)
            num += wt * s
            den += wt
    return num / den


def _brightness_scale(L, btab):
    """亮度(9×9 平均)-> 明亮度門檻倍率(實測表,7 點線性內插)"""
    b, _, h, w = L.shape
    iy, ix = _mirror(h, 4, L.device), _mirror(w, 4, L.device)
    Bm = F.avg_pool2d(L.index_select(2, iy).index_select(3, ix), 9, stride=1).clamp(0.002, 1.0)
    kn = torch.tensor(btab, dtype=L.dtype, device=L.device)
    n = kn.shape[0] - 1
    t = Bm * n
    i0 = t.floor().clamp(0, n - 1).long()
    f = t - i0
    return torch.exp(kn[i0] * (1 - f) + kn[i0 + 1] * f)


def _multi(c, P, bs=None):
    cur, acc = c, 0.0
    for l, (sr, k) in enumerate(zip(P["sr"], P["k"])):
        nxt = _eaw(cur, 2 ** l, sr, P["pw"], bs)
        acc = acc + k * (cur - nxt)
        cur = nxt
    return cur + acc


def noise_reduction(x, prm):
    """x [B,H,W,3] sRGB 編碼 0..1 -> 降噪後(同空間)"""
    P = nr_params(prm)
    if P["lum"] is None and P["col"] is None:
        return x
    return torch.cat([_nr_one(x[j:j + 1], P) for j in range(x.shape[0])], 0)   # 逐格做,高解析度也不爆記憶體


def _nr_one(x, P):
    t = x.permute(0, 3, 1, 2)
    Lw = torch.tensor(LUMA, dtype=t.dtype, device=t.device).view(1, 3, 1, 1)
    L = (t * Lw).sum(1, keepdim=True)
    if P["lum"] is not None:                                   # 明亮度:只動亮度,色度不變
        L2 = _multi(L, P["lum"], _brightness_scale(L, P["b"]))
        t = t + (L2 - L)
        L = L2
    if P["col"] is not None:                                   # 顏色:只動色度,亮度不變
        c = t - L
        t = L + _multi(c, P["col"])
    return t.clamp(0, 1).permute(0, 2, 3, 1)


# ─────────────────────────────────────────────────────────────
# 主流程
# ─────────────────────────────────────────────────────────────
def grade_rgb(x, prm, local=True):
    """x: [...,3] sRGB 0..1(local=True 時須為 [B,H,W,3]);prm: normalize() 的結果。
    local=False 為 LUT 用的全域版本:highlights、shadows、texture、clarity、dehaze、sharpen、vignette、grain 不做。"""
    T = tables()
    dev, dt = x.device, x.dtype
    scale = max(1.0, min(x.shape[-3], x.shape[-2]) / 1024.0) if local else 1.0

    if local and (prm["nr_luminance"] > 0.0 or prm["nr_color"] > 0.0):   # 0. noise reduction(LR 的處理順序:降噪最先,在所有色調運算之前)
        x = noise_reduction(x.clamp(0, 1), prm)
    P = _mat(_lin(x.clamp(0, 1)), S2P).clamp(min=0)
    E = _enc(P.clamp(0, 1))

    # 1-2. temperature / tint / exposure:LR 的場景線性空間
    temp, tint, ev = prm["temperature"], prm["tint"], prm["exposure"]
    if temp != 0.0 or tint != 0.0 or ev != 0.0:
        gt = torch.tensor(T["g"], dtype=dt, device=dev)
        s = torch.exp2(_interp1(E, gt))
        if temp != 0.0 or tint != 0.0:
            k = np.zeros(3)
            for key, v in (("temperature", temp), ("tint", tint)):
                if v != 0.0:
                    sg = "p" if v > 0 else "m"
                    k += _qinterp(T["wb"]["%s_%s050" % (key, sg)], T["wb"]["%s_%s100" % (key, sg)], abs(v))
            M = LMS_Ai @ torch.diag(torch.exp2(torch.tensor(k, dtype=torch.float64))) @ LMS_A
            s = _mat(s, M)
        if ev != 0.0:
            s = s * (2.0 ** ev)
        E = _ginv(gt, torch.log2(s.clamp(min=1e-12)))

    def curve(E, key):
        v = prm[key]
        if v == 0.0:
            return E
        d = torch.tensor(_pick(key, v), dtype=dt, device=dev)
        return (E + _interp1(E, d)).clamp(0, 1)

    E = curve(E, "contrast")                                   # 3. contrast
    if local:                                                  # 4. highlights / shadows
        for key in ("highlights", "shadows"):
            if prm[key] != 0.0:
                E = _local(E, key, prm[key], scale)
    E = curve(E, "whites")                                     # 5. whites / blacks
    E = curve(E, "blacks")
    if local:                                                  # 6. texture / clarity / dehaze
        for key in ("texture", "clarity", "dehaze"):
            if prm[key] != 0.0:
                E = _local(E, key, prm[key], scale)

    vib = prm["vibrance"]                                      # 7. vibrance / saturation
    if vib != 0.0:
        kv = T["vib"]
        k = 1.0 + float(np.interp(vib, [-1, -0.5, 0, 0.5, 1], [kv["m100"] - 1, kv["m050"] - 1, 0, kv["p050"] - 1, kv["p100"] - 1]))
        m = E.mean(-1, keepdim=True)
        E = (m + (E - m) * k).clamp(0, 1)
    P = _lin(E)
    if prm["saturation"] != 0.0:
        Y = P[..., 0:1] * YW_PP[0] + P[..., 1:2] * YW_PP[1] + P[..., 2:3] * YW_PP[2]
        P = (Y + (P - Y) * (1.0 + prm["saturation"])).clamp(min=0)
    lin = _mat(P, P2S).clamp(0, 1)
    lin = torch.where(lin > 0.9999, torch.ones_like(lin), torch.where(lin < 1e-7, torch.zeros_like(lin), lin))   # 色彩空間往返的誤差:純白純黑回到 1 / 0

    if local and prm["sharpen"] > 0.0:                         # 8. sharpen(Detail 面板)
        lin = _sharpen(lin, prm)
    out = _enc(lin).clamp(0, 1)
    if local and prm["vignette"] != 0.0:                       # 9. vignette
        out = _vignette(out, prm)
    if local and prm["grain"] > 0.0:                           # 10. grain
        out = _enc(_grain(_lin(out), prm, prm.get("_f0", 0))).clamp(0, 1)
    return out


def _apply_luma(lin, y_old, y_new):
    ratio = y_new / y_old.clamp(min=1e-7)
    out = torch.where((y_old > 1e-7).unsqueeze(-1), lin * ratio.unsqueeze(-1), y_new.unsqueeze(-1).expand_as(lin))
    yl = y_new.clamp(0.0, 1.0).unsqueeze(-1)
    m = out.amax(dim=-1, keepdim=True)
    return torch.where(m > 1.0, yl + (out - yl) * (1.0 - yl) / (m - yl).clamp(min=1e-6), out)


def _smoothstep(x, lo, hi):
    t = ((x - lo) / max(hi - lo, 1e-6)).clamp(0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# ── sharpen(Detail 面板;Detail 0–100 照 LR)──────────────────────────────
def _lerp_grid(xs, x):
    """xs 遞增節點;回傳 (i, t),x 夾在範圍內"""
    x = min(max(float(x), xs[0]), xs[-1])
    i = 0
    while i < len(xs) - 2 and x > xs[i + 1]:
        i += 1
    return i, (x - xs[i]) / (xs[i + 1] - xs[i])


def sharp_params(detail, amount, radius):
    """detail 0–100、amount 0–150、radius 0.5–3 → (6 個頻帶權重, 軟上限 L)。
    實測頻率響應:r=1 時 detail × amount 網格雙線性插值,半徑以 detail 0/50/100 的比值曲線修正,
    再以嶺迴歸把響應配到 6 個高斯頻帶(網頁預覽用同一套算法)"""
    S = tables()["sharp"]
    Fq = np.asarray(S["F"])
    i, t = _lerp_grid(S["D"], detail)
    j, u = _lerp_grid(S["A"], amount)
    Hg, Lg = np.asarray(S["H"]), np.asarray(S["L"])
    H = Hg[i, j] * (1 - t) * (1 - u) + Hg[i + 1, j] * t * (1 - u) + Hg[i, j + 1] * (1 - t) * u + Hg[i + 1, j + 1] * t * u
    L = Lg[i, j] * (1 - t) * (1 - u) + Lg[i + 1, j] * t * (1 - u) + Lg[i, j + 1] * (1 - t) * u + Lg[i + 1, j + 1] * t * u
    k, v = _lerp_grid(S["QD"], detail)
    m, s = _lerp_grid([math.log(r) for r in S["QR"]], math.log(radius))
    Qg, QLg = np.asarray(S["Q"]), np.asarray(S["QL"])
    Q = Qg[k, m] * (1 - v) * (1 - s) + Qg[k + 1, m] * v * (1 - s) + Qg[k, m + 1] * (1 - v) * s + Qg[k + 1, m + 1] * v * s
    QL = QLg[k, m] * (1 - v) * (1 - s) + QLg[k + 1, m] * v * (1 - s) + QLg[k, m + 1] * (1 - v) * s + QLg[k + 1, m + 1] * v * s
    target = (H - 1.0) * Q
    sc = S["scales"]
    g = [np.ones_like(Fq) if c == 0 else np.exp(-2.0 * (math.pi * Fq * c * radius) ** 2) for c in sc]
    A = np.stack([g[q] - g[q + 1] for q in range(len(sc) - 1)], 1)
    w = np.linalg.solve(A.T @ A + S["ridge"] * np.eye(A.shape[1]), A.T @ target)
    return w, float(L * QL)


def _sharpen(lin, prm):
    """只作用在亮度(sRGB 編碼值):頻帶組合 + tanh 軟上限 + 邊緣遮罩;色彩跟著亮度等比例走"""
    amount, radius = prm["sharpen"] * 100.0, prm["sharpen_radius"]
    w, L = sharp_params(prm["sharpen_detail"] * 100.0, amount, radius)
    sc = tables()["sharp"]["scales"]
    y = _luma(lin)
    p = _enc(y)
    g = [p] + [_gauss(p, c * radius) for c in sc[1:]]
    h = sum(float(w[q]) * (g[q] - g[q + 1]) for q in range(len(w)))
    masking = prm["sharpen_masking"]
    if masking > 0.0:
        blur = g[sc.index(1.0)]
        gy = F.pad(blur[:, 1:, :] - blur[:, :-1, :], (0, 0, 0, 1))
        gx = F.pad(blur[:, :, 1:] - blur[:, :, :-1], (0, 1, 0, 0))
        edge = torch.sqrt(gx * gx + gy * gy) * radius
        t = masking * MASK_EDGE
        h = h * _smoothstep(edge, t * 0.5, t)
    p2 = p + L * torch.tanh(h / L)
    return _apply_luma(lin, y, _lin(p2.clamp(min=0.0)))


# ── vignette(Effects 面板 Post-Crop Vignetting)─────────────────────────────
def vig_metric(h, w, roundness, device=None, dtype=torch.float32):
    """每個像素的形狀距離(四角 = 1):roundness ≥ 0 橢圓 → 正圓,< 0 圓角矩形"""
    yy = torch.linspace(-1.0, 1.0, h, device=device, dtype=dtype)[:, None] if h > 1 else torch.zeros((1, 1), device=device, dtype=dtype)
    xx = torch.linspace(-1.0, 1.0, w, device=device, dtype=dtype)[None, :] if w > 1 else torch.zeros((1, 1), device=device, dtype=dtype)
    if roundness >= 0.0:
        a = (w / float(h)) ** (roundness / 100.0)
        return (torch.sqrt((xx * a) ** 2 + yy * yy) / math.sqrt(a * a + 1.0)).clamp(0, 1)
    hw, hh = max(w - 1, 1) / 2.0, max(h - 1, 1) / 2.0
    rho = (1.0 + tables()["vig"]["round_k"] * roundness) * max(hw, hh)
    rx, ry = min(rho, hw), min(rho, hh)
    qx = (xx.abs() * hw - (hw - rx)).clamp(min=0) / rx
    qy = (yy.abs() * hh - (hh - ry)).clamp(min=0) / ry
    return (torch.sqrt(qx * qx + qy * qy) * 0.70710678).clamp(0, 1)


def vig_req_lut(mid, feather, n=1024):
    """midpoint / feather → 查表:形狀距離 d(0..1,n 點)→ 預設設定下的等效半徑"""
    V = tables()["vig"]
    G, lev, T = V["mf_grid"], np.asarray(V["lev"]), np.asarray(V["mf"])
    i, a = _lerp_grid(G, mid)
    j, b = _lerp_grid(G, feather)
    dl = T[i, j] * (1 - a) * (1 - b) + T[i + 1, j] * a * (1 - b) + T[i, j + 1] * (1 - a) * b + T[i + 1, j + 1] * a * b
    dl = np.maximum.accumulate(dl)
    d = np.linspace(0.0, 1.0, n)
    r = np.interp(d, dl, lev, left=0.0, right=1.0)
    if dl[0] > 1e-6:                                   # 起點之前:線性從 0 接到第一階(預設設定時 = 原距離)
        lo = d < dl[0]
        r[lo] = lev[0] * d[lo] / dl[0]
    return r


def _cr(p0, p1, p2, p3, t):
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t)


def vig_tables(style, amount, hl):
    """樣式 0/1/2、amount −100..100、highlights 0..100 → (主表, 亮部保護表或 None),各 21×17(半徑 × 輸入值的增量)"""
    V = tables()["vig"]
    a = abs(float(amount))
    paint = style == 2
    key = ("s3" if paint else "s1") + ("n" if amount < 0 else "p")
    use_h = (not paint) and amount < 0 and hl > 0.0

    def tab(idx, hv):
        if key == "s1n":
            hs = V["H"]
            q, t = _lerp_grid(hs, hv)
            L = V["s1n"][idx]
            return np.asarray(L[q]) * (1 - t) + np.asarray(L[q + 1]) * t
        return np.asarray(V[key][idx])

    def at(hv):
        nodes = [np.zeros((21, 17))] + [tab(q, hv) for q in range(4)]          # 強度 0, 25, 50, 75, 100
        x = min(a, 100.0) / 25.0
        q = min(int(x), 3)
        t = x - q
        get = lambda k: (-nodes[1] if k < 0 else (2 * nodes[4] - nodes[3] if k > 4 else nodes[k]))
        return _cr(get(q - 1), get(q), get(q + 1), get(q + 2), t)

    return at(0.0), (at(float(hl)) if use_h else None)


def _vlook(T, r, v):
    """21×17 表雙線性查值:r 等效半徑 0..1、v 輸入值 0..1(同形狀)"""
    nr, nl = T.shape
    R = r.clamp(0, 1) * (nr - 1)
    r0 = R.floor().clamp(max=nr - 2).long()
    fr = R - r0
    L = v.clamp(0, 1) * (nl - 1)
    l0 = L.floor().clamp(max=nl - 2).long()
    fl = L - l0
    return (T[r0, l0] * (1 - fl) + T[r0, l0 + 1] * fl) * (1 - fr) + (T[r0 + 1, l0] * (1 - fl) + T[r0 + 1, l0 + 1] * fl) * fr


def _vignette(x, prm):
    """x sRGB 編碼 [B,H,W,3]"""
    h, w = x.shape[-3], x.shape[-2]
    dev, dt = x.device, x.dtype
    d = vig_metric(h, w, prm["vignette_roundness"], dev, dt)
    lut = torch.tensor(vig_req_lut(prm["vignette_midpoint"], prm["vignette_feather"]), device=dev, dtype=dt)
    r = _interp1(d, lut).expand(x.shape[:-1])
    T0, TH = vig_tables(prm["vignette_style"], prm["vignette"] * 100.0, prm["vignette_highlights"])
    T0 = torch.tensor(T0, device=dev, dtype=dt)
    if prm["vignette_style"] == 2:                                   # 繪畫疊加:sRGB 各通道
        rr = r[..., None].expand_as(x)
        return (x + _vlook(T0, rr, x)).clamp(0, 1)
    P = _mat(_lin(x.clamp(0, 1)), S2P).clamp(0, 1)                   # 亮部 / 色彩優先:ProPhoto 保色相
    E = _enc(P)
    mx, mn = E.amax(-1), E.amin(-1)
    mx2 = (mx + _vlook(T0, r, mx)).clamp(0, 1)
    mn2 = (mn + _vlook(T0, r, mn)).clamp(0, 1)
    lmx, lmn, lmx2, lmn2 = _lin(mx), _lin(mn), _lin(mx2), _lin(mn2)
    span = (lmx - lmn)[..., None]
    t = torch.where(span > 1e-9, (P - lmn[..., None]) / span.clamp(min=1e-9), torch.ones_like(P))
    P2 = lmn2[..., None] + (lmx2 - lmn2)[..., None] * t
    out = _enc(_mat(P2, P2S).clamp(0, 1)).clamp(0, 1)
    if TH is not None:                                               # 亮部保護:依最大通道把壓暗量退回
        TH = torch.tensor(TH, device=dev, dtype=dt)
        d0 = _vlook(T0, r, mx)
        dh = _vlook(TH, r, mx)
        fr = torch.where(d0.abs() > 1e-6, (1.0 - dh / torch.where(d0.abs() > 1e-6, d0, torch.ones_like(d0))).clamp(0, 1), torch.zeros_like(d0))
        out = out + fr[..., None] * (x - out)
    return out.clamp(0, 1)


# ── grain(Effects 面板)────────────────────────────────────────────────────
def grain_kernel(size, rough):
    """size、roughness 0..100 → 9×9 核(amount 50、1024 px 時的顆粒;5×5 實測網格雙線性插值)"""
    G = tables()["grain"]
    K = np.asarray(G["k"])
    i, a = _lerp_grid(G["S"], size)
    j, b = _lerp_grid(G["R"], rough)
    return K[i, j] * (1 - a) * (1 - b) + K[i + 1, j] * a * (1 - b) + K[i, j + 1] * (1 - a) * b + K[i + 1, j + 1] * a * b


def grain_keff(size, h, w):
    """解析度不同時顆粒放大的倍數(核心拉寬幾倍):size 0 不放大,size 越大越跟著解析度;1024 px 基準,小於基準不縮(格子不能比像素細)"""
    G = tables()["grain"]
    k = max(max(min(h, w), 1) / float(G["res_ref"]), 1.0)
    c = float(np.interp(size, G["S"], G["keff_c"]))
    return k ** math.log2(1.0 + c)


def grain_gain(size, h, w):
    """解析度不同時顆粒振幅的倍數:1024 px 為 1,2048 px 為實測表 gain_2k(size),其間以 log2 內插、更大解析度外推"""
    G = tables()["grain"]
    k = max(max(min(h, w), 1) / float(G["res_ref"]), 1.0)
    g2 = float(np.interp(size, G["S"], G["gain_2k"]))
    return g2 ** math.log2(k)


def grain_kernel_px(size, rough, keff):
    """9×9 實測核拉寬 keff 倍、以像素取樣(雙線性),能量正規化成與 9×9 核相同;keff 1 時就是原核"""
    K9 = np.asarray(grain_kernel(size, rough), dtype=np.float64)
    if abs(keff - 1.0) < 1e-6:
        return K9
    r = int(math.ceil(4.0 * keff))
    xs = np.arange(-r, r + 1) / keff
    grid = np.arange(-4, 5)
    inside = np.abs(xs) <= 4.0
    Kx = np.zeros((9, xs.size))
    for i in range(9):
        Kx[i, inside] = np.interp(xs[inside], grid, K9[i])
    K = np.zeros((xs.size, xs.size))
    for j in range(xs.size):
        K[inside, j] = np.interp(xs[inside], grid, Kx[:, j])
    return K * math.sqrt(float((K9 ** 2).sum()) / max(float((K ** 2).sum()), 1e-12))


def _grain(lin, prm, f0):
    """影格各自不同的顆粒(種子 = 影格編號,重跑結果相同);只加在亮度。明暗分佈照 LR 實測。
    噪聲直接在像素格產生、核心隨解析度拉寬(grain_keff)、振幅照實測縮放(grain_gain):
    任何解析度顆粒都均勻、連續(舊做法在格子場上 bilinear 重取樣,1023 px 與 1024 px 強度差 1.6 倍且畫面中央偏弱)"""
    b, h, w, _ = lin.shape
    size, rough = prm["grain_size"] * 100.0, prm["grain_roughness"] * 100.0
    ke = grain_keff(size, h, w)
    ker = torch.tensor(grain_kernel_px(size, rough, ke), dtype=lin.dtype, device=lin.device)[None, None]
    rad = ker.shape[-1] // 2
    out = []
    y = _luma(lin)
    p = _enc(y)
    for j in range(b):
        gen = torch.Generator(device="cpu").manual_seed(1300 + f0 + j)
        n = torch.randn((1, 1, h + 2 * rad, w + 2 * rad), generator=gen).to(lin.device, lin.dtype)
        out.append(F.conv2d(n, ker)[0])
    n = torch.cat(out) * (prm["grain"] * 100.0 / tables()["grain"]["amount_ref"] * grain_gain(size, h, w))
    pc = p.clamp(0.0, 1.0)
    wt = 4.0 * pc * (1.0 - pc)
    wt = torch.where(wt < 1e-3, torch.zeros_like(wt), wt) ** 0.2         # 純黑、純白(含浮點誤差)不加顆粒
    p2 = p + n * wt
    return _apply_luma(lin, y, _lin(p2.clamp(min=0.0)))


FIELDS = ("temperature", "tint", "exposure", "contrast", "highlights", "shadows",
          "whites", "blacks", "texture", "clarity", "dehaze", "vibrance", "saturation", "vignette")   # 雙向欄位(0 = 不動)
EXTRA_DEFAULT = {"sharpen": 0.0, "sharpen_radius": 1.0, "sharpen_detail": 25.0, "sharpen_masking": 0.0,
                 "vignette_midpoint": 50.0, "vignette_roundness": 0.0, "vignette_feather": 50.0, "vignette_highlights": 0.0,
                 "grain": 0.0, "grain_size": 25.0, "grain_roughness": 50.0}


def style_index(v):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(min(2, max(0, v)))
    try:
        return VIG_STYLES.index(str(v))
    except ValueError:
        return 0


def normalize(values):
    """欄位原始值 -> grade_rgb 用的參數(exposure 為 EV,其他 ÷100 並夾在 ±1)"""
    prm = {}
    for k in FIELDS:
        v = float(values.get(k, 0.0) or 0.0)
        prm[k] = max(-EV_RANGE, min(EV_RANGE, v)) if k == "exposure" else max(-1.0, min(1.0, v / 100.0))

    def g(k):
        v = values.get(k)
        try:
            return float(v) if v is not None else EXTRA_DEFAULT[k]
        except (TypeError, ValueError):
            return EXTRA_DEFAULT[k]
    prm["sharpen"] = max(0.0, min(1.5, g("sharpen") / 100.0))
    prm["sharpen_radius"] = max(0.5, min(3.0, g("sharpen_radius")))
    prm["sharpen_detail"] = max(0.0, min(1.0, g("sharpen_detail") / 100.0))
    prm["sharpen_masking"] = max(0.0, min(1.0, g("sharpen_masking") / 100.0))
    prm["vignette_style"] = style_index(values.get("vignette_style", 0))
    prm["vignette_midpoint"] = max(0.0, min(100.0, g("vignette_midpoint")))
    prm["vignette_roundness"] = max(-100.0, min(100.0, g("vignette_roundness")))
    prm["vignette_feather"] = max(0.0, min(100.0, g("vignette_feather")))
    prm["vignette_highlights"] = max(0.0, min(100.0, g("vignette_highlights")))
    prm["grain"] = max(0.0, min(1.0, g("grain") / 100.0))
    prm["grain_size"] = max(0.0, min(1.0, g("grain_size") / 100.0))
    prm["grain_roughness"] = max(0.0, min(1.0, g("grain_roughness") / 100.0))
    for k in NR_FIELDS:                                         # 降噪欄位維持 0..100 原值
        v = values.get(k)
        prm[k] = max(0.0, min(100.0, float(NR_DEFAULT[k] if v is None else v)))
    return prm


def grade(images, values, cube_name="", device=None):
    """images [B,H,W,3 或 4] -> (結果, cube 路徑)"""
    if device is None:
        device = mm.get_torch_device() if mm else torch.device("cpu")
    prm = normalize(values)
    if all(prm[k] == 0.0 for k in FIELDS) and prm["sharpen"] == 0.0 and prm["grain"] == 0.0 \
            and prm["nr_luminance"] == 0.0 and prm["nr_color"] == 0.0:
        out = images
    else:
        img = images[..., :3]
        out = torch.empty(img.shape, dtype=torch.float32, device="cpu")
        for i in range(0, img.shape[0], CHUNK):
            prm["_f0"] = i
            out[i:i + CHUNK] = grade_rgb(img[i:i + CHUNK].to(device, torch.float32), prm).cpu()
            if mm is not None:
                mm.throw_exception_if_processing_interrupted()
        if images.shape[-1] == 4:
            out = torch.cat([out, images[..., 3:].cpu().float()], dim=-1)
    cube_path = ""
    name = cm._cube_name(cube_name)
    if name:
        cube_path = os.path.join(cm.lut_dir(), name + ".cube")
        cm._write_cube_fn(cube_path, name, lambda grid: grade_rgb(grid, prm, local=False), device)
        print("[Color Grade] LUT saved: %s" % cube_path)
    return out, cube_path


# ─────────────────────────────────────────────────────────────
# 自動(同 Lightroom:算出數值填回滑桿,之後照手動數值跑)
# ─────────────────────────────────────────────────────────────
AUTO_FRAMES = 16           # 影片最多取幾格分析(平均分佈),整段共用一組數值
AUTO_MID = 0.46            # auto tone:亮度中位數的目標(sRGB 編碼值)
AUTO_EV = 2.0              # auto tone:曝光修正上限 ±2 EV


def _q(t, q):
    t = t.flatten()
    return float(torch.quantile(t[:: max(1, t.numel() // 200000)].float(), q))


def _bisect(f, lo, hi, target, steps=18):
    """f 單調遞增:找 f(x) = target 的 x(夾在 lo..hi)"""
    flo, fhi = f(lo), f(hi)
    if target <= flo:
        return lo
    if target >= fhi:
        return hi
    for _ in range(steps):
        mid = 0.5 * (lo + hi)
        if f(mid) < target:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def _base_prm():
    p = normalize({})
    return p


def auto_values(images, do_wb, do_tone, device=None):
    """分析影格,回傳要填回滑桿的欄位數值 {欄位: 值}。數值以新的 LR 對齊公式反算(二分搜尋),
    auto wb 只給 temperature / tint;auto tone 給 exposure、contrast、highlights、shadows、whites、blacks、vibrance、saturation。"""
    if device is None:
        device = mm.get_torch_device() if mm else torch.device("cpu")
    n = images.shape[0]
    idx = torch.linspace(0, n - 1, min(n, AUTO_FRAMES)).round().long().unique()
    x = cm._small(images[idx, ..., :3].to(device, torch.float32)).clamp(0.0, 1.0)
    out = {}
    prm = _base_prm()

    def g(**kw):
        p = dict(prm)
        p.update(kw)
        return grade_rgb(x, p, local=False)

    if do_wb:
        def neutral(img):
            lin = _lin(img).reshape(-1, 3)
            mx, mn = lin.amax(dim=-1), lin.amin(dim=-1)
            w = ((mx - mn) < 0.25 * mx) & (mx > 0.02) & (mx < 0.95)        # 近中性像素(白牆、灰地、白衣)
            return w, float(w.float().mean())

        def cast(t, m, sel):
            c = _lin(g(temperature=t, tint=m)).reshape(-1, 3)[sel].mean(dim=0).double()
            return float(torch.log2(c[0] / c[2])), float(torch.log2(0.5 * (c[0] + c[2]) / c[1]))
        t = m = 0.0
        sel, frac = neutral(x)
        for _ in range(3):                  # 迭代:先用目前估計把畫面拉回,再在拉回後的畫面裡重挑中性像素(偏色大時原圖挑不到白牆)
            if frac <= 0.005:
                sel = torch.ones_like(sel)
            for _ in range(2):              # 座標交替二分:temperature 管藍黃、tint 管綠洋紅
                t = _bisect(lambda v: cast(v, m, sel)[0], -1.0, 1.0, 0.0, 14)
                m = _bisect(lambda v: cast(t, v, sel)[1], -1.0, 1.0, 0.0, 14)
            sel, frac = neutral(g(temperature=t, tint=m))
        k = 0.3 + 0.7 * min(1.0, frac / 0.05)                                 # 中性像素太少時只修三成到全修(整片橘貓、綠牆)
        out["temperature"] = round(t * k * 100.0)
        out["tint"] = round(m * k * 100.0)
    if do_tone:
        def med(e):
            return _q(_enc(_luma(_lin(g(exposure=e)))), 0.5)
        ev = _bisect(med, -AUTO_EV, AUTO_EV, AUTO_MID, 14)
        if ev < 0.0:                                                          # 亮調子畫面:不要把最亮處壓到 0.92 以下
            ev = max(ev, _bisect(lambda e: _q(_enc(_luma(_lin(g(exposure=e)))), 0.995), -AUTO_EV, 0.0, 0.92, 14))
        ev = round(ev / 0.05) * 0.05
        y = _enc(_luma(_lin(g(exposure=ev))))
        hi, lo = _q(y, 0.995), _q(y, 0.005)
        f_hi, f_lo = float((y > 0.95).float().mean()), float((y < 0.12).float().mean())
        # whites:最亮 0.5% 推到 0.98;原本就爆白(≥ 0.985)的畫面 LR 的 whites 也拉不回純白,不動
        wh = _bisect(lambda v: _q(_enc(_luma(_lin(g(exposure=ev, whites=v)))), 0.995), -0.3, 0.6, 0.98, 14) if hi < 0.985 else 0.0
        bl = _bisect(lambda v: _q(_enc(_luma(_lin(g(exposure=ev, whites=wh, blacks=v)))), 0.005), -0.6, 0.0, 0.02, 14) if lo > 0.02 else 0.0
        sd = float(y.std())
        lab = cm.rgb_to_lab(x.reshape(-1, 3).double())
        chroma = float(torch.hypot(lab[:, 1], lab[:, 2]).mean())
        out["exposure"] = round(ev, 2)
        out["contrast"] = round(max(-20.0, min(40.0, (0.21 - sd) / 0.08 * 40.0)))
        out["highlights"] = -round(min(60.0, f_hi * 300.0)) if hi > 0.9 else 0
        out["shadows"] = round(min(50.0, f_lo * 150.0))
        out["whites"] = round(wh * 100.0)
        out["blacks"] = round(bl * 100.0)
        out["vibrance"] = round(max(0.0, min(30.0, (22.0 - chroma) * 1.5)))
        out["saturation"] = round(max(0.0, min(10.0, (22.0 - chroma) * 0.4)))
    for k in out:
        out[k] = out[k] + 0
    return out


# ─────────────────────────────────────────────────────────────
# 即時預覽視窗的來源圖(前端 web/color_grade_preview.js 以 WebGL 跑同一套公式)
# ─────────────────────────────────────────────────────────────
PREVIEW_SIDE = 1536        # 預覽縮圖長邊上限;1:1 檢視另外讀原尺寸


def _preview_src(images, uid, info=None):
    """第一格(影片只取第一格)存成暫存 PNG:縮圖 + 原尺寸,回傳給前端的檔名資訊;失敗就不送,不影響輸出。
    檔名帶工作流 id + 節點編號(info = extra_pnginfo):兩個工作流同編號的節點不會互刪對方的預覽圖"""
    try:
        import folder_paths
        from PIL import Image
        d = folder_paths.get_temp_directory()
        os.makedirs(d, exist_ok=True)
        arr = (images[0, ..., :3].detach().float().clamp(0, 1).cpu().numpy() * 255.0 + 0.5).astype(np.uint8)
        h, w = arr.shape[:2]
        wid = ""
        try:
            wid = str((info or {}).get("workflow", {}).get("id", ""))[:8]
        except Exception:
            wid = ""
        tag = re.sub(r"[^0-9A-Za-z_-]", "_", "%s_%s" % (wid or "w", uid if uid is not None else "x"))[:48]
        stamp = uuid.uuid4().hex[:8]                         # 每次新檔名,瀏覽器不會拿到舊的快取
        for old in glob.glob(os.path.join(d, "g13cg_%s_*.png" % tag)):
            try:
                os.remove(old)
            except OSError:
                pass
        full = Image.fromarray(arr)
        name_full = "g13cg_%s_%s_full.png" % (tag, stamp)
        full.save(os.path.join(d, name_full), compress_level=1)
        s = min(1.0, PREVIEW_SIDE / float(max(w, h)))
        name_proxy = name_full
        if s < 1.0:
            name_proxy = "g13cg_%s_%s_proxy.png" % (tag, stamp)
            full.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS).save(
                os.path.join(d, name_proxy), compress_level=1)
        ref = lambda n: {"filename": n, "subfolder": "", "type": "temp"}
        return {"proxy": ref(name_proxy), "full": ref(name_full), "w": w, "h": h, "frames": int(images.shape[0])}
    except Exception as e:                                   # 預覽是附加功能,任何錯誤都不擋住執行
        print("[Color Grade] preview source skipped: %s" % e)
        return None


def _f(default, lo, hi, step, tip):
    return ("FLOAT", {"default": default, "min": lo, "max": hi, "step": step, "tooltip": tip})


class ColorGrade:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE", {
                    "tooltip": "Images: a still image or video frames; every frame gets the same adjustment."}),
                "enabled": ("BOOLEAN", {                       # 開關固定放最上面,之後新增欄位一律加在最下面
                    "default": True, "label_on": "ACTIVE", "label_off": "BYPASS",
                    "tooltip": "Enabled: BYPASS outputs the images unchanged."}),
                "auto_wb": ("BOOLEAN", {
                    "default": False, "label_on": "AUTO", "label_off": "OFF",
                    "tooltip": "Auto white balance: the next run measures the images, fills temperature and tint, then switches off."}),
                "temperature": _f(0.0, -100.0, 100.0, 1.0,
                                  "Temperature: positive values warm the image (yellow), negative values cool it (blue); 0 is unchanged."),
                "tint": _f(0.0, -100.0, 100.0, 1.0,
                           "Tint: positive values add magenta, negative values add green; 0 is unchanged."),
                "auto_tone": ("BOOLEAN", {
                    "default": False, "label_on": "AUTO", "label_off": "OFF",
                    "tooltip": "Auto tone: the next run fills exposure to blacks, vibrance and saturation, then switches off."}),
                "exposure": _f(0.0, -EV_RANGE, EV_RANGE, 0.05,
                               "Exposure: brightness in stops (EV); +1 doubles the light, -1 halves it."),
                "contrast": _f(0.0, -100.0, 100.0, 1.0,
                               "Contrast: positive values deepen darks and brighten lights around mid gray; negative values flatten."),
                "highlights": _f(0.0, -100.0, 100.0, 1.0,
                                 "Highlights: brightness of bright areas only; negative values recover detail in skies and skin shine."),
                "shadows": _f(0.0, -100.0, 100.0, 1.0,
                              "Shadows: brightness of dark areas only; positive values open up shadows while keeping texture."),
                "whites": _f(0.0, -100.0, 100.0, 1.0,
                             "Whites: sets the white point; positive values push near-whites to clip, negative values pull them down."),
                "blacks": _f(0.0, -100.0, 100.0, 1.0,
                             "Blacks: sets the black point; negative values crush near-blacks, positive values lift them (matte)."),
                "texture": _f(0.0, -100.0, 100.0, 1.0,
                              "Texture: medium-size detail, finer than clarity; positive values bring it out, negative values soften it."),
                "clarity": _f(0.0, -100.0, 100.0, 1.0,
                              "Clarity: midtone local contrast; positive values add punch to texture, negative values soften."),
                "dehaze": _f(0.0, -100.0, 100.0, 1.0,
                             "Dehaze: positive values remove haze and add depth, negative values add a soft haze."),
                "vibrance": _f(0.0, -100.0, 100.0, 1.0,
                               "Vibrance: saturation of muted colors; raising it protects skin and already saturated colors."),
                "saturation": _f(0.0, -100.0, 100.0, 1.0,
                                 "Saturation: all colors equally; -100 is black and white."),
                "sharpen": _f(0.0, 0.0, 150.0, 1.0,
                              "Sharpening: higher values sharpen more; 0 is off. Luminance only, so no color fringes."),
                "sharpen_radius": _f(1.0, 0.5, 3.0, 0.1,
                                     "Sharpening radius: edge width in pixels; higher values give thicker, bolder edges."),
                "sharpen_detail": _f(25.0, 0.0, 100.0, 1.0,
                                     "Sharpening detail: higher values bring out fine texture; lower values sharpen edges with fewer halos."),
                "sharpen_masking": _f(0.0, 0.0, 100.0, 1.0,
                                      "Sharpening masking: higher values sharpen edges only and leave smooth skin and skies alone."),
                "nr_luminance": _f(0.0, 0.0, 100.0, 1.0,
                                   "Luminance noise reduction: higher values smooth more grain; edges and fine lines are kept. 0 is off."),
                "nr_lum_detail": _f(50.0, 0.0, 100.0, 1.0,
                                    "Luminance detail: higher values keep more fine detail (and some noise); lower values smooth further."),
                "nr_lum_contrast": _f(0.0, 0.0, 100.0, 1.0,
                                      "Luminance contrast: higher values keep more local contrast, leaving a little coarse mottling."),
                "nr_color": _f(0.0, 0.0, 100.0, 1.0,
                               "Color noise reduction: higher values remove more color speckles and blotches. 0 is off."),
                "nr_color_detail": _f(50.0, 0.0, 100.0, 1.0,
                                      "Color detail: higher values keep thin colored edges sharper; lower values smooth color further."),
                "nr_color_smoothness": _f(50.0, 0.0, 100.0, 1.0,
                                          "Color smoothness: higher values also even out large, low-frequency color blotches."),
                "vignette_style": (list(VIG_STYLES), {
                    "default": VIG_STYLES[0],
                    "tooltip": "Vignette style: Highlight and Color Priority keep hue; Paint Overlay blends toward black or white."}),
                "vignette": _f(0.0, -100.0, 100.0, 1.0,
                               "Vignette amount: negative values darken the corners, positive values lighten them."),
                "vignette_midpoint": _f(50.0, 0.0, 100.0, 1.0,
                                        "Vignette midpoint: higher values keep a larger clear center; lower values reach further in."),
                "vignette_roundness": _f(0.0, -100.0, 100.0, 1.0,
                                         "Vignette roundness: 0 follows the frame; positive values round it toward a circle, negative values square it."),
                "vignette_feather": _f(50.0, 0.0, 100.0, 1.0,
                                       "Vignette feather: higher values give a softer transition; 0 is a hard edge."),
                "vignette_highlights": _f(0.0, 0.0, 100.0, 1.0,
                                          "Vignette highlights: higher values keep bright areas bright when darkening (not with Paint Overlay)."),
                "grain": _f(0.0, 0.0, 100.0, 1.0,
                            "Grain: film grain, different on every frame; higher values are stronger. 0 is off."),
                "grain_size": _f(25.0, 0.0, 100.0, 1.0,
                                 "Grain size: higher values give larger, softer grain; scales with resolution."),
                "grain_roughness": _f(50.0, 0.0, 100.0, 1.0,
                                      "Grain roughness: higher values give clumpier, uneven grain; lower values give fine, even grain."),
                "cube_name": ("STRING", {
                    "default": "",
                    "tooltip": "LUT name: empty = skip. Global tones only: no highlights/shadows, noise reduction, texture/clarity/dehaze, sharpen, vignette, grain."}),
            },
            "hidden": {"unique_id": "UNIQUE_ID", "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("images",)
    FUNCTION = "run"
    CATEGORY = "GeN13/color"
    DESCRIPTION = "Manual color grading calibrated against Lightroom Classic, controls in panel order (Basic, Detail sharpening and noise reduction, Effects vignette and grain). Fixed values are applied to every frame, so video does not flicker. Every Basic control is 0 for unchanged, positive or negative to either side. Drag a slider to adjust, Shift for fine steps, double-click or Alt + click to reset it; right-click > Reset all resets every control. PREVIEW opens a live preview window after the node has run once; nodes wired one after another share one window, a node whose output also feeds something else counts as the end of its chain."

    def run(self, images, enabled, cube_name="", auto_wb=False, auto_tone=False, unique_id=None, extra_pnginfo=None, **values):
        ui = {}
        src = _preview_src(images, unique_id, extra_pnginfo)   # 預覽視窗用的原圖(BYPASS 也送,方便先調好再打開)
        if src:
            ui["g13_grade_src"] = [src]
        if not enabled:                                      # BYPASS:原樣傳下去
            return {"ui": ui, "result": (images,)}
        auto = auto_values(images, auto_wb, auto_tone) if (auto_wb or auto_tone) else {}
        if auto:                                             # 這一次就照自動數值跑,前端再把數值填回滑桿、關掉開關
            values.update(auto)
            print("[Color Grade] auto: " + ", ".join("%s %s" % (k, v) for k, v in auto.items()))
            ui["g13_grade_auto"] = [auto]
        out, _ = grade(images, values, cube_name)
        return {"ui": ui, "result": (out,)}


NODE_CLASS_MAPPINGS = {"ColorGradeGeN13": ColorGrade}
NODE_DISPLAY_NAME_MAPPINGS = {"ColorGradeGeN13": "Color Grade (GeN13)"}
