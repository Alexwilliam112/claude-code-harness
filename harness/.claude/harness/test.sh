#!/usr/bin/env bash
# Runs every harness test suite (zero-dep node scripts against throwaway git repos).
# Run after changing anything under .claude/harness/. Exit 0 = all pass.
set -u
cd "$(dirname "$0")/runner/lib" || exit 1
fail=0
log=$(mktemp)
for t in *.test.js; do
  if node "$t" >"$log" 2>&1; then
    echo "pass  $t"
  else
    echo "FAIL  $t"; tail -20 "$log"; fail=1
  fi
done
rm -f "$log"
exit $fail
