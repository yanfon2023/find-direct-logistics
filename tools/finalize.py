#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把仓库模板里的占位符替换成实际信息。

用法：
    python tools/finalize.py --owner <GitHub用户名或组织> [--repo find-direct-logistics] [--holder "查56"] [--year 2026]

替换：__GITHUB_OWNER__ / __REPO_NAME__ / __COPYRIGHT_HOLDER__ / __YEAR__
"""
import argparse
import io
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
TARGETS = ["README.md", "LICENSE"]
PLACEHOLDERS = ["__GITHUB_OWNER__", "__REPO_NAME__", "__COPYRIGHT_HOLDER__", "__YEAR__"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--owner", required=True)
    ap.add_argument("--repo", default="find-direct-logistics")
    ap.add_argument("--holder", default="查56")
    ap.add_argument("--year", default="2026")
    args = ap.parse_args()

    mapping = {
        "__GITHUB_OWNER__": args.owner,
        "__REPO_NAME__": args.repo,
        "__COPYRIGHT_HOLDER__": args.holder,
        "__YEAR__": args.year,
    }
    changed = []
    for rel in TARGETS:
        path = os.path.join(ROOT, rel)
        if not os.path.exists(path):
            print("跳过（不存在）：%s" % rel)
            continue
        with io.open(path, "r", encoding="utf-8", newline="") as f:
            text = f.read()
        new = text
        for k, v in mapping.items():
            new = new.replace(k, v)
        if new != text:
            with io.open(path, "w", encoding="utf-8", newline="") as f:
                f.write(new)
            changed.append(rel)
    print("已更新：%s" % (", ".join(changed) if changed else "（无变化）"))
    left = []
    for rel in TARGETS:
        path = os.path.join(ROOT, rel)
        if os.path.exists(path):
            with io.open(path, "r", encoding="utf-8", newline="") as f:
                content = f.read()
            for k in PLACEHOLDERS:
                if k in content:
                    left.append("%s: %s" % (rel, k))
    if left:
        print("仍有未替换占位符：")
        for x in left:
            print("  - " + x)
        return 1
    print("占位符已全部替换")
    return 0


if __name__ == "__main__":
    sys.exit(main())
