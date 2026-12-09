// wrangler deploy 前（wrangler.toml 的 [build]）、npm test / typecheck 前執行：寫出 server/src/version.gen.ts（不進 git）
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInfo } from './build-info.mjs';

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../server/src/version.gen.ts');
writeFileSync(out, `// 由 scripts/gen-server-version.mjs 產生，不要手動修改\nexport const BUILD = ${JSON.stringify(buildInfo())} as const;\n`);
console.log('build info →', out);
