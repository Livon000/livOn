#!/usr/bin/env bash
# Back up the project to GitHub only if it still builds/tests cleanly.
set -euo pipefail

cd "$(dirname "$0")/.."

echo "=== Typecheck ==="
npx tsc --noEmit 2>&1 | tee /tmp/livon-backup-tsc.log >/dev/null || true

TS_ERROR_LINES="$(grep 'error TS' /tmp/livon-backup-tsc.log || true)"
TS_COUNT="$(printf '%s\n' "$TS_ERROR_LINES" | grep -c 'error TS' || true)"
TS_COUNT="${TS_COUNT:-0}"

# Only the three known, pre-existing errors are allowed.
if [ "$TS_COUNT" -ne 3 ]; then
  echo "Typecheck failed: expected exactly 3 known errors, found $TS_COUNT. Aborting backup."
  printf '%s\n' "$TS_ERROR_LINES"
  exit 1
fi
for name in KaraokeBubble KaraokeVideoBubble VoiceBubble; do
  if ! printf '%s\n' "$TS_ERROR_LINES" | grep -q "${name}.tsx.*onPlaybackError"; then
    echo "Typecheck failed: missing expected error in ${name}.tsx. Aborting backup."
    printf '%s\n' "$TS_ERROR_LINES"
    exit 1
  fi
done
UNKNOWN="$(printf '%s\n' "$TS_ERROR_LINES" | grep -vE 'KaraokeBubble\.tsx.*onPlaybackError|KaraokeVideoBubble\.tsx.*onPlaybackError|VoiceBubble\.tsx.*onPlaybackError' | grep -c 'error TS' || true)"
UNKNOWN="${UNKNOWN:-0}"
if [ "$UNKNOWN" -ne 0 ]; then
  echo "Typecheck failed: unexpected TypeScript error(s). Aborting backup."
  printf '%s\n' "$TS_ERROR_LINES" | grep -vE 'KaraokeBubble\.tsx.*onPlaybackError|KaraokeVideoBubble\.tsx.*onPlaybackError|VoiceBubble\.tsx.*onPlaybackError'
  exit 1
fi

echo "=== Tests ==="
npx jest --ci

echo "=== Bundle ==="
rm -f /tmp/livon-backup-bundle.js
npx react-native bundle --platform android --dev false --entry-file index.js \
  --bundle-output /tmp/livon-backup-bundle.js --assets-dest /tmp/livon-backup-assets \
  >/tmp/livon-backup-bundle.log 2>&1

if [ ! -s /tmp/livon-backup-bundle.js ]; then
  echo "Bundle failed: output file missing or empty. Aborting backup."
  cat /tmp/livon-backup-bundle.log
  exit 1
fi
if grep -iqE 'error|fail|exception' /tmp/livon-backup-bundle.log; then
  echo "Bundle failed: errors found in bundle log. Aborting backup."
  grep -iE 'error|fail|exception' /tmp/livon-backup-bundle.log
  exit 1
fi

echo "=== Git ==="
git add -A
if git diff --cached --quiet; then
  echo "No changes to commit. Already up to date."
  exit 0
fi

git commit -m "Auto-backup: $(date '+%Y-%m-%d %H:%M:%S')"
git push origin HEAD:main
git push origin HEAD:feat/local-first-redesign 2>/dev/null || true
echo "=== Backup pushed to GitHub ==="
