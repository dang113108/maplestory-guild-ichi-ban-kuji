/** 可公開的前端設定（不是機密） */
export const CONFIG = {
  // 維護公告：登入頁顯示（空字串＝不顯示）。真正擋人的是後端的維護模式
  // 貓尾草（GAS 版）用這個；企鵝（Cloudflare 版）用 MAINTENANCE_APP
  MAINTENANCE: '網站維護中，暫時無法登入',
  MAINTENANCE_APP: '',
  DISCORD_CLIENT_ID: '1579533166417420308',
  // Google Apps Script Web App 的 /exec 網址
  API_URL:
    'https://script.google.com/macros/s/AKfycbzr3lqoBbJj4UFKReU0hXhA5Vk7p6p5utDeEFKZpXmt8haFFL4pxFPZRWGq8w_Gxsb7wQ/exec',
};
