/**
 * 設定區（這些值都不是機密，可以放進 git）。
 *
 * 機密請放 Apps Script「專案設定 → 指令碼屬性」，不要寫在這裡：
 *   DISCORD_CLIENT_SECRET   Discord Application 的 Client Secret（手動新增）
 *   SESSION_SECRET          執行 setup() 時自動產生
 *   SPREADSHEET_ID          執行 setup() 時自動記錄（綁定的這份試算表）
 */
var CONFIG = {
  // Discord Developer Portal → 你的 Application → OAuth2 → Client ID
  DISCORD_CLIENT_ID: '1579533166417420308',

  // 只允許這個 Discord 伺服器的成員抽獎；留空字串則任何 Discord 帳號都能登入
  // （Discord 開啟開發者模式 → 對伺服器圖示按右鍵 → 複製伺服器 ID）
  GUILD_ID: '1579532622378303681',

  // 只允許擁有其中任一身分組的成員；空陣列則不限身分組
  REQUIRED_ROLE_IDS: ['1579532678007365763'],

  // 擁有者的 Discord user ID（永遠是管理員、不能被移除）
  // （開發者模式 → 對自己的頭像按右鍵 → 複製使用者 ID）
  OWNER_DISCORD_ID: '282776073937223690',

  // 允許的 OAuth 導回網址，要和 Discord Developer Portal 裡登記的完全一致
  ALLOWED_REDIRECT_URIS: [
    'https://dang113108.github.io/maplestory-guild-ichi-ban-kuji/',
  ],

  // 登入有效時間（小時）
  SESSION_HOURS: 72,
};
