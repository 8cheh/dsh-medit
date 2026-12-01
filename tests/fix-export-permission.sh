#!/usr/bin/env bash
# 修复「导出音频到 C 盘失败」的权限问题（macOS / Linux）。
#
# 这个脚本主要针对 Windows 的完整性级别问题，见 check-export-permission.py。
# 在 macOS / Linux 上，导出失败通常是这几个原因：
#   1. 目标目录不存在
#   2. 没有写权限
#   3. macOS 的 TCC 保护（Music/Desktop/Documents 需要授权）
#
# 用法：
#   ./fix-export-permission.sh [目录]
#
# 默认检查 ~/Music。

set -euo pipefail

TARGET="${1:-$HOME/Music}"

echo
echo "目标目录: $TARGET"
echo

if [ ! -d "$TARGET" ]; then
    echo "目录不存在，创建它："
    mkdir -p "$TARGET"
    echo "  已创建"
fi

echo "检查写权限..."
PROBE="$TARGET/.permission_probe_$$"
if touch "$PROBE" 2>/dev/null; then
    rm -f "$PROBE"
    echo "  可以写 ✓"
else
    echo "  不能写 ✗"
    echo
    if [[ "$(uname -s)" == "Darwin" ]]; then
        echo "macOS 上 ~/Music 受 TCC 保护。给终端授予「文件和文件夹」权限："
        echo "  系统设置 → 隐私与安全性 → 文件和文件夹 → 勾选你的终端"
        echo
        echo "或者把导出目录改到不受保护的位置，比如 ~/Downloads 之外的自建目录。"
    else
        echo "检查目录权限："
        ls -ld "$TARGET"
        echo
        echo "修复（把当前用户设为所有者）："
        echo "  sudo chown -R $(whoami) \"$TARGET\""
    fi
    exit 1
fi

echo
echo "完成。如果 medit 导出仍然失败，运行诊断："
echo "  <medit-venv>/bin/python tests/check-export-permission.py \"$TARGET\""
