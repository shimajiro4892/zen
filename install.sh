#!/bin/sh
# Zen を cmux に入れる（入れ直す）。
#
#   ./install.sh            テーマとサイドバーを置き、cmux で選ぶ
#   ./install.sh --no-apply ファイルを置くだけ（cmux の設定は変えない）
#
# 置き換える前のファイルは、中身が違うときだけ <名前>.<日時>.bak として残す。

set -eu

apply=1
for arg in "$@"; do
  case "$arg" in
    --no-apply) apply=0 ;;
    -h|--help)
      sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *)
      echo "不明な引数: $arg" >&2
      exit 2 ;;
  esac
done

src=$(cd "$(dirname "$0")" && pwd)
# cmux は XDG_CONFIG_HOME を見ずに ~/.config を読むので、ここも固定する。
config="$HOME/.config"
stamp=$(date +%Y%m%d-%H%M%S)

# ファイルを置く。同じ中身なら何もしない。違う中身があれば退避してから置く。
place() {
  from=$1
  to=$2
  mkdir -p "$(dirname "$to")"
  if [ -f "$to" ]; then
    if cmp -s "$from" "$to"; then
      echo "  変更なし: $to"
      return
    fi
    cp -p "$to" "$to.$stamp.bak"
    echo "  退避:     $to.$stamp.bak"
  fi
  cp "$from" "$to"
  echo "  配置:     $to"
}

echo "テーマ"
place "$src/theme/Zen Shiro" "$config/ghostty/themes/Zen Shiro"
place "$src/theme/Zen Sumi"  "$config/ghostty/themes/Zen Sumi"

echo "サイドバー"
place "$src/sidebar/zen.js" "$config/cmux/sidebars/zen.js"

# cmux の CLI を探す。PATH になければアプリの中のものを使う。
cmux_bin=$(command -v cmux 2>/dev/null || true)
if [ -z "$cmux_bin" ] && [ -x /Applications/cmux.app/Contents/Resources/bin/cmux ]; then
  cmux_bin=/Applications/cmux.app/Contents/Resources/bin/cmux
fi

if [ -z "$cmux_bin" ]; then
  echo
  echo "cmux が見つからないので、ファイルを置くところで止めました。"
  echo "cmux を入れてから、もう一度 ./install.sh を実行してください。"
  exit 0
fi

echo "検証"
"$cmux_bin" sidebar validate zen

if [ "$apply" -eq 0 ]; then
  echo
  echo "--no-apply のため、cmux の設定は変えていません。選ぶときは次を実行します。"
  echo "  cmux themes set --light \"Zen Shiro\" --dark \"Zen Sumi\""
  echo "  cmux sidebar select zen"
  exit 0
fi

echo "適用"
"$cmux_bin" themes set --light "Zen Shiro" --dark "Zen Sumi"
"$cmux_bin" sidebar select zen

echo
echo "完了しました。Claude Code では /theme から ANSI のモード（明: Light mode (ANSI colors only)／暗: Dark mode (ANSI colors only)）を選んでください。"
