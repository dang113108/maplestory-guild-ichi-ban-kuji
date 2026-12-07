import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/noto-serif-tc/900.css';
import '@fontsource/noto-serif-tc/600.css';
import '@fontsource/dela-gothic-one/400.css';
import './styles/base.css';
import './styles/components.css';
import './styles/event.css';
import './styles/admin.css';
import { App } from './App';

// 防止被其他網站用 iframe 嵌入誘騙點擊（GitHub Pages 無法設定 X-Frame-Options）
if (window.top === window.self) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
