import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
// @ts-expect-error 純 JS 的共用腳本
import { buildInfo } from '../scripts/build-info.mjs';

/*
 * 兩種建置：
 *   npm run build      原本的 GAS 版 → ../docs（GitHub Pages，貓尾草）
 *   npm run build:app  新後端版 → dist-app（Cloudflare Worker 靜態資源；名稱、LOGO 依網址的空間注入）
 */

const IMG = 'https://img.common-cats-tail.fyi';

/**
 * 正式版才加上 CSP（開發模式的熱更新需要 inline script）。
 * GitHub Pages 無法設定 HTTP header，所以用 <meta> 宣告。
 */
function csp(app: boolean) {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    'img-src https: data: blob:',
    app ? `connect-src 'self' ${IMG}` : `connect-src https://script.google.com https://script.googleusercontent.com ${IMG}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function cspPlugin(app: boolean): Plugin {
  return {
    name: 'kuji-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<meta name="referrer"', `<meta http-equiv="Content-Security-Policy" content="${csp(app)}" />\n    <meta name="referrer"`);
    },
  };
}

/*
 * 新後端版的品牌圖檔：直接對應 repo 裡 brand/ 的檔案（沒有上傳或自訂介面）。
 * 路徑都是中性檔名，看不出有哪些空間。
 */
const BRAND = resolve(__dirname, '../brand');
const BRAND_FILES: Record<string, string> = {
  // 公會小圖示（中獎牆名字前）
  'guild/tavern.png': 'guild-tavern/favicon-32.png',
  'guild/penguin.png': 'guild-penguin/favicon-32.png',
  'guild/cat.png': 'guild-cat/favicon-32.png',
  // 各空間的 favicon（由 Worker 依網址對應到 /favicon.ico 等）
  'brand/a/favicon.ico': 'alliance/favicon.ico',
  'brand/a/favicon-32.png': 'alliance/favicon-32.png',
  'brand/a/apple-touch-icon-180.png': 'alliance/apple-touch-icon-180.png',
  'brand/c/favicon.ico': 'guild-cat/favicon.ico',
  'brand/c/favicon-32.png': 'guild-cat/favicon-32.png',
  'brand/c/apple-touch-icon-180.png': 'guild-cat/apple-touch-icon-180.png',
};

function brandPlugin(app: boolean, outDir: string): Plugin {
  return {
    name: 'kuji-brand',
    // 開發時（?mock&space=penguin 預覽）也拿得到公會小圖示
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const src = BRAND_FILES[(req.url || '').split('?')[0].replace(/^\//, '')];
        if (!src) return next();
        res.setHeader('Content-Type', src.endsWith('.ico') ? 'image/x-icon' : 'image/png');
        res.end(readFileSync(resolve(BRAND, src)));
      });
    },
    closeBundle() {
      if (!app) return;
      for (const [to, from] of Object.entries(BRAND_FILES)) {
        const dest = resolve(outDir, to);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(resolve(BRAND, from), dest);
      }
      // GitHub Pages 專用的檔案不需要
      const cname = resolve(outDir, 'CNAME');
      if (existsSync(cname)) rmSync(cname);
    },
  };
}

/**
 * 部署新版後，開著的舊頁面還會去抓舊版的分割檔（籤箱、後台）。Workers 只提供這次上傳的檔案，
 * 舊檔不在就回首頁 HTML → 模組載入失敗、整頁空白。所以建置時不清空輸出資料夾，
 * 舊版 assets/ 留著一起上傳。建置成功後：這次產出的檔案一律更新修改時間，超過 14 天沒被用到的舊檔才刪
 * （建置失敗不會動到舊檔，dist-app 還是上一版完整的樣子）。
 */
const KEEP_OLD_ASSETS_DAYS = 14;
function keepOldAssetsPlugin(app: boolean, outDir: string): Plugin {
  return {
    name: 'kuji-keep-old-assets',
    apply: 'build',
    writeBundle(_opts, bundle) {
      if (!app) return;
      const now = new Date();
      for (const name of Object.keys(bundle)) {
        const p = resolve(outDir, name);
        if (existsSync(p)) utimesSync(p, now, now);
      }
    },
    closeBundle() {
      if (!app) return;
      const dir = resolve(outDir, 'assets');
      if (!existsSync(dir)) return;
      const cutoff = Date.now() - KEEP_OLD_ASSETS_DAYS * 86400_000;
      for (const f of readdirSync(dir)) {
        const p = resolve(dir, f);
        const st = statSync(p);
        if (st.isFile() && st.mtimeMs < cutoff) rmSync(p);
      }
    },
  };
}

/**
 * 字型 CSS 只留 woff2：fontsource 每個子集都附一份舊格式 .woff 備援（所有現代瀏覽器都用不到），
 * 兩種字重 × 100 多個子集，光這些網址就佔 CSS 的一大塊
 */
function woff2OnlyPlugin(): Plugin {
  return {
    name: 'kuji-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!/@fontsource[\\/].*\.css$/.test(id)) return null;
      return { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, ''), map: null };
    },
  };
}

export default defineConfig(({ mode }) => {
  const app = mode === 'app';
  const outDir = app ? resolve(__dirname, 'dist-app') : resolve(__dirname, '../docs');
  return {
    base: app ? '/' : './',
    // 前端版本（網頁最下方顯示）
    define: { __BUILD__: JSON.stringify(buildInfo()) },
    plugins: [woff2OnlyPlugin(), react(), cspPlugin(app), brandPlugin(app, outDir), keepOldAssetsPlugin(app, outDir)],
    server: {
      proxy: {
        // 開發用：把本機 wrangler dev 的圖片 Worker 掛在同一個來源（區網直接連 8787 會被防火牆擋）
        '/__img': { target: 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/__img/, '') },
        // 新後端（server/ 的 wrangler dev）
        '/api': { target: 'http://127.0.0.1:8799' },
        '/auth': { target: 'http://127.0.0.1:8799' },
      },
    },
    build: {
      outDir,
      // 正式站（app）保留舊版分割檔，見 keepOldAssetsPlugin；GitHub Pages 版照舊清空
      emptyOutDir: !app,
      chunkSizeWarningLimit: 1500,
      // 字型的小分割檔不要內嵌進 CSS（瀏覽器只會下載畫面上用到的字）
      assetsInlineLimit: (file: string) => (/\.woff2?$/.test(file) ? false : undefined),
      rollupOptions: {
        output: {
          /*
           * 套件拆成獨立檔案，檔名只跟套件版本有關：
           * 不拆的話籤筒（three.js 等約 1 MB）會引用主程式檔，主程式每次部署檔名都變，
           * 籤筒檔名跟著變 → 每次部署大家都要重新下載籤筒。
           * vendor-react：React（主程式和籤筒都用）；vendor-3d：籤筒才用的 three.js、物理引擎等（點進活動才載入）
           */
          // React 先分（priority 高），否則會被 vendor-3d 連同依賴一起吸進去，主程式就得預先載入 vendor-3d
          codeSplitting: app
            ? {
                groups: [
                  { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 2 },
                  { name: 'vendor-3d', test: /node_modules[\\/](three|three-stdlib|@react-three|cannon-es|camera-controls|maath|zustand|its-fine|suspend-react|react-use-measure|react-reconciler|@use-gesture|troika-[\w-]+|meshline|stats-gl|detect-gpu|tunnel-rat|hls\.js|@monogrid|@mediapipe|@dimforge|bidi-js|webgl-sdf-generator|webgl-constants|potpack|three-mesh-bvh|@pmndrs|use-sync-external-store)[\\/]/, priority: 1 },
                ],
              }
            : undefined,
        },
      },
    },
  };
});
