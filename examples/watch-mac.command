#!/bin/zsh -f
# Local, foreground session. Never request or send a click.
umask 077
here="${0:A:h}"
python="$here/.runtime/bin/python"
if [[ ! -x "$python" ]]; then
  python="$here/.venv/bin/python"
fi
if [[ ! -x "$python" ]]; then
  python="$here/../.venv/bin/python"
fi
if [[ ! -x "$python" ]]; then
  print "请先按照 docs/motor.md 安装 reflexloop-cu[motor] 到 .venv。"
  exit 2
fi
print 'ReflexLoop   /   2.0 Preview'
print '选择一个窗口后，旁观器将运行三分钟。不会点击、录音或记录按键。'
print '本机只保存局部图块、场景摘要和统计。请关闭同一窗口中的私密内容。'
print '路径  ~/.reflexloop/motor    停止  Ctrl+C'
if [[ "${1:-}" == '--check' ]]; then
  exec "$python" -Im reflexloop motor permissions
fi
if [[ ! -t 0 ]]; then
  print '请在终端里操作，或双击这个文件。'
  exit 2
fi
"$python" -Im reflexloop motor watch
rc=$?
if [[ $rc == 3 || $rc == 4 ]]; then
  print '请检查实际启动它的应用（通常是终端）的屏幕录制和输入监控权限。'
  print '改好后请完全退出并重新打开启动应用。旁观器不会自动改权限。'
fi
if [[ $rc != 130 ]]; then
  read -r '?按回车退出。'
fi
exit "$rc"
