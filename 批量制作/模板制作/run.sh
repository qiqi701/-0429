#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  echo "用法:"
  echo "  ./run.sh                # 检查依赖并运行 batch_sop_v2.py"
  echo "  ./run.sh --diagnose     # 检查依赖并运行 diagnose.py"
  echo "  ./run.sh --help         # 查看帮助"
}

MODE="batch"
if [[ "${1:-}" == "--diagnose" ]]; then
  MODE="diagnose"
elif [[ "${1:-}" == "--help" ]]; then
  usage
  exit 0
elif [[ -n "${1:-}" ]]; then
  echo "不支持的参数: $1"
  usage
  exit 1
fi

check_cmd() {
  local cmd="$1"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "缺少命令: $cmd"
    return 1
  fi
  return 0
}

echo "== 依赖检查 =="
check_cmd python3
check_cmd ffmpeg
check_cmd ffprobe

if ! python3 -c "from PIL import Image; print('Pillow OK')" >/dev/null 2>&1; then
  echo "缺少 Python 库: Pillow"
  echo "请先执行: python3 -m pip install Pillow"
  exit 1
fi

echo "依赖检查通过。"
echo

cd "$SCRIPT_DIR"

if [[ "$MODE" == "diagnose" ]]; then
  echo "== 运行 diagnose.py =="
  python3 diagnose.py
else
  echo "== 运行 batch_sop_v2.py =="
  python3 batch_sop_v2.py
fi
