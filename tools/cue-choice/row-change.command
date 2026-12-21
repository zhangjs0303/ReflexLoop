#!/bin/zsh -f
# No capture or input. With arguments there is no GUI.
set -eu
here="${0:A:h}"
nodebin=''
for candidate in /opt/homebrew/bin/node /usr/local/bin/node "${commands[node]:-}"; do
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    nodebin="$candidate"
    break
  fi
done
if [[ -z "$nodebin" || ! -f "$here/row-change.cjs" ]]; then
  print -u2 -- '请保留完整仓库并安装 Node.js 20 或更新版本。'
  exit 1
fi
if (( $# )); then
  exec "$nodebin" "$here/row-change.cjs" "$@"
fi
choose_row_image() {
  /usr/bin/osascript - "$1" <<'APPLESCRIPT'
on run argv
  try
    set promptText to item 1 of argv
    return POSIX path of (choose file with prompt promptText of type {"public.png"})
  on error number -128
    return ""
  end try
end run
APPLESCRIPT
}
a=$(choose_row_image '选操作前的 PNG。三张图需相同尺寸、相同区域。请先排除私人内容。')
[[ -n "$a" ]] || exit 0
b=$(choose_row_image '选只改变一项以后的 PNG。')
[[ -n "$b" ]] || exit 0
c=$(choose_row_image '选恢复该项以后的 PNG。')
[[ -n "$c" ]] || exit 0
result=$("$nodebin" "$here/row-change.cjs" --summary "$a" "$b" "$c")
/usr/bin/osascript - "$result" <<'APPLESCRIPT'
on run argv
  display dialog (item 1 of argv) with title "ReflexLoop · 三图核对" buttons {"关闭"} default button "关闭"
end run
APPLESCRIPT
