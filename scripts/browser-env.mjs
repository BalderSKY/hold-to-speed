import { createRequire } from 'node:module';

export function requireEnv(name, hint) {
  const value = process.env[name];
  if (!value) {
    console.error(`❌ 缺少环境变量 ${name}：${hint}`);
    process.exit(1);
  }
  return value;
}

export function loadChromium() {
  const pkg = process.env.PLAYWRIGHT_CORE || 'playwright-core';
  const require = createRequire(import.meta.url);
  try {
    return require(pkg).chromium;
  } catch (err) {
    console.error(`❌ 无法加载 ${pkg}：先 npm i -D playwright-core，或用 PLAYWRIGHT_CORE 指向已安装的包目录。`);
    throw err;
  }
}

export const chromeExecutable = () =>
  requireEnv('CHROME_PATH', '指向 Chromium/Chrome 可执行文件，例如 npx playwright install chromium 后的路径');
