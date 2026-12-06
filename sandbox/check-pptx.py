#!/usr/bin/env python3
"""Cheap structural check for a generated .pptx: overlaps, bleed, tiny type, empty slides.

Usage: python3 check-pptx.py deck.pptx
Exit code 1 when something needs fixing, with one line per problem.
"""
import sys

from pptx import Presentation
from pptx.util import Emu, Pt

MARGIN = Emu(9144)  # 0.01 in


def rect(shape):
    return shape.left, shape.top, shape.left + shape.width, shape.top + shape.height


def overlap(a, b):
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    w = max(0, min(ax2, bx2) - max(ax1, bx1))
    h = max(0, min(ay2, by2) - max(ay1, by1))
    return w * h


def main(path):
    prs = Presentation(path)
    width, height = prs.slide_width, prs.slide_height
    problems = []
    for index, slide in enumerate(prs.slides, 1):
        texts = [s for s in slide.shapes if s.has_text_frame and s.text.strip()]
        if len(slide.shapes) <= 2:
            problems.append(f"第 {index} 页几乎是空的")
        for shape in slide.shapes:
            if shape.left < -MARGIN or shape.top < -MARGIN or shape.left + shape.width > width + MARGIN or shape.top + shape.height > height + MARGIN:
                problems.append(f"第 {index} 页有元素出血：{shape.text.strip()[:30] if shape.has_text_frame else shape.shape_type}")
            if shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    for run in paragraph.runs:
                        if run.font.size is not None and run.font.size < Pt(9):
                            problems.append(f"第 {index} 页字号 {run.font.size.pt:.0f}pt 过小：{run.text[:20]}")
        for i, first in enumerate(texts):
            for second in texts[i + 1:]:
                a, b = rect(first), rect(second)
                small = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]))
                if small <= 0:
                    continue
                if overlap(a, b) / small > 0.35:
                    problems.append(f"第 {index} 页文字重叠：{first.text.strip()[:24]!r} 与 {second.text.strip()[:24]!r}")
    if problems:
        print("\n".join(problems[:40]))
        print(f"共 {len(problems)} 处，改完再跑一次。")
        return 1
    print(f"ok：{len(prs.slides)} 页，没有文字重叠、出血或过小字号。")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("用法：python3 check-pptx.py 文件.pptx")
        sys.exit(2)
    try:
        sys.exit(main(sys.argv[1]))
    except ImportError:
        print("缺 python-pptx：python3 -m pip install python-pptx")
        sys.exit(2)
