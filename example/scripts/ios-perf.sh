#!/usr/bin/env bash
# Device performance run for the example on an iOS simulator that is ALREADY
# booted. Does not boot, create, erase or shut down any simulator.
#
#   scripts/ios-perf.sh <booted-udid> <path/to/example.app> <output-dir>
#
# The .app must be a Release build made with EXPO_PUBLIC_PERF=1 (frame-meter
# panel; stacked mode on) and, for stack-stress.yaml, EXPO_PUBLIC_E2E=1 too:
#
#   EXPO_PUBLIC_PERF=1 EXPO_PUBLIC_E2E=1 npx expo run:ios --configuration Release --no-bundler
#
# Output dir gets:
#   screenshots/        Maestro screenshots (perf-*, stress-*)
#   stack-stress.mp4    screen recording around stack-stress.yaml (not with SKIP_RECORD=1)
#   perf-console.log    raw `log stream` lines from the app process
#   perf-lines.jsonl    just the `[perf] {json}` lines, one per scenario
#   perf-summary.txt    scenario + the one-line result, from perf-lines.jsonl
#   maestro-*.log       Maestro output per flow
#
# Console capture: `xcrun simctl spawn <udid> log stream` filtered on the
# message text `[perf]`, so it does not depend on the process name. Whether a
# Release build's console.log reaches the unified log is unverified; if
# perf-lines.jsonl is empty the script says so, and the same result line is on
# every perf-* screenshot (the Text testID perf-result).
set -uo pipefail

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <booted-simulator-udid> <app-path> <output-dir>" >&2
  exit 2
fi
UDID=$1
APP=$2
OUT=$3
APP_ID=dev.expohottoast.example
FLOWS="$(cd "$(dirname "$0")/.." && pwd)/.maestro"

if ! xcrun simctl list devices booted | grep -q "$UDID"; then
  echo "Simulator $UDID is not booted. Boot it first; this script never does." >&2
  exit 1
fi
if [ ! -d "$APP" ]; then
  echo "No app at $APP" >&2
  exit 1
fi

mkdir -p "$OUT/screenshots"
OUT=$(cd "$OUT" && pwd)

xcrun simctl install "$UDID" "$APP" || exit 1

# Console capture for the whole run.
xcrun simctl spawn "$UDID" log stream --style compact --level debug \
  --predicate 'eventMessage CONTAINS "[perf]"' >"$OUT/perf-console.log" 2>&1 &
LOGGER=$!
cleanup() {
  kill -INT "$LOGGER" 2>/dev/null || true
  wait "$LOGGER" 2>/dev/null || true
}
trap cleanup EXIT
sleep 1

status=0
# A throwaway first flow so the slow first Maestro driver start never fails a run.
(cd "$OUT/screenshots" && maestro --device "$UDID" test "$FLOWS/warmup.yaml" >"$OUT/maestro-warmup.log" 2>&1) || true

(cd "$OUT/screenshots" && maestro --device "$UDID" test "$FLOWS/perf.yaml" >"$OUT/maestro-perf.log" 2>&1) || status=$?

xcrun simctl terminate "$UDID" "$APP_ID" 2>/dev/null || true
# SKIP_RECORD=1 leaves recording to the caller (a device panel that records itself).
RECORDER=
if [ "${SKIP_RECORD:-0}" != 1 ]; then
  xcrun simctl io "$UDID" recordVideo --codec=h264 --force "$OUT/stack-stress.mp4" &
  RECORDER=$!
  sleep 2
fi
(cd "$OUT/screenshots" && maestro --device "$UDID" test "$FLOWS/stack-stress.yaml" >"$OUT/maestro-stack-stress.log" 2>&1) || status=$?
if [ -n "$RECORDER" ]; then
  sleep 2
  kill -INT "$RECORDER" 2>/dev/null || true
  wait "$RECORDER" 2>/dev/null || true
fi

cleanup
trap - EXIT

# Pull the JSON out of the log lines and print one summary line per scenario.
grep -o '\[perf\] {.*}' "$OUT/perf-console.log" | sed 's/^\[perf\] //' >"$OUT/perf-lines.jsonl" || true
python3 - "$OUT/perf-lines.jsonl" >"$OUT/perf-summary.txt" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    try:
        r = json.loads(line)
    except ValueError:
        continue
    u, j = r["ui"], r["js"]
    print(f'{r["scenario"]:16} {r["hz"]}Hz  ui {u["frames"]}f drop {u["dropped"]} worst {u["worstMs"]}ms p95 {u["p95Ms"]}ms'
          f' | js {j["frames"]}f drop {j["dropped"]} worst {j["worstMs"]}ms')
PY
cat "$OUT/perf-summary.txt"
if [ ! -s "$OUT/perf-lines.jsonl" ]; then
  echo "No [perf] lines captured; read the result lines off the screenshots in $OUT/screenshots" >&2
fi
exit "$status"
