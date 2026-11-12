# -*- coding: utf-8 -*-
"""
Load Image Private / Save Image Private / Preview Image Private
===============================================================
隱私預覽版的載入與存檔節點。預覽由 web/private_image.js 畫在節點上:
  - preview(SHOW / HIDE):一般收合。
  - privacy(ON / OFF):ON 時預覽顯示遮罩,按住預覽圖顯示原圖,放開恢復遮罩。
  - privacy_style:mosaic(長邊 8 格馬賽克)/ gradient(取色模糊漸層)/ solid(平均色)。
  以上三項只存在節點 properties,不進 API、不進 widgets_values,不影響工作流的欄位順序。

Load Image Private:
  - 不用核心的 image_upload 欄位(核心會在節點上直接畫出清楚原圖),改用節點上的上傳鈕與拖放。
  - 只走 Pillow + exif_transpose,不經 PyAV(避開 iOS 截圖 PNG 被轉 90° 的問題)。

Save Image Private:
  - 格式 PNG / JPG / BMP / PNG + JPG / WEBP(PNG + JPG 同一流水號各存一張;JPG、BMP 不含工作流)。
  - metadata(embed / strip):embed 把提示詞與工作流寫進 PNG(tEXt)與 WEBP(EXIF,同核心
    Save Animated WEBP 格式,拖回 ComfyUI 可還原);strip 只存像素。--disable-metadata 時一律不寫。
  - png_bit_depth(8 / 16):16 時以 0–65535 存 PNG,由下方 _write_png16 自寫(Pillow 不支援
    16-bit RGB 寫檔),不需額外套件。
  - webp_lossless / webp_quality:WEBP 無損或有損;有損時 webp_quality 為品質。
  - 新欄位放 optional 並有預設值,舊工作流與 API 範本不用重匯,行為同前(embed、8-bit)。
  - 檔名 前綴_流水號.副檔名,流水號位數由 padding 決定,接續資料夾內同前綴的最大號。
  - 照樣回報輸出(ComfyUI 佇列面板與歷史紀錄看得到),但節點本身不畫核心預覽。

只依賴 torch、numpy、Pillow,不需額外安裝套件。
"""

import io
import json
import os
import random
import re
import struct
import zlib

import numpy as np
import torch
from PIL import Image, ImageOps, ImageSequence
from PIL.PngImagePlugin import PngInfo

import folder_paths
import node_helpers

from .image_io import list_input_images, load_image_file, file_signature

try:
    from comfy.cli_args import args as _cli_args
except Exception:  # noqa: BLE001
    _cli_args = None

FORMATS = ["PNG", "JPG", "BMP", "PNG + JPG", "WEBP"]
SAVE_EXTS = ("png", "jpg", "jpeg", "bmp", "webp")
WEBP_MAX = 16383  # WEBP format limit per side
THUMB_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif"}
THUMB_PX = 512
WIDTH_TIP = "Width: image width in px; for a batch, the first image."
HEIGHT_TIP = "Height: image height in px; for a batch, the first image."


_input_files = list_input_images


# --- Load Image Private ---------------------------------------------------------

class LoadImagePrivate:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": (_input_files(), {
                    "tooltip": "Image: a file in the input folder; add one with the node's upload button or by drag and drop."}),
            }
        }

    RETURN_TYPES = ("IMAGE", "MASK", "INT", "INT")
    RETURN_NAMES = ("IMAGE", "MASK", "width", "height")
    OUTPUT_TOOLTIPS = ("Image: multi-frame files are output as a batch.", "Mask: 1 in transparent areas; all 0 when the image has no alpha channel.",
                       WIDTH_TIP, HEIGHT_TIP)
    FUNCTION = "load"
    CATEGORY = "GeN13/image"
    DESCRIPTION = "Loads an image; the node preview can be hidden behind a privacy cover (mosaic, gradient or solid color). Press and hold the preview to see the original."

    def load(self, image):
        img, mask, w, h = load_image_file(folder_paths.get_annotated_filepath(image))
        return (img, mask, w, h)

    @classmethod
    def IS_CHANGED(cls, image):
        return file_signature(folder_paths.get_annotated_filepath(image))

    @classmethod
    def VALIDATE_INPUTS(cls, image):
        if not folder_paths.exists_annotated_filepath(image):
            return "Invalid image file: {}".format(image)
        return True


# --- Save Image Private ---------------------------------------------------------

def _next_counter(folder, name):
    pat = re.compile(r"^%s_(\d+)\.(?:%s)$" % (re.escape(name), "|".join(SAVE_EXTS)), re.IGNORECASE)
    top = 0
    try:
        for f in os.listdir(folder):
            m = pat.match(f)
            if m:
                top = max(top, int(m.group(1)))
    except OSError:
        pass
    return top + 1


def _metadata_off():
    return bool(getattr(_cli_args, "disable_metadata", False)) if _cli_args else False


def _png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def _write_png16(path, arr, texts, level):
    """16-bit PNG writer. arr: float HxWxC (C = 1, 3 or 4) in 0..1; texts: {key: str} or None.
    Text chunks follow Pillow: tEXt when the value is Latin-1, otherwise uncompressed iTXt."""
    h, w = arr.shape[:2]
    c = arr.shape[2] if arr.ndim == 3 else 1
    ctype = {1: 0, 2: 4, 3: 2, 4: 6}[c]
    px = (np.clip(arr, 0.0, 1.0) * 65535.0 + 0.5).astype(">u2").reshape(h, w * c)
    raw = px.view(np.uint8).reshape(h, w * c * 2)
    up = raw.copy()
    up[1:] = raw[1:] - raw[:-1]  # filter 2 (Up), byte-wise modulo 256
    rows = np.empty((h, up.shape[1] + 1), np.uint8)
    rows[:, 0] = 2
    rows[:, 1:] = up
    out = [b"\x89PNG\r\n\x1a\n",
           _png_chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 16, ctype, 0, 0, 0))]
    for k, v in (texts or {}).items():
        kb = k.encode("latin-1", "replace")[:79]
        try:
            out.append(_png_chunk(b"tEXt", kb + b"\0" + v.encode("latin-1")))
        except UnicodeEncodeError:
            out.append(_png_chunk(b"iTXt", kb + b"\0\0\0\0\0" + v.encode("utf-8")))
    out.append(_png_chunk(b"IDAT", zlib.compress(rows.tobytes(), level)))
    out.append(_png_chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(b"".join(out))


def _webp_exif(prompt, extra_pnginfo):
    """Same layout as the core Save Animated WEBP: 0x0110 prompt, 0x010F downwards for the rest."""
    ex = Image.Exif()
    if prompt is not None:
        ex[0x0110] = "prompt:{}".format(json.dumps(prompt))
    tag = 0x010F
    for k in (extra_pnginfo or {}):
        ex[tag] = "{}:{}".format(k, json.dumps(extra_pnginfo[k]))
        tag -= 1
    return ex


class SaveImagePrivate:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE", {"tooltip": "Images: a single image or a batch to save."}),
                "save": ("BOOLEAN", {
                    "default": True, "label_on": "SAVE", "label_off": "PREVIEW",
                    "tooltip": "Save: SAVE writes to output; PREVIEW only keeps a temporary preview, like Preview Image."}),
                "filename_prefix": ("STRING", {
                    "default": "ComfyUI",
                    "tooltip": "Filename prefix: may include subfolders, such as PRIVATE/img."}),
                "format": (FORMATS, {
                    "default": "PNG",
                    "tooltip": "Format: PNG + JPG saves both under the same number; WEBP can be lossless or lossy."}),
                "padding": ("INT", {
                    "default": 5, "min": 1, "max": 10, "step": 1,
                    "tooltip": "Counter digits: the file number is zero-padded to this width; 4 gives 0001."}),
                "jpg_quality": ("INT", {
                    "default": 95, "min": 1, "max": 100, "step": 1,
                    "tooltip": "JPG quality: higher values give better quality and larger files."}),
                "png_compression": ("INT", {
                    "default": 4, "min": 0, "max": 9, "step": 1,
                    "tooltip": "PNG compression: lossless; higher values give smaller files but slower saving."}),
            },
            "optional": {
                "metadata": (["embed", "strip"], {
                    "default": "embed",
                    "tooltip": "Metadata: embed writes the prompt and workflow into PNG and WEBP; strip saves pixels only."}),
                "png_bit_depth": (["8", "16"], {
                    "default": "8",
                    "tooltip": "PNG bit depth: 16 keeps the full precision of the decoded image for grading."}),
                "webp_lossless": ("BOOLEAN", {
                    "default": False, "label_on": "ON", "label_off": "OFF",
                    "tooltip": "WEBP lossless: ON keeps every pixel; OFF uses webp_quality."}),
                "webp_quality": ("INT", {
                    "default": 90, "min": 1, "max": 100, "step": 1,
                    "tooltip": "WEBP quality: lossy only; higher values give better quality and larger files."}),
            },
            "hidden": {"prompt": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    RETURN_TYPES = ("IMAGE", "INT", "INT")
    RETURN_NAMES = ("IMAGE", "width", "height")
    OUTPUT_TOOLTIPS = ("Image: passed through unchanged for further nodes.", WIDTH_TIP, HEIGHT_TIP)
    FUNCTION = "save"
    OUTPUT_NODE = True
    CATEGORY = "GeN13/image"
    DESCRIPTION = "Saves as PNG, JPG, BMP, PNG + JPG or WEBP; the node preview can be hidden behind a privacy cover. Press and hold the preview to see the original."

    def save(self, images, save, filename_prefix, format, padding, jpg_quality, png_compression,
             metadata="embed", png_bit_depth="8", webp_lossless=False, webp_quality=90,
             prompt=None, extra_pnginfo=None):
        if not save:  # PREVIEW: temp only, same as Preview Image Private; strip applies here too
            results = _save_temp(images, prompt, extra_pnginfo, embed=metadata != "strip")
            return {"ui": {"images": results},
                    "result": (images, int(images.shape[2]), int(images.shape[1]))}
        out_dir = folder_paths.get_output_directory()
        full, name, _, sub, _ = folder_paths.get_save_image_path(
            filename_prefix, out_dir, images[0].shape[1], images[0].shape[0])
        os.makedirs(full, exist_ok=True)

        want_png = format in ("PNG", "PNG + JPG")
        want_jpg = format in ("JPG", "PNG + JPG")
        want_bmp = format == "BMP"
        want_webp = format == "WEBP"
        exts = [e for e, on in (("png", want_png), ("jpg", want_jpg), ("bmp", want_bmp),
                                ("webp", want_webp)) if on]
        embed = metadata != "strip" and not _metadata_off()
        png16 = str(png_bit_depth) == "16"
        if want_webp and max(int(images.shape[1]), int(images.shape[2])) > WEBP_MAX:
            raise ValueError("Save Image Private (GeN13): WEBP allows at most %d px per side; this image is %d x %d."
                             % (WEBP_MAX, int(images.shape[2]), int(images.shape[1])))

        texts = {}
        if embed and want_png:
            if prompt is not None:
                texts["prompt"] = json.dumps(prompt)
            for k in (extra_pnginfo or {}):
                texts[k] = json.dumps(extra_pnginfo[k])
        meta = None
        if texts and not png16:
            meta = PngInfo()
            for k, v in texts.items():
                meta.add_text(k, v)
        exif = _webp_exif(prompt, extra_pnginfo) if (embed and want_webp) else None

        counter = _next_counter(full, name)
        results = []
        first_files = []  # every file of the first image (PNG + JPG gives two), for the right-click Save Image
        for image in images:
            arr = np.clip(255.0 * image.cpu().numpy(), 0, 255).astype(np.uint8)
            im = Image.fromarray(arr)
            while True:
                base = "%s_%0*d" % (name, padding, counter)
                if not any(os.path.exists(os.path.join(full, base + "." + e)) for e in exts):
                    break
                counter += 1
            files = []
            if want_png:
                if png16:
                    _write_png16(os.path.join(full, base + ".png"), image.cpu().float().numpy(), texts, png_compression)
                else:
                    im.save(os.path.join(full, base + ".png"), pnginfo=meta, compress_level=png_compression)
                files.append(base + ".png")
            if want_jpg:
                im.convert("RGB").save(os.path.join(full, base + ".jpg"), quality=jpg_quality,
                                       subsampling=0 if jpg_quality >= 90 else 2, optimize=True)
                files.append(base + ".jpg")
            if want_bmp:
                im.convert("RGB").save(os.path.join(full, base + ".bmp"))
                files.append(base + ".bmp")
            if want_webp:
                wim = im if im.mode in ("RGB", "RGBA") else im.convert("RGB")
                kw = {"lossless": bool(webp_lossless), "quality": 80 if webp_lossless else int(webp_quality), "method": 4}
                if exif is not None:
                    kw["exif"] = exif
                wim.save(os.path.join(full, base + ".webp"), "WEBP", **kw)
                files.append(base + ".webp")
            if not results:
                first_files = list(files)
            results.append({"filename": files[0], "subfolder": sub, "type": "output"})
            counter += 1

        print("[Save Image Private (GeN13)] %s%s" % (
            results[0]["filename"], "" if len(results) == 1 else " +%d" % (len(results) - 1)))
        return {"ui": {"images": results, "g13_files": first_files},
                "result": (images, int(images.shape[2]), int(images.shape[1]))}


def _save_temp(images, prompt=None, extra_pnginfo=None, embed=True):
    """存到 temp 資料夾(ComfyUI 重開即清),回傳 ui images 清單;embed=False 不寫 metadata。"""
    temp_dir = folder_paths.get_temp_directory()
    prefix = "ComfyUI_temp_" + "".join(random.choice("abcdefghijklmnopqrstuvwxyz") for _ in range(5))
    full, name, counter, sub, _ = folder_paths.get_save_image_path(
        prefix, temp_dir, images[0].shape[1], images[0].shape[0])
    os.makedirs(full, exist_ok=True)
    meta = None
    if embed and not _metadata_off():
        meta = PngInfo()
        if prompt is not None:
            meta.add_text("prompt", json.dumps(prompt))
        if extra_pnginfo is not None:
            for k in extra_pnginfo:
                meta.add_text(k, json.dumps(extra_pnginfo[k]))
    results = []
    for image in images:
        arr = np.clip(255.0 * image.cpu().numpy(), 0, 255).astype(np.uint8)
        fname = "%s_%05d_.png" % (name, counter)
        Image.fromarray(arr).save(os.path.join(full, fname), pnginfo=meta, compress_level=1)
        results.append({"filename": fname, "subfolder": sub, "type": "temp"})
        counter += 1
    return results


# --- Preview Image Private --------------------------------------------------------

class PreviewImagePrivate:
    """同核心 Preview Image:存到 temp 資料夾(ComfyUI 重開即清),節點預覽可加隱私遮罩。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"images": ("IMAGE", {"tooltip": "Images: a single image or a batch to preview."})},
            "hidden": {"prompt": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    RETURN_TYPES = ("IMAGE", "INT", "INT")
    RETURN_NAMES = ("IMAGE", "width", "height")
    OUTPUT_TOOLTIPS = ("Image: passed through unchanged for further nodes.", WIDTH_TIP, HEIGHT_TIP)
    FUNCTION = "preview"
    OUTPUT_NODE = True
    CATEGORY = "GeN13/image"
    DESCRIPTION = "Previews images without saving them to output; the node preview can be hidden behind a privacy cover. Press and hold the preview to see the original."

    def preview(self, images, prompt=None, extra_pnginfo=None):
        results = _save_temp(images, prompt, extra_pnginfo)
        return {"ui": {"images": results},
                "result": (images, int(images.shape[2]), int(images.shape[1]))}


# --- 預覽縮圖(web/private_image.js 呼叫) ---------------------------------------
# /gen13/private/thumb?type=input|output|temp&filename=&subfolder=
# 只回傳該類資料夾內的圖片檔(擋 ..、絕對路徑)。

def _resolve(kind, filename, subfolder):
    if kind not in ("input", "output", "temp"):
        raise PermissionError("bad type")
    base = folder_paths.get_directory_by_type(kind)
    if not base or not filename:
        raise FileNotFoundError("missing")
    if filename.endswith("]") and " [" in filename:  # "name.png [input]" 標註
        filename = filename[:filename.rindex(" [")]
    base = os.path.realpath(base)
    path = os.path.realpath(os.path.join(base, subfolder or "", filename))
    if os.path.commonpath([base, path]) != base:
        raise PermissionError("outside")
    if os.path.splitext(path)[1].lower() not in THUMB_EXTS or not os.path.isfile(path):
        raise FileNotFoundError("missing")
    return path


def _thumb(path):
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(next(ImageSequence.Iterator(im)))
        size = im.size
        if im.mode in ("I;16", "I;16B", "I;16L", "I"):
            im = im.convert("I").point(lambda p: p * (1 / 256)).convert("L")  # I;16B 不能直接 point
        if "A" in im.getbands() or (im.mode == "P" and "transparency" in im.info):
            rgba = im.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (32, 32, 32))
            bg.paste(rgba, mask=rgba.getchannel("A"))
            im = bg
        im = im.convert("RGB")
        im.thumbnail((THUMB_PX, THUMB_PX), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=88)
        return buf.getvalue(), size


try:
    import asyncio
    from aiohttp import web
    from server import PromptServer

    @PromptServer.instance.routes.get("/gen13/private/thumb")
    async def _private_thumb_route(request):
        q = request.rel_url.query
        try:
            path = _resolve(q.get("type", "input"), q.get("filename", ""), q.get("subfolder", ""))
            body, (w, h) = await asyncio.get_running_loop().run_in_executor(None, _thumb, path)
        except Exception:
            return web.Response(status=404)
        return web.Response(body=body, content_type="image/jpeg",
                            headers={"Cache-Control": "no-store",
                                     "X-Image-Width": str(w), "X-Image-Height": str(h)})
except Exception as err:  # noqa: BLE001
    print("[Image Private (GeN13)] preview endpoint unavailable:", err)


NODE_CLASS_MAPPINGS = {
    "LoadImagePrivateGeN13": LoadImagePrivate,
    "SaveImagePrivateGeN13": SaveImagePrivate,
    "PreviewImagePrivateGeN13": PreviewImagePrivate,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "LoadImagePrivateGeN13": "Load Image Private (GeN13)",
    "SaveImagePrivateGeN13": "Save Image Private (GeN13)",
    "PreviewImagePrivateGeN13": "Preview Image Private (GeN13)",
}
