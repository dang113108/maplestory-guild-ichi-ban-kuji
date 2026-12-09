import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import '@fontsource/noto-serif-tc/900.css';
import '@fontsource/noto-serif-tc/600.css';
// 只載入拉丁字（賞別字母、數字用）；它沒有「貓」等繁體字，中文一律用 Noto Serif TC
import '@fontsource/dela-gothic-one/latin-400.css';
import './styles/base.css';
import './styles/components.css';
import './styles/event.css';
import './styles/admin.css';
import './styles/theme-frost.css';
import { App } from './App';
import { isPrefetching } from './lib/chunks';

// 備案：要載入的分割檔不在伺服器上（舊版檔案通常會保留，見 vite.config.ts keepOldAssetsPlugin）。
// 使用者點進去才載入失敗的話重新整理換成新版；5 分鐘內最多一次，避免真的壞掉（離線、被擋）時一直重整。
// 背景預先下載失敗不重整（使用者可能正在填表單、挑款式），等真的要用時再說；沒重整的錯誤交給 ChunkBoundary 顯示
window.addEventListener('vite:preloadError', (e) => {
  if (isPrefetching()) return;
  const KEY = 'kuji-chunk-reload';
  const last = Number(sessionStorage.getItem(KEY)) || 0;
  if (Date.now() - last < 5 * 60_000) return;
  sessionStorage.setItem(KEY, String(Date.now()));
  e.preventDefault();
  location.reload();
});

// 防止被其他網站用 iframe 嵌入誘騙點擊（GitHub Pages 無法設定 X-Frame-Options）
if (window.top === window.self) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/* 系統開了「減少動態效果」時，motion 動畫只保留淡入淡出 */}
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
    </StrictMode>,
  );
}
