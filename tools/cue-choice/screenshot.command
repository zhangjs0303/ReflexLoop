#!/bin/zsh -f
set -eu
cd "${0:A:h}"
for executable in /opt/homebrew/bin/node /usr/local/bin/node "${commands[node]:-}"; do
  if [[ -n "$executable" && -x "$executable" ]]; then
    exec "$executable" ./playground.cjs --pixels
  fi
done
print -u2 'ReflexLoop requires Node.js 20 or later, Playwright and Chromium.'
exit 1
