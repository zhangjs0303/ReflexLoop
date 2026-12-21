#!/bin/zsh -f
# Local files only. Do not open a chooser or browser for command line runs.
set -eu
here="${0:A:h}"
if [[ ! -f "$here/switch-check.cjs" ]]; then
  print -u2 -- '请保留完整项目目录，并从 tools/cue-choice 打开四图核对。'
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
  print -u2 -- '未找到 Node.js。请使用 Node.js 20 或更新版本。'
  exit 1
fi
if (( $# == 5 )); then
  exec "$nodebin" "$here/switch-check.cjs" "$@"
fi
if (( $# != 0 )); then
  print -u2 -- '请直接双击该文件，或运行 switch-check.command a.png b.png c.png d.png new.html'
  exit 1
fi
select_switch_png() {
  /usr/bin/osascript - "$1" <<'APPLESCRIPT'
on run argv
  try
    set messageText to item 1 of argv
    return POSIX path of (choose file with prompt messageText of type {"public.png"})
  on error number -128
    return ""
  end try
end run
APPLESCRIPT
}
before=$(select_switch_png '第一张，切换前。四张都请只保留相同范围的控件与文字，先裁掉账号和聊天等隐私信息。')
[[ -n "$before" ]] || exit 0
changed=$(select_switch_png '第二张，只改变一行后的静止画面。')
[[ -n "$changed" ]] || exit 0
restored=$(select_switch_png '第三张，撤销这次变化，恢复为第一张的画面。')
[[ -n "$restored" ]] || exit 0
current=$(select_switch_png '第四张，要检查的当前画面。行序可以变化，控件样式与图片尺寸应相同。')
[[ -n "$current" ]] || exit 0
out=$(/usr/bin/osascript - <<'APPLESCRIPT'
try
  return POSIX path of (choose file name with prompt "报告含四张图片和识别文字。请在本机私有目录选择一个尚不存在的 HTML 文件。" default name "ReflexLoop-Switch-Check.html")
on error number -128
  return ""
end try
APPLESCRIPT
)
[[ -n "$out" ]] || exit 0
"$nodebin" "$here/switch-check.cjs" "$before" "$changed" "$restored" "$current" "$out"
/usr/bin/open "$out"
