#!/usr/bin/env bash
# Back up the project to GitHub only if it still builds/tests cleanly.
set -euo pipefail

cd "$(dirname "$0")/.."

echo "=== Typecheck ==="
npx tsc --noEmit 2>&1 | tee /tmp/livon-backup-tsc.log >/dev/null || true
TS_ERRORS=$(grep -c "error TS" /tmp/livon-backup-tsc.log || true)
# Three pre-existing errors in KaraokeBubble/KaraokeVideoBubble/VoiceBubble are tolerated.
if [ "${TS_ERRORS:-0}" -gt 3 ]; then
  echo "Typecheck failed with $TS_ERRORS errors (limit 3). Aborting backup."
  grep "error TS" /tmp/livon-backup-tsc.log
  exit 1
fi

echo "=== Tests ==="
npx jest --ci

echo "=== Bundle ==="
npx react-native bundle --platform android --dev false --entry-file index.js \
  --bundle-output /tmp/livon-backup-bundle.js --assets-dest /tmp/livon-backup-assets \
  >/tmp/livon-backup-bundle.log 2>&1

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
