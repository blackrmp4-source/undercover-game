#!/usr/bin/env bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "找不到 Node.js，請先到 https://nodejs.org/ 下載安裝。"
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "第一次啟動，正在安裝套件..."
  npm install
fi
node server/index.js
