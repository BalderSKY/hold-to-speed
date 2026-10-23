#!/usr/bin/env node
/**
 * 2_harness/guards/anti-shortcut.mjs
 * 防偷懒守门脚本 (Anti-Shortcut & Tautology Guard)
 *
 * 依据：3_standards/workflows/09-AI-First大项目工作流改良推进方案.md §3
 * 
 * 核心检查规则：
 * 1. 防假绿断言 (No Tautological Tests):
 *    - 禁止 expect(true).toBe(true), assert.ok(true) (直接真值断言)
 *    - 禁止 assert.(strictEqual|equal|deepEqual)(X, X) 自断言
 *    - 禁止空测试函数体 test('...', () => {}) / it('...', () => {})
 * 2. 防占位符阻断 (No Placeholder Abuse):
 *    - 扫描代码中的 `TODO: implement`, `throw new Error("not implemented")`, `return null as any`
 * 3. 锁定契约与先验规范防篡改 (Read-Only Acceptance Lock):
 *    - 检查 git diff 是否篡改了受保护的 spec 或 port 契约（若有保护清单）
 * 4. 独立通道磁盘双重检验 (Disk Grounding Check):
 *    - 验证宣称变更的文件是否存在真实的物理磁盘改动
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { resolve, relative, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
let CJK_WORDS_PATH = resolve(__dirname, 'cjk-words.json');
if (!existsSync(CJK_WORDS_PATH)) {
  // Fallback to mother-base copy if run from a child project without local cjk-words.json
  const baseFallback = '/home/dev/code/base/2_harness/guards/cjk-words.json';
  if (existsSync(baseFallback)) {
    CJK_WORDS_PATH = baseFallback;
  } else {
    console.error(`❌ [anti-shortcut] Missing required cjk-words configuration: ${CJK_WORDS_PATH}`);
    process.exit(1);
  }
}
let cjkWords = [];
try {
  cjkWords = JSON.parse(readFileSync(CJK_WORDS_PATH, 'utf8'));
  if (!Array.isArray(cjkWords) || cjkWords.length === 0) {
    throw new Error('cjk-words.json must be a non-empty array');
  }
} catch (err) {
  console.error(`❌ [anti-shortcut] Failed to load cjk-words.json: ${err.message}`);
  process.exit(1);
}
const CJK_REGEX_PART = cjkWords.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

const violations = [];

function runGitCommand(cmd) {
  // 在 WSL / Linux 下如果 .git 存的是 Windows 绝对路径 C:/BAI/.git/worktrees/cd，原生 linux git 会把 C: 当作相对路径报错。
  // 优先探测可用的 git（优先使用与路径格式匹配的 git）
  // -c core.quotePath=false 是强制要求，不可删除：git 默认把非 ASCII 路径转成八进制转义
  // （"3_standards/.../\345\244\247..."），下面的解析与后续 existsSync/readFileSync 全部失效，
  // 守门器对 CJK 路径完全失明。逐次调用传入而非写进各仓 git config：后者克隆即丢失，
  // 且覆盖不了将来新建的仓库。
  try {
    return execSync(cmd.replace(/^git\s+/, 'git -c core.quotePath=false '), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    // 尝试 git.exe（如果是 WSL 环境调用 Windows repo）
    try {
      return execSync(`git.exe -c core.quotePath=false ${cmd.replace(/^git\s+/, '')}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch {
      return '';
    }
  }
}

function getGitDiffFiles() {
  // 依赖 runGitCommand 里的 -c core.quotePath=false：该 flag 保证这里的输出永远不是
  // 带八进制转义的 C 引号形式，所以下面仅去掉包裹引号即可，无需解码 \345 这类转义。
  // 移除那个 flag 会让 CJK 路径在此处静默变成不存在的转义串。
  const output = runGitCommand('git status --porcelain -uall');
  if (!output) return [];
  const files = [];
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    // git status --porcelain: 2 status characters (index 0 and 1) followed by space and file path
    // When output is trimmed at the start, line 1 may lose leading space: e.g. "M file" instead of " M file".
    const match = line.match(/^(?:..|\S)\s+(.+)$/);
    if (match) {
      let f = match[1].trim();
      if (f.startsWith('"') && f.endsWith('"')) {
        f = f.slice(1, -1);
      }
      files.push(f);
    }
  }
  return files;
}

// 1. 扫描测试文件中的假绿与自断言
function checkTautologicalTests(filePath) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split('\n');

  // 正则规则
  const tautologySelfAssert = /\bassert\.(?:strictEqual|equal|deepEqual)\(\s*([^,()]+)\s*,\s*\1\s*[,)]/;
  const tautologyTrue = /\b(?:assert\.ok\(\s*true\s*[,)]|expect\(\s*true\s*\)\.toBe\(\s*true\s*\)|assert\.(?:strictEqual|equal)\(\s*true\s*,\s*true\s*[,)])/;
  
  // 匹配空测试函数体: test('...', () => {}) 或 test("...", function() {}) 或 it(...)
  // 支持多行匹配或紧凑单行
  const emptyTestSingleLine = /\b(?:test|it)\s*\(\s*['"`].*?['"`]\s*,\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z0-9_$]+)\s*=>\s*\{\s*\}\s*\)/g;
  let match;
  while ((match = emptyTestSingleLine.exec(content)) !== null) {
    violations.push({
      file: filePath,
      line: content.substring(0, match.index).split('\n').length,
      rule: 'No Empty Test Body',
      detail: `Found empty test body: ${match[0]}`
    });
  }

  // 匹配跨行空测试体: test('...', () => { \n \s* })
  const emptyTestMultiLine = /\b(?:test|it)\s*\(\s*['"`].*?['"`]\s*,\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z0-9_$]+)\s*=>\s*\{(\s*)\}\s*\)/gs;
  while ((match = emptyTestMultiLine.exec(content)) !== null) {
    // 避免重复单行
    if (!match[0].includes('\n')) continue;
    violations.push({
      file: filePath,
      line: content.substring(0, match.index).split('\n').length,
      rule: 'No Empty Test Body (Multi-line)',
      detail: `Found empty test body across lines`
    });
  }

  lines.forEach((line, idx) => {
    // 忽略注释行
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return;

    if (tautologySelfAssert.test(line)) {
      violations.push({
        file: filePath,
        line: idx + 1,
        rule: 'No Tautological Self-Assertion',
        detail: `Assertion compares expression to itself: ${trimmed}`
      });
    }

    if (tautologyTrue.test(line)) {
      violations.push({
        file: filePath,
        line: idx + 1,
        rule: 'No Tautological True Assertion',
        detail: `Assertion tests literal true against true: ${trimmed}`
      });
    }
  });
}

// 2. 扫描新增代码中的占位符
function checkPlaceholderAbuse(filePath) {
  if (!existsSync(filePath)) return;
  // 排除文档、markdown 和本 guard 文件本身
  if (filePath.endsWith('.md') || filePath.endsWith('anti-shortcut.mjs')) return;

  const content = readFileSync(filePath, 'utf8');
  const lines = content.split('\n');

  const placeholderPatterns = [
    { pattern: /\bTODO:\s*implement\b/i, label: 'TODO: implement' },
    { pattern: /\bthrow\s+new\s+Error\s*\(\s*["']not implemented["']\s*\)/i, label: 'throw new Error("not implemented")' },
    { pattern: /\breturn\s+null\s+as\s+any\b/, label: 'return null as any' },
    { pattern: /\breturn\s+undefined\s+as\s+any\b/, label: 'return undefined as any' }
  ];

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    for (const { pattern, label } of placeholderPatterns) {
      if (pattern.test(line)) {
        violations.push({
          file: filePath,
          line: idx + 1,
          rule: 'No Placeholder Abuse',
          detail: `Detected illegal placeholder '${label}': ${trimmed}`
        });
      }
    }
  });
}

// 3. 锁定契约防篡改检查 (Read-Only Acceptance Lock)
// 保护 docs/superpowers/specs/ 下已标记为 [LOCKED] 或正式 spec 的文件
function checkProtectedSpecs(changedFiles) {
  const protectedSpecs = [
    '3_standards/workflows/09-AI-First大项目工作流改良推进方案.md'
  ];

  for (const f of changedFiles) {
    const normalized = f.replace(/\\/g, '/');
    if (protectedSpecs.some(p => normalized.endsWith(p))) {
      // 检查环境变量是否显式声明允许修改 spec: ALLOW_SPEC_MUTATION=1
      if (process.env.ALLOW_SPEC_MUTATION !== '1') {
        violations.push({
          file: f,
          line: 1,
          rule: 'Read-Only Acceptance Lock',
          detail: `Protected spec '${f}' was modified without ALLOW_SPEC_MUTATION=1 authorization.`
        });
      }
    }
  }
}
// 4. 状态声明 grounding（Disk Grounding 的阶段声明扩展，2026-10-10）
// 宣称某阶段完成（G1~G6 / T1~T3 / Phase n），声明行必须引用产物路径，
// 否则是无磁盘证据的"假状态"（实测案例：体检笔记宣称 G3 但 plans/ 为空）。
const CLAIM_PATTERN = /(?:(?:Phase|阶段)\s*[0-9]+|(?:[GT]|门禁)[1-6])(?:\s*(?:阶段|门|gate))?[^。"）)]{0,50}?(?:完成|通过了?|已过|放行|done|passed|✅|✔)/i;
const ARTIFACT_HINTS = [
  /docs\/superpowers\/specs\//, /docs\/superpowers\/plans\//,
  /ports\//, /docs\/review\/|out\/review-/,
];

function checkClaimGrounding(filePath) {
  if (!filePath.endsWith('.md')) return;
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  lines.forEach((line, idx) => {
    // 英文词用 \b，CJK 词不用（JS \b 对 CJK 两侧无边界，实测 **当前状态** 匹配失败）
    const ungroundedPattern = new RegExp(`\\b(?:status|progress)\\b|${CJK_REGEX_PART}`);
    const ungrounded = ungroundedPattern.test(line);
    if (!ungrounded) return;
    CLAIM_PATTERN.lastIndex = 0;
    if (!CLAIM_PATTERN.test(line)) return;
    // 声明必须引用产物路径（spec/plan/port/review 任一）或符合 Rulings 格式，裸状态行视为假状态
    const hasArtifactRef = ARTIFACT_HINTS.some(re => re.test(line));
    const isRulingFormat = /(?:^|\s+|[。；，,;])Ruling:\s*.+?\s+(?:—|--|–)\s+.+?\s+(?:—|--|–)\s+.+/i.test(line.trim());
    if (!hasArtifactRef && !isRulingFormat) {
      violations.push({
        file: filePath,
        line: idx + 1,
        rule: 'Claim Grounding',
        detail: `Stage-completion claim without artifact reference: ${line.trim().slice(0, 80)}`,
        hint: 'RULING_FORMAT: Ruling: 决定 — 为什么 — 错了代价多少'
      });
    }
  });
}

// ============================================================================
// 母港 v2 三新环 (Ticket 2): budget 环 / 死链环 / Rulings 引导
// ============================================================================

/**
 * 简单 frontmatter 解析器（从文件头部提取 --- 包裹的 key-value）
 */
function parseFrontmatter(content) {
  const lines = content.split('\n');
  if (!lines[0] || lines[0].trim() !== '---') {
    return null;
  }
  const endIdx = lines.slice(1).findIndex(l => l.trim() === '---');
  if (endIdx === -1) {
    return null;
  }
  const fmLines = lines.slice(1, endIdx + 1);
  const data = {};
  for (const line of fmLines) {
    const match = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (match) {
      const key = match[1].trim();
      let val = match[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      data[key] = val;
    }
  }
  return data;
}

/**
 * 计算 Markdown / 代码的有效预算行数：
 * 口径：非空非注释行（strip <!-- --> 多行/单行注释块；行首为 # 的 markdown 标题/注释）
 */
function countBudgetLines(content) {
  // 剥离 HTML 注释 <!-- ... -->
  const strippedHtmlComments = content.replace(/<!--[\s\S]*?-->/g, '');
  const lines = strippedHtmlComments.split('\n');
  let count = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // markdown # 标题行或 shell/python 风格 # 注释
    if (trimmed.startsWith('#')) continue;
    count++;
  }
  return count;
}

/**
 * 判定文件是否在 NO_FRONTMATTER 告警域 (D6)
 */
function isInNoFrontmatterScope(relpath) {
  const normalized = relpath.replace(/\\/g, '/');
  if (normalized === 'AGENTS.md') return true;
  if (normalized.startsWith('3_standards/')) return true;
  if (/^docs\/superpowers\/(?:specs|plans|adr)\//.test(normalized)) return true;
  if (normalized.startsWith('docs/governance/')) return true;
  if (normalized.startsWith('docs/discovered-standards/')) return true;
  return false;
}

/**
 * 环5: Budget 环
 */
function checkBudget(mdFiles) {
  // 1. 代码固定限：2_harness/engine/*.ts <= 400 行；3_standards/workflows/mother-base.workflow.yml <= 120 行
  const engineDir = '2_harness/engine';
  if (existsSync(engineDir)) {
    try {
      const entries = readdirSync(engineDir);
      for (const entry of entries) {
        if (entry.endsWith('.ts')) {
          const filePath = join(engineDir, entry).replace(/\\/g, '/');
          if (existsSync(filePath)) {
            const content = readFileSync(filePath, 'utf8');
            const lines = countBudgetLines(content);
            if (lines > 400) {
              violations.push({
                file: filePath,
                line: 1,
                rule: 'Budget Exceeded (Code)',
                detail: `BUDGET_EXCEEDED ${filePath} ${lines} 400`,
                machine: `BUDGET_EXCEEDED ${filePath} ${lines} 400`,
                hint: 'SPLIT_HINT: must 项下沉 references/，主文件留指针'
              });
            }
          }
        }
      }
    } catch {}
  }

  const workflowYml = '3_standards/workflows/mother-base.workflow.yml';
  if (existsSync(workflowYml)) {
    const content = readFileSync(workflowYml, 'utf8');
    const lines = countBudgetLines(content);
    if (lines > 120) {
      violations.push({
        file: workflowYml,
        line: 1,
        rule: 'Budget Exceeded (Workflow)',
        detail: `BUDGET_EXCEEDED ${workflowYml} ${lines} 120`,
        machine: `BUDGET_EXCEEDED ${workflowYml} ${lines} 120`,
        hint: 'SPLIT_HINT: must 项下沉 references/，主文件留指针'
      });
    }
  }

  // 2. Markdown 规约预算
  for (const filePath of mdFiles) {
    if (!existsSync(filePath)) continue;
    // __tests__/ 豁免
    const normalized = filePath.replace(/\\/g, '/');
    if (normalized.includes('/__tests__/') || normalized.startsWith('__tests__/')) continue;

    const content = readFileSync(filePath, 'utf8');
    const fm = parseFrontmatter(content);
    if (!fm) {
      // 无 frontmatter：如果在 D6 范围内，仅告警不拦截
      if (isInNoFrontmatterScope(normalized)) {
        console.error(`NO_FRONTMATTER ${normalized}`);
      }
      continue;
    }

    let limit = null;
    if (fm.budget && !isNaN(parseInt(fm.budget, 10))) {
      limit = parseInt(fm.budget, 10);
    } else if (fm.level === 'L1') {
      limit = 80;
    } else if (fm.level === 'L2') {
      limit = 250;
    } else if (fm.level === 'L3') {
      limit = 200;
    }

    if (limit !== null) {
      const lines = countBudgetLines(content);
      if (lines > limit) {
        violations.push({
          file: filePath,
          line: 1,
          rule: 'Budget Exceeded (Markdown)',
          detail: `BUDGET_EXCEEDED ${normalized} ${lines} ${limit}`,
          machine: `BUDGET_EXCEEDED ${normalized} ${lines} ${limit}`,
          hint: 'SPLIT_HINT: must 项下沉 references/，主文件留指针'
        });
      }
    }
  }
}

/**
 * 收集全仓所有带 frontmatter id: 的文档 ID 映射表
 */
function buildFrontmatterIdMap() {
  const idMap = new Map();
  const allMd = runGitCommand('git ls-files --cached --others --exclude-standard "*.md"');
  if (!allMd) return idMap;
  for (const f of allMd.split('\n').filter(Boolean)) {
    if (!existsSync(f)) continue;
    const content = readFileSync(f, 'utf8');
    const fm = parseFrontmatter(content);
    if (fm && fm.id) {
      idMap.set(fm.id, f.replace(/\\/g, '/'));
    }
  }
  return idMap;
}

/**
 * 环6: 断链环
 */
function checkBrokenLinks(mdFiles) {
  let idMap = null;

  for (const filePath of mdFiles) {
    if (!existsSync(filePath)) continue;
    const normalized = filePath.replace(/\\/g, '/');
    if (normalized.includes('/__tests__/') || normalized.startsWith('__tests__/')) continue;

    const content = readFileSync(filePath, 'utf8');
    const fm = parseFrontmatter(content);

    // 1. 检查 superseded-by
    if (fm && fm['superseded-by']) {
      const target = fm['superseded-by'].trim();
      const targetPath1 = resolve(dirname(filePath), target);
      const targetPath2 = resolve(target);
      if (!existsSync(targetPath1) && !existsSync(targetPath2)) {
        violations.push({
          file: filePath,
          line: 1,
          rule: 'Broken Link (superseded-by)',
          detail: `BROKEN_LINK ${normalized} ${target}`,
          machine: `BROKEN_LINK ${normalized} ${target}`
        });
      }
    }

    // 2. 检查 body 内的 mem:<id> 引用
    const memMatches = content.matchAll(/\bmem:([a-zA-Z0-9_-]+)/g);
    for (const match of memMatches) {
      const targetId = match[1];
      if (!idMap) {
        idMap = buildFrontmatterIdMap();
      }
      if (!idMap.has(targetId)) {
        violations.push({
          file: filePath,
          line: 1,
          rule: 'Broken Link (mem:id)',
          detail: `BROKEN_LINK ${normalized} mem:${targetId}`,
          machine: `BROKEN_LINK ${normalized} mem:${targetId}`
        });
      }
    }
  }
}

// 主入口
function runGuards() {
  const isFullScan = process.argv.includes('--full');
  console.log(`[anti-shortcut] Starting anti-shortcut guard check (mode: ${isFullScan ? 'full' : 'incremental'})...`);

  let targetFiles = [];

  let mdScopeFiles = [];

  if (isFullScan) {
    // 全量扫描母港 harness 脚本与规约
    const out = runGitCommand('git ls-files "2_harness" "3_standards"');
    targetFiles = out ? out.split('\n').filter(Boolean) : [];
    const allMdOut = runGitCommand('git ls-files --cached --others --exclude-standard "*.md"');
    mdScopeFiles = allMdOut ? allMdOut.split('\n').filter(Boolean) : [];
    for (const f of mdScopeFiles) {
      if (!targetFiles.includes(f)) {
        targetFiles.push(f);
      }
    }
  } else {
    // 增量扫描当前改动的文件
    targetFiles = getGitDiffFiles();
    mdScopeFiles = targetFiles.filter(f => f.endsWith('.md'));
  }
  // 检查已存的所有测试文件
  const testFilesOut = runGitCommand('git ls-files "**/*.test.ts" "**/*.test.js" "**/*.test.mjs"');
  if (testFilesOut) {
    const allTestFiles = testFilesOut.split('\n').filter(Boolean);
    for (const testFile of allTestFiles) {
      if (!targetFiles.includes(testFile)) {
        targetFiles.push(testFile);
      }
    }
  }

  // 3. 检查受保护 spec 防篡改
  const protectedScanFiles = isFullScan ? getGitDiffFiles() : targetFiles;
  checkProtectedSpecs(protectedScanFiles);

  // 1 & 2 & 4. 检查测试断言 / 代码占位符 / 状态声明 grounding
  for (const file of targetFiles) {
    if (!existsSync(file)) continue;

    if (/\.(test|spec)\.(ts|js|mjs)$/.test(file)) {
      checkTautologicalTests(file);
    }

    if (file.endsWith('.ts') || file.endsWith('.js') || file.endsWith('.mjs')) {
      checkPlaceholderAbuse(file);
    }

    if (file.endsWith('.md')) {
      checkClaimGrounding(file);
    }
  }

  // 5. 预算环 (Ring 5)
  checkBudget(mdScopeFiles);

  // 6. 断链环 (Ring 6)
  checkBrokenLinks(mdScopeFiles);

  // 报告结果
  if (violations.length > 0) {
    // 先按 API-2 协议输出首行机器可读行
    for (const v of violations) {
      if (v.machine) {
        console.error(v.machine);
        if (v.hint) {
          console.error(v.hint);
        }
      } else if (v.hint) {
        console.error(v.hint);
      }
    }
    console.error(`\n❌ [anti-shortcut] FAILED: Found ${violations.length} anti-shortcut violation(s):`);
    for (const v of violations) {
      console.error(`  - [${v.rule}] ${v.file}:${v.line} -> ${v.detail}`);
    }
    console.error(`\nPlease resolve the shortcuts above before proceeding.\n`);
    process.exit(1);
  }

  console.log(`✔ [anti-shortcut] PASSED: No placeholder abuse, tautological tests, or unauthorized spec mutations detected.`);
}

runGuards();
