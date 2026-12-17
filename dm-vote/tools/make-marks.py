# 最後更新：2026-12-17 21:09（台北）
# 誰幫忙的：OpenBot／Claude
# 修改摘要：同一行左右靠很近的框合併成一個（簡報換成 PDF 匯出版後 Q11 被切成兩段）
#
# 用法：python3 tools/make-marks.py
# 簡報重新匯出後要再跑一次。標題列（最上面那條）不算，只抓對話框裡的變化。
import json
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
bank = json.loads((ROOT / "questions.private.json").read_text(encoding="utf8"))["questions"]
W, H, TOP = 1600, 900, 133          # 投影片尺寸；TOP 以上是標題列
PAD = 10                            # 強調框往外多留幾格


def regions(q_img, a_img):
    diff = ImageChops.difference(q_img.convert("L"), a_img.convert("L")).point(lambda v: 255 if v > 40 else 0)
    diff = diff.filter(ImageFilter.MaxFilter(21))            # 同一句話裡的字連在一起
    m = np.array(diff) > 0
    m[:TOP] = False
    small = m[::6, ::6]
    seen = np.zeros_like(small)
    boxes = []
    for y, x in zip(*np.nonzero(small)):
        if seen[y, x]:
            continue
        todo, seen[y, x] = deque([(y, x)]), True
        y0 = y1 = y
        x0 = x1 = x
        n = 0
        while todo:
            cy, cx = todo.popleft()
            n += 1
            y0, y1, x0, x1 = min(y0, cy), max(y1, cy), min(x0, cx), max(x1, cx)
            for ny in (cy - 1, cy, cy + 1):
                for nx in (cx - 1, cx, cx + 1):
                    if 0 <= ny < small.shape[0] and 0 <= nx < small.shape[1] and small[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        todo.append((ny, nx))
        if n >= 12:
            boxes.append([x0 * 6 - PAD, y0 * 6 - PAD, (x1 + 1) * 6 + PAD, (y1 + 1) * 6 + PAD])
    # 重疊的框合併
    merged = True
    while merged:
        merged = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                if a[0] <= b[2] and b[0] <= a[2] and a[1] <= b[3] and b[1] <= a[3]:
                    boxes[i] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]
                    boxes.pop(j)
                    merged = True
                    break
            if merged:
                break
    # 同一行、左右只隔一點點的框也合併（避免一句話被切成兩段螢光）
    merged = True
    while merged:
        merged = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                overlap = min(a[3], b[3]) - max(a[1], b[1])
                gap = max(a[0], b[0]) - min(a[2], b[2])
                if overlap > 0.6 * min(a[3] - a[1], b[3] - b[1]) and gap < 24:
                    boxes[i] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]
                    boxes.pop(j)
                    merged = True
                    break
            if merged:
                break
    out = []
    for x0, y0, x1, y1 in sorted(boxes, key=lambda b: (b[1], b[0])):
        x0, y0, x1, y1 = max(0, x0), max(TOP, y0), min(W, x1), min(H, y1)
        out.append([round(x0 / W * 100, 2), round(y0 / H * 100, 2), round((x1 - x0) / W * 100, 2), round((y1 - y0) / H * 100, 2)])
    return out


# 柏文 2026-12-17 逐題指定（優先於自動偵測）：
#   數字清單＝只留自動偵測到的第幾個框（從 0 起算，順序是由上而下、由左而右）
#   "none"＝這題不畫螢光筆
#   {"boxes": [...]}＝直接指定位置（投影片寬高的百分比 [左, 上, 寬, 高]，黑底的位置再加 "dark"）
# 原則：回覆別人訊息時上面那塊灰色摘要會重複，不畫。
MANUAL = {
    1: [1, 0],            # 左邊最上面的「陳大弋」、右邊最上面的「Jesse 傑哥」
    2: "none",
    5: [0, 2],            # 中間那塊是回覆摘要，不畫
    6: [0, 2, 3],         # 右上那塊是回覆摘要，不畫
    7: "none",            # 試過標題橘字，螢光蓋上去字反而不明顯，柏文決定不畫
    9: [0],               # 只留巧達左上「玩到底」
    11: [0, 1, 2, 3, 5, 6, 7, 8, 9, 10],   # 第 5 個是「比較好」被往後推造成的雜訊，不畫
    12: "none",
    14: [0, 1],           # 只留總金額 300 與 999
    15: "none",
}

marks = {}
for i, q in enumerate(bank):
    a = Image.open(ROOT / "slides" / q["slide_a"])
    b = Image.open(ROOT / "slides" / q["slide_q"])
    auto = regions(b, a)
    rule = MANUAL.get(i + 1)
    if rule == "none":
        marks[q["slide_a"]] = []
    elif isinstance(rule, dict):
        marks[q["slide_a"]] = rule["boxes"]
    elif isinstance(rule, list):
        marks[q["slide_a"]] = [auto[k] for k in rule]
    else:
        marks[q["slide_a"]] = auto
    print(f"Q{i + 1:<2} {len(marks[q['slide_a']])} 個強調框{'（手動指定）' if rule is not None else ''}")

(ROOT / "slides" / "marks.json").write_text(json.dumps(marks, ensure_ascii=False, indent=1) + "\n", encoding="utf8")
print("已寫入 slides/marks.json（單位：投影片寬高的百分比 [左, 上, 寬, 高]）")
