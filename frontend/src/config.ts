/** 可公開的前端設定（不是機密） */
export const CONFIG = {
  // 維護公告：登入頁顯示（空字串＝不顯示）。真正擋人的是後端的維護模式
  // 貓尾草（GAS 版）用這個；企鵝（Cloudflare 版）用 MAINTENANCE_APP
  MAINTENANCE: '網站維護中，暫時無法登入',
  MAINTENANCE_APP: '',
  DISCORD_CLIENT_ID: '1579533166417420308',
  // Google Apps Script Web App 的 /exec 網址
  // 已封存（2026-12 起兩個網站都在 Cloudflare）；要恢復 GAS 版時再填回 /exec 網址
  API_URL: '',
};
