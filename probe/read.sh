#!/usr/bin/env bash
# 第二条命令（独立 bash 调用）：检查上一条的标记还在不在
set -uo pipefail
marker="/tmp/tmp-shared-probe.txt"
if [ -f "$marker" ]; then
  echo "PASS  跨调用可见: $(cat "$marker")"
  echo "TMPDIR: ${TMPDIR:-<未设置>}"
  exit 0
fi

echo "FAIL  $marker 不存在 —— 仍是 per-call /tmp"
echo "       说明插件未安装，或改写没有生效（检查日志里的 tmp-shared 报错）"
echo "TMPDIR: ${TMPDIR:-<未设置>}"
echo "mount:  $(grep -E ' /tmp ' /proc/self/mountinfo | head -2)"
exit 1
