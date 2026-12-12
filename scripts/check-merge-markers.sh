#!/bin/sh
# diff --check misses conflicts left in a previous commit.
set -eu
if git grep -nE '^(<{7}|>{7})( |$)|^={7}$' -- '*.md' '*.ts' '*.tsx' '*.swift' '*.cs' '*.yml' '*.sh'; then
  echo 'Resolve the merge markers listed above before shipping.' >&2
  exit 1
else
  code=$?
  [ "$code" -eq 1 ] || exit "$code"
fi
