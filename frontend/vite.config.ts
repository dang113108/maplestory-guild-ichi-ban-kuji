import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 正式版才加上 CSP（開發模式的熱更新需要 inline script）。
 * GitHub Pages 無法設定 HTTP header，所以用 <meta> 宣告。
 */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  'img-src https: data: blob:',
  'connect-src https://script.google.com https://script.googleusercontent.com https://img.common-cats-tail.fyi',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function cspPlugin(): Plugin {
  return {
    name: 'kuji-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta name="referrer"',
        `<meta http-equiv="Content-Security-Policy" content="${CSP}" />\n    <meta name="referrer"`,
      );
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), cspPlugin()],
  server: {
    // 開發用：把本機 wrangler dev 的圖片 Worker 掛在同一個來源（區網直接連 8787 會被防火牆擋）
    proxy: { '/__img': { target: 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/__img/, '') } },
  },
  build: {
    // 直接輸出到 GitHub Pages 使用的 docs/
    outDir: '../docs',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    // 字型的小分割檔不要內嵌進 CSS（瀏覽器只會下載畫面上用到的字）
    assetsInlineLimit: (file: string) => (/\.woff2?$/.test(file) ? false : undefined),
  },
});
