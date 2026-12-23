#!/bin/bash
# Runs on a hosted Mac VM, as the install script of a cloud environment.
# script/mac-vm-tests.mjs fills in the commit, starts the build and reads the
# HDRESULT line below. That line is the verdict; the build's own status is not.
COMMIT=__COMMIT__
URL=https://github.com/HarnessDesk/HarnessDesk.git
LOGS="$HOME/hd-logs"
WORK="$HOME/hd-work"
FAILED=""
SKIPPED=""
rm -rf "$LOGS" "$WORK"
mkdir -p "$LOGS" "$WORK"

step() {
  local name="$1" started rc
  shift
  started=$(date +%s)
  echo "HDSTEP $name start"
  "$@" > "$LOGS/$name.log" 2>&1
  rc=$?
  if [ $rc -ne 0 ]; then
    FAILED="$FAILED${FAILED:+,}$name"
    tail -80 "$LOGS/$name.log"
  fi
  echo "HDSTEP $name rc=$rc seconds=$(( $(date +%s) - started ))"
  return $rc
}
pn() { npx --yes pnpm@10.4.1 "$@"; }

echo "HDCOMMIT $COMMIT"
cd "$WORK" || exit 1
git init -q . && git remote add origin "$URL"
if step fetch git fetch -q --depth 1 origin "$COMMIT" && step checkout git checkout -q --detach "$COMMIT"; then
  step swift-ios node script/test-ios-control.mjs
  step swift-mac node script/test-mac-control.mjs
  # Both scripts exit 0 when the Mac cannot run them. That proves nothing.
  SKIPPED=$(grep -hi '^skipping' "$LOGS/swift-ios.log" "$LOGS/swift-mac.log")
  step install pn install --frozen-lockfile && step build pn run build && step smoke pn test:ui-system:native
fi

if [ -n "$FAILED" ]; then VERDICT=fail; elif [ -n "$SKIPPED" ]; then VERDICT=skipped; else VERDICT=pass; fi
[ -z "$SKIPPED" ] || echo "$SKIPPED"
echo "HDRESULT $VERDICT sha=$COMMIT steps=${FAILED:-none}"
cd "$HOME" && rm -rf "$WORK" "$LOGS"
[ -z "$FAILED" ]
