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
