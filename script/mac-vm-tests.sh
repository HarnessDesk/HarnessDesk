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
  # The first call of each tool on a new VM can take longer than the suites
  # allow, which reads as an old Xcode or a hang. Nothing here is a verdict.
  echo "HDSTEP warm start"
  xcodebuild -version
  for suite in ios-control mac-control; do
    swift build --build-tests --package-path "packages/cordis-host/native/$suite" > /dev/null 2>&1
  done
  echo "HDSTEP warm done"
  step swift-ios node script/test-ios-control.mjs
  step swift-mac node script/test-mac-control.mjs
  # Both scripts exit 0 when the Mac cannot run them. That proves nothing.
  SKIPPED=$(grep -hi '^skipping' "$LOGS/swift-ios.log" "$LOGS/swift-mac.log")
  step install pn install --frozen-lockfile && step build pn run build && step smoke pn test:ui-system:native
fi

# Only a test, the build or the smoke can fail a commit. A suite that skipped, or
# a download that did not arrive, proves nothing: the reader ignores that verdict.
# A skip beside a failure is named with it, so neither one hides the other.
[ -z "$SKIPPED" ] || FAILED="$FAILED${FAILED:+,}skipped"
case ",$FAILED," in
  ,,) VERDICT=pass ;;
  *,swift-*|*,build,*|*,smoke,*) VERDICT=fail ;;
  *,skipped,*) VERDICT=skipped ;;
  *) VERDICT=unproven ;;
esac
[ -z "$SKIPPED" ] || echo "$SKIPPED"
echo "HDRESULT $VERDICT sha=$COMMIT steps=${FAILED:-none} end"
cd "$HOME" && rm -rf "$WORK" "$LOGS"
[ -z "$FAILED" ]
