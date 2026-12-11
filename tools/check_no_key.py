#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发布前体检：确认仓库里没有明文 API Key。

用法：
    python tools/check_no_key.py            # 检查仓库根目录
    python tools/check_no_key.py <目录>
退出码 0 = 通过，1 = 发现问题。

说明：文档里的占位写法（xxx / your_key / <...> / example）不算问题。
"""
import os
import re
import sys

KEY_RE = re.compile(r"\blq_[A-Za-z0-9_\-]{8,}\b")
ASSIGN_RE = re.compile(r"""["']?(?:api[_-]?key|apikey)["']?\s*[:=]\s*["']([^"']{6,})["']""", re.I)
PLACEHOLDER_RE = re.compile(r"xxx|your[_-]?key|example|placeholder|<[^>]+>|\*", re.I)

SKIP_DIRS = {".git", "node_modules", "__pycache__"}
TEXT_EXT = {".md", ".json", ".mjs", ".js", ".ts", ".py", ".txt", ".html", ".yml", ".yaml", ".ps1", ".sh"}


def iter_files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            path = os.path.join(dirpath, name)
            ext = os.path.splitext(name)[1].lower()
            if ext in TEXT_EXT or name in (".gitignore", ".gitattributes", "LICENSE"):
                yield path


def main():
    root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), ".."))
    problems = []
    scanned = 0
    for path in iter_files(root):
        try:
            with open(path, "r", encoding="utf-8") as f:
                text = f.read()
        except (UnicodeDecodeError, OSError):
            continue
        scanned += 1
        rel = os.path.relpath(path, root)
        for m in KEY_RE.finditer(text):
            problems.append("%s: 疑似明文 Key -> %s" % (rel, m.group(0)))
        for m in ASSIGN_RE.finditer(text):
            value = m.group(1).strip()
            if value and not PLACEHOLDER_RE.search(value):
                problems.append("%s: api_key 被赋值 -> %s" % (rel, value[:12] + "..."))
    print("扫描文件: %d" % scanned)
    if problems:
        print("发现 %d 个问题：" % len(problems))
        for p in problems:
            print("  - " + p)
        return 1
    print("通过：未发现明文 API Key")
    return 0


if __name__ == "__main__":
    sys.exit(main())
