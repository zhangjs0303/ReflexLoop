#!/bin/zsh -f
set -eu
here="${0:A:h}"
if [[ -f "$here/examples/teach/tiles-studio.cjs" ]]; then
  project="$here"
elif [[ -f "$here/../ReflexLoop/examples/teach/tiles-studio.cjs" ]]; then
  project="$here/../ReflexLoop"
elif [[ -f "$here/tiles-studio.cjs" ]]; then
  project="$here/../.."
else
  print -u2 '没有找到配套项目。请将启动器留在原来的目录。'
  exit 1
fi
cd "$project"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! node -e 'if (+process.versions.node.split(".")[0] < 20) process.exit(1);require("pngjs"); const p=require("playwright").chromium.executablePath();require("node:fs").accessSync(p)' 2>/dev/null; then
  print -u2 '需要 Node.js 20 以上以及项目依赖。请按 README 完成本机安装。'
  exit 1
fi
case "${1:-}" in
  '') exec node examples/teach/tiles-studio.cjs --open ;;
  --check) exec node examples/teach/tiles-studio.cjs --check ;;
  --offline-check) exec node tests/tiles-studio.cjs ;;
  *) exit 2 ;;
esac
