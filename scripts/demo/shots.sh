#!/bin/bash
# 重新生成说明文档里的界面截图（在 Mac 上、项目根目录运行）：
#   bash scripts/demo/shots.sh <临时文件夹> [light|dark]
# 会在临时文件夹里生成一份虚构的演示数据，启动应用逐个界面截图，结果放在 <临时文件夹>/shots-<主题>/。
set -e
cd "$(dirname "$0")/../.."
TMP="$1"; THEME="${2:-light}"
if [ -z "$TMP" ]; then echo "用法：bash scripts/demo/shots.sh <临时文件夹> [light|dark]"; exit 1; fi
DATA="$TMP/data-$THEME"; OUT="$TMP/shots-$THEME"
mkdir -p "$OUT"
node scripts/demo/make-data.js "$DATA"
# 假麦克风：没接麦克风的电脑也能进到录音界面；两倍清晰度；按 sRGB 出图，颜色才和界面一致
MINUTES_DATA="$DATA" MINUTES_THEME="$THEME" MINUTES_HIDDEN=1 MINUTES_QUIT=1 MINUTES_NO_WARM=1 \
MINUTES_EVAL="const OUT='$OUT'; $(cat scripts/demo/shots.js)" \
  npx electron . --force-device-scale-factor=2 --force-color-profile=srgb --use-fake-device-for-media-stream 2>&1 | grep -E "脚本结果|自测失败" || true
ls "$OUT"
