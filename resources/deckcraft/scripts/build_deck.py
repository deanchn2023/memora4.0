#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DeckCraft 占位模板确定性生成器（P0 兜底）。

用法：
  python3 build_deck.py --tokens tokens.json --out output.pptx \
      --title "商务提案" --pages 12 --query "给客户汇报 Q3 交付成果"

产物：16:9 PPTX，页型覆盖 cover / toc / divider / content / table / ending。
不做母版克隆；真实模板克隆由 agent 在模板资产可用时自行完成。
"""

import argparse
import json
import os

from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR

W, H = 13.333, 7.5
SECTIONS = ["背景与目标", "方案与进展", "数据与洞察", "风险与计划", "总结与下一步"]


def rgb(value, fallback="1D1D1F"):
    s = str(value or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        s = fallback
    return RGBColor(int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))


def load_tokens(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            t = json.load(f)
    except Exception:
        t = {}
    colors = t.get("colors") or {}
    palette = t.get("palette") or []
    primary = colors.get("primary") or (palette[0] if palette else "#0A84FF")
    dark = bool(t.get("dark"))
    return {
        "primary": primary,
        "secondary": colors.get("secondary") or "#1D1D1F",
        "accent": colors.get("accent") or primary,
        "bg": colors.get("bg") or ("#1C1C1E" if dark else "#FFFFFF"),
        "text": colors.get("text") or ("#F5F5F7" if dark else "#1D1D1F"),
        "muted": colors.get("muted") or ("#A1A1AA" if dark else "#6E6E73"),
        "palette": palette or [primary, "#1D1D1F", "#F5F5F7", "#FF9F0A", "#34C759"],
        "fonts": t.get("fonts") or {"heading": "PingFang SC", "body": "PingFang SC"},
        "dark": dark,
        "margin": t.get("safeMargin") or {"top": 48, "right": 48, "bottom": 48, "left": 48},
    }


def add_rect(slide, x, y, w, h, fill, line=None):
    from pptx.enum.shapes import MSO_SHAPE
    shp = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    shp.fill.solid()
    shp.fill.fore_color.rgb = fill
    if line is None:
        shp.line.fill.background()
    else:
        shp.line.color.rgb = line
    return shp


def add_text(slide, x, y, w, h, text, size, color, font, bold=False,
             align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP, spacing=1.0):
    box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = box.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = Pt(2)
    tf.margin_top = tf.margin_bottom = Pt(1)
    p = tf.paragraphs[0]
    p.alignment = align
    p.line_spacing = spacing
    run = p.add_run()
    run.text = str(text)
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.name = font
    run.font.color.rgb = color
    return box


def add_bullets(slide, x, y, w, h, items, size, color, font, bullet_color):
    box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = box.text_frame
    tf.word_wrap = True
    tf.margin_left = tf.margin_right = Pt(4)
    for i, item in enumerate(items[:5]):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.space_after = Pt(10)
        p.line_spacing = 1.25
        r1 = p.add_run()
        r1.text = "• "
        r1.font.size = Pt(size)
        r1.font.name = font
        r1.font.color.rgb = bullet_color
        r2 = p.add_run()
        r2.text = str(item)[:90]
        r2.font.size = Pt(size)
        r2.font.name = font
        r2.font.color.rgb = color
    return box


def footer(slide, idx, total, tk):
    add_text(slide, 0.55, H - 0.45, 6.0, 0.28, "DeckCraft · 占位模板生成", 9, rgb(tk["muted"]), tk["fonts"]["body"])
    add_text(slide, W - 1.2, H - 0.45, 0.7, 0.28, "%02d / %02d" % (idx, total), 9,
             rgb(tk["muted"]), tk["fonts"]["body"], align=PP_ALIGN.RIGHT)


def bg(slide, tk):
    add_rect(slide, 0, 0, W, H, rgb(tk["bg"]))


def cover(slide, tk, title, subtitle, idx, total):
    bg(slide, tk)
    add_rect(slide, 0, 0, 0.18, H, rgb(tk["primary"]))
    add_rect(slide, 0.9, 2.1, 1.1, 0.08, rgb(tk["primary"]))
    add_text(slide, 0.9, 2.35, 11.2, 1.2, title or "演示文稿", 40, rgb(tk["text"]), tk["fonts"]["heading"], bold=True)
    add_text(slide, 0.95, 3.55, 10.6, 0.8, subtitle or "由 DeckCraft 生成", 18, rgb(tk["muted"]), tk["fonts"]["body"])
    add_text(slide, 0.95, 5.9, 6.0, 0.4, "MEMORA · DECKCRAFT", 11, rgb(tk["muted"]), tk["fonts"]["body"])
    footer(slide, idx, total, tk)


def toc(slide, tk, sections, idx, total):
    bg(slide, tk)
    add_text(slide, 0.9, 0.65, 6.0, 0.6, "目录", 30, rgb(tk["text"]), tk["fonts"]["heading"], bold=True)
    add_rect(slide, 0.92, 1.3, 0.9, 0.06, rgb(tk["primary"]))
    y = 1.85
    for i, name in enumerate(sections[:6]):
        add_text(slide, 0.95, y, 0.7, 0.5, "%02d" % (i + 1), 16, rgb(tk["primary"]), tk["fonts"]["heading"], bold=True)
        add_text(slide, 1.7, y, 8.5, 0.5, name, 18, rgb(tk["text"]), tk["fonts"]["body"])
        add_rect(slide, 1.7, y + 0.5, 10.2, 0.01, rgb(tk["muted"]))
        y += 0.78
    footer(slide, idx, total, tk)


def divider(slide, tk, number, name, idx, total):
    bg(slide, tk)
    add_rect(slide, 0, 0, W, H, rgb(tk["primary"]) if not tk["dark"] else rgb("#004D26"))
    add_text(slide, 0.95, 1.5, 3.0, 1.4, "%02d" % number, 64, rgb("#FFFFFF"), tk["fonts"]["heading"], bold=True)
    add_text(slide, 0.98, 3.0, 10.5, 1.0, name, 34, rgb("#FFFFFF"), tk["fonts"]["heading"], bold=True)
    add_rect(slide, 1.0, 4.2, 1.4, 0.08, rgb("#FFFFFF"))
    footer(slide, idx, total, {"muted": "#FFFFFF", "fonts": tk["fonts"]})


def content(slide, tk, title, section, page_in_section, idx, total):
    bg(slide, tk)
    add_text(slide, 0.9, 0.6, 10.5, 0.6, title, 28, rgb(tk["text"]), tk["fonts"]["heading"], bold=True)
    add_text(slide, 0.92, 1.25, 4.0, 0.3, section.upper() if section.isascii() else section, 11,
             rgb(tk["primary"]), tk["fonts"]["body"], bold=True)
    add_rect(slide, 0.92, 1.62, 11.5, 0.01, rgb(tk["muted"]))
    bullets = [
        "%s：本页聚焦「%s」，先给结论再展开依据。" % (section, title),
        "关键进展：按里程碑拆解当前状态，明确已完成与进行中事项。",
        "支撑数据：用可核对的口径说明变化，避免模糊表述。",
        "下一步：列出责任人、时间点与验收标准。",
        "风险提示：提前暴露依赖与不确定性，给出应对方案。",
    ]
    add_bullets(slide, 0.95, 2.0, 7.3, 4.2, bullets, 16, rgb(tk["text"]), tk["fonts"]["body"], rgb(tk["primary"]))
    # 右侧强调卡
    add_rect(slide, 8.7, 2.0, 3.7, 2.4, rgb(tk["palette"][2] if len(tk["palette"]) > 2 else "#F5F5F7"))
    add_text(slide, 8.95, 2.25, 3.2, 0.4, "本页要点", 13, rgb(tk["muted"]), tk["fonts"]["body"], bold=True)
    add_text(slide, 8.95, 2.75, 3.2, 1.2, title, 22, rgb(tk["text"]), tk["fonts"]["heading"], bold=True)
    add_text(slide, 8.95, 3.85, 3.2, 0.4, "第 %d 页 · %s" % (idx, section), 10, rgb(tk["muted"]), tk["fonts"]["body"])
    footer(slide, idx, total, tk)


def table_page(slide, tk, idx, total):
    bg(slide, tk)
    add_text(slide, 0.9, 0.6, 10.5, 0.6, "关键对比", 28, rgb(tk["text"]), tk["fonts"]["heading"], bold=True)
    add_rect(slide, 0.92, 1.3, 0.9, 0.06, rgb(tk["primary"]))
    rows, cols = 5, 4
    left, top, width, height = Inches(0.9), Inches(1.8), Inches(11.5), Inches(4.2)
    shape = slide.shapes.add_table(rows, cols, left, top, width, height)
    table = shape.table
    headers = ["维度", "现状", "目标", "负责人"]
    data = [
        ["进度", "按计划推进", "按期交付", "项目组"],
        ["质量", "核心链路稳定", "缺陷率下降", "研发"],
        ["成本", "资源投入可控", "单位成本优化", "财务"],
        ["风险", "依赖项待确认", "提前解除", "PMO"],
    ]
    for c in range(cols):
        cell = table.cell(0, c)
        cell.text = headers[c]
        for p in cell.text_frame.paragraphs:
            for r in p.runs:
                r.font.size = Pt(14)
                r.font.bold = True
                r.font.name = tk["fonts"]["heading"]
                r.font.color.rgb = rgb("#FFFFFF")
        cell.fill.solid()
        cell.fill.fore_color.rgb = rgb(tk["primary"])
    for r in range(1, rows):
        for c in range(cols):
            cell = table.cell(r, c)
            cell.text = data[r - 1][c]
            for p in cell.text_frame.paragraphs:
                for run in p.runs:
                    run.font.size = Pt(13)
                    run.font.name = tk["fonts"]["body"]
                    run.font.color.rgb = rgb(tk["text"])
    footer(slide, idx, total, tk)


def ending(slide, tk, idx, total):
    bg(slide, tk)
    add_rect(slide, 0, 0, W, 0.16, rgb(tk["primary"]))
    add_text(slide, 0.9, 2.4, 11.2, 1.1, "谢谢观看", 44, rgb(tk["text"]), tk["fonts"]["heading"], bold=True)
    add_text(slide, 0.95, 3.65, 10.5, 0.6, "由 Memora DeckCraft 生成 · 可继续在 PowerPoint / Keynote 中编辑", 15,
             rgb(tk["muted"]), tk["fonts"]["body"])
    add_rect(slide, 0.95, 4.5, 1.3, 0.08, rgb(tk["primary"]))
    footer(slide, idx, total, tk)


def plan(total):
    total = max(3, min(30, int(total)))
    pages = []
    divider_at = set()
    if total >= 8:
        divider_at.add(3)
        divider_at.add(3 + max(1, (total - 6) // 2))
    table_at = max(4, total // 2) if total >= 8 else -1
    for i in range(total):
        if i == 0:
            pages.append("cover")
        elif i == total - 1:
            pages.append("ending")
        elif total >= 6 and i == 1:
            pages.append("toc")
        elif i in divider_at:
            pages.append("divider")
        elif i == table_at:
            pages.append("table")
        else:
            pages.append("content")
    return pages


def build(tokens_path, out_path, title, total, query):
    tk = load_tokens(tokens_path)
    prs = Presentation()
    prs.slide_width = Inches(W)
    prs.slide_height = Inches(H)
    blank = prs.slide_layouts[6]
    kinds = plan(total)
    total = len(kinds)
    sections = SECTIONS[:]
    divider_no = 0
    section_no = 0
    for i, kind in enumerate(kinds, start=1):
        slide = prs.slides.add_slide(blank)
        if kind == "cover":
            cover(slide, tk, title, query[:70] or "由 DeckCraft 生成", i, total)
        elif kind == "toc":
            toc(slide, tk, sections, i, total)
        elif kind == "divider":
            divider_no += 1
            section_no = min(len(sections) - 1, divider_no - 1)
            divider(slide, tk, divider_no, sections[section_no], i, total)
        elif kind == "table":
            table_page(slide, tk, i, total)
        elif kind == "ending":
            ending(slide, tk, i, total)
        else:
            section = sections[min(len(sections) - 1, section_no)]
            content(slide, tk, "%s · 要点 %d" % (section, i), section, 1, i, total)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    prs.save(out_path)
    print(json.dumps({
        "status": "ok",
        "outputPath": os.path.abspath(out_path),
        "slideCount": total,
        "pages": [{"index": i + 1, "archetype": k, "status": "done"} for i, k in enumerate(kinds)],
    }, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tokens", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--title", default="演示文稿")
    ap.add_argument("--pages", type=int, default=12)
    ap.add_argument("--query", default="")
    args = ap.parse_args()
    build(args.tokens, args.out, args.title, args.pages, args.query)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
