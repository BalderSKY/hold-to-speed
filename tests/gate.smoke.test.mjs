import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const GUARD = resolve(ROOT, 'scripts/guards/anti-shortcut.mjs');
const CJK = resolve(ROOT, 'scripts/guards/cjk-words.json');

// 违规样例的内容在本文件里通过拼接生成：守门器会扫描所有 .test.mjs，若这里直接写出
// 违规字面量，它自己的源文件就会成为违规项，整个门禁红。写到磁盘的 fixture 内容不变。
const PLACEHOLDER_LINE = '// ' + 'TODO' + ': implement';
const TAUTOLOGY_ASSERT = 'assert.' + 'equal(true, true)';

// fixture 里的 git 必须在不带 GIT_* 的环境下跑：本文件常在 pre-commit 下调起，
// git 在钩子里会导出 GIT_DIR/GIT_INDEX_FILE 指向被守护的外层仓库，继承它们会让
// fixture 的 init/commit 直接改写外层仓库的 refs。
const CLEAN_ENV = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']) {
  delete CLEAN_ENV[k];
}

function git(dir, ...args) {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, env: CLEAN_ENV, encoding: 'utf8', stdio: 'pipe' });
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'gate-smoke-'));
  mkdirSync(join(dir, 'scripts/guards'), { recursive: true });
  copyFileSync(GUARD, join(dir, 'scripts/guards/anti-shortcut.mjs'));
  copyFileSync(CJK, join(dir, 'scripts/guards/cjk-words.json'));
  writeFileSync(join(dir, 'README.md'), '---\nlevel: L1\nstatus: active\n---\n# repo\n');
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

function runGuard(dir) {
  try {
    const out = execFileSync(process.execPath, ['scripts/guards/anti-shortcut.mjs'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
    return { status: 0, out };
  } catch (e) {
    return { status: e.status ?? 1, out: String(e.stdout ?? '') + String(e.stderr ?? '') };
  }
}

test('guard passes a clean staged tree', () => {
  const dir = makeRepo();
  try {
    assert.equal(runGuard(dir).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard blocks a staged placeholder', () => {
  const dir = makeRepo();
  try {
    writeFileSync(join(dir, 'feature.mjs'), `export function f() {\n  ${PLACEHOLDER_LINE}\n  return 1;\n}\n`);
    git(dir, 'add', 'feature.mjs');
    const res = runGuard(dir);
    assert.equal(res.status, 1, 'a TODO-only implementation must not pass the gate');
    assert.match(res.out, /Placeholder/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard blocks a staged tautological .mjs test', () => {
  const dir = makeRepo();
  try {
    writeFileSync(join(dir, 'thing.test.mjs'), `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('x', () => { ${TAUTOLOGY_ASSERT}; });\n`);
    git(dir, 'add', 'thing.test.mjs');
    const res = runGuard(dir);
    assert.equal(res.status, 1, 'a self-asserting test must not pass the gate');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
