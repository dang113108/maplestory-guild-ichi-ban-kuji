/*
 * 空間（品牌）設定。
 *  - 原本的 GAS 版（建置到 docs/）：沒有注入，一律是貓尾草，畫面和以前完全一樣。
 *  - 新後端版（vite build --mode app）：Worker 回傳 HTML 時注入 <script type="application/json" id="kuji-space">，只含目前空間的公開設定。
 */

/** 新後端版（同網域 /api、cookie 登入）；原本的 GAS 版為 false */
export const IS_APP = import.meta.env.MODE === 'app';

export interface GuildTag {
  key: string;
  label: string;
  color: string;
  icon: string;
}

export interface SpaceInfo {
  /** 短名稱（貓尾草、企鵝醉醺醺） */
  name: string;
  /** 網站標題 */
  title: string;
  /** 主辦單位全名（頁尾、海報上方） */
  org: string;
  /** 報頭印章（兩行，各兩字） */
  seal: [string, string];
  /** 配色：kraft＝牛皮紙紅金（貓尾草）；frost＝冰藍深海＋暖橘（聯盟） */
  theme: ThemeName;
  guildTags: GuildTag[];
}

export type ThemeName = 'kraft' | 'frost';

const DEFAULT: SpaceInfo = {
  name: '貓尾草',
  title: '貓尾草一番賞',
  org: '貓尾草公會',
  seal: ['貓尾', '草印'],
  theme: 'kraft',
  guildTags: [],
};

function load(): SpaceInfo {
  // 開發預覽：?mock&space=penguin 模擬聯盟空間
  if (import.meta.env.DEV && new URLSearchParams(location.search).get('space') === 'penguin') {
    return {
      name: '企鵝醉醺醺',
      title: '企鵝醉醺醺一番賞',
      org: '企鵝醉醺醺聯盟',
      seal: ['企鵝', '醉印'],
      theme: 'frost',
      guildTags: [
        { key: 'tavern', label: '小酒館', color: '#a8642c', icon: '/guild/tavern.png' },
        { key: 'penguin', label: '企鵝家族', color: '#2f5f9e', icon: '/guild/penguin.png' },
        { key: 'cat', label: '貓尾草', color: '#6b7b2a', icon: '/guild/cat.png' },
      ],
    };
  }
  let s: Partial<SpaceInfo> | undefined;
  try {
    // Worker 注入的 <script type="application/json" id="kuji-space">（不執行，只當資料讀）
    const el = document.getElementById('kuji-space');
    s = el ? JSON.parse(el.textContent || '{}') : undefined;
  } catch {
    s = undefined;
  }
  if (!s || typeof s !== 'object') return DEFAULT;
  const seal = Array.isArray(s.seal) && s.seal.length === 2 ? (s.seal.map(String) as [string, string]) : DEFAULT.seal;
  return {
    name: String(s.name || DEFAULT.name),
    title: String(s.title || DEFAULT.title),
    org: String(s.org || s.name || DEFAULT.org),
    seal,
    theme: s.theme === 'frost' ? 'frost' : 'kraft',
    guildTags: Array.isArray(s.guildTags) ? s.guildTags.filter((g) => g && typeof g.key === 'string') : [],
  };
}

export const SPACE = load();
// Worker 已在 HTML 換好標題；這裡是保險（開發預覽也看得到）。貓尾草版標題本來就一樣
if (SPACE !== DEFAULT) document.title = SPACE.title;
// 配色切換：CSS 依 <html data-theme> 覆蓋色彩變數（styles/theme-frost.css）
if (SPACE.theme !== 'kraft') document.documentElement.dataset.theme = SPACE.theme;

/** 3D 籤箱（canvas 貼圖、材質）用的顏色；CSS 變數管不到這裡 */
export const PAINT =
  SPACE.theme === 'frost'
    ? {
        ink: '#14223a',
        accent: '#d65a2c',
        accentSoft: 'rgba(214,90,44,0.85)',
        cream: '#f7fafc',
        base: '#dfe9f0',
        faces: ['#cfdce6', '#d5e1ea', '#d9e4ec'] as const,
        speckDark: 'rgba(20,40,70,',
        speckLight: 'rgba(255,255,255,',
        shell: '#cddbe5',
        inside: '#9fb4c4',
        shadow: '#14223a',
        /** 籤箱背景（預設）：中央亮、四周暗的聚光 */
        stage: ['#fafdff', '#deeaf3', '#b2c7d8'] as const,
      }
    : {
        ink: '#211a14',
        accent: '#c8372d',
        accentSoft: 'rgba(200,55,45,0.85)',
        cream: '#f6ecd6',
        base: '#c49663',
        faces: ['#b98a57', '#bd8c58', '#bf8f5a'] as const,
        speckDark: 'rgba(70,40,15,',
        speckLight: 'rgba(255,240,210,',
        shell: '#c49663',
        inside: '#a67a4b',
        shadow: '#3a2412',
        stage: ['#fff6e1', '#f0deba', '#d6be93'] as const,
      };

export function guildOf(key: string | undefined | null): GuildTag | null {
  if (!key) return null;
  return SPACE.guildTags.find((g) => g.key === key) || null;
}
