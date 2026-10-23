#!/usr/bin/env bash
# Single source of truth for workspace gates. Copied (never inlined) by
# 2_harness/scripts/create-project.sh and sync-templates.ts, so copies cannot drift.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

echo "=== [1/3] Anti-Shortcut & Tautology Guard ==="
ALLOW_SPEC_MUTATION="${ALLOW_SPEC_MUTATION:-0}" node scripts/guards/anti-shortcut.mjs

echo "=== [2/3] Project Test Suite ==="
# npm script first: a repo may need its own runner/loader, and `node --test` never
# consults package.json. Without a script, discover tests with node's own runner so a
# repo with real tests is not forced to invent one.
if [ -f package.json ] && node -e 'const s=require("./package.json").scripts;process.exit(s&&s.test?0:1)'; then
  # 清除 git 钩子导出的 GIT_*：env -u 逐个剔除，否则 fixture 里的 git init/commit
  # 会继承 GIT_DIR 直接写入被钩子守护的那个仓库，覆盖其 refs。
  env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY \
      -u GIT_COMMON_DIR -u GIT_NAMESPACE -u GIT_PREFIX npm test
else
  TAP_OUT="$(env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY \
      -u GIT_COMMON_DIR -u GIT_NAMESPACE -u GIT_PREFIX \
      node --test --test-reporter=tap 2>&1)" || { printf '%s\n' "$TAP_OUT"; exit 1; }
  N_TESTS="$(printf '%s\n' "$TAP_OUT" | sed -n 's/^# tests \([0-9][0-9]*\)$/\1/p' | tail -1)"
  printf '%s\n' "$TAP_OUT" | grep -E '^# (tests|pass|fail) ' || true
  if [ "${N_TESTS:-0}" -eq 0 ]; then
    echo 'Error: no tests discovered. Add tests or a package.json "test" script.' >&2
    exit 1
  fi
fi

echo "=== [3/3] Key Leak Safety Check ==="
LEAKED_FILES=$(git diff --cached --name-only -G'sk-[a-zA-Z0-9]{20,}' 2>/dev/null || true)
if [ -n "$LEAKED_FILES" ]; then
  echo "Error: Found possible API key leak (sk-...) in staged changes: $LEAKED_FILES" >&2
  exit 1
fi

echo "All checks passed successfully."
