#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DeckCraft 模板拆解工具（确定性部分）。

用法：
  python3 analyze_pptx.py --input template.pptx --out <work>/template --id tpl_xxx

产物：
  <out>/tokens.json
  <out>/components/<archetype>.json
  <out>/registry-entry.json

仅做结构化提取；语义判断（when_to_use / 内容归类）由 agent 在此基础上补充。
"""

import argparse
import json
import os
import re
import zipfile
from collections import OrderedDict

EMU_PER_PT = 12700

DEFAULT_PALETTE = ["#0A84FF", "#1D1D1F", "#F5F5F7", "#FF9F0A", "#34C759"]
DEFAULT_FONTS = {"heading": "PingFang SC", "body": "PingFang SC"}


def safe_write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def read_theme(pptx_path):
    palette, fonts = [], []
    try:
        with zipfile.ZipFile(pptx_path) as zf:
            names = [n for n in zf.namelist() if n.startswith("ppt/theme/theme") and n.endswith(".xml")]
            xml = zf.read(names[0]).decode("utf-8", "ignore") if names else ""
            for val in re.findall(r'<a:srgbClr val="([0-9A-Fa-f]{6})"', xml):
                c = "#" + val.upper()
                if c not in palette:
                    palette.append(c)
            for face in re.findall(r'<a:latin typeface="([^"]+)"', xml):
                if face and face not in fonts:
                    fonts.append(face)
    except Exception:
        pass
    return palette[:6], fonts[:4]


ARCHETYPE_LABELS = {
    "cover": "封面",
    "toc": "目录",
    "divider": "章节过渡",
    "company_intro": "背景介绍",
    "architecture": "架构流程",
    "comparison_table": "对比表格",
    "project_plan": "项目计划",
    "ending": "结束页",
    "other": "其他",
}


def classify(slide, index, total, text):
    title = (text.split("\n")[0] if text else "").strip()
    if index == 0:
        return "cover"
    if index == total - 1:
        return "ending"
    if any(k in title for k in ("目录", "议程", "Agenda", "CONTENTS", "Contents")):
        return "toc"
    if any(k in title for k in ("谢谢", "Thank", "Q&A", "问答")):
        return "ending"
    try:
        if slide.shapes and any(getattr(s, "has_table", False) and s.has_table for s in slide.shapes):
            return "comparison_table"
    except Exception:
        pass
    non_empty = [s for s in slide.shapes if getattr(s, "has_text_frame", False) and s.text_frame.text.strip()]
    if len(non_empty) <= 2 and len(text) <= 30:
        return "divider"
    if len(slide.shapes) >= 12:
        return "architecture"
    return "company_intro"


def shape_slots(slide):
    slots = []
    for sh in slide.shapes:
        if not getattr(sh, "has_text_frame", False):
            continue
        txt = sh.text_frame.text.strip()
        if not txt:
            continue
        try:
            width_pt = max(1.0, sh.width / EMU_PER_PT)
            height_pt = max(1.0, sh.height / EMU_PER_PT)
            size = 18.0
            for p in sh.text_frame.paragraphs:
                for r in p.runs:
                    if r.font.size:
                        size = r.font.size.pt
                        break
            max_chars = max(4, int(width_pt / max(6.0, size * 0.55)))
            max_lines = max(1, int(height_pt / max(10.0, size * 1.35)))
        except Exception:
            width_pt = height_pt = 0
            max_chars, max_lines = 20, 3
        slots.append({
            "id": (sh.name or "text").strip().replace(" ", "_")[:40],
            "type": "text",
            "text": txt[:120],
            "rect": [
                round(sh.left / EMU_PER_PT, 1) if sh.left is not None else 0,
                round(sh.top / EMU_PER_PT, 1) if sh.top is not None else 0,
                round(width_pt, 1),
                round(height_pt, 1),
            ],
            "maxChars": max_chars,
            "maxLines": max_lines,
        })
    return slots[:12]


def analyze(input_path, out_dir, template_id):
    result = {
        "status": "ok",
        "templateId": template_id,
        "slideCount": 0,
        "archetypes": [],
        "tokensPath": os.path.join(out_dir, "tokens.json"),
        "componentPaths": [],
        "confidence": 0.0,
        "warnings": [],
    }
    palette, theme_fonts = read_theme(input_path)
    if not palette:
        palette = list(DEFAULT_PALETTE)
        result["warnings"].append("未读取到主题色，使用默认色板")
    fonts = {
        "heading": theme_fonts[0] if theme_fonts else DEFAULT_FONTS["heading"],
        "body": theme_fonts[1] if len(theme_fonts) > 1 else (theme_fonts[0] if theme_fonts else DEFAULT_FONTS["body"]),
    }

    try:
        from pptx import Presentation
        prs = Presentation(input_path)
    except Exception as e:
        result["status"] = "failed"
        result["warnings"].append("python-pptx 无法打开文件: %s" % e)
        safe_write_json(os.path.join(out_dir, "registry-entry.json"), {
            "id": template_id,
            "name": os.path.splitext(os.path.basename(input_path))[0],
            "slideCount": 0,
            "archetypes": [],
            "palette": palette,
            "fonts": fonts,
            "warnings": result["warnings"],
        })
        print(json.dumps(result, ensure_ascii=False))
        return 1

    total = len(prs.slides)
    result["slideCount"] = total
    aspect = "16:9"
    try:
        ratio = float(prs.slide_width) / float(prs.slide_height)
        if abs(ratio - 4 / 3) < 0.05:
            aspect = "4:3"
    except Exception:
        pass

    components = OrderedDict()
    for idx, slide in enumerate(prs.slides):
        texts = []
        for sh in slide.shapes:
            if getattr(sh, "has_text_frame", False) and sh.text_frame.text.strip():
                texts.append(sh.text_frame.text.strip())
        text = "\n".join(texts)
        archetype = classify(slide, idx, total, text)
        if archetype not in components:
            components[archetype] = {
                "archetype": archetype,
                "render_mode": "direct_clone" if archetype in ("cover", "divider", "ending") else "slot_fill",
                "source_slide_index": idx + 1,
                "when_to_use": {
                    "cover": "开场标题页",
                    "toc": "内容导航",
                    "divider": "章节过渡",
                    "company_intro": "背景与能力介绍",
                    "architecture": "架构/流程/关系图",
                    "comparison_table": "方案对比与优劣分析",
                    "ending": "致谢与联系方式",
                }.get(archetype, "通用内容页"),
                "slots": shape_slots(slide),
                "capacity_limits": {
                    "maxColumns": 4,
                    "maxRows": 5,
                    "maxCharsPerCell": 20,
                    "notes": "按占位符宽高保守估算，超出则拆页",
                },
            }
    for arch, comp in components.items():
        path = os.path.join(out_dir, "components", "%s.json" % arch)
        safe_write_json(path, comp)
        result["componentPaths"].append(path)
    result["archetypes"] = list(components.keys())

    title = os.path.splitext(os.path.basename(input_path))[0]
    try:
        core = prs.core_properties
        if core and core.title:
            title = core.title.strip() or title
    except Exception:
        pass

    tokens = {
        "colors": {
            "primary": palette[0],
            "secondary": palette[1] if len(palette) > 1 else "#1D1D1F",
            "accent": palette[2] if len(palette) > 2 else palette[0],
            "bg": "#FFFFFF",
            "text": "#1D1D1F",
            "muted": "#6E6E73",
        },
        "palette": palette,
        "fonts": fonts,
        "typeScale": {"title": 40, "section": 28, "body": 18, "small": 14},
        "safeMargin": {"top": 48, "right": 48, "bottom": 48, "left": 48},
        "radius": 12,
        "aspect": aspect,
    }
    safe_write_json(os.path.join(out_dir, "tokens.json"), tokens)

    entry = {
        "id": template_id,
        "name": title,
        "source": "uploaded",
        "status": "ready",
        "slideCount": total,
        "aspect": aspect,
        "palette": palette,
        "fonts": fonts,
        "styleTags": ["上传"],
        "scenarios": [],
        "capacity": {"maxColumns": 4, "maxRows": 5, "maxCharsPerCell": 20, "note": "由模板占位符估算"},
        "previews": [],
        "archetypes": [
            {
                "key": k,
                "label": ARCHETYPE_LABELS.get(k, k),
                "track": v["render_mode"],
                "whenToUse": v["when_to_use"],
                "sourceSlide": v["source_slide_index"],
            }
            for k, v in components.items()
        ],
        "warnings": result["warnings"],
    }
    safe_write_json(os.path.join(out_dir, "registry-entry.json"), entry)
    result["confidence"] = 0.6 if components else 0.2
    print(json.dumps(result, ensure_ascii=False))
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--id", required=True)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    return analyze(args.input, args.out, args.id)


if __name__ == "__main__":
    raise SystemExit(main())
