#!/usr/bin/env bash
# 第一条命令：往 /tmp 写一个标记，并记录会话 id
set -euo pipefail
marker="/tmp/tmp-shared-probe.txt"
echo "PROBE $(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$marker"
echo "已写入: $marker"
echo "内容:   $(cat "$marker")"
echo "TMPDIR: ${TMPDIR:-<未设置>}"
echo "mount:  $(grep -E ' /tmp ' /proc/self/mountinfo | head -2)"
