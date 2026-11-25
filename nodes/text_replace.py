# -*- coding: utf-8 -*-
"""
Text Replace (GeN13)
====================
文字搜尋取代:多條規則同一輪比對、一起取代(換出來的字不會再被後面的規則換掉,A↔B 一步對調)。
  - text:上游文字;收到 list(批次提示詞)逐筆取代。
  - rules:前端規則列(web/text_replace.js 的 DOM widget)送出的 JSON,不是接點:
      {"v": 1, "tidy": true, "rules": [{"on": 1, "f": "find", "r": "replace", "aa": 0, "w": 0, "re": 0}, ...]}
    on 啟用、aa 分大小寫、w 只比對完整單字、re 以正規表示式比對(取代字可用 $1–$9、$&)。
  - 同一位置多條命中時比對字較長者優先;find 空白的列略過;regex 寫錯的列略過、不報錯。
  - tidy:刪詞後收掉多餘的逗號與空白(", ," → ", ";行首行尾逗號;連續空白)。
  - 輸出:STRING 取代後的文字;select 沒有取代為 1、有取代為 2(批次任一句有取代即為 2),
    直接接 Switch Any (GeN13) 的 select 切換兩路;要反過來就對調 Switch Any 的 #1、#2。
前端與此檔用同一套規則即時預覽;regex 以 Python 執行結果為準。
"""
import json
import re

_WORD_L = r"(?<!\w)"
_WORD_R = r"(?!\w)"
_REF = re.compile(r"\$(\d|&)")


def parse_rules(raw):
    """rules JSON -> (tidy, [rule dict]); bad input gives no rules, tidy on."""
    try:
        d = json.loads(raw) if isinstance(raw, str) and raw.strip() else {}
    except Exception:
        d = {}
    if not isinstance(d, dict):
        d = {}
    rules = []
    for r in d.get("rules", []) or []:
        if not isinstance(r, dict):
            continue
        rules.append({
            "on": bool(r.get("on", 1)), "f": str(r.get("f", "") or ""), "r": str(r.get("r", "") or ""),
            "aa": bool(r.get("aa", 0)), "w": bool(r.get("w", 0)), "re": bool(r.get("re", 0)),
        })
    return bool(d.get("tidy", True)), rules


def _compile(r):
    src = r["f"] if r["re"] else re.escape(r["f"])
    if r["w"]:
        src = _WORD_L + "(?:" + src + ")" + _WORD_R
    return re.compile(src, 0 if r["aa"] else re.IGNORECASE)


def _expand(r, m):
    if not r["re"]:
        return r["r"]

    def sub(x):
        g = x.group(1)
        if g == "&":
            return m.group(0)
        try:
            return m.group(int(g)) or ""
        except (IndexError, re.error):
            return ""
    return _REF.sub(sub, r["r"])


def tidy_text(s):
    s = re.sub(r"\s*,(?:\s*,)+\s*", ", ", s)
    s = re.sub(r"^[\s,]+|[\s,]+$", "", s)
    s = re.sub(r"[ \t]{2,}", " ", s)
    return s.replace(" ,", ",")


def replace_all(text, rules, tidy=True):
    """one pass, all rules at once -> (new text, hits per rule)"""
    hits = [0] * len(rules)
    cands = []
    for i, r in enumerate(rules):
        if not r["on"] or not r["f"]:
            continue
        try:
            rx = _compile(r)
        except re.error:
            continue
        for m in rx.finditer(text):
            if m.end() > m.start():
                cands.append((m.start(), m.end(), i, m))
    cands.sort(key=lambda c: (c[0], -(c[1] - c[0]), c[2]))
    out, pos, changed = [], 0, False
    for s, e, i, m in cands:
        if s < pos:
            continue
        out.append(text[pos:s])
        out.append(_expand(rules[i], m))
        pos = e
        hits[i] += 1
        changed = True
    out.append(text[pos:])
    res = "".join(out)
    if tidy and changed:
        res = tidy_text(res)
    return res, hits


class TextReplace:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {
                    "forceInput": True,
                    "tooltip": "Text: upstream text to search; a list (batch prompts) is replaced item by item."}),
            },
            "optional": {
                "rules": ("STRING", {
                    "forceInput": True, "default": "",
                    "tooltip": "Rules: set in the rule rows on the node; all rules match in one pass."}),
            },
        }

    INPUT_IS_LIST = True
    RETURN_TYPES = ("STRING", "INT")
    RETURN_NAMES = ("STRING", "select")
    OUTPUT_IS_LIST = (True, False)
    OUTPUT_TOOLTIPS = (
        "Text: the text after all replacements.",
        "Select: 1 when nothing was replaced, 2 when anything was; link to Switch Any (GeN13) select.",
    )
    OUTPUT_NODE = True
    FUNCTION = "run"
    CATEGORY = "GeN13/text"
    DESCRIPTION = ("Find and replace with any number of rules in one pass; whole word, case and regex per rule, "
                   "live preview with the changes marked.")

    def run(self, text=None, rules=None):
        src = list(text) if isinstance(text, (list, tuple)) else [text]
        src = ["" if t is None else str(t) for t in src]
        raw = rules[0] if isinstance(rules, (list, tuple)) and rules else rules
        tidy, rl = parse_rules(raw)
        outs, total = [], 0
        for t in src:
            o, h = replace_all(t, rl, tidy)
            outs.append(o)
            total += sum(h)
        # g13_orig: the front end recomputes its preview from it; g13_repl: the text actually sent, read by a
        # history viewer (server.py) to show the replaced prompt instead of the upstream original
        return {"ui": {"g13_orig": src, "g13_repl": outs}, "result": (outs, 2 if total else 1)}


NODE_CLASS_MAPPINGS = {"TextReplaceGeN13": TextReplace}
NODE_DISPLAY_NAME_MAPPINGS = {"TextReplaceGeN13": "Text Replace (GeN13)"}
