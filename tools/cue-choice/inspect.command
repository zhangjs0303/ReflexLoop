#!/bin/zsh -f
# Run only when the user opens this file. No capture, monitoring or network.
set -eu
here="${0:A:h}"
if [[ ! -f "$here/inspect.cjs" ]]; then
  print -u2 -- '请保留完整项目目录，并从 tools/cue-choice 运行检查工具。'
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
  print -u2 -- '未找到 Node.js。请用 Node.js 20 或更高版本运行 inspect.cjs。'
  exit 1
fi
if (( $# == 2 )); then
  exec "$nodebin" "$here/inspect.cjs" "$1" "$2"
fi
(( $# == 0 )) || exit 1
shot=$(/usr/bin/osascript -e 'try
  return POSIX path of (choose file with prompt "选择要在本机识别的一张 PNG。请先遮挡账号和聊天内容。" of type {"public.png"})
on error number -128
  return ""
end try')
[[ -n "$shot" ]] || exit 0
out=$(/usr/bin/osascript -e 'try
  return POSIX path of (choose file name with prompt "保存为新的本地 HTML，内含图片和识别文字。请勿覆盖已有文件。" default name "ReflexLoop-Inspection.html")
on error number -128
  return ""
end try')
[[ -n "$out" ]] || exit 0
"$nodebin" "$here/inspect.cjs" "$shot" "$out"
/usr/bin/open "$out"
