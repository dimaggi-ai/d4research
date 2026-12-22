#!/usr/bin/env bash
# Linux integration test. All UI input stays on a disposable X server.
set -euo pipefail
if [[ ${1:-} != --isolated ]]; then
  exec env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a bash "$0" --isolated
fi
[[ "$XAUTHORITY" == */xvfb-run.*/Xauthority* ]] || exit 1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export T3RESEARCH_TOOL_GUARD_MODE=enforcement T3RESEARCH_TOOL_GUARD_DATA_DIR="$work"
export T3RESEARCH_TOOL_GUARD_BIN="$work/fixture"
unset T3RESEARCH_TOOL_GUARD_ESCALATE GROK_HOOK_EVENT
export D4RESEARCH_CODEX_DESKTOP_REVIEW=1
cat > "$work/fixture" <<'EOF'
#!/bin/bash
cat >/dev/null
if [[ "$*" == *"-escalate-as deny"* && "$RESULT" == ask ]]; then RESULT=deny; fi
printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"%s","permissionDecisionReason":"fixture"}}\n' "$RESULT"
EOF
chmod +x "$work/fixture"
hook="$(dirname "$0")/t3research-tool-guard-hook"
request='{"tool_name":"Bash","cwd":"/tmp","tool_input":{"command":"echo test"}}'
run() {
  RESULT="$1" bash "$hook" --escalate-as-deny <<<"$request" > "$work/out"
}
denied() {
  jq -e '.hookSpecificOutput.permissionDecision == "deny"' "$work/out" >/dev/null
  [[ -s "$work/out" ]]
}
run allow
[[ ! -s "$work/out" ]]
run deny
denied
grep -q '"fixture"' "$work/out"
run invalid
denied
D4RESEARCH_CODEX_DESKTOP_REVIEW=0 run ask
denied
DISPLAY= run ask
denied
T3RESEARCH_TOOL_GUARD_ESCALATE=deny run ask
denied
echo 'PASS noninteractive decisions'
for action in approve cancel timeout; do
  run ask &
  pid=$!
  window=$(timeout 5 xdotool search --sync --onlyvisible --name 'Tool Guard' | head -1)
  xdotool windowfocus "$window"
  case "$action" in
    approve)
      sleep 0.5
      width=$(xdotool getwindowgeometry --shell "$window" | sed -n 's/^WIDTH=//p')
      xdotool mousemove --window "$window" 43 372 click 1
      xdotool mousemove --window "$window" "$((width * 3 / 4))" 428 click 1 ;;
    cancel) xdotool key Escape ;;
  esac
  wait "$pid"
  if [[ "$action" == approve ]]; then
    [[ ! -s "$work/out" ]]
  else
    denied
  fi
  echo "PASS $action"
done
