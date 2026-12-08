/**
 * 設定區（這些值都不是機密，可以放進 git）。
 *
 * 機密請放 Apps Script「專案設定 → 指令碼屬性」，不要寫在這裡：
 *   DISCORD_CLIENT_SECRET   Discord Application 的 Client Secret（手動新增）
 *   SESSION_SECRET          執行 setup() 時自動產生
 *   SPREADSHEET_ID          執行 setup() 時自動記錄（綁定的這份試算表）
 *   UPLOAD_SECRET           （選填）圖片上傳票的簽章金鑰，與 Cloudflare Worker 的 UPLOAD_SECRET 相同
 *   DISCORD_BOT_TOKEN       （選填）Bot token，用來讀取伺服器身分組名稱；Bot 需加入伺服器，不需要任何權限
 *
 * 各活動可參加的身分組，改由後台「權限管理」設定，不再寫在這裡。
 */
var CONFIG = {
  // Discord Developer Portal → 你的 Application → OAuth2 → Client ID
  DISCORD_CLIENT_ID: '1579533166417420308',

  // 只允許這個 Discord 伺服器的成員登入
  // （Discord 開啟開發者模式 → 對伺服器圖示按右鍵 → 複製伺服器 ID）
  GUILD_ID: '1080063141641203803',

  // 擁有者的 Discord user ID：可建立活動、設定預設管理員，並擁有所有活動的全部權限
  OWNER_DISCORD_ID: '282776073937223690',

  // 允許的 OAuth 導回網址，要和 Discord Developer Portal 裡登記的完全一致
  ALLOWED_REDIRECT_URIS: [
    'https://kuji.common-cats-tail.fyi/',
  ],

  // 圖片上傳服務（Cloudflare Worker）的網址，例如 'https://img.common-cats-tail.fyi'。
  // 空白 = 不開放上傳。另需在指令碼屬性設定 UPLOAD_SECRET（與 Worker 的 secret 相同）。
  UPLOAD_URL: 'https://img.common-cats-tail.fyi',

  // 登入有效時間（小時）。抽獎時會用登入時取得的 Discord 授權即時重新檢查身分組，
  // 該授權最多只能暫存 6 小時，所以這裡不要超過 6。
  SESSION_HOURS: 6,
};
