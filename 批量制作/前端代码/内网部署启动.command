#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
PORT="${PORT:-8787}"

print_lan_urls() {
  local found=0
  while IFS= read -r ip; do
    if [[ -n "$ip" ]]; then
      echo "  - http://${ip}:${PORT}"
      found=1
    fi
  done < <(ifconfig | awk '/inet / && $2 !~ /^127\./ {print $2}')
  if [[ "$found" -eq 0 ]]; then
    echo "  - 未检测到局域网 IP，请确认这台 Mac 已连接 Wi-Fi 或网线。"
  fi
}

clear
echo "========================================"
echo " 小说视频生产平台 · 内网部署启动器"
echo "========================================"
echo ""
echo "1. 正在构建前端稳定包..."
npm run build
echo ""
echo "2. 构建完成，正在启动内网服务..."
echo "   服务启动后会自动打印局域网访问地址。"
echo "   同事可直接访问终端里显示的 http://局域网IP:8787"
echo ""

existing_pids=("${(@f)$(lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null || true)}")
if [[ "${#existing_pids[@]}" -gt 0 && -n "${existing_pids[1]}" ]]; then
  echo "检测到已有内网服务正在运行：PID ${existing_pids[*]}"
  echo "当前可访问地址："
  print_lan_urls
  echo ""
  echo "如果你想让这个窗口接管服务，请输入 y 并回车；"
  echo "如果同事正在使用，直接按回车保留旧服务。"
  read "reply?是否停止旧服务并在当前窗口重新启动？[y/N] "
  if [[ "$reply" != "y" && "$reply" != "Y" ]]; then
    echo ""
    echo "已保留现有服务。本窗口可以关闭；同事继续访问上面的地址。"
    echo "按任意键关闭窗口。"
    read -k 1
    exit 0
  fi
  echo "正在停止旧服务..."
  kill "${existing_pids[@]}" 2>/dev/null || true
  sleep 1
  still_running=("${(@f)$(lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null || true)}")
  if [[ "${#still_running[@]}" -gt 0 && -n "${still_running[1]}" ]]; then
    echo "旧服务暂时没有退出，请稍后再试。仍在运行：PID ${still_running[*]}"
    echo "按任意键关闭窗口。"
    read -k 1
    exit 1
  fi
  echo "旧服务已停止，准备重新启动。"
  echo ""
fi

echo "按 Ctrl+C 可以停止服务。"
echo ""
npm run api:lan
