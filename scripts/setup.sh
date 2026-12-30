#!/usr/bin/env bash
# Usage: ./scripts/setup.sh [--check]
# Makes a fresh clone ready to use: looks for the tools Gaka needs, offers to install the missing ones
# with Homebrew, then runs pnpm bootstrap. Running it again is fine. --check only looks.
# Uses nothing beyond bash 3.2, which is what macOS has.
set -euo pipefail
case "${BASH_SOURCE[0]}" in
  */*) cd "${BASH_SOURCE[0]%/*}/.." ;;
  *) cd .. ;;
esac

check_only=false
case "${1:-}" in
  "") ;;
  --check) check_only=true ;;
  *)
    echo "使い方: ./scripts/setup.sh [--check]" >&2
    exit 2
    ;;
esac

missing=0
have() { command -v "$1" >/dev/null 2>&1; }
ok() { echo "  あり  $1"; }
lack() { echo "  なし  $1"; }

# Asks before it installs: this changes the computer, not only this folder. No answer means no.
install_with_brew() {
  if "$check_only" || ! have brew; then return 1; fi
  local answer=""
  printf '        Homebrew で %s を入れますか？ [y/N] ' "$1"
  read -r answer || echo
  case "$answer" in
    y | Y | yes) brew install "$1" && have "$1" ;;
    *) return 1 ;;
  esac
}

echo "必要なツール"

# Which Node to use is for the version manager of the person, so it is only checked.
if have node; then
  version="$(node --version)"
  IFS=. read -r major minor _ <<<"${version#v}"
  if [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 18 ]; }; then
    ok "Node.js $version"
  else
    lack "Node.js（今は $version）。22.18 以上に切り替えてください"
    missing=1
  fi
else
  lack "Node.js。22.18 以上を入れてください: https://nodejs.org/"
  missing=1
fi

if have pnpm; then
  ok "pnpm"
elif have corepack; then
  if "$check_only"; then
    lack "pnpm。corepack enable で使えるようになります"
    missing=1
  else
    corepack enable
    ok "pnpm（corepack で有効にしました）"
  fi
else
  lack "pnpm。npm install --global corepack の後に、もう一度実行してください"
  missing=1
fi

if have uv; then
  ok "uv"
else
  lack "uv（描いた絵を測る observer の実行に使います）"
  if install_with_brew uv; then
    ok "uv"
  else
    echo "        入れ方: brew install uv、または https://docs.astral.sh/uv/"
    missing=1
  fi
fi

echo "なくても動くツール"
if have ffmpeg; then
  ok "ffmpeg"
else
  lack "ffmpeg（描く過程を動画と GIF に書き出すときだけ使います）"
  if install_with_brew ffmpeg; then
    ok "ffmpeg"
  else
    echo "        後から入れる場合: brew install ffmpeg"
  fi
fi

if [ "$missing" -ne 0 ]; then
  echo "必要なツールが足りません。上の案内のとおりに入れてから、もう一度実行してください" >&2
  exit 1
fi
if "$check_only"; then exit 0; fi

echo "依存パッケージ、フォント、git フック"
pnpm bootstrap
echo "準備ができました。pnpm gaka serve で画面を開けます"
