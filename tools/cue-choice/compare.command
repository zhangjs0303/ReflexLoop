#!/bin/zsh -f
# No desktop capture. Prompt only when explicitly launched without arguments.
set -eu
here="${0:A:h}"
if [[ ! -f "$here/compare.cjs" ]]; then
  print -u2 -- '请保留完整项目目录，并从 tools/cue-choice 运行截图对比工具。'
  exit 1
fi
nodebin=''
for candidate in /opt/homebrew/bin/node /usr/local/bin/node "${commands[node]:-}"; do
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    nodebin="$candidate"
    break
  fi
done
if [[ -z "$nodebin" ]]; then
  print -u2 -- '未找到 Node.js。请用 Node.js 20 或更高版本运行 compare.cjs。'
  exit 1
fi
if (( $# == 3 )); then
  exec "$nodebin" "$here/compare.cjs" "$1" "$2" "$3"
fi
if (( $# != 0 )); then
  print -u2 -- '请直接打开该文件，或运行 compare.command before.png after.png new.html'
  exit 1
fi
before=$(/usr/bin/osascript -e 'try
  return POSIX path of (choose file with prompt "第一步，选择变化前的 PNG 截图。请先裁掉账号、聊天等隐私内容。" of type {"public.png"})
on error number -128
  return ""
end try')
[[ -n "$before" ]] || exit 0
after=$(/usr/bin/osascript -e 'try
  return POSIX path of (choose file with prompt "第二步，选择变化后的 PNG 截图。请用相同范围裁掉隐私内容。" of type {"public.png"})
on error number -128
  return ""
end try')
[[ -n "$after" ]] || exit 0
out=$(/usr/bin/osascript -e 'try
  return POSIX path of (choose file name with prompt "报告含两张截图的像素和识别文字。请在本机私有目录新建 HTML 文件，不要覆盖已有文件。" default name "ReflexLoop-Comparison.html")
on error number -128
  return ""
end try')
[[ -n "$out" ]] || exit 0
"$nodebin" "$here/compare.cjs" "$before" "$after" "$out"
/usr/bin/open "$out"
