/*
 * 版本資訊：建置／部署當下的 git commit（短碼）、有沒有未提交的改動、建置時間。
 * - 前端：vite.config.ts 匯入 buildInfo()，編進 __BUILD__
 * - 後端：wrangler.toml 的 [build] 在每次 deploy 前執行本檔 → 寫出 server/src/version.gen.ts（不進 git）
 */
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function buildInfo() {
  const git = (cmd) => {
    try {
      return execSync(`git ${cmd}`, { cwd: here, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      return '';
    }
  };
  return {
    hash: git('rev-parse --short=7 HEAD') || 'unknown',
    // 有未提交的改動（只看已追蹤的檔案）：版本號後面加 *，代表不是乾淨的 commit
    dirty: git('status --porcelain --untracked-files=no') !== '',
    time: new Date().toISOString(),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(here, '../server/src/version.gen.ts');
  writeFileSync(out, `// 由 scripts/build-info.mjs 產生（wrangler deploy 前），不要手動修改\nexport const BUILD = ${JSON.stringify(buildInfo())} as const;\n`);
  console.log('build info →', out);
}
