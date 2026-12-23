#!/usr/bin/env bash
# 把程式暫時跑在 Cloudflare 上，用已存的 secret 手動發一次彙整。需要先 deploy 過並執行 npx wrangler login。
# 用法：scripts/dev.sh [wrangler dev 的其他選項]，換 port 時設定環境變數 PORT。
set -euo pipefail
cd "$(dirname "$0")/.."
exec npx wrangler dev --remote --port "${PORT:-8799}" -c dev/wrangler.jsonc "$@"
