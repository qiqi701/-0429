#!/usr/bin/env bash
# 在「本脚本所在目录」执行：安装依赖并运行切章
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
python3 -m pip install -q -r requirements.txt
exec python3 novel_chapter.py "$@"
